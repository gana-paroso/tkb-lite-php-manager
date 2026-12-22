/**
 * M5 테스트: MCP 도구 동작과 안전장치, 로컬 API 서버 보안, 실제 MCP stdio 서버(브리지) 연결.
 * 작성일: 2026-12-16
 * 작성자: Claude
 */
import { request } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startApi, type ApiHandle } from '../core/api-server';
import type { DbConn } from '../core/db';
import { createServices } from '../core/services';
import { createTools, TOOL_NAMES } from '../core/tools';
import { putServerFile, startSftp, type TestServer } from './sftp-server';

let tmp: string;
let srvRoot: string;
let www: string;
let work: string;
let sftp: TestServer;
let svc: ReturnType<typeof createServices>;
let tools: ReturnType<typeof createTools>;
let pid: string;
const dbCalls: string[] = [];
const NOW = Math.floor(Date.now() / 1000);
const vault = { enc: (s: string) => 'ENC:' + s, dec: (s: string) => s.slice(4) };
const fakeDb = async (): Promise<DbConn> => ({
  run: async (sql) => { dbCalls.push(sql); return { rows: /^select/i.test(sql) ? [{ n: 1 }] : null, affected: 1 }; },
  escape: String, close: async () => undefined,
});
const wl = (rel: string, c: string) => { const p = join(work, ...rel.split('/')); mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, c); };
const call = (name: keyof typeof tools, args: Record<string, unknown> = {}) => tools[name](args);

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'pm-tools-'));
  srvRoot = join(tmp, 'srv');
  www = join(srvRoot, 'www');
  mkdirSync(www, { recursive: true });
  work = join(tmp, 'work');
  mkdirSync(work);
  sftp = await startSftp(srvRoot, { user: 'u', password: 'SECRET-SFTP-PW' });
  svc = createServices(join(tmp, 'pc'), vault, fakeDb);
  await svc.createStore({ storePath: join(tmp, 'share'), nas: { server: '', user: '', password: '' } });
  const p = svc.newProject();
  const saved = await svc.saveProject({
    ...p, name: '테스트', domains: [{ label: '', url: 'test.kr' }], phpVersion: '8.3', prodOnly: false,
    sftp: { host: '127.0.0.1', port: sftp.port, user: 'u', password: 'SECRET-SFTP-PW' },
    prodDb: { host: 'prod-host.example', port: 3306, user: 'produser', password: 'SECRET-PROD-PW', name: 'pm_prod' },
    devDb: { host: 'dev-host.example', port: 3306, user: 'devuser', password: 'SECRET-DEV-PW', name: 'pm_dev' },
  });
  pid = saved.id;
  // 작업폴더를 지정하지 않은(이 PC에 연결되지 않은) 다른 프로젝트
  await svc.saveProject({ ...svc.newProject(), name: '미연결', phpVersion: '8.3', sftp: { host: 'h', port: 22, user: 'u', password: 'p' }, prodDb: { host: 'h', port: 3306, user: 'u', password: 'p', name: 'd' }, devDb: { host: 'h', port: 3306, user: 'u', password: 'p', name: 'd' } });
  await svc.setLocalPath(pid, work);
  tools = createTools(svc, { waitMs: 80, pollMs: 10 });
}, 60_000);
afterAll(async () => { await sftp.close(); rmSync(tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); });

describe('도구: 조회', () => {
  it('list_projects: 이 PC에 연결된 프로젝트만', async () => {
    expect(await call('list_projects')).toEqual([{ id: pid, name: '테스트', domains: ['https://test.kr'], phpVersion: '8.3', prodOnly: false }]);
  });

  it('get_project: 작업폴더·대상 DB 1개·자동승인만 알려 주고 비밀번호와 다른 DB 정보는 싣지 않는다', async () => {
    const r = await call('get_project', { projectId: pid }) as Record<string, any>;
    expect(r).toMatchObject({ localPath: work, remoteRoot: '/www', db: { target: 'dev', name: 'pm_dev', user: 'devuser' }, autoApprove: { select: false, dml: false, ddl: false } });
    const text = JSON.stringify(r);
    for (const secret of ['SECRET-SFTP-PW', 'SECRET-PROD-PW', 'SECRET-DEV-PW', 'prod-host.example', 'pm_prod', 'produser']) expect(text).not.toContain(secret);
  });

  it('projectId 검증: 형식 오류, 없는 프로젝트, 이 PC에 연결되지 않은 프로젝트', async () => {
    await expect(call('get_project', {})).rejects.toThrow('projectId');
    await expect(call('get_project', { projectId: '../../x' })).rejects.toThrow('잘못된');
    await expect(call('get_project', { projectId: '3f9c1a2b-0000-4000-8000-000000000009' })).rejects.toThrow('찾을 수 없습니다');
    const need = (await svc.listRows()).find((r) => r.name === '미연결')!;
    await expect(call('get_project', { projectId: need.id })).rejects.toThrow('연결되지 않았');
    await expect(call('db_execute', { projectId: need.id, sql: 'SELECT 1' })).rejects.toThrow('연결되지 않았');
  });
});

