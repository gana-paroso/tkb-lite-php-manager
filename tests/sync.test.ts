/**
 * M3 테스트: 경로 안전, 제외 패턴, SFTP 동작, 3자 비교 판정표, 초기 동기화 A/B/C, 이어받기, 서비스 연결.
 * 테스트용 SFTP 서버(ssh2)를 띄워 실제 SFTP 프로토콜로 검증한다.
 * 작성일: 2026-12-15
 * 작성자: Claude
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createServices } from '../core/services';
import { connectSftp, localAbs, safeRel, type Remote } from '../core/sftp';
import { applySelected, changesOf, compileExcludes, createBaselineStore, initialInfo, initialRun, takeSnapshot, type Baseline, type Ctx } from '../core/sync';
import { putServerFile, startSftp, type TestServer } from './sftp-server';

const USER = 'u';
const PASS = 'p';
let tmp: string;
let srvRoot: string; // 서버의 "/" (실제 폴더)
let www: string; // 서버의 /www
let work: string; // 내 PC 작업폴더
let server: TestServer;
let strictServer: TestServer;
let remotes: Remote[] = [];

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'pm-sync-'));
  srvRoot = join(tmp, 'srv');
  mkdirSync(srvRoot);
  server = await startSftp(srvRoot, { user: USER, password: PASS });
  strictServer = await startSftp(srvRoot, { user: USER, password: PASS, strictRename: true });
});
afterAll(async () => {
  await server.close();
  await strictServer.close();
  rmSync(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  rmSync(srvRoot, { recursive: true, force: true });
  www = join(srvRoot, 'www');
  mkdirSync(www, { recursive: true });
  work = join(tmp, 'work');
  rmSync(work, { recursive: true, force: true });
  rmSync(`${work}_backup_x`, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
});
afterEach(() => { remotes.forEach((r) => r.close()); remotes = []; });

const ep = (s: TestServer, password = PASS) => ({ host: '127.0.0.1', port: s.port, user: USER, password });
const open = async (s = server) => { const r = await connectSftp(ep(s), '/www'); remotes.push(r); return r; };
const putLocal = (rel: string, content: string, mtimeSec?: number) => {
  const p = join(work, ...rel.split('/'));
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, content);
  if (mtimeSec) utimesSync(p, mtimeSec, mtimeSec);
};
const readLocal = (rel: string) => readFileSync(join(work, ...rel.split('/')), 'utf8');
const readServer = (rel: string) => readFileSync(join(www, ...rel.split('/')), 'utf8');
const NOW = Math.floor(Date.now() / 1000);

/** 테스트용 동기화 컨텍스트 */
async function ctxOf(opts: { base?: Baseline; excludes?: string[]; cancelAfter?: number; srv?: TestServer } = {}): Promise<{ ctx: Ctx; saves: number[] }> {
  const remote = await open(opts.srv);
  const base: Baseline = opts.base ?? { initialized: false, inProgress: null, backup: null, lastSync: null, files: {} };
  const saves: number[] = [];
  let progressed = 0;
  return {
    saves,
    ctx: {
      root: work, remote, base, skip: compileExcludes(opts.excludes ?? ['.git/**']),
      save: () => saves.push(Object.keys(base.files).length),
      progress: () => { progressed++; },
      cancelled: () => opts.cancelAfter !== undefined && progressed > opts.cancelAfter,
    },
  };
}
const kinds = async (ctx: Ctx) => Object.fromEntries((await changesOf(ctx, await takeSnapshot(ctx))).map((c) => [c.path, c.kind]));

describe('경로 안전·제외 패턴', () => {
  it('경로 탈출을 막는다', () => {
    expect(safeRel('a/b.php')).toBe('a/b.php');
    for (const bad of ['../x', 'a/../../x', '/etc/passwd', 'a\\b', 'C:/x', '', 'a//b', './a']) expect(() => safeRel(bad)).toThrow();
    expect(localAbs(work, 'a/b.php')).toBe(join(work, 'a', 'b.php'));
    expect(() => localAbs(work, '../evil')).toThrow();
  });

  it('제외 패턴: 폴더 전체, 이름 패턴, 루트 표기', () => {
    const ex = compileExcludes(['.git/**', '/upload/**', '*.log', 'data/cache/**']);
    expect(ex('.git')).toBe(true);
    expect(ex('.git/config')).toBe(true);
    expect(ex('upload/a/b.jpg')).toBe(true);
    expect(ex('error.log')).toBe(true);
    expect(ex('logs/app.log')).toBe(true);
    expect(ex('data/cache/x')).toBe(true);
    expect(ex('src/upload/a.php')).toBe(false); // /upload/** 는 루트의 upload만
    expect(ex('data/other.php')).toBe(false);
    expect(ex('index.php')).toBe(false);
    expect(ex('.gitignore')).toBe(false);
  });
});

