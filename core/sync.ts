/**
 * 동기화 핵심 로직: 기준 기록과의 3자 비교, 업로드/다운로드 실행, 초기 동기화(A/B/C).
 * 서버·로컬을 직접 비교하지 않고, 각각을 "마지막 동기화 기준"과 비교해서 누가 바꿨는지 가린다.
 * 작성일: 2026-12-15
 * 작성자: Claude
 */
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { cp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ID_RE } from './local-state';
import { localAbs, TMP_PREFIX, type Remote, type RemoteStat } from './sftp';
import type { Change, ChangeKind, InitialInfo, InitialMode, SyncResult } from './types';

/** 마지막 동기화 시점의 파일 상태. 서버 값은 크기·수정시각만 쓴다(SFTP로 해시를 얻기 어렵다) */
export interface BaseEntry {
  size: number;
  lMtime: number;
  lHash: string;
  rSize: number;
  rMtime: number;
}

export interface Baseline {
  /** 초기 동기화가 끝났는지. false면 일반 비교 대신 초기 동기화 화면을 보여준다 */
  initialized: boolean;
  /** 중단된 초기 동기화 모드 (이어받기용) */
  inProgress: InitialMode | null;
  /** 서버 기준 맞추기에서 만든 로컬 백업 폴더 (이어받을 때 다시 백업하지 않기 위해) */
  backup: string | null;
  lastSync: string | null;
  files: Record<string, BaseEntry>;
}

const emptyBase = (): Baseline => ({ initialized: false, inProgress: null, backup: null, lastSync: null, files: {} });

/** 기준 기록 저장소 (내 PC 전용, sync/<ID>.json). 파일 수가 많아질 수 있어 local/<ID>.json과 분리한다 */
export function createBaselineStore(dir: string) {
  const root = join(dir, 'sync');
  const fileOf = (id: string) => {
    if (!ID_RE.test(id)) throw new Error('잘못된 프로젝트 ID입니다.');
    return join(root, `${id}.json`);
  };
  return {
    load(id: string): Baseline {
      const f = fileOf(id);
      return existsSync(f) ? { ...emptyBase(), ...JSON.parse(readFileSync(f, 'utf8')) } : emptyBase();
    },
    /** 임시 파일에 쓴 뒤 바꿔치기해서, 저장 도중 꺼져도 기준 파일이 깨지지 않게 한다 */
    save(id: string, b: Baseline): void {
      mkdirSync(root, { recursive: true });
      const tmp = `${fileOf(id)}.tmp`;
      writeFileSync(tmp, JSON.stringify(b));
      renameSync(tmp, fileOf(id));
    },
    remove: (id: string): void => rmSync(fileOf(id), { force: true }),
  };
}

// ---------------------------------------------------------------- 제외 패턴

/** 글롭 한 조각을 정규식 문자열로 바꾼다 (** = 모든 경로, * = 폴더 안의 이름 일부, ? = 한 글자) */
function globToRe(g: string): string {
  let out = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*' && g[i + 1] === '*') { out += '.*'; i++; }
    else if (c === '*') out += '[^/]*';
    else if (c === '?') out += '[^/]';
    else out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return out;
}

/**
 * 제외 패턴 목록을 판정 함수로 만든다.
 * - `dir/**` : 그 폴더와 하위 전체 (예: .git/**)
 * - `*.log` : 슬래시가 없으면 어느 폴더에 있든 이름이 일치하는 것
 * - 앞의 `/` 는 루트 기준 표기일 뿐이라 떼어낸다
 */
export function compileExcludes(patterns: string[]): (rel: string) => boolean {
  const res = patterns.map((p) => p.trim().replace(/^\/+/, '')).filter(Boolean).map((p) => {
    const tree = p.endsWith('/**');
    const body = globToRe(tree ? p.slice(0, -3) : p);
    return new RegExp(`^${p.includes('/') ? '' : '(?:.*/)?'}${body}${tree ? '(?:/.*)?' : ''}$`);
  });
  return (rel) => res.some((r) => r.test(rel));
}

// ---------------------------------------------------------------- 로컬 스캔·해시

export interface LStat {
  size: number;
  /** 수정시각(ms, 정수) */
  mtime: number;
}

