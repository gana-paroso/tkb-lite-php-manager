/**
 * 테스트용 SFTP 서버 (ssh2 Server). 서버 쪽 폴더는 실제 디스크 폴더라서,
 * 테스트에서 fs로 직접 파일을 바꾸면 "디자이너가 서버에서 수정"을 흉내 낼 수 있다.
 * 작성일: 2026-12-15
 * 작성자: Claude
 */
import { closeSync, fstatSync, mkdirSync, openSync, readdirSync, readSync, renameSync, rmSync, statSync, unlinkSync, writeSync, existsSync, type Stats } from 'node:fs';
import { join } from 'node:path';
import { Server, utils } from 'ssh2';

const { STATUS_CODE, OPEN_MODE } = utils.sftp;

export interface TestServer {
  port: number;
  close(): Promise<void>;
}

/**
 * @param root 서버의 "/" 에 해당하는 디스크 폴더
 * @param strictRename true면 SFTP v3처럼 대상이 이미 있을 때 rename이 실패한다 (덮어쓰기 대체 경로 검증용)
 */
export async function startSftp(root: string, opts: { user: string; password: string; strictRename?: boolean }): Promise<TestServer> {
  const hostKey = utils.generateKeyPairSync('ed25519').private;
  const real = (p: string) => join(root, ...p.split('/').filter(Boolean));
  const attrsOf = (st: Stats) => ({ mode: st.mode, uid: 0, gid: 0, size: st.size, atime: Math.floor(st.atimeMs / 1000), mtime: Math.floor(st.mtimeMs / 1000) });

  const server = new Server({ hostKeys: [hostKey] }, (client) => {
    client.on('authentication', (ctx) => {
      if (ctx.method === 'password' && ctx.username === opts.user && ctx.password === opts.password) ctx.accept();
      else ctx.reject(['password']);
    });
    client.on('error', () => undefined);
    client.on('ready', () => {
      client.on('session', (accept) => {
        accept().on('sftp', (acceptSftp) => {
          const sftp = acceptSftp();
          const files = new Map<number, number>(); // 핸들 → fd
          const dirs = new Map<number, { path: string; done: boolean }>();
          let seq = 0;
          const newHandle = () => { const b = Buffer.alloc(4); b.writeUInt32BE(++seq); return { b, n: seq }; };
          const num = (h: Buffer) => h.readUInt32BE(0);
          const missing = (reqid: number) => sftp.status(reqid, STATUS_CODE.NO_SUCH_FILE);
          const guard = (reqid: number, fn: () => void) => {
            try { fn(); } catch (e) { sftp.status(reqid, (e as NodeJS.ErrnoException).code === 'ENOENT' ? STATUS_CODE.NO_SUCH_FILE : STATUS_CODE.FAILURE); }
          };

          sftp.on('REALPATH', (reqid, p) => sftp.name(reqid, [{ filename: p, longname: p, attrs: {} as never }]));
          sftp.on('STAT', (reqid, p) => guard(reqid, () => sftp.attrs(reqid, attrsOf(statSync(real(p))))));
          sftp.on('LSTAT', (reqid, p) => guard(reqid, () => sftp.attrs(reqid, attrsOf(statSync(real(p))))));
          sftp.on('FSTAT', (reqid, h) => guard(reqid, () => sftp.attrs(reqid, attrsOf(fstatSync(files.get(num(h))!)))));
          sftp.on('SETSTAT', (reqid) => sftp.status(reqid, STATUS_CODE.OK));
          sftp.on('FSETSTAT', (reqid) => sftp.status(reqid, STATUS_CODE.OK));
          sftp.on('MKDIR', (reqid, p) => guard(reqid, () => { mkdirSync(real(p)); sftp.status(reqid, STATUS_CODE.OK); }));
          sftp.on('REMOVE', (reqid, p) => guard(reqid, () => { unlinkSync(real(p)); sftp.status(reqid, STATUS_CODE.OK); }));
          sftp.on('RENAME', (reqid, from, to) => guard(reqid, () => {
            if (opts.strictRename && existsSync(real(to))) return sftp.status(reqid, STATUS_CODE.FAILURE);
            renameSync(real(from), real(to));
            sftp.status(reqid, STATUS_CODE.OK);
          }));
          sftp.on('OPEN', (reqid, p, flags) => guard(reqid, () => {
            const mode = flags & OPEN_MODE.WRITE ? (flags & OPEN_MODE.TRUNC ? 'w' : 'r+') : 'r';
            const h = newHandle();
            files.set(h.n, openSync(real(p), mode));
            sftp.handle(reqid, h.b);
          }));
          sftp.on('READ', (reqid, h, offset, length) => guard(reqid, () => {
            const buf = Buffer.alloc(length);
            const n = readSync(files.get(num(h))!, buf, 0, length, offset);
            if (n === 0) sftp.status(reqid, STATUS_CODE.EOF);
            else sftp.data(reqid, buf.subarray(0, n));
          }));
          sftp.on('WRITE', (reqid, h, offset, data) => guard(reqid, () => { writeSync(files.get(num(h))!, data, 0, data.length, offset); sftp.status(reqid, STATUS_CODE.OK); }));
          sftp.on('OPENDIR', (reqid, p) => guard(reqid, () => {
            if (!statSync(real(p)).isDirectory()) return missing(reqid);
            const h = newHandle();
            dirs.set(h.n, { path: p, done: false });
            sftp.handle(reqid, h.b);
          }));
          sftp.on('READDIR', (reqid, h) => guard(reqid, () => {
            const d = dirs.get(num(h))!;
            if (d.done) return sftp.status(reqid, STATUS_CODE.EOF);
            d.done = true;
            const names = readdirSync(real(d.path)).map((n) => ({ filename: n, longname: n, attrs: attrsOf(statSync(join(real(d.path), n))) }));
            if (names.length === 0) return sftp.status(reqid, STATUS_CODE.EOF);
            sftp.name(reqid, names);
          }));
          sftp.on('CLOSE', (reqid, h) => guard(reqid, () => {
            const n = num(h);
            if (files.has(n)) { closeSync(files.get(n)!); files.delete(n); }
            dirs.delete(n);
            sftp.status(reqid, STATUS_CODE.OK);
          }));
        });
      });
    });
  });

  await new Promise<void>((res) => server.listen(0, '127.0.0.1', res));
  const port = (server.address() as { port: number }).port;
  return {
    port,
    close: () => new Promise<void>((res) => { server.close(() => res()); }),
  };
}

/** 테스트 헬퍼: 서버 폴더에 파일을 직접 쓴다. mtimeSec를 주면 수정시각을 그 값으로 맞춘다 */
export function putServerFile(root: string, rel: string, content: string, mtimeSec?: number): void {
  const p = join(root, ...rel.split('/'));
  mkdirSync(join(p, '..'), { recursive: true });
  rmSync(p, { force: true });
  writeSyncFile(p, content);
  if (mtimeSec) utimes(p, mtimeSec);
}

import { utimesSync, writeFileSync } from 'node:fs';
const writeSyncFile = (p: string, c: string) => writeFileSync(p, c);
const utimes = (p: string, sec: number) => utimesSync(p, sec, sec);
