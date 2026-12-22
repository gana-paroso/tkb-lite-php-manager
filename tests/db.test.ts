/**
 * M4 테스트: 자동승인 정책 표(가짜 연결), 실제 MariaDB(임시 인스턴스)에서 실행·롤백·백업·반영안 흐름.
 * 작성일: 2026-12-15
 * 작성자: Claude
 */
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConnection } from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectDb, type ConnectDb, type DbConn } from '../core/db';
import { createDbService } from '../core/dbsvc';
import type { AutoApprove, DbInfo, LocalState, Project } from '../core/types';
import { startMariaDb, type TestMariaDb } from './mariadb';

const ID = '3f9c1a2b-0000-4000-8000-000000000001';
let tmp: string;
beforeAll(() => { tmp = mkdtempSync(join(tmpdir(), 'pm-db-')); });
afterAll(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));

const info = (name: string, port = 3306): DbInfo => ({ host: '127.0.0.1', port, user: 'root', password: '', name });
const project = (prodOnly: boolean, port = 3306): Project => ({
  id: ID, rev: 1, name: 'T', domains: [{ label: '', url: 'd' }], memo: '', phpVersion: '8.3', remoteRoot: '/www',
  sftp: { host: 'h', port: 22, user: 'u', password: 'p' }, prodDb: info('pm_prod', port), prodOnly,
  devDb: prodOnly ? null : info('pm_dev', port), updatedBy: 'x', updatedAt: '',
});
/** 메모리 안의 작업자 PC 기록 (PC마다 하나) */
const memLocal = (localPath = '') => {
  let st = { localPath, lastPort: null, autoApprove: { select: false, dml: false, ddl: false }, cache: null, favorite: false, excludes: [], tkb: null } as LocalState;
  return { get: () => st, save: (_id: string, patch: Partial<LocalState>) => (st = { ...st, ...patch }) };
};
const svc = (p: Project, connect: ConnectDb, local = memLocal(), dir = mkdtempSync(join(tmp, 'd-')), user = 'tester') =>
  createDbService({ dataDir: dir, getProject: async () => p, local, userName: () => user, connect });