describe('SFTP', () => {
  it('틀린 비밀번호·없는 포트는 안내 문구로 실패', async () => {
    await expect(connectSftp(ep(server, 'bad'), '/www')).rejects.toThrow('아이디 또는 비밀번호');
    await expect(connectSftp({ host: '127.0.0.1', port: 1, user: 'u', password: 'p' }, '/www')).rejects.toThrow('거부');
  });

  it('목록은 제외·임시 파일을 빼고, 없는 루트는 안내한다', async () => {
    putServerFile(srvRoot, 'www/index.php', 'a');
    putServerFile(srvRoot, 'www/inc/db.php', 'bb');
    putServerFile(srvRoot, 'www/.git/config', 'x');
    putServerFile(srvRoot, 'www/.pm-tmp-abc', 'tmp');
    const r = await open();
    const list = await r.list(compileExcludes(['.git/**']));
    expect([...list.keys()].sort()).toEqual(['inc/db.php', 'index.php']);
    expect(list.get('inc/db.php')?.size).toBe(2);
    const bad = await connectSftp(ep(server), '/nope');
    remotes.push(bad);
    await expect(bad.list(() => false)).rejects.toThrow('원격 루트 경로');
  });

  it.each([['일반 서버', false], ['덮어쓰기 rename이 안 되는 서버', true]])('업로드(폴더 생성·덮어쓰기)와 다운로드: %s', async (_n, strict) => {
    const r = await open(strict ? strictServer : server);
    putLocal('a/b/c.php', 'v1');
    const s1 = await r.upload(join(work, 'a', 'b', 'c.php'), 'a/b/c.php');
    expect(readServer('a/b/c.php')).toBe('v1');
    expect(s1.size).toBe(2);
    putLocal('a/b/c.php', 'version-2');
    await r.upload(join(work, 'a', 'b', 'c.php'), 'a/b/c.php');
    expect(readServer('a/b/c.php')).toBe('version-2');
    expect(readdirSync(join(www, 'a', 'b'))).toEqual(['c.php']); // 임시 파일이 남지 않는다
    await r.download('a/b/c.php', join(work, 'copy', 'c.php'));
    expect(readLocal('copy/c.php')).toBe('version-2');
    expect(await r.stat('nope.php')).toBeNull();
  });
});