async function scanLocal(root: string, skip: (rel: string) => boolean): Promise<Map<string, LStat>> {
  const out = new Map<string, LStat>();
  const walk = async (dir: string, prefix: string): Promise<void> => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.name.startsWith(TMP_PREFIX) || skip(rel)) continue;
      if (e.isDirectory()) await walk(join(dir, e.name), rel);
      else if (e.isFile()) {
        const s = await stat(join(dir, e.name));
        out.set(rel, { size: s.size, mtime: Math.floor(s.mtimeMs) });
      }
    }
  };
  await walk(root, '');
  return out;
}

export function sha1File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha1');
    createReadStream(file).on('data', (d) => h.update(d)).on('error', reject).on('end', () => resolve(h.digest('hex')));
  });
}

// ---------------------------------------------------------------- 컨텍스트·스냅샷

export interface Ctx {
  root: string;
  remote: Remote;
  base: Baseline;
  skip: (rel: string) => boolean;
  save: () => void;
  progress: (done: number, total: number, current: string) => void;
  cancelled: () => boolean;
}

export interface Snapshot {
  local: Map<string, LStat>;
  remote: Map<string, RemoteStat>;
}

export async function takeSnapshot(ctx: Ctx): Promise<Snapshot> {
  const [local, remote] = await Promise.all([scanLocal(ctx.root, ctx.skip), ctx.remote.list(ctx.skip)]);
  return { local, remote };
}

// ---------------------------------------------------------------- 비교

/** 로컬 파일이 기준 이후 바뀌었는지: 크기가 다르면 바뀜, 크기가 같고 시각만 다르면 해시로 확인한다 */
async function localChanged(root: string, rel: string, l: LStat, b: BaseEntry): Promise<boolean> {
  if (l.size !== b.size) return true;
  if (l.mtime === b.lMtime) return false;
  return (await sha1File(localAbs(root, rel))) !== b.lHash;
}

/**
 * 기준 기록과 비교해 변경 목록을 만든다.
 * 기준이 있는데 한쪽 파일이 없는 경우(삭제)는 1차 범위에서 제외라 표시하지 않는다.
 */
export async function changesOf(ctx: Ctx, snap: Snapshot): Promise<Change[]> {
  const out: Change[] = [];
  const paths = [...new Set([...snap.local.keys(), ...snap.remote.keys()])].sort();
  for (const p of paths) {
    const l = snap.local.get(p);
    const r = snap.remote.get(p);
    const b = ctx.base.files[p];
    let kind: ChangeKind | null = null;
    if (l && r) {
      if (!b) kind = 'conflict'; // 양쪽에 있는데 기준이 없다: 누가 바꿨는지 알 수 없다
      else {
        const lc = await localChanged(ctx.root, p, l, b);
        const rc = r.size !== b.rSize || r.mtime !== b.rMtime;
        kind = lc && rc ? 'conflict' : lc ? 'mine' : rc ? 'theirs' : null;
      }
    } else if (l && !b) kind = 'new-local';
    else if (r && !b) kind = 'new-remote';
    if (kind) out.push({ path: p, kind, lSize: l?.size ?? null, lMtime: l?.mtime ?? null, rSize: r?.size ?? null, rMtime: r?.mtime ?? null });
  }
  return out;
}

/**
 * 내 PC에서 사라진 파일을 동기화 이력(기준)에서 지운다. 폴더에서 직접 지웠거나 통째로 날려서
 * 이력과 실제 파일이 어긋났을 때 쓴다. 이력에서 빠지면 서버에 있는 그 파일은 "서버에 새 파일"로 보여
 * 다시 받을 수 있다. 서버 파일은 건드리지 않는다.
 * 수정·추가된 파일은 일부러 이력에 반영하지 않는다. 반영하면 아직 서버에 올리지 않은 내 변경이 "변경 없음"이 되어 사라진다.
 * 제외 목록에 걸린 파일도 여기서는 실제 존재 여부만 보므로, 나중에 제외를 풀어도 이력이 유지된다.
 * @returns 이력에서 지운 경로 (정렬됨)
 */
export function pruneMissing(ctx: Ctx): string[] {
  const gone = Object.keys(ctx.base.files).filter((p) => !existsSync(localAbs(ctx.root, p)));
  for (const p of gone) delete ctx.base.files[p];
  if (gone.length) ctx.save();
  return gone.sort();
}

