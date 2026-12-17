/**
 * SFTP 연결(ssh2)과 원격 파일 작업. 비밀번호 인증만 지원한다.
 * 모든 경로는 원격 루트·로컬 작업폴더 안의 상대 경로(/ 구분)로만 다룬다.
 * 작성일: 2026-12-15
 * 작성자: Claude
 */
import { randomBytes } from 'node:crypto';
import { mkdir, rename, rm } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { Client, type SFTPWrapper } from 'ssh2';
import type { Endpoint } from './types';

export interface RemoteStat {
  size: number;
  /** 수정시각(초) */
  mtime: number;
}

export interface Remote {
  /** 원격 루트 아래의 일반 파일 목록 (상대 경로 → 크기·수정시각). 제외 대상과 심볼릭 링크는 빠진다 */
  list(skip: (rel: string) => boolean): Promise<Map<string, RemoteStat>>;
  stat(rel: string): Promise<RemoteStat | null>;
  download(rel: string, dest: string): Promise<void>;
  /** 업로드 후 서버의 stat을 다시 읽어 돌려준다 (기준 기록용) */
  upload(src: string, rel: string): Promise<RemoteStat>;
  close(): void;
}

/** 상대 경로가 안전한지 검사한다 (경로 탈출·절대 경로·역슬래시 차단) */
export function safeRel(rel: string): string {
  if (!rel || rel.includes('\\') || rel.startsWith('/') || /^[a-zA-Z]:/.test(rel) || rel.split('/').some((p) => p === '' || p === '.' || p === '..')) {
    throw new Error(`잘못된 경로입니다: ${rel}`);
  }
  return rel;
}

/** 작업폴더 안의 절대 경로로 바꾼다. 폴더 밖이면 예외 */
export function localAbs(root: string, rel: string): string {
  const abs = resolve(root, ...safeRel(rel).split('/'));
  if (!abs.startsWith(resolve(root) + sep)) throw new Error(`작업폴더 밖 경로입니다: ${rel}`);
  return abs;
}

/** 이 앱이 만드는 임시 파일 이름 (비교·목록에서 항상 제외) */
export const TMP_PREFIX = '.pm-tmp-';
const tmpName = () => `${TMP_PREFIX}${randomBytes(6).toString('hex')}`;

/** ssh2 오류를 안내 문구로 바꾼다 */
export function mapSshError(e: { message?: string; code?: string; level?: string }): string {
  if (e.level === 'client-authentication' || /authentication methods failed/i.test(e.message ?? '')) return 'SFTP 아이디 또는 비밀번호가 올바르지 않습니다.';
  if (e.code === 'ECONNREFUSED') return 'SFTP 서버가 연결을 거부했습니다. 호스트와 포트를 확인하세요.';
  if (e.code === 'ENOTFOUND') return 'SFTP 서버 주소를 찾을 수 없습니다.';
  if (e.code === 'ETIMEDOUT' || /timed out/i.test(e.message ?? '')) return 'SFTP 서버에 연결하지 못했습니다(시간 초과). 네트워크와 접속 허용 IP를 확인하세요.';
  return `SFTP 오류: ${e.message ?? String(e)}`;
}

/** SFTP 상태코드 2 = NO_SUCH_FILE */
const isMissing = (e: unknown) => (e as { code?: number }).code === 2;

/**
 * SFTP 서버에 접속한다.
 * shortcut: 호스트 키를 검증하지 않는다(처음 보는 키도 수락), 문제 되면 최초 접속 시 지문을 저장해 비교(TOFU)하도록 바꾼다.
 */
export function connectSftp(ep: Endpoint, root: string): Promise<Remote> {
  return new Promise((resolveConn, reject) => {
    const conn = new Client();
    let ready = false;
    // ready 이후의 연결 오류가 처리되지 않으면 앱이 죽으므로 항상 리스너를 둔다
    conn.on('error', (e) => { if (!ready) reject(new Error(mapSshError(e))); });
    conn.on('keyboard-interactive', (_n, _i, _l, prompts, finish) => finish(prompts.map(() => ep.password)));
    conn.once('ready', () => conn.sftp((err, sftp) => {
      if (err) return reject(new Error(mapSshError(err)));
      ready = true;
      resolveConn(wrap(conn, sftp, root));
    }));
    conn.connect({ host: ep.host, port: ep.port, username: ep.user, password: ep.password, tryKeyboard: true, readyTimeout: 20000, keepaliveInterval: 10000 });
  });
}