describe('초기 동기화', () => {
  it('A: 서버가 비어 있으면 전체 업로드, 직후에는 변경 없음("서버에서 수정"으로 잘못 나오지 않음)', async () => {
    putLocal('index.php', 'i'); putLocal('inc/a.php', 'aa'); putLocal('.git/HEAD', 'x'); putLocal('img/p.png', 'png');
    const { ctx, saves } = await ctxOf();
    const info = initialInfo(await takeSnapshot(ctx), ctx.base);
    expect(info).toMatchObject({ kind: 'A', local: { count: 3 }, remote: { count: 0 } }); // .git은 제외
    const res = await initialRun(ctx, 'A', await takeSnapshot(ctx));
    expect(res).toMatchObject({ done: 3, cancelled: false, failed: [] });
    expect(readServer('inc/a.php')).toBe('aa');
    expect(existsSync(join(www, '.git'))).toBe(false);
    expect(ctx.base).toMatchObject({ initialized: true, inProgress: null });
    expect(saves.length).toBeGreaterThan(0);
    expect(await kinds(ctx)).toEqual({});
  });

  it('B: 로컬이 비어 있으면 전체 다운로드, 직후에는 변경 없음', async () => {
    putServerFile(srvRoot, 'www/index.php', 'i', NOW - 100);
    putServerFile(srvRoot, 'www/css/s.css', 'ss', NOW - 100);
    const { ctx } = await ctxOf();
    expect(initialInfo(await takeSnapshot(ctx), ctx.base)).toMatchObject({ kind: 'B', local: { count: 0 }, remote: { count: 2 } });
    const res = await initialRun(ctx, 'B', await takeSnapshot(ctx));
    expect(res.done).toBe(2);
    expect(readLocal('css/s.css')).toBe('ss');
    expect(await kinds(ctx)).toEqual({});
  });

  it('C 내용 비교: 같은 내용은 변경 없음, 다른 내용·다른 크기는 충돌, 한쪽만 있는 파일은 새 파일', async () => {
    putServerFile(srvRoot, 'www/same.php', 'same', NOW - 100); putLocal('same.php', 'same');
    putServerFile(srvRoot, 'www/diff.php', 'aaaa', NOW - 100); putLocal('diff.php', 'bbbb'); // 크기 같고 내용 다름
    putServerFile(srvRoot, 'www/size.php', 'short', NOW - 100); putLocal('size.php', 'much longer'); // 크기 다름
    putLocal('mine-only.php', 'm'); putServerFile(srvRoot, 'www/theirs-only.php', 't', NOW - 100);
    const { ctx } = await ctxOf();
    const info = initialInfo(await takeSnapshot(ctx), ctx.base);
    expect(info).toMatchObject({ kind: 'C', same: 3, localOnly: 1, remoteOnly: 1 });
    const res = await initialRun(ctx, 'C-compare', await takeSnapshot(ctx));
    expect(res).toMatchObject({ done: 2, failed: [] }); // 크기가 같은 2개만 내려받아 비교
    expect(ctx.base.initialized).toBe(true);
    expect(Object.keys(ctx.base.files)).toEqual(['same.php']);
    expect(await kinds(ctx)).toEqual({ 'diff.php': 'conflict', 'size.php': 'conflict', 'mine-only.php': 'new-local', 'theirs-only.php': 'new-remote' });
    expect(readLocal('diff.php')).toBe('bbbb'); // 내 파일은 건드리지 않는다
  });

  it('C 서버 기준: 내 폴더를 백업한 뒤 서버 파일로 덮어쓰고, 내 PC에만 있는 파일은 남긴다', async () => {
    putServerFile(srvRoot, 'www/a.php', 'server-a', NOW - 100); putLocal('a.php', 'local-a');
    putServerFile(srvRoot, 'www/b.php', 'server-b', NOW - 100);
    putLocal('mine.php', 'm');
    const { ctx } = await ctxOf();
    const res = await initialRun(ctx, 'C-server', await takeSnapshot(ctx));
    expect(res).toMatchObject({ done: 2, failed: [] });
    expect(readLocal('a.php')).toBe('server-a');
    expect(readLocal('b.php')).toBe('server-b');
    expect(readLocal('mine.php')).toBe('m');
    const backup = ctx.base.backup!;
    expect(backup).toContain('_backup_');
    expect(readFileSync(join(backup, 'a.php'), 'utf8')).toBe('local-a'); // 덮어쓰기 전 내용
    expect(await kinds(ctx)).toEqual({ 'mine.php': 'new-local' });
    rmSync(backup, { recursive: true, force: true });
  });

  it('중단 후 이어받기: 취소하면 inProgress가 남고, 다시 실행하면 끝난 파일은 건너뛰고 마무리', async () => {
    for (let i = 0; i < 12; i++) putLocal(`f/${i}.php`, `content-${i}`);
    const base: Baseline = { initialized: false, inProgress: null, backup: null, lastSync: null, files: {} };
    const first = await ctxOf({ base, cancelAfter: 3 });
    const r1 = await initialRun(first.ctx, 'A', await takeSnapshot(first.ctx));
    expect(r1.cancelled).toBe(true);
    expect(base).toMatchObject({ initialized: false, inProgress: 'A' });
    const done1 = Object.keys(base.files).length;
    expect(done1).toBeGreaterThan(0);
    expect(done1).toBeLessThan(12);

    // "저장 전에 끊긴" 파일 흉내: 서버에는 올라갔지만 기준에는 없는 파일
    const lost = Object.keys(base.files)[0];
    delete base.files[lost];

    const second = await ctxOf({ base });
    const info = initialInfo(await takeSnapshot(second.ctx), base);
    expect(info.resume).toBe('A');
    const r2 = await initialRun(second.ctx, 'A', await takeSnapshot(second.ctx));
    expect(r2).toMatchObject({ cancelled: false, failed: [] });
    expect(r2.done).toBe(12 - done1 + 1); // 남은 파일 + 기준에서 빠진 1개를 같은 방향으로 다시 처리
    expect(base).toMatchObject({ initialized: true, inProgress: null });
    for (let i = 0; i < 12; i++) expect(readServer(`f/${i}.php`)).toBe(`content-${i}`);
    expect(await kinds(second.ctx)).toEqual({});
  });
});

