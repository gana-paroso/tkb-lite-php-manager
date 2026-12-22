/**
 * Claude(MCP)에 제공하는 도구의 실제 동작. 앱 안에서 실행되며 비밀번호는 어떤 결과에도 싣지 않는다.
 * 안전장치(서버 변경 파일 업로드 거부, 로컬 변경 덮어쓰기 거부, 자동승인 판정)는 services가 강제하고,
 * 여기서는 "이 PC에 연결된 프로젝트만", "초기 동기화 후에만"을 추가로 확인한다.
 * 작성일: 2026-12-16
 * 작성자: Claude
 */
import { ID_RE } from './local-state';
import { log } from './log';
import type { Services } from './services';
import type { DbOutcome } from './types';

export type ToolName = 'list_projects' | 'get_project' | 'sync_status' | 'sftp_upload' | 'sftp_download' | 'db_execute' | 'db_result';
export type ToolFn = (args: Record<string, unknown>) => Promise<unknown>;

/** 도구 이름 목록 (api-server가 허용 목록으로 쓴다) */
export const TOOL_NAMES: ToolName[] = ['list_projects', 'get_project', 'sync_status', 'sftp_upload', 'sftp_download', 'db_execute', 'db_result'];

const str = (v: unknown, name: string): string => {
  if (typeof v !== 'string' || !v) throw new Error(`${name} 값이 필요합니다.`);
  return v;
};
const strList = (v: unknown, name: string): string[] => {
  if (!Array.isArray(v) || v.length === 0 || v.length > 500 || v.some((x) => typeof x !== 'string' || !x)) throw new Error(`${name}은(는) 파일 경로 문자열 목록(1~500개)이어야 합니다.`);
  return v as string[];
};

/**
 * 도구 모음을 만든다.
 * @param opts.waitMs 담당자 승인을 기다리는 최대 시간(기본 60초)
 * @param opts.pollMs 승인 여부를 확인하는 간격
 */
export function createTools(svc: Services, opts: { waitMs?: number; pollMs?: number } = {}): Record<ToolName, ToolFn> {
  const waitMs = opts.waitMs ?? 60_000;
  const pollMs = opts.pollMs ?? 500;

  /** 프로젝트 ID 검증 + 이 PC에 연결(작업폴더 지정)된 프로젝트인지 확인 */
  async function ready(args: Record<string, unknown>): Promise<string> {
    const id = str(args.projectId, 'projectId');
    if (!ID_RE.test(id)) throw new Error('잘못된 projectId입니다. list_projects의 id를 사용하세요.');
    const row = (await svc.listRows()).find((r) => r.id === id);
    if (!row) throw new Error('프로젝트를 찾을 수 없습니다.');
    if (row.archived) throw new Error('보관된 프로젝트입니다. 앱에서 복원한 뒤 사용하세요.');
    if (row.status !== 'ready') throw new Error('이 PC에 연결되지 않았거나 공유 저장소에 연결할 수 없는 프로젝트입니다. 앱에서 "내 PC에 연결"과 NAS 연결을 확인하세요.');
    return id;
  }

  /** 동기화 작업은 초기 동기화가 끝난 뒤에만 허용한다 (초기 동기화는 담당자가 앱에서 확인하며 진행) */
  async function initialized(id: string) {
    const st = await svc.syncStatus(id);
    if (!st.initialized) throw new Error('아직 초기 동기화가 끝나지 않았습니다. 앱의 동기화 탭에서 초기 동기화를 먼저 완료하세요.');
    return st;
  }

  const outcome = (o: DbOutcome) => (o.status === 'pending'
    ? { ...o, message: '담당자가 앱의 DB 탭에서 실행 버튼을 눌러야 실행됩니다. 나중에 db_result로 결과를 확인하세요.' }
    : o);

  return {
    async list_projects() {
      const rows = (await svc.listRows()).filter((r) => r.status === 'ready' && !r.archived);
      return rows.map((r) => ({ id: r.id, name: r.name, domains: r.domains, phpVersion: r.phpVersion, prodOnly: r.prodOnly }));
    },

    async get_project(args) {
      const id = await ready(args);
      const p = await svc.getProject(id);
      if (!p) throw new Error('프로젝트를 찾을 수 없습니다.');
      const l = svc.getLocal(id);
      // Claude가 다루는 DB 하나만 알려 준다 (개발DB가 있으면 개발DB, 없으면 운영DB). 비밀번호는 제공하지 않는다
      const db = p.prodOnly || !p.devDb ? { target: 'prod', ...p.prodDb } : { target: 'dev', ...p.devDb };
      return {
        id: p.id, name: p.name, domains: p.domains, memo: p.memo, phpVersion: p.phpVersion,
        localPath: l.localPath, remoteRoot: p.remoteRoot, prodOnly: p.prodOnly,
        // 운영서버 정보가 없으면 null (이 프로젝트는 sftp_* 도구를 쓸 수 없다)
        sftp: p.sftp.host.trim() ? { host: p.sftp.host, port: p.sftp.port, user: p.sftp.user } : null,
        db: { target: db.target, host: db.host, port: db.port, user: db.user, name: db.name },
        autoApprove: l.autoApprove,
        note: '비밀번호는 제공되지 않습니다. 파일은 localPath에서 수정하고 sftp_upload로 올리세요.',
      };
    },

    async sync_status(args) {
      const id = await ready(args);
      const st = await svc.syncStatus(id);
      if (!st.initialized) return { initialized: false, message: '초기 동기화가 필요합니다. 앱의 동기화 탭에서 진행하세요.', initial: st.initial };
      return { initialized: true, lastSync: st.lastSync, changes: st.changes.map((c) => ({ path: c.path, kind: c.kind })) };
    },

    async sftp_upload(args) {
      const id = await ready(args);
      const paths = strList(args.paths, 'paths');
      await initialized(id);
      // "내가 수정 / 내 PC에 새 파일"만 올라간다. 서버에서 수정됐거나 충돌인 파일은 거부된다 (force는 제공하지 않음)
      const res = await svc.syncApply(id, { upload: paths, download: [] });
      log.info('MCP 업로드', { id, requested: paths.length, done: res.done, failed: res.failed.length });
      return res;
    },

    async sftp_download(args) {
      const id = await ready(args);
      const paths = strList(args.paths, 'paths');
      await initialized(id);
      // "서버에서 수정 / 서버에 새 파일"만 내려받는다. 내 PC에 변경이 있는 파일은 덮어쓰지 않는다
      const res = await svc.syncApply(id, { upload: [], download: paths });
      log.info('MCP 다운로드', { id, requested: paths.length, done: res.done, failed: res.failed.length });
      return res;
    },

    async db_execute(args) {
      const id = await ready(args);
      const sql = str(args.sql, 'sql');
      if (sql.length > 200_000) throw new Error('SQL이 너무 깁니다(20만 자 이하).');
      let o = await svc.dbExecute(id, sql);
      // 담당자 승인이 필요하면 잠시 기다려 본다. 시간이 지나면 pending으로 돌려주고 db_result로 확인하게 한다
      const end = Date.now() + waitMs;
      while (o.status === 'pending' && Date.now() < end) {
        await new Promise((r) => setTimeout(r, pollMs));
        const next = svc.dbOutcome(id, o.requestId);
        o = next.status === 'pending' ? o : next;
      }
      return outcome(o);
    },

    async db_result(args) {
      const id = await ready(args);
      return outcome(svc.dbOutcome(id, str(args.requestId, 'requestId')));
    },
  };
}