function wrap(conn: Client, sftp: SFTPWrapper, root: string): Remote {
  const abs = (rel: string) => `${root.replace(/\/+$/, '')}/${safeRel(rel)}`;
  const call = <T>(fn: (cb: (err: Error | null | undefined, v: T) => void) => void): Promise<T> =>
    new Promise((res, rej) => fn((err, v) => (err ? rej(err) : res(v))));
  const statAbs = async (p: string): Promise<RemoteStat | null> => {
    try {
      const s = await call<{ size: number; mtime: number }>((cb) => sftp.stat(p, cb));
      return { size: s.size, mtime: s.mtime };
    } catch (e) {
      if (isMissing(e)) return null;
      throw e;
    }
  };
  // 폴더별 "만들기" 작업을 하나로 공유한다. 업로드는 4개가 동시에 돌아서, 같은 새 폴더에 두 파일이 동시에 올라가면
  // 둘 다 mkdir을 시도해 하나가 "Failure"로 실패하기 때문이다.
  const made = new Map<string, Promise<void>>();
  /** 루트 아래 상대 폴더를 mkdir -p 한다 (이미 확인한 폴더는 건너뜀) */
  async function ensureDir(relDir: string): Promise<void> {
    let cur = '';
    for (const seg of relDir ? relDir.split('/') : []) {
      cur = cur ? `${cur}/${seg}` : seg;
      let step = made.get(cur);
      if (!step) {
        const p = abs(cur);
        const key = cur;
        step = (async () => { if (!(await statAbs(p))) await call<void>((cb) => sftp.mkdir(p, cb as never)); })();
        made.set(key, step);
        step.catch(() => made.delete(key)); // 실패하면 다음에 다시 시도할 수 있게 지운다
      }
      await step;
    }
  }

  return {
    async list(skip) {
      const out = new Map<string, RemoteStat>();
      const walk = async (dir: string, prefix: string): Promise<void> => {
        const entries = await call<{ filename: string; attrs: { size: number; mtime: number; isDirectory(): boolean; isFile(): boolean } }[]>((cb) => sftp.readdir(dir, cb as never));
        for (const e of entries) {
          if (e.filename === '.' || e.filename === '..' || e.filename.startsWith(TMP_PREFIX)) continue;
          const rel = prefix ? `${prefix}/${e.filename}` : e.filename;
          if (skip(rel)) continue;
          if (e.attrs.isDirectory()) await walk(`${dir}/${e.filename}`, rel);
          else if (e.attrs.isFile()) out.set(rel, { size: e.attrs.size, mtime: e.attrs.mtime });
        }
      };
      try {
        await walk(root.replace(/\/+$/, '') || '/', '');
      } catch (e) {
        if (isMissing(e)) throw new Error(`서버에서 원격 루트 경로를 찾을 수 없습니다: ${root}`);
        throw e;
      }
      return out;
    },

    stat: (rel) => statAbs(abs(rel)),

    /** 임시 파일로 받은 뒤 이름을 바꾼다 (중간에 끊겨도 기존 파일이 깨지지 않는다) */
    async download(rel, dest) {
      await mkdir(dirname(dest), { recursive: true });
      const tmp = join(dirname(dest), tmpName());
      try {
        await call<void>((cb) => sftp.fastGet(abs(rel), tmp, cb as never));
        await rename(tmp, dest);
      } catch (e) {
        await rm(tmp, { force: true });
        throw e;
      }
    },

    /** 임시 이름으로 올린 뒤 이름을 바꾼다 (서버에서 반쯤 올라간 파일이 보이지 않게) */
    async upload(src, rel) {
      const final = abs(rel);
      await ensureDir(rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');
      const tmp = `${final.slice(0, final.lastIndexOf('/'))}/${tmpName()}`;
      try {
        await call<void>((cb) => sftp.fastPut(src, tmp, cb as never));
        try {
          await call<void>((cb) => sftp.rename(tmp, final, cb as never));
        } catch {
          // SFTP v3 rename은 기존 파일을 덮어쓰지 못하는 서버가 있어 지우고 다시 시도한다
          await call<void>((cb) => sftp.unlink(final, cb as never));
          await call<void>((cb) => sftp.rename(tmp, final, cb as never));
        }
      } catch (e) {
        await call<void>((cb) => sftp.unlink(tmp, cb as never)).catch(() => undefined);
        throw e;
      }
      const s = await statAbs(final);
      if (!s) throw new Error(`업로드 후 서버에서 파일을 찾을 수 없습니다: ${rel}`);
      return s;
    },

    close: () => conn.end(),
  };
}