// ---------------------------------------------------------------- 전송

interface Job {
  path: string;
  dir: 'up' | 'down' | 'cmp';
  /** down/cmp: 스냅샷 시점의 서버 stat */
  r?: RemoteStat;
  /** up: 스냅샷 시점의 서버 상태. 올리기 직전에 달라졌으면 중단한다 (null = 서버에 없었음) */
  expect?: RemoteStat | null;
  force?: boolean;
}

/** 파일 하나를 처리한 뒤의 기준 항목을 만든다 */
async function entryOf(root: string, rel: string, r: RemoteStat): Promise<BaseEntry> {
  const abs = localAbs(root, rel);
  const s = await stat(abs);
  return { size: s.size, lMtime: Math.floor(s.mtimeMs), lHash: await sha1File(abs), rSize: r.size, rMtime: r.mtime };
}

async function runJob(ctx: Ctx, j: Job): Promise<void> {
  const abs = localAbs(ctx.root, j.path);
  if (j.dir === 'up') {
    if (!j.force) {
      const cur = await ctx.remote.stat(j.path);
      const same = j.expect ? !!cur && cur.size === j.expect.size && cur.mtime === j.expect.mtime : !cur;
      if (!same) throw new Error('비교한 뒤 서버에서 파일이 바뀌었습니다. 다시 비교하세요.');
    }
    const r = await ctx.remote.upload(abs, j.path); // 올린 직후 서버 stat을 기준으로 삼는다
    ctx.base.files[j.path] = await entryOf(ctx.root, j.path, r);
  } else if (j.dir === 'down') {
    await ctx.remote.download(j.path, abs);
    ctx.base.files[j.path] = await entryOf(ctx.root, j.path, j.r!);
  } else {
    // 내용 비교: 서버 파일을 임시로 받아 해시가 같으면 "변경 없음"으로 기준에 올린다
    const tmp = join(tmpdir(), `pm-cmp-${randomBytes(6).toString('hex')}`);
    try {
      await ctx.remote.download(j.path, tmp);
      if ((await sha1File(tmp)) === (await sha1File(abs))) ctx.base.files[j.path] = await entryOf(ctx.root, j.path, j.r!);
    } finally {
      await rm(tmp, { force: true });
    }
  }
}

/** 동시 4개로 처리한다. 100개마다 기준을 저장해서 중단돼도 이어받을 수 있다 */
async function transfer(ctx: Ctx, jobs: Job[]): Promise<SyncResult> {
  const result: SyncResult = { done: 0, failed: [], cancelled: false };
  let next = 0;
  let finished = 0;
  let sinceSave = 0;
  const worker = async (): Promise<void> => {
    while (!ctx.cancelled()) {
      const j = jobs[next++];
      if (!j) return;
      try {
        await runJob(ctx, j);
        result.done++;
        if (++sinceSave >= 100) { ctx.save(); sinceSave = 0; }
      } catch (e) {
        result.failed.push({ path: j.path, error: (e as Error).message });
      }
      ctx.progress(++finished, jobs.length, j.path);
    }
  };
  ctx.progress(0, jobs.length, '');
  await Promise.all(Array.from({ length: 4 }, worker));
  result.cancelled = ctx.cancelled() && finished < jobs.length;
  ctx.save();
  return result;
}

const stamp = () => new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');

/**
 * 선택한 파일을 올리거나 내려받는다. 비교 직후의 상태를 다시 확인해서,
 * 요청한 방향이 허용되지 않는 파일(서버에서 수정·충돌 등)은 실행하지 않고 실패로 돌려준다.
 * @param force true면 충돌 파일도 한쪽으로 덮어쓴다 (사용자가 비교 후 직접 선택한 경우)
 */