describe('자동승인 정책 (가짜 연결)', () => {
  const calls: string[] = [];
  const fake: ConnectDb = async () => ({
    run: async (sql) => { calls.push(sql); if (/^SHOW CREATE/i.test(sql)) throw new Error('no table'); return { rows: /^select/i.test(sql) ? [{ a: 1 }] : null, affected: 1 }; },
    escape: String, close: async () => undefined,
  } as DbConn);
  const SQL = { select: 'SELECT 1', dml: 'UPDATE t SET a=1', ddl: 'ALTER TABLE t ADD c int' } as const;
  const boxes = (k: keyof AutoApprove): AutoApprove => ({ select: k === 'select', dml: k === 'dml', ddl: k === 'ddl' });

  // 3종 × (그 종류만 체크한 경우 / 체크 안 한 경우) 전부
  for (const kind of ['select', 'dml', 'ddl'] as const) {
    for (const checked of [true, false]) {
      it(`${kind} 요청 · ${checked ? '체크됨 → 즉시 실행, 이력 "자동승인"' : '미체크 → 대기, 실행 전에는 DB에 아무것도 안 보냄'}`, async () => {
        calls.length = 0;
        const s = svc(project(false), fake);
        s.dbSetAutoApprove(ID, checked ? boxes(kind) : { select: false, dml: false, ddl: false });
        const o = await s.dbExecute(ID, SQL[kind]);
        const st = await s.dbGet(ID);
        if (checked) {
          expect(o.status).toBe('done');
          expect(st.history[0]).toMatchObject({ kind, approval: 'auto', approver: '', target: 'dev', ok: true });
          expect(st.pending).toEqual([]);
        } else {
          expect(o).toMatchObject({ status: 'pending', kind });
          expect(calls).toEqual([]);
          expect(st.history).toEqual([]);
          expect(st.pending).toHaveLength(1);
        }
      });
    }
  }

  it('다른 종류만 체크하면 적용되지 않는다 (dml만 체크 → ddl·select는 대기)', async () => {
    const s = svc(project(false), fake);
    s.dbSetAutoApprove(ID, boxes('dml'));
    expect((await s.dbExecute(ID, SQL.ddl)).status).toBe('pending');
    expect((await s.dbExecute(ID, SQL.select)).status).toBe('pending');
    expect((await s.dbExecute(ID, SQL.dml)).status).toBe('done');
  });

  it('여러 문장이 섞이면 가장 위험한 종류로 판정한다 (dml 체크 + dml·ddl 혼합 → 대기)', async () => {
    const s = svc(project(false), fake);
    s.dbSetAutoApprove(ID, boxes('dml'));
    const o = await s.dbExecute(ID, 'UPDATE t SET a=1; ALTER TABLE t ADD c int');
    expect(o).toMatchObject({ status: 'pending', kind: 'ddl' });
    expect((await s.dbExecute(ID, 'SELECT 1; UPDATE t SET a=1')).status).toBe('done'); // select+dml → dml
  });

  it('설정은 PC마다 따로다: 한 PC에서 체크해도 다른 PC는 대기한다', async () => {
    const pcA = svc(project(false), fake, memLocal());
    const pcB = svc(project(false), fake, memLocal());
    pcA.dbSetAutoApprove(ID, { select: true, dml: true, ddl: true });
    expect((await pcA.dbExecute(ID, SQL.ddl)).status).toBe('done');
    expect((await pcB.dbExecute(ID, SQL.ddl)).status).toBe('pending');
    expect((await pcB.dbGet(ID)).autoApprove).toEqual({ select: false, dml: false, ddl: false });
  });

  it('대기 요청: 실행하면 수동 승인으로 기록, 거절하면 실행되지 않고, 두 번째 처리는 막힌다', async () => {
    calls.length = 0;
    const s = svc(project(false), fake, memLocal(), undefined, '홍길동');
    const a = await s.dbExecute(ID, SQL.dml);
    const b = await s.dbExecute(ID, SQL.ddl);
    if (a.status !== 'pending' || b.status !== 'pending') throw new Error('대기여야 함');
    expect(s.dbOutcome(ID, a.requestId)).toMatchObject({ status: 'pending', kind: 'dml' });
    await s.dbResolveRequest(ID, a.requestId, 'run');
    await s.dbResolveRequest(ID, b.requestId, 'reject');
    expect(calls.filter((c) => /UPDATE|ALTER/i.test(c))).toEqual(['UPDATE t SET a=1']); // 거절한 ALTER는 안 감
    expect((await s.dbGet(ID)).history[0]).toMatchObject({ approval: 'manual', approver: '홍길동', kind: 'dml' });
    expect(s.dbOutcome(ID, a.requestId).status).toBe('done');
    expect(s.dbOutcome(ID, b.requestId).status).toBe('rejected');
    await expect(s.dbResolveRequest(ID, a.requestId, 'run')).rejects.toThrow('이미 처리');
    expect(s.dbOutcome(ID, 'nope').status).toBe('expired');
  });

  it('운영DB가 없는 프로젝트: 개발DB로 실행되고, 반영안은 만들 수 있지만 실행은 막혀 대기 상태로 남는다', async () => {
    const p = { ...project(false), prodDb: { ...info(''), host: '' } };
    const s = svc(p, fake);
    s.dbSetAutoApprove(ID, boxes('dml'));
    expect((await s.dbExecute(ID, SQL.dml)).status).toBe('done');
    const st = await s.dbGet(ID);
    expect(st).toMatchObject({ target: 'dev', hasProd: false });
    const plan = await s.dbCreatePlan(ID, [st.history[0].id], '나중에');
    await expect(s.dbResolvePlan(ID, plan.id, 'run', true)).rejects.toThrow('운영DB 정보가 없어');
    expect((await s.dbGet(ID)).plans[0].status).toBe('pending');     // 실패로 바뀌지 않아, 운영DB를 입력한 뒤 실행할 수 있다
  });

  it('빈 SQL은 거부하고, "운영DB만 사용"이면 대상이 운영DB 하나다', async () => {
    const s = svc(project(true), fake);
    await expect(s.dbExecute(ID, ' ; ')).rejects.toThrow('비어 있습니다');
    expect(await s.dbGet(ID)).toMatchObject({ target: 'prod', targetName: 'pm_prod', prodOnly: true });
    expect(await svc(project(false), fake).dbGet(ID)).toMatchObject({ target: 'dev', targetName: 'pm_dev' });
  });
});

