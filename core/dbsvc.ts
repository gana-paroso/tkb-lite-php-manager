/**
 * DB 서비스: 자동승인 정책 판정, Claude 요청 대기, 이력, 운영 반영안, 운영DB 실행(백업 포함).
 * 모든 데이터는 작업자 PC 전용이다 (db/<ID>.json). 대기 중인 Claude 요청은 메모리에만 있다.
 * 작성일: 2026-12-15
 * 작성자: Claude
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { backupTables, execute, type ConnectDb } from './db';
import { ID_RE } from './local-state';
import { log } from './log';
import { parseSql, tablesOf } from './sql';
import { hasProdDb } from './types';
import type { AutoApprove, DbInfo, DbOutcome, DbRequest, DbState, DbTarget, ExecResult, HistoryEntry, LocalState, Plan, Project } from './types';

/** 디스크에 저장하는 형태 */
interface Saved {
  history: HistoryEntry[];
  plans: Plan[];
}

/** 이력 보관 상한 (오래된 것부터 버린다) */
const HISTORY_MAX = 500;

export interface DbDeps {
  dataDir: string;
  /** 공유 저장소에서 프로젝트를 읽는다 (없으면 null) */
  getProject: (id: string) => Promise<Project | null>;
  local: { get(id: string): LocalState; save(id: string, patch: Partial<LocalState>): LocalState };
  /** 승인자·요청자 표시 이름 */
  userName: () => string;
  connect: ConnectDb;
}

const stamp = () => new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14).replace(/^(\d{8})/, '$1_');

/**
 * DB 서비스 묶음을 만든다.
 * @param d 의존 객체 (테스트에서는 가짜 연결을 넣는다)
 */