describe('도구: SFTP 안전장치', () => {
  it('초기 동기화 전에는 업로드·다운로드가 거부되고 sync_status가 안내한다', async () => {
    wl('index.php', 'v1');
    await expect(call('sftp_upload', { projectId: pid, paths: ['index.php'] })).rejects.toThrow('초기 동기화');
    await expect(call('sftp_download', { projectId: pid, paths: ['index.php'] })).rejects.toThrow('초기 동기화');
    expect(await call('sync_status', { projectId: pid })).toMatchObject({ initialized: false });
    await svc.syncInitial(pid, 'A', true);
    expect(await call('sync_status', { projectId: pid })).toMatchObject({ initialized: true, changes: [] });
  });

  it('업로드: 내가 수정/새 파일만 올라가고, 서버에서 수정·충돌·경로 탈출·목록에 없는 파일은 거부', async () => {
    wl('a.php', 'a1'); wl('b.php', 'b1'); wl('c.php', 'c1');
    await svc.syncApply(pid, { upload: ['a.php', 'b.php', 'c.php'], download: [] });
    wl('a.php', 'a2-mine');                                                      // 내가 수정
    wl('new.php', 'brand-new');                                                   // 내 PC에 새 파일
    putServerFile(srvRoot, 'www/b.php', 'b-server', NOW + 500);                   // 서버에서 수정
    wl('c.php', 'c-local'); putServerFile(srvRoot, 'www/c.php', 'c-server', NOW + 500); // 충돌
    const st = await call('sync_status', { projectId: pid }) as { changes: { path: string; kind: string }[] };
    expect(Object.fromEntries(st.changes.map((c) => [c.path, c.kind]))).toEqual({ 'a.php': 'mine', 'new.php': 'new-local', 'b.php': 'theirs', 'c.php': 'conflict' });

    const res = await call('sftp_upload', { projectId: pid, paths: ['a.php', 'new.php', 'b.php', 'c.php', '../outside.txt', 'ghost.php'] }) as { done: number; failed: { path: string }[] };
    expect(res.done).toBe(2);
    expect(res.failed.map((f) => f.path).sort()).toEqual(['../outside.txt', 'b.php', 'c.php', 'ghost.php']);
    expect(readFileSync(join(www, 'a.php'), 'utf8')).toBe('a2-mine');
    expect(readFileSync(join(www, 'new.php'), 'utf8')).toBe('brand-new');
    expect(readFileSync(join(www, 'b.php'), 'utf8')).toBe('b-server');          // 디자이너 수정이 보존됨
    expect(readFileSync(join(www, 'c.php'), 'utf8')).toBe('c-server');
    expect(existsSync(join(tmp, 'outside.txt'))).toBe(false);
  });

  it('다운로드: 서버에서 수정/새 파일만 받고, 내 PC에 변경이 있는 파일은 덮어쓰지 않는다', async () => {
    putServerFile(srvRoot, 'www/d.php', 'd-new', NOW + 600); // 서버에 새 파일
    wl('a.php', 'a3-local-again');                            // 내 PC 변경
    const res = await call('sftp_download', { projectId: pid, paths: ['b.php', 'd.php', 'a.php', 'c.php'] }) as { done: number; failed: { path: string }[] };
    expect(res.done).toBe(2);
    expect(res.failed.map((f) => f.path).sort()).toEqual(['a.php', 'c.php']);
    expect(readFileSync(join(work, 'b.php'), 'utf8')).toBe('b-server');
    expect(readFileSync(join(work, 'd.php'), 'utf8')).toBe('d-new');
    expect(readFileSync(join(work, 'a.php'), 'utf8')).toBe('a3-local-again');   // 덮어쓰지 않음
    expect(readFileSync(join(work, 'c.php'), 'utf8')).toBe('c-local');
  });

  it('paths 형식 오류는 거부한다', async () => {
    for (const paths of [undefined, [], 'a.php', [1], [''], Array(501).fill('a')]) await expect(call('sftp_upload', { projectId: pid, paths })).rejects.toThrow('paths');
  });
});