describe('3자 비교 판정표', () => {
  /** 초기 동기화가 끝난 상태에서 시작: 파일 3개 */
  async function synced() {
    putLocal('a.php', 'aaaa'); putLocal('b.php', 'bbbb'); putLocal('c.php', 'cccc');
    const c = await ctxOf();
    await initialRun(c.ctx, 'A', await takeSnapshot(c.ctx));
    return c.ctx;
  }

  it('변경이 없으면 아무것도 나오지 않는다 (시각만 바뀐 경우 포함)', async () => {
    const ctx = await synced();
    putLocal('a.php', 'aaaa', NOW + 500); // 내용 같고 시각만 바뀜 → 해시가 같아 변경 아님
    expect(await kinds(ctx)).toEqual({});
  });

  it('내가 수정 / 서버에서 수정 / 충돌 / 양쪽 새 파일 / 각각의 새 파일', async () => {
    const ctx = await synced();
    putLocal('a.php', 'aaaa-edited'); // 나만 수정 (크기 변경)
    putLocal('b.php', 'BBBB', NOW + 600); // 나만 수정 (같은 크기, 내용 다름)
    putServerFile(srvRoot, 'www/c.php', 'server-c', NOW + 700); // 서버만 수정
    putLocal('d.php', 'dd'); putServerFile(srvRoot, 'www/d.php', 'other', NOW + 700); // 양쪽 새 파일
    putLocal('e.php', 'e'); // 내 PC 새 파일
    putServerFile(srvRoot, 'www/f.php', 'f', NOW + 700); // 서버 새 파일
    expect(await kinds(ctx)).toEqual({ 'a.php': 'mine', 'b.php': 'mine', 'c.php': 'theirs', 'd.php': 'conflict', 'e.php': 'new-local', 'f.php': 'new-remote' });
    putLocal('c.php', 'my-c'); // 이제 c는 양쪽 수정
    expect((await kinds(ctx))['c.php']).toBe('conflict');
  });

  it('삭제는 표시하지 않는다 (1차 범위 제외)', async () => {
    const ctx = await synced();
    rmSync(join(work, 'a.php'));
    rmSync(join(www, 'b.php'));
    expect(await kinds(ctx)).toEqual({});
  });

  it('선택 업로드/다운로드: 허용 방향만 처리하고 기준이 갱신되어 다시 비교하면 깨끗하다', async () => {
    const ctx = await synced();
    putLocal('a.php', 'aaaa-edited'); putLocal('new/n.php', 'nn');
    putServerFile(srvRoot, 'www/c.php', 'server-c', NOW + 700); putServerFile(srvRoot, 'www/img/x.png', 'png', NOW + 700);
    const res = await applySelected(ctx, await takeSnapshot(ctx), { upload: ['a.php', 'new/n.php'], download: ['c.php', 'img/x.png'] });
    expect(res).toMatchObject({ done: 4, failed: [] });
    expect(readServer('new/n.php')).toBe('nn');
    expect(readLocal('c.php')).toBe('server-c');
    expect(await kinds(ctx)).toEqual({});
  });

  it('서버에서 수정된 파일 업로드·내가 수정한 파일 다운로드·충돌은 막힌다 (force일 때만 충돌 덮어쓰기)', async () => {
    const ctx = await synced();
    putServerFile(srvRoot, 'www/c.php', 'server-c', NOW + 700); // theirs
    putLocal('a.php', 'aaaa-edited'); // mine
    putLocal('b.php', 'local-b'); putServerFile(srvRoot, 'www/b.php', 'server-b', NOW + 700); // conflict
    const res = await applySelected(ctx, await takeSnapshot(ctx), { upload: ['c.php', 'b.php'], download: ['a.php', 'b.php'] });
    expect(res.done).toBe(0);
    expect(res.failed.map((f) => f.path).sort()).toEqual(['a.php', 'b.php', 'b.php', 'c.php']);
    expect(readServer('c.php')).toBe('server-c');
    expect(readServer('b.php')).toBe('server-b');
    expect(readLocal('a.php')).toBe('aaaa-edited');
    const forced = await applySelected(ctx, await takeSnapshot(ctx), { upload: ['b.php'], download: [], force: true });
    expect(forced.done).toBe(1);
    expect(readServer('b.php')).toBe('local-b');
  });

  it('비교한 뒤 업로드 직전에 서버 파일이 바뀌면 덮어쓰지 않는다', async () => {
    const ctx = await synced();
    putLocal('a.php', 'aaaa-edited');
    const snap = await takeSnapshot(ctx);
    putServerFile(srvRoot, 'www/a.php', 'designer-edit', NOW + 900); // 비교 후 디자이너가 수정
    const res = await applySelected(ctx, snap, { upload: ['a.php'], download: [] });
    expect(res.done).toBe(0);
    expect(res.failed[0].error).toContain('서버에서 파일이 바뀌었습니다');
    expect(readServer('a.php')).toBe('designer-edit');
  });

  it('제외 패턴에 걸린 파일은 비교에서 빠진다', async () => {
    const ctx = await synced();
    ctx.skip = compileExcludes(['.git/**', '*.log']);
    putLocal('debug.log', 'x'); putServerFile(srvRoot, 'www/srv.log', 'y', NOW + 700);
    expect(await kinds(ctx)).toEqual({});
  });
});