export function createDbService(d: DbDeps) {
  const fileOf = (id: string) => {
    if (!ID_RE.test(id)) throw new Error('잘못된 프로젝트 ID입니다.');
    return join(d.dataDir, 'db', `${id}.json`);
  };
  const load = (id: string): Saved => {
    const f = fileOf(id);
    return existsSync(f) ? { history: [], plans: [], ...JSON.parse(readFileSync(f, 'utf8')) } : { history: [], plans: [] };
  };
  const save = (id: string, s: Saved) => {
    const f = fileOf(id);
    mkdirSync(join(d.dataDir, 'db'), { recursive: true });
    s.history = s.history.slice(-HISTORY_MAX);
    writeFileSync(`${f}.tmp`, JSON.stringify(s, null, 2));
    renameSync(`${f}.tmp`, f);
  };

  /** 담당자의 실행 버튼을 기다리는 Claude 요청 (프로젝트 ID → 요청들) */
  const pending = new Map<string, DbRequest[]>();
  /** Claude가 나중에 결과를 물어볼 수 있게 보관하는 처리 결과 (요청 ID → 결과) */
  const outcomes = new Map<string, DbOutcome>();

  const project = async (id: string): Promise<Project> => {
    const p = await d.getProject(id);
    if (!p) throw new Error('공유 저장소에서 프로젝트를 찾을 수 없습니다.');
    return p;
  };
  /** Claude가 직접 다루는 DB: 개발DB가 있으면 개발DB, "운영DB와 같음"이면 운영DB */
  const targetOf = (p: Project): { target: DbTarget; info: DbInfo } =>
    p.prodOnly || !p.devDb ? { target: 'prod', info: p.prodDb } : { target: 'dev', info: p.devDb };

  /** 운영DB 변경 시 백업을 둘 폴더. 작업폴더가 있으면 .pm-backup(동기화 제외 대상), 없으면 앱 데이터 폴더 */
  const backupDirOf = (id: string): string => {
    const lp = d.local.get(id).localPath;
    return join(lp || join(d.dataDir, 'backup', id), lp ? '.pm-backup' : '', stamp());
  };

  /**
   * 실제 실행: 연결 → (운영DB 변경이면 백업) → 실행 → 이력 기록.
   * 백업이 실패하면 변경을 실행하지 않는다.
   */
  async function run(id: string, p: Project, sql: string, o: { approval: 'auto' | 'manual'; title: string; planId?: string; target?: DbTarget }): Promise<ExecResult> {
    const { stmts, kind } = parseSql(sql);
    const t = o.target ?? targetOf(p).target;
    if (t === 'prod' && !hasProdDb(p)) throw new Error('운영DB 정보가 없어 운영DB에 실행할 수 없습니다. 수정 화면에서 운영DB를 입력하세요.');
    const info = t === 'prod' ? p.prodDb : p.devDb!;
    const conn = await d.connect(info);
    let result: ExecResult;
    try {
      let backupDir: string | null = null;
      if (t === 'prod' && kind !== 'select') {
        const tables = tablesOf(stmts);
        if (tables.length) {
          const dir = backupDirOf(id);
          if ((await backupTables(conn, tables, dir)).length) backupDir = dir;
        }
      }
      result = { ...(await execute(conn, stmts, kind)), backupDir };
    } finally {
      await conn.close();
    }
    const s = load(id);
    s.history.push({
      id: randomUUID(), at: new Date().toISOString(), target: t, kind, sql, ok: result.ok, error: result.error,
      affected: result.results.reduce((n, r) => n + (r.affected ?? 0), 0),
      approval: o.approval, approver: o.approval === 'manual' ? d.userName() : '', title: o.title,
      planId: o.planId ?? null, backupDir: result.backupDir, appliedAt: null,
    });
    save(id, s);
    log.info('DB 실행', { id, target: t, kind, ok: result.ok, approval: o.approval, statements: stmts.length });
    return result;
  }

  return {
    /** 화면용 상태: 대상 DB, 자동승인, 대기 요청, 반영안, 이력(최신 순) */
    async dbGet(id: string): Promise<DbState> {
      const p = await project(id);
      const t = targetOf(p);
      const s = load(id);
      return {
        target: t.target, targetName: t.info.name, prodOnly: t.target === 'prod', hasProd: hasProdDb(p),
        autoApprove: d.local.get(id).autoApprove,
        pending: pending.get(id) ?? [], plans: s.plans.slice().reverse(), history: s.history.slice().reverse(),
      };
    },

    /** 자동승인 3종 저장 (이 PC에만 저장) */
    dbSetAutoApprove(id: string, aa: AutoApprove): AutoApprove {
      const v = { select: aa.select === true, dml: aa.dml === true, ddl: aa.ddl === true };
      d.local.save(id, { autoApprove: v });
      return v;
    },

    /**
     * Claude의 SQL 실행 요청. 종류는 앱이 판정한다 (Claude가 지정할 수 없다).
     * 자동승인이 켜진 종류면 바로 실행하고 이력만 남기고, 아니면 담당자의 실행 버튼을 기다리는 요청을 만든다.
     */
    async dbExecute(id: string, sql: string): Promise<DbOutcome> {
      const p = await project(id);
      const { stmts, kind } = parseSql(sql);
      const { target } = targetOf(p);
      if (d.local.get(id).autoApprove[kind]) {
        return { status: 'done', result: await run(id, p, sql, { approval: 'auto', title: 'Claude 요청(자동승인)' }) };
      }
      const req: DbRequest = {
        id: randomUUID(), at: new Date().toISOString(), kind, target, sql, stmts,
        tables: target === 'prod' && kind !== 'select' ? tablesOf(stmts) : [],
      };
      pending.set(id, [...(pending.get(id) ?? []), req]);
      return { status: 'pending', requestId: req.id, kind };
    },

    /** Claude가 대기 요청의 처리 결과를 묻는다 */
    dbOutcome(id: string, requestId: string): DbOutcome {
      const o = outcomes.get(requestId);
      if (o) return o;
      const req = (pending.get(id) ?? []).find((r) => r.id === requestId);
      return req ? { status: 'pending', requestId, kind: req.kind } : { status: 'expired' };
    },

    /** 담당자가 대기 요청을 실행하거나 거절한다 */
    async dbResolveRequest(id: string, requestId: string, action: 'run' | 'reject'): Promise<ExecResult | null> {
      const list = pending.get(id) ?? [];
      const req = list.find((r) => r.id === requestId);
      if (!req) throw new Error('이미 처리되었거나 만료된 요청입니다.');
      pending.set(id, list.filter((r) => r !== req)); // 먼저 빼서 두 번 실행을 막는다
      if (action === 'reject') { outcomes.set(requestId, { status: 'rejected' }); return null; }
      try {
        const result = await run(id, await project(id), req.sql, { approval: 'manual', title: 'Claude 요청' });
        outcomes.set(requestId, { status: 'done', result });
        return result;
      } catch (e) {
        outcomes.set(requestId, { status: 'rejected' });
        throw e;
      }
    },

    /** 이력에 기록된 백업 폴더를 탐색기로 연다 (임의 경로는 열지 않는다) */
    dbOpenBackup(id: string, entryId: string): void {
      const dir = load(id).history.find((h) => h.id === entryId)?.backupDir;
      if (!dir || !existsSync(dir)) throw new Error('백업 폴더를 찾을 수 없습니다.');
      spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore' }).unref();
    },

    /** 개발DB에서 성공한 변경(DML·DDL) 중 아직 운영에 반영하지 않은 항목으로 반영안을 만든다 */
    async dbCreatePlan(id: string, entryIds: string[], title: string): Promise<Plan> {
      const s = load(id);
      const picked = s.history.filter((h) => entryIds.includes(h.id)); // 이력은 시간 순이라 실행한 순서가 유지된다
      if (picked.length === 0 || picked.length !== new Set(entryIds).size) throw new Error('반영할 항목을 선택하세요.');
      const bad = picked.find((h) => h.target !== 'dev' || !h.ok || h.kind === 'select' || h.appliedAt);
      if (bad) throw new Error('개발DB에서 성공했고 아직 운영에 반영하지 않은 변경만 반영안에 담을 수 있습니다.');
      const plan: Plan = {
        id: randomUUID(), no: Math.max(0, ...s.plans.map((x) => x.no)) + 1, title: title.trim() || `반영안 #${s.plans.length + 1}`,
        entryIds: picked.map((h) => h.id), sql: picked.map((h) => h.sql.trim().replace(/;?$/, ';')).join('\n'),
        status: 'pending', createdAt: new Date().toISOString(), createdBy: d.userName(), resolvedAt: null, error: '',
      };
      s.plans.push(plan);
      save(id, s);
      return plan;
    },

    /**
     * 반영안을 운영DB에 실행하거나 거절한다. 실행은 자동승인과 무관하게 항상 담당자의 수동 승인이다.
     * 실행하려면 SQL·백업 계획 확인(confirmed)이 필요하다.
     */
    async dbResolvePlan(id: string, planId: string, action: 'run' | 'reject', confirmed = false): Promise<ExecResult | null> {
      const plan = load(id).plans.find((x) => x.id === planId);
      if (!plan || plan.status !== 'pending') throw new Error('이미 처리된 반영안입니다.');
      const finish = (patch: Partial<Plan>, applied: boolean) => {
        const s = load(id); // 실행 중에 바뀌었을 수 있으니 다시 읽어 합친다
        const pl = s.plans.find((x) => x.id === planId)!;
        Object.assign(pl, patch, { resolvedAt: new Date().toISOString() });
        if (applied) for (const h of s.history) if (pl.entryIds.includes(h.id)) h.appliedAt = pl.resolvedAt;
        save(id, s);
      };
      if (action === 'reject') { finish({ status: 'rejected' }, false); return null; }
      if (!confirmed) throw new Error('SQL과 백업 계획을 확인했는지 체크하세요.');
      // 운영DB 정보가 없으면 반영안을 "실패"로 바꾸지 않고 대기 상태 그대로 둔다 (나중에 운영DB를 입력하면 실행할 수 있다)
      if (!hasProdDb(await project(id))) throw new Error('운영DB 정보가 없어 반영할 수 없습니다. 수정 화면에서 운영DB를 입력하세요. 반영안은 그대로 보관됩니다.');
      // 중복 실행을 막으려고 실행 전에 처리 중 상태로 표시한다
      finish({ status: 'failed', error: '실행 중' }, false);
      try {
        const result = await run(id, await project(id), plan.sql, { approval: 'manual', title: `반영안 #${plan.no} · ${plan.title}`, planId: plan.id, target: 'prod' });
        finish({ status: result.ok ? 'done' : 'failed', error: result.error }, result.ok);
        return result;
      } catch (e) {
        finish({ status: 'failed', error: (e as Error).message }, false);
        throw e;
      }
    },
  };
}

export type DbService = ReturnType<typeof createDbService>;