describe('도구: db_execute / db_result', () => {
  it('자동승인이 꺼져 있으면 pending(DB에 아무것도 안 감) → 담당자 실행 → db_result가 done', async () => {
    dbCalls.length = 0;
    const o = await call('db_execute', { projectId: pid, sql: "UPDATE member SET grade='A'" }) as { status: string; requestId: string; message: string };
    expect(o.status).toBe('pending');
    expect(o.message).toContain('실행 버튼');
    expect(dbCalls).toEqual([]);
    expect(await call('db_result', { projectId: pid, requestId: o.requestId })).toMatchObject({ status: 'pending' });
    await svc.dbResolveRequest(pid, o.requestId, 'run');
    expect(await call('db_result', { projectId: pid, requestId: o.requestId })).toMatchObject({ status: 'done', result: { ok: true } });
    expect(dbCalls).toContain("UPDATE member SET grade='A'");
  });

  it('대기 중에 담당자가 실행하면 db_execute 호출이 그 결과를 받아 돌아온다', async () => {
    const t = createTools(svc, { waitMs: 3000, pollMs: 10 });
    const p = t.db_execute({ projectId: pid, sql: 'DELETE FROM log' });
    setTimeout(async () => { const [r] = (await svc.dbGet(pid)).pending; await svc.dbResolveRequest(pid, r.id, 'run'); }, 100);
    expect(await p).toMatchObject({ status: 'done', result: { ok: true } });
  });

  it('거절하면 rejected를 돌려주고, 자동승인된 종류는 바로 done', async () => {
    const t = createTools(svc, { waitMs: 3000, pollMs: 10 });
    const p = t.db_execute({ projectId: pid, sql: 'DROP TABLE x' });
    setTimeout(async () => { const [r] = (await svc.dbGet(pid)).pending; await svc.dbResolveRequest(pid, r.id, 'reject'); }, 100);
    expect(await p).toMatchObject({ status: 'rejected' });
    svc.dbSetAutoApprove(pid, { select: true, dml: false, ddl: false });
    expect(await call('db_execute', { projectId: pid, sql: 'SELECT 1' })).toMatchObject({ status: 'done', result: { ok: true, kind: 'select' } });
    svc.dbSetAutoApprove(pid, { select: false, dml: false, ddl: false });
  });

  it('입력 검증: 빈 SQL, 너무 긴 SQL, 모르는 requestId', async () => {
    await expect(call('db_execute', { projectId: pid, sql: '' })).rejects.toThrow('sql');
    await expect(call('db_execute', { projectId: pid, sql: ' ; ' })).rejects.toThrow('비어 있습니다');
    await expect(call('db_execute', { projectId: pid, sql: 'x'.repeat(200_001) })).rejects.toThrow('너무 깁니다');
    expect(await call('db_result', { projectId: pid, requestId: 'nope' })).toMatchObject({ status: 'expired' });
  });
});

describe('로컬 API 서버 보안', () => {
  let api: ApiHandle;
  let dir: string;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmp, 'api-'));
    api = await startApi(dir, { ...tools, list_projects: async () => ['ok'], get_project: async () => { throw new Error('도구 오류 문구'); } });
  });
  afterAll(() => api.stop());

  /** 헤더를 마음대로 지정하는 요청 (fetch는 Host·Origin을 바꿀 수 없다) */
  const http = (o: { method?: string; path?: string; headers?: Record<string, string>; body?: string }) => new Promise<{ status: number; body: any }>((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port: api.port, method: o.method ?? 'POST', path: o.path ?? '/call', headers: { Host: `127.0.0.1:${api.port}`, ...o.headers } }, (res) => {
      let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve({ status: res.statusCode!, body: b ? JSON.parse(b) : null }));
    });
    r.on('error', reject);
    r.end(o.body);
  });
  const auth = () => ({ Authorization: `Bearer ${api.token}` });
  const body = (tool: string) => JSON.stringify({ tool, args: {} });

  it('api.json에 포트·토큰이 기록되고 종료하면 지워진다', async () => {
    const info = JSON.parse(readFileSync(join(dir, 'api.json'), 'utf8'));
    expect(info).toMatchObject({ port: api.port, token: api.token });
    expect(api.token).toMatch(/^[0-9a-f]{64}$/);
    const other = await startApi(mkdtempSync(join(tmp, 'api2-')), tools);
    expect(other.token).not.toBe(api.token);
    await other.stop();
  });

  it('토큰이 없거나 틀리면 401', async () => {
    expect((await http({ body: body('list_projects') })).status).toBe(401);
    expect((await http({ headers: { Authorization: 'Bearer wrong' }, body: body('list_projects') })).status).toBe(401);
    expect((await http({ headers: { Authorization: `Bearer ${api.token.slice(0, 63)}x` }, body: body('list_projects') })).status).toBe(401);
  });

  it('브라우저 요청(Origin)과 다른 호스트 이름(DNS 리바인딩)은 토큰이 맞아도 403', async () => {
    expect((await http({ headers: { ...auth(), Origin: 'http://evil.example' }, body: body('list_projects') })).status).toBe(403);
    expect((await http({ headers: { ...auth(), Host: `evil.example:${api.port}` }, body: body('list_projects') })).status).toBe(403);
  });

  it('정상 호출, 도구 오류 전달, 모르는 도구·경로·메서드, 너무 큰 본문', async () => {
    expect((await http({ headers: auth(), body: body('list_projects') })).body).toEqual({ ok: true, data: ['ok'] });
    expect((await http({ headers: auth(), body: body('get_project') })).body).toEqual({ ok: false, error: '도구 오류 문구' });
    expect((await http({ headers: auth(), body: body('rm_rf') })).status).toBe(400);
    expect((await http({ headers: auth(), path: '/other', body: body('list_projects') })).status).toBe(404);
    expect((await http({ headers: auth(), method: 'GET' })).status).toBe(404);
    expect((await http({ headers: auth(), body: 'x'.repeat(1_100_000) }).catch(() => ({ status: 413 }))).status).toBe(413);
    expect((await http({ headers: auth(), body: '{not json' })).body.ok).toBe(false);
  });

  it('종료하면 api.json이 지워지고 접속할 수 없다', async () => {
    const d = mkdtempSync(join(tmp, 'api3-'));
    const h = await startApi(d, tools);
    expect(existsSync(join(d, 'api.json'))).toBe(true);
    await h.stop();
    expect(existsSync(join(d, 'api.json'))).toBe(false);
  });
});