describe('기준 저장소', () => {
  it('저장·읽기·삭제와 잘못된 ID 거부', () => {
    const store = createBaselineStore(tmp);
    const id = '3f9c1a2b-0000-4000-8000-000000000001';
    expect(store.load(id).initialized).toBe(false);
    store.save(id, { initialized: true, inProgress: null, backup: null, lastSync: 'x', files: { 'a.php': { size: 1, lMtime: 2, lHash: 'h', rSize: 1, rMtime: 3 } } });
    expect(store.load(id).files['a.php'].lHash).toBe('h');
    expect(existsSync(join(tmp, 'sync', `${id}.json.tmp`))).toBe(false);
    store.remove(id);
    expect(store.load(id).initialized).toBe(false);
    expect(() => store.load('../x')).toThrow();
  });
});

describe('services 연결', () => {
  const vault = { enc: (s: string) => 'ENC:' + s, dec: (s: string) => s.slice(4) };
  const nas = { server: '', user: '', password: '' };

  async function setup() {
    const svc = createServices(join(tmp, `pc-${Math.random().toString(36).slice(2)}`), vault);
    await svc.createStore({ storePath: join(tmp, `share-${Math.random().toString(36).slice(2)}`), nas, masterPassword: 'm' });
    const p = svc.newProject();
    const saved = await svc.saveProject({
      ...p, name: 'T', phpVersion: '8.3',
      sftp: { host: '127.0.0.1', port: server.port, user: USER, password: PASS },
      prodDb: { host: 'h', port: 3306, user: 'u', password: '', name: 'd' }, prodOnly: true,
    });
    await svc.setLocalPath(saved.id, work);
    return { svc, id: saved.id };
  }

  it('상태 → 초기 업로드(확인 필요) → 변경 비교 → 선택 업로드 흐름과 가드', async () => {
    putLocal('index.php', 'v1'); putLocal('inc/a.php', 'aa');
    const { svc, id } = await setup();
    let st = await svc.syncStatus(id);
    expect(st).toMatchObject({ initialized: false, initial: { kind: 'A', local: { count: 2 } } });
    expect(st.excludes).toEqual(['.git/**', '.vscode/**', '.pm-backup/**']);

    await expect(svc.syncInitial(id, 'A', false)).rejects.toThrow('확인');
    await expect(svc.syncInitial(id, 'B', true)).rejects.toThrow('작업폴더에 파일이 있어');
    await expect(svc.syncInitial(id, 'C-compare', true)).rejects.toThrow('한쪽이 비어');
    expect(readdirSync(www)).toEqual([]); // 가드에서 막혔으므로 아무것도 올라가지 않았다

    expect((await svc.syncInitial(id, 'A', true)).done).toBe(2);
    await expect(svc.syncInitial(id, 'A', true)).rejects.toThrow('이미 초기 동기화');
    st = await svc.syncStatus(id);
    expect(st).toMatchObject({ initialized: true, changes: [] });
    expect(st.lastSync).toBeTruthy();

    putLocal('index.php', 'v2-edited');
    putServerFile(srvRoot, 'www/inc/a.php', 'designer', NOW + 800);
    st = await svc.syncStatus(id);
    expect(st.changes.map((c) => [c.path, c.kind])).toEqual([['inc/a.php', 'theirs'], ['index.php', 'mine']]);
    const res = await svc.syncApply(id, { upload: ['index.php', 'inc/a.php'], download: [] });
    expect(res.done).toBe(1);
    expect(res.failed[0].path).toBe('inc/a.php');
    expect(readServer('index.php')).toBe('v2-edited');
    expect((await svc.syncProgress(id)).running).toBe(false);
  });

  it('로컬 이력 동기화: 내 PC에서 지운 파일을 이력에서 정리하고, 서버 파일은 지우지 않으며, 수정한 파일은 그대로 남긴다', async () => {
    putLocal('index.php', 'v1'); putLocal('inc/a.php', 'aa'); putLocal('inc/b.php', 'bb');
    const { svc, id } = await setup();
    const r0 = await svc.syncInitial(id, 'A', true);
    expect(r0).toMatchObject({ done: 3, failed: [] });
    // 폴더에서 직접: a.php 삭제, b.php 수정, c.php 추가
    rmSync(join(work, 'inc', 'a.php'));
    putLocal('inc/b.php', 'bb-edited'); putLocal('inc/c.php', 'cc');
    // 지운 파일은 이력 때문에 변경으로 보이지 않는다(기존 동작)
    expect((await svc.syncStatus(id)).changes.map((c) => c.path)).toEqual(['inc/b.php', 'inc/c.php']);
    const gone = await svc.syncRefreshHistory(id);
    expect(gone).toEqual(['inc/a.php']);
    expect(readServer('inc/a.php')).toBe('aa'); // 서버 파일은 그대로
    const st = await svc.syncStatus(id);
    expect(st.changes.map((c) => [c.path, c.kind])).toEqual([['inc/a.php', 'new-remote'], ['inc/b.php', 'mine'], ['inc/c.php', 'new-local']]); // 수정·추가는 이력에 반영하지 않아 그대로
    expect((await svc.syncRefreshHistory(id))).toEqual([]); // 다시 눌러도 변경 없음
    const res = await svc.syncApply(id, { upload: [], download: ['inc/a.php'] });
    expect(res.done).toBe(1);
    expect(readFileSync(join(work, 'inc', 'a.php'), 'utf8')).toBe('aa'); // 되살아남
    await expect(setup().then((x) => x.svc.syncRefreshHistory(x.id))).rejects.toThrow('초기 동기화');
  });

  it('제외 패턴 저장은 이후 비교에 반영된다', async () => {
    putLocal('index.php', 'v1'); putLocal('debug.log', 'x');
    const { svc, id } = await setup();
    await svc.syncSetExcludes(id, ['.git/**', '*.log']);
    expect((await svc.syncStatus(id)).initial?.local.count).toBe(1);
    await expect(svc.syncSetExcludes(id, ['../x'])).rejects.toThrow('올바르지');
  });

  it('제외 목록은 프로젝트에 저장되어 같은 저장소를 쓰는 다른 PC에도 적용된다', async () => {
    putLocal('index.php', 'v1'); putLocal('debug.log', 'x');
    const { svc, id } = await setup();
    await svc.syncSetExcludes(id, ['.git/**', '*.log']);
    expect((await svc.getProject(id))?.excludes).toEqual(['.git/**', '*.log']);
    // 다른 담당자의 PC: 같은 공유 저장소, 별도의 내 PC 데이터
    const other = createServices(join(tmp, `pc-${Math.random().toString(36).slice(2)}`), vault);
    await other.connectStore({ storePath: (await svc.getSettings()).storePath, nas, masterPassword: 'm' });
    await other.setLocalPath(id, work);
    const st = await other.syncStatus(id);
    expect(st.excludes).toEqual(['.git/**', '*.log']);
    expect(st.initial?.local.count).toBe(1); // debug.log는 그 PC에서도 제외된다
  });

  it('작업폴더가 없으면 안내하고, 같은 프로젝트의 동시 작업은 막는다', async () => {
    const { svc, id } = await setup();
    rmSync(work, { recursive: true });
    await expect(svc.syncStatus(id)).rejects.toThrow('작업폴더');
    mkdirSync(work, { recursive: true });
    for (let i = 0; i < 30; i++) putLocal(`f/${i}.php`, `c${i}`);
    const [a, b] = await Promise.allSettled([svc.syncStatus(id), svc.syncStatus(id)]);
    expect([a.status, b.status].sort()).toEqual(['fulfilled', 'rejected']);
  });
});