describe('실제 MariaDB (임시 인스턴스)', () => {
  let mdb: TestMariaDb | null = null;
  const live = (name: string, fn: () => Promise<void>) => it(name, async (ctx) => { if (!mdb) ctx.skip(); await fn(); });
  const q = async (db: string, sql: string) => {
    const c = await createConnection({ host: '127.0.0.1', port: mdb!.port, user: 'root', database: db, multipleStatements: true, dateStrings: true });
    try { return (await c.query(sql))[0] as Record<string, unknown>[]; } finally { await c.end(); }
  };

  beforeAll(async () => {
    mdb = await startMariaDb(tmp);
    if (!mdb) return;
    await mdb.sql('CREATE DATABASE pm_dev CHARACTER SET utf8mb4; CREATE DATABASE pm_prod CHARACTER SET utf8mb4;');
    // 운영에는 이미 데이터가 있다. 특수문자·NULL·줄바꿈·이진값으로 백업 복원도 확인한다
    await q('pm_prod', `CREATE TABLE member (id INT PRIMARY KEY, name VARCHAR(50), memo TEXT, grade CHAR(1), blob_v BLOB, joined DATETIME) CHARACTER SET utf8mb4;
      INSERT INTO member VALUES (1,'홍길동','it''s a "test"\\nline2','B',0x00FF10,'2023-01-02 03:04:05'),(2,'O\\'Brien',NULL,'C',NULL,NULL);
      CREATE TABLE board (id INT PRIMARY KEY, title VARCHAR(50)); INSERT INTO board VALUES (1,'a');`);
    await q('pm_dev', 'CREATE TABLE member (id INT PRIMARY KEY, name VARCHAR(50), grade CHAR(1)); CREATE TABLE board (id INT PRIMARY KEY, title VARCHAR(50)); INSERT INTO member VALUES (1,"a","B");');
  }, 120_000);
  afterAll(async () => { await mdb?.stop(); }, 60_000);

  const all = (): AutoApprove => ({ select: true, dml: true, ddl: true });
  const connect = () => connectDb;

  live('조회: 결과 행과 컬럼을 돌려주고 200행으로 자른다', async () => {
    await q('pm_dev', 'CREATE TABLE big (n INT); INSERT INTO big SELECT seq FROM seq_1_to_250;');
    const s = svc(project(false, mdb!.port), connect());
    s.dbSetAutoApprove(ID, all());
    const o = await s.dbExecute(ID, 'SELECT n FROM big ORDER BY n; SELECT id, name FROM member');
    if (o.status !== 'done') throw new Error('즉시 실행이어야 함');
    expect(o.result.results[0]).toMatchObject({ ok: true, truncated: true });
    expect(o.result.results[0].rows).toHaveLength(200);
    expect(o.result.results[1].rows).toEqual([{ id: 1, name: 'a' }]);
  });

  live('조회 세션은 읽기 전용: 함수 속 쓰기도 DB가 막는다', async () => {
    await q('pm_dev', 'CREATE FUNCTION sneaky() RETURNS INT MODIFIES SQL DATA BEGIN INSERT INTO board VALUES (99,"x"); RETURN 1; END');
    const s = svc(project(false, mdb!.port), connect());
    s.dbSetAutoApprove(ID, { select: true, dml: false, ddl: false });
    const o = await s.dbExecute(ID, 'SELECT sneaky()');
    if (o.status !== 'done') throw new Error('즉시 실행이어야 함');
    expect(o.result.ok).toBe(false);
    expect((await q('pm_dev', 'SELECT COUNT(*) n FROM board WHERE id=99'))[0].n).toBe(0);
  });

  live('데이터 변경은 하나의 트랜잭션: 중간에 실패하면 앞 문장도 롤백', async () => {
    const s = svc(project(false, mdb!.port), connect());
    s.dbSetAutoApprove(ID, all());
    const o = await s.dbExecute(ID, "INSERT INTO board VALUES (10,'ok'); INSERT INTO nope VALUES (1); INSERT INTO board VALUES (11,'later')");
    if (o.status !== 'done') throw new Error();
    expect(o.result.ok).toBe(false);
    expect(o.result.error).toContain('2번째 문장 실패');
    expect(o.result.error).toContain('롤백');
    expect(o.result.results).toHaveLength(2); // 실패한 뒤 문장은 실행하지 않는다
    expect(await q('pm_dev', 'SELECT id FROM board WHERE id IN (10,11)')).toEqual([]);
    expect((await s.dbGet(ID)).history[0]).toMatchObject({ ok: false, kind: 'dml' });
  });

  live('스키마 변경 중간 실패: 앞 문장은 남고 그 사실을 알려 준다', async () => {
    const s = svc(project(false, mdb!.port), connect());
    s.dbSetAutoApprove(ID, all());
    const o = await s.dbExecute(ID, 'ALTER TABLE board ADD COLUMN view_cnt INT NOT NULL DEFAULT 0; ALTER TABLE nope ADD c INT');
    if (o.status !== 'done') throw new Error();
    expect(o.result.ok).toBe(false);
    expect(o.result.error).toContain('앞의 1건은 이미 적용');
    expect(await q('pm_dev', 'SHOW COLUMNS FROM board LIKE "view_cnt"')).toHaveLength(1);
    await q('pm_dev', 'ALTER TABLE board DROP COLUMN view_cnt');
  });

  live('접속 오류는 안내 문구로 바뀌고 비밀번호가 들어가지 않는다', async () => {
    const p = { ...project(false, mdb!.port), devDb: { ...info('no_such_db', mdb!.port), password: 'SECRET-PW-123' } };
    const s = svc(p, connect());
    s.dbSetAutoApprove(ID, all());
    const err = await s.dbExecute(ID, 'SELECT 1').catch((e: Error) => e);
    expect((err as Error).message).toContain('DB 이름');
    expect((err as Error).message).not.toContain('SECRET-PW-123');
  });

  live('개발DB 변경 → 반영안 → 운영 실행: 백업·승인 확인·이력·반영됨 표시', async () => {
    const workDir = mkdtempSync(join(tmp, 'work-'));
    const s = svc(project(false, mdb!.port), connect(), memLocal(workDir), undefined, '김개발');
    s.dbSetAutoApprove(ID, all());
    await s.dbExecute(ID, 'ALTER TABLE board ADD COLUMN view_cnt INT NOT NULL DEFAULT 0');
    await s.dbExecute(ID, "UPDATE member SET grade='A'");
    await s.dbExecute(ID, 'DELETE FROM nope_table'); // 실패 → 반영 불가
    await s.dbExecute(ID, 'SELECT 1'); // 조회 → 반영 불가
    const st = await s.dbGet(ID);
    const ents = st.history.slice().reverse();
    expect(ents.map((h) => [h.kind, h.ok])).toEqual([['ddl', true], ['dml', true], ['dml', false], ['select', true]]);

    // 실패·조회·없는 항목은 담을 수 없다
    await expect(s.dbCreatePlan(ID, [ents[2].id], 'x')).rejects.toThrow('성공했고');
    await expect(s.dbCreatePlan(ID, [ents[3].id], 'x')).rejects.toThrow('성공했고');
    await expect(s.dbCreatePlan(ID, [], 'x')).rejects.toThrow('선택');
    await expect(s.dbCreatePlan(ID, ['nope'], 'x')).rejects.toThrow('선택');

    const plan = await s.dbCreatePlan(ID, [ents[1].id, ents[0].id], '게시판 조회수'); // 선택 순서와 무관하게 실행 순서
    expect(plan).toMatchObject({ no: 1, status: 'pending', title: '게시판 조회수' });
    expect(plan.sql.indexOf('ALTER')).toBeLessThan(plan.sql.indexOf('UPDATE'));
    expect(await q('pm_prod', 'SHOW COLUMNS FROM board LIKE "view_cnt"')).toHaveLength(0); // 아직 운영에 없다

    await expect(s.dbResolvePlan(ID, plan.id, 'run', false)).rejects.toThrow('확인');
    expect(await q('pm_prod', 'SHOW COLUMNS FROM board LIKE "view_cnt"')).toHaveLength(0);

    const res = await s.dbResolvePlan(ID, plan.id, 'run', true);
    expect(res!.ok).toBe(true);
    expect(await q('pm_prod', 'SHOW COLUMNS FROM board LIKE "view_cnt"')).toHaveLength(1);
    expect(await q('pm_prod', 'SELECT grade FROM member ORDER BY id')).toEqual([{ grade: 'A' }, { grade: 'A' }]);

    // 백업: 작업폴더의 .pm-backup 아래, 변경 전 내용
    expect(res!.backupDir).toContain('.pm-backup');
    expect(readdirSync(res!.backupDir!).sort()).toEqual(['board.sql', 'member.sql']);
    expect(readFileSync(join(res!.backupDir!, 'board.sql'), 'utf8')).not.toContain('view_cnt');

    const after = await s.dbGet(ID);
    expect(after.plans[0]).toMatchObject({ status: 'done', error: '' });
    expect(after.history[0]).toMatchObject({ target: 'prod', approval: 'manual', approver: '김개발', ok: true, title: '반영안 #1 · 게시판 조회수', planId: plan.id });
    const devNow = after.history.filter((h) => h.target === 'dev');
    expect(devNow.filter((h) => h.appliedAt).map((h) => h.kind).sort()).toEqual(['ddl', 'dml']);
    // 이미 반영한 항목으로는 다시 만들 수 없고, 같은 반영안은 다시 실행할 수 없다
    await expect(s.dbCreatePlan(ID, [ents[0].id], 'again')).rejects.toThrow('성공했고');
    await expect(s.dbResolvePlan(ID, plan.id, 'run', true)).rejects.toThrow('이미 처리');

    // 백업 파일로 복원하면 변경 전 운영 데이터와 똑같다 (특수문자·NULL·이진값·날짜 포함)
    await q('pm_prod', readFileSync(join(res!.backupDir!, 'member.sql'), 'utf8'));
    const restored = await q('pm_prod', 'SELECT id, name, memo, grade, HEX(blob_v) h, joined FROM member ORDER BY id');
    expect(restored).toEqual([
      { id: 1, name: '홍길동', memo: 'it\'s a "test"\nline2', grade: 'B', h: '00FF10', joined: '2023-01-02 03:04:05' },
      { id: 2, name: "O'Brien", memo: null, grade: 'C', h: null, joined: null },
    ]);
    await q('pm_dev', 'ALTER TABLE board DROP COLUMN view_cnt'); // 다음 테스트를 위해 개발DB 원상복구 (운영DB에는 컬럼이 남는다)
  });

  live('반영안 실패(운영에 이미 컬럼이 있음): 실패로 기록되고 반영됨 표시는 붙지 않으며 백업은 남는다', async () => {
    const workDir = mkdtempSync(join(tmp, 'work-'));
    const s = svc(project(false, mdb!.port), connect(), memLocal(workDir));
    s.dbSetAutoApprove(ID, all());
    await s.dbExecute(ID, 'ALTER TABLE board ADD COLUMN view_cnt INT'); // 개발DB엔 없으니 성공, 운영엔 이미 있다
    const [e] = (await s.dbGet(ID)).history;
    const plan = await s.dbCreatePlan(ID, [e.id], '중복');
    const res = await s.dbResolvePlan(ID, plan.id, 'run', true);
    expect(res!.ok).toBe(false);
    expect(res!.backupDir && existsSync(join(res!.backupDir, 'board.sql'))).toBe(true);
    const st = await s.dbGet(ID);
    expect(st.plans[0]).toMatchObject({ status: 'failed' });
    expect(st.plans[0].error).toContain('1번째 문장 실패');
    expect(st.history.find((h) => h.id === e.id)!.appliedAt).toBeNull();
    await q('pm_dev', 'ALTER TABLE board DROP COLUMN view_cnt');
  });

  live('반영안 거절: 운영에 아무것도 실행하지 않는다', async () => {
    const s = svc(project(false, mdb!.port), connect());
    s.dbSetAutoApprove(ID, all());
    await s.dbExecute(ID, "INSERT INTO board VALUES (50,'dev-only')");
    const [e] = (await s.dbGet(ID)).history;
    const plan = await s.dbCreatePlan(ID, [e.id], '거절용');
    expect(await s.dbResolvePlan(ID, plan.id, 'reject')).toBeNull();
    expect((await s.dbGet(ID)).plans[0].status).toBe('rejected');
    expect(await q('pm_prod', 'SELECT id FROM board WHERE id=50')).toEqual([]);
  });

  live('"운영DB만 사용": 변경 요청은 승인(실행 버튼) 전에는 운영DB에 닿지 않고, 실행하면 백업 후 반영', async () => {
    const workDir = mkdtempSync(join(tmp, 'work-'));
    const s = svc(project(true, mdb!.port), connect(), memLocal(workDir), undefined, '홍길동');
    const o = await s.dbExecute(ID, "UPDATE board SET title='changed' WHERE id=1");
    if (o.status !== 'pending') throw new Error('대기여야 함');
    expect(o.kind).toBe('dml');
    expect((await s.dbGet(ID)).pending[0].tables).toEqual(['board']);
    expect(await q('pm_prod', 'SELECT title FROM board WHERE id=1')).toEqual([{ title: 'a' }]);

    const res = await s.dbResolveRequest(ID, o.requestId, 'run');
    expect(await q('pm_prod', 'SELECT title FROM board WHERE id=1')).toEqual([{ title: 'changed' }]);
    expect(readFileSync(join(res!.backupDir!, 'board.sql'), 'utf8')).toContain("'a'"); // 변경 전 값이 백업에 있다
    expect((await s.dbGet(ID)).history[0]).toMatchObject({ target: 'prod', approval: 'manual', approver: '홍길동' });
  });

  live('운영DB 자동승인(dml)이면 백업 후 바로 반영되고 "자동승인"으로 남는다', async () => {
    const workDir = mkdtempSync(join(tmp, 'work-'));
    const s = svc(project(true, mdb!.port), connect(), memLocal(workDir));
    s.dbSetAutoApprove(ID, { select: false, dml: true, ddl: false });
    const o = await s.dbExecute(ID, "UPDATE board SET title='auto' WHERE id=1");
    if (o.status !== 'done') throw new Error();
    expect(o.result.backupDir).toBeTruthy();
    expect((await s.dbGet(ID)).history[0]).toMatchObject({ target: 'prod', approval: 'auto', approver: '' });
    expect((await s.dbExecute(ID, 'ALTER TABLE board ADD x INT')).status).toBe('pending'); // ddl은 체크 안 했으니 대기
  });

  live('백업이 실패하면 변경을 실행하지 않는다 (행이 너무 많은 테이블)', async () => {
    await q('pm_prod', 'CREATE TABLE huge (n INT)');
    const s = svc(project(true, mdb!.port), connect(), memLocal(mkdtempSync(join(tmp, 'work-'))));
    s.dbSetAutoApprove(ID, all());
    const mod = await import('../core/db');
    // 상한을 넘기는 대신 가짜 연결로 COUNT를 크게 돌려주어 확인한다
    const real = await connectDb(info('pm_prod', mdb!.port));
    const lying: ConnectDb = async () => ({ ...real, run: async (sql) => (/COUNT\(\*\)/.test(sql) ? { rows: [{ n: mod.BACKUP_ROW_LIMIT + 1 }], affected: 0 } : real.run(sql)) });
    const s2 = svc(project(true, mdb!.port), lying, memLocal(mkdtempSync(join(tmp, 'work-'))));
    s2.dbSetAutoApprove(ID, all());
    await expect(s2.dbExecute(ID, 'DROP TABLE huge')).rejects.toThrow('자동 백업할 수 없습니다');
    expect(await q('pm_prod', 'SHOW TABLES LIKE "huge"')).toHaveLength(1); // 테이블이 지워지지 않았다
    await real.close();
  });
});
