/**
 * 테스트용 임시 MariaDB 서버. 설치된 MariaDB의 실행 파일로 임시 데이터 폴더에 별도 인스턴스를 띄운다
 * (사용자가 쓰는 서비스에는 접속하지 않는다). 설치되어 있지 않으면 null을 돌려주고 호출한 쪽이 건너뛴다.
 * 작성일: 2026-12-15
 * 작성자: Claude
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { createConnection } from 'mysql2/promise';

export interface TestMariaDb {
  port: number;
  /** 루트로 SQL을 실행한다 (테스트 준비용) */
  sql(sql: string): Promise<void>;
  stop(): Promise<void>;
}

/** 설치된 MariaDB bin 폴더 (가장 최근 버전). 없으면 null */
function findBin(): string | null {
  const root = 'C:\\Program Files';
  if (!existsSync(root)) return null;
  const dirs = readdirSync(root).filter((n) => /^MariaDB \d/.test(n)).sort().reverse();
  return dirs.map((n) => join(root, n, 'bin')).find((b) => existsSync(join(b, 'mariadbd.exe'))) ?? null;
}

const freePort = () => new Promise<number>((res, rej) => {
  const s = createServer();
  s.listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => res(p)); });
  s.on('error', rej);
});

/**
 * 임시 서버를 시작한다.
 * @param dir 데이터 폴더를 만들 빈 폴더
 */
export async function startMariaDb(dir: string): Promise<TestMariaDb | null> {
  const bin = findBin();
  if (!bin) return null;
  const data = join(dir, 'mdb-data');
  execFileSync(join(bin, 'mariadb-install-db.exe'), [`--datadir=${data}`, '--silent'], { stdio: 'ignore' });
  const port = await freePort();
  // --skip-grant-tables: 이 임시 서버는 127.0.0.1에서만 열리고 테스트 후 삭제되므로 인증을 생략한다
  const child = spawn(join(bin, 'mariadbd.exe'), ['--no-defaults', `--datadir=${data}`, `--port=${port}`, '--bind-address=127.0.0.1', '--skip-grant-tables', '--skip-name-resolve', '--console'], { stdio: 'ignore' });
  const sql = async (q: string) => {
    const c = await createConnection({ host: '127.0.0.1', port, user: 'root', multipleStatements: true });
    try { await c.query(q); } finally { await c.end(); }
  };
  for (let i = 0; i < 80; i++) {
    try { await sql('SELECT 1'); break; } catch { await new Promise((r) => setTimeout(r, 250)); }
    if (i === 79) { child.kill(); throw new Error('임시 MariaDB가 시작되지 않았습니다.'); }
  }
  return {
    port, sql,
    async stop() {
      const exited = new Promise<void>((r) => child.once('exit', () => r()));
      child.kill();
      await exited;
      rmSync(data, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    },
  };
}