export async function applySelected(ctx: Ctx, snap: Snapshot, req: { upload: string[]; download: string[]; force?: boolean }): Promise<SyncResult> {
  const cur = new Map((await changesOf(ctx, snap)).map((c) => [c.path, c]));
  const failed: SyncResult['failed'] = [];
  const jobs: Job[] = [];
  const allowed = (k: ChangeKind, ok: ChangeKind[]) => ok.includes(k) || (!!req.force && k === 'conflict');
  for (const p of req.upload) {
    const c = cur.get(p);
    if (!c) failed.push({ path: p, error: '올릴 변경이 없습니다.' });
    else if (!allowed(c.kind, ['mine', 'new-local'])) failed.push({ path: p, error: `올릴 수 없는 상태입니다 (${c.kind}). 서버에서 바뀐 파일은 먼저 비교하세요.` });
    else jobs.push({ path: p, dir: 'up', expect: snap.remote.get(p) ?? null, force: req.force && c.kind === 'conflict' });
  }
  for (const p of req.download) {
    const c = cur.get(p);
    if (!c) failed.push({ path: p, error: '받을 변경이 없습니다.' });
    else if (!allowed(c.kind, ['theirs', 'new-remote'])) failed.push({ path: p, error: `받을 수 없는 상태입니다 (${c.kind}). 내 PC에서 바꾼 파일을 덮어쓸 수 있습니다.` });
    else jobs.push({ path: p, dir: 'down', r: snap.remote.get(p)! });
  }
  const result = await transfer(ctx, jobs);
  result.failed.unshift(...failed);
  if (result.done > 0) { ctx.base.lastSync = new Date().toISOString(); ctx.save(); }
  return result;
}

// ---------------------------------------------------------------- 초기 동기화

/** 초기 동기화 화면에 보여줄 정보 (A/B/C 판정과 파일 수·용량) */
export function initialInfo(snap: Snapshot, base: Baseline): InitialInfo {
  const sum = (m: Map<string, { size: number }>) => ({ count: m.size, size: [...m.values()].reduce((a, v) => a + v.size, 0) });
  const local = sum(snap.local);
  const remote = sum(snap.remote);
  let same = 0;
  for (const k of snap.local.keys()) if (snap.remote.has(k)) same++;
  return {
    kind: remote.count === 0 ? 'A' : local.count === 0 ? 'B' : 'C',
    local, remote, same,
    localOnly: local.count - same,
    remoteOnly: remote.count - same,
    resume: base.inProgress,
  };
}

/**
 * 초기 동기화를 실행한다. 중간에 끊겨도 같은 모드로 다시 실행하면 끝난 파일은 건너뛴다.
 * A/B는 방향이 정해져 있으므로, 이어받을 때 "기준 없이 양쪽에 있는" 파일(저장 전에 끊긴 것)도 같은 방향으로 다시 처리한다.
 */
export async function initialRun(ctx: Ctx, mode: InitialMode, snap: Snapshot): Promise<SyncResult> {
  ctx.base.inProgress = mode;
  ctx.save();
  const changes = await changesOf(ctx, snap);
  let jobs: Job[];
  if (mode === 'A') {
    jobs = changes.filter((c) => c.kind === 'new-local' || c.kind === 'mine' || c.kind === 'conflict').map((c) => ({ path: c.path, dir: 'up', expect: snap.remote.get(c.path) ?? null, force: true }));
  } else if (mode === 'C-compare') {
    // 크기가 다르면 내용이 다르다고 보고 충돌로 남긴다. 크기가 같은 것만 해시로 비교한다
    jobs = changes.filter((c) => c.kind === 'conflict' && c.lSize === c.rSize).map((c) => ({ path: c.path, dir: 'cmp', r: snap.remote.get(c.path)! }));
  } else {
    if (mode === 'C-server' && !ctx.base.backup) {
      // 덮어쓰기 전에 내 PC 폴더를 통째로 백업한다 (작업폴더 옆 <폴더>_backup_날짜)
      const dest = `${ctx.root}_backup_${stamp()}`;
      await cp(ctx.root, dest, { recursive: true });
      ctx.base.backup = dest;
      ctx.save();
    }
    jobs = changes.filter((c) => c.kind === 'new-remote' || c.kind === 'theirs' || c.kind === 'conflict').map((c) => ({ path: c.path, dir: 'down', r: snap.remote.get(c.path)! }));
  }
  const result = await transfer(ctx, jobs);
  if (!result.cancelled && result.failed.length === 0) {
    ctx.base.initialized = true;
    ctx.base.inProgress = null;
    ctx.base.lastSync = new Date().toISOString();
    ctx.save();
  }
  return result;
}