describe('MCP stdio 서버(브리지)', () => {
  const entry = join(__dirname, '..', 'dist-electron', 'mcp', 'server.js');
  const built = existsSync(entry);
  const connect = async (dataDir: string) => {
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [entry], env: { ...process.env as Record<string, string>, PM_DATA_DIR: dataDir } }));
    return client;
  };
  const textOf = (r: any) => r.content[0].text as string;

  it.skipIf(!built)('도구 7개가 목록에 나오고, 앱 API를 거쳐 실제로 동작한다', async () => {
    const dir = mkdtempSync(join(tmp, 'mcp-'));
    const api = await startApi(dir, tools);
    const client = await connect(dir);
    try {
      const list = await client.listTools();
      expect(list.tools.map((t) => t.name).sort()).toEqual([...TOOL_NAMES].sort());
      expect(list.tools.find((t) => t.name === 'sftp_upload')!.description).toContain('서버에서 수정');
      expect(JSON.parse(textOf(await client.callTool({ name: 'list_projects', arguments: {} })))[0]).toMatchObject({ id: pid });
      const gp = textOf(await client.callTool({ name: 'get_project', arguments: { projectId: pid } }));
      expect(gp).toContain(work.replace(/\\/g, '\\\\'));
      expect(gp).not.toContain('SECRET');
      // 스키마 검증: projectId 누락은 도구가 실행되기 전에 거부된다
      const bad = await client.callTool({ name: 'sftp_upload', arguments: { paths: ['a.php'] } });
      expect(bad.isError).toBe(true);
      // 앱 쪽 오류는 isError 결과로 전달된다
      const err = await client.callTool({ name: 'get_project', arguments: { projectId: '3f9c1a2b-0000-4000-8000-000000000009' } });
      expect(err.isError).toBe(true);
      expect(textOf(err)).toContain('찾을 수 없습니다');
    } finally { await client.close(); await api.stop(); }
  }, 60_000);

  it.skipIf(!built)('앱이 꺼져 있으면(api.json 없음/남아 있지만 접속 불가) 앱을 먼저 실행하라고 안내한다', async () => {
    const dir = mkdtempSync(join(tmp, 'mcp-off-'));
    const client = await connect(dir);
    try {
      const r1 = await client.callTool({ name: 'list_projects', arguments: {} });
      expect(r1.isError).toBe(true);
      expect(textOf(r1)).toContain('앱이 실행 중이 아닙니다');
      writeFileSync(join(dir, 'api.json'), JSON.stringify({ port: 1, token: 'x' })); // 비정상 종료로 남은 파일
      const r2 = await client.callTool({ name: 'list_projects', arguments: {} });
      expect(textOf(r2)).toContain('앱이 실행 중이 아닙니다');
    } finally { await client.close(); }
  }, 60_000);
});

describe('Claude 연결 명령', () => {
  it('실행 파일을 Node처럼 실행하는 등록 명령을 만든다', () => {
    const cmd = svc.mcpCommand();
    expect(cmd.startsWith('claude mcp add --scope user --env ELECTRON_RUN_AS_NODE=1 php-manager -- ')).toBe(true);
    expect(cmd).toContain(`"${process.execPath}"`);
    expect(cmd).toMatch(/mcp[\\/]server\.js"$/);
  });
});
