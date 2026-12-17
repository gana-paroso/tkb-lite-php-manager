/**
 * 로컬 PHP 서버(`php -S`) 실행·중지와 포트 자동 선택.
 * 작성일: 2026-12-15
 * 작성자: Claude
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { connect, createServer } from 'node:net';
import { log } from './log';

/** 실제로 바인딩해 보아 비어 있는 포트인지 확인한다 (다른 프로그램이 쓰는 포트도 걸러진다) */
export function canBind(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
}

/**
 * 대역 안에서 비어 있는 포트를 고른다. 이전에 쓰던 포트가 대역 안이고 비어 있으면 우선한다.
 * @param skip 이미 시도해서 실패한 포트
 */
export async function pickPort(from: number, to: number, preferred: number | null, skip: Set<number> = new Set()): Promise<number> {
  const order: number[] = preferred && preferred >= from && preferred <= to ? [preferred] : [];
  for (let p = from; p <= to; p++) order.push(p);
  for (const p of order) if (!skip.has(p) && (await canBind(p))) return p;
  throw new Error(`${from}~${to} 범위에 사용할 수 있는 포트가 없습니다. 설정에서 포트 대역을 넓히세요.`);
}

/** 포트에 접속이 되는지 확인한다 */
function listening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = connect(port, '127.0.0.1');
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('error', () => resolve(false));
  });
}

export interface RunSpec {
  id: string;
  exe: string;
  docRoot: string;
  ini: string;
  /** PHP 확장 모듈 폴더 (실행 파일 옆 ext) */
  extDir: string;
  from: number;
  to: number;
  preferred: number | null;
  /** 라우터 스크립트 (있으면 php -S의 마지막 인자로 넘긴다. 예: TKB-lite의 dev-router.php) */
  router?: string;
}

/** 프로세스 트리를 종료한다 (Windows는 taskkill /T) */
function kill(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null) return;
  if (process.platform === 'win32') execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => undefined);
  else child.kill();
}

/** 프로젝트별 로그에 보관하는 최대 줄 수 (넘으면 오래된 줄부터 버린다) */
const LOG_MAX = 2000;

export function createRunner() {
  const procs = new Map<string, { port: number; child: ChildProcess }>();
  // 로그는 줄마다 번호(first + 위치)를 가져서, 화면이 "마지막으로 본 번호 이후"만 가져갈 수 있다
  const logs = new Map<string, { first: number; lines: string[] }>();

  function push(id: string, text: string): void {
    const l = logs.get(id) ?? { first: 0, lines: [] };
    logs.set(id, l);
    l.lines.push(text);
    // 오래된 줄을 버린 만큼 first를 올려야 줄 번호가 유지된다
    if (l.lines.length > LOG_MAX) { l.first += 1; l.lines.shift(); }
  }
  /** 앱이 남기는 안내 줄 (시각 포함) */
  function note(id: string, text: string): void {
    push(id, `[${new Date().toTimeString().slice(0, 8)}] [앱] ${text}`);
  }
  /** 프로세스 출력(청크)을 줄 단위로 로그에 넣는 함수. 줄 중간에서 끊긴 부분은 다음 청크와 이어 붙인다 */
  function sink(id: string): (d: Buffer) => void {
    let carry = '';
    return (d) => {
      const parts = (carry + d.toString()).split(/\r?\n/);
      carry = parts.pop() ?? '';
      for (const t of parts) if (t) push(id, t);
    };
  }

  /** 한 포트로 시작을 시도한다. 접속이 될 때까지 기다리고, 먼저 죽으면 stderr를 담아 실패시킨다 */
  function launch(spec: RunSpec, port: number): Promise<{ ok: true } | { ok: false; err: string }> {
    return new Promise((resolve) => {
      const child = spawn(spec.exe, ['-c', spec.ini, '-d', `extension_dir=${spec.extDir}`, '-S', `127.0.0.1:${port}`, '-t', spec.docRoot, ...(spec.router ? [spec.router] : [])], {
        cwd: spec.docRoot,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      note(spec.id, `서버 시작: ${spec.exe} -S 127.0.0.1:${port}`);
      child.stdout?.on('data', sink(spec.id));
      let err = '';
      let done = false;
      // php -S는 접근 로그도 stderr로 내므로, 파이프가 막히지 않게 계속 읽고 마지막 2KB만 보관한다
      const toLog = sink(spec.id);
      child.stderr?.on('data', (d: Buffer) => { err = (err + d.toString()).slice(-2048); toLog(d); });
      const finish = (r: { ok: true } | { ok: false; err: string }) => { if (!done) { done = true; resolve(r); } };
      child.once('error', (e) => finish({ ok: false, err: e.message }));
      child.once('exit', (code) => {
        note(spec.id, `서버 종료 (코드 ${code ?? '-'})`);
        if (procs.get(spec.id)?.child === child) procs.delete(spec.id);
        finish({ ok: false, err: err || '서버가 바로 종료되었습니다.' });
      });
      void (async () => {
        for (let i = 0; i < 50 && !done; i++) {
          if (await listening(port)) { procs.set(spec.id, { port, child }); return finish({ ok: true }); }
          await new Promise((r) => setTimeout(r, 100));
        }
        kill(child);
        finish({ ok: false, err: '서버가 시간 안에 시작되지 않았습니다.' });
      })();
    });
  }

  return {
    /** 프로젝트 서버를 시작하고 포트를 돌려준다. 이미 실행 중이면 그 포트 */
    async start(spec: RunSpec): Promise<number> {
      const cur = procs.get(spec.id);
      if (cur) return cur.port;
      const skip = new Set<number>();
      let last = '';
      // 바인딩 시험을 통과했는데도 실제 시작이 실패하면(와일드카드로 점유된 포트 등) 다음 포트로 재시도한다
      for (let i = 0; i < 5; i++) {
        const port = await pickPort(spec.from, spec.to, spec.preferred, skip);
        const r = await launch(spec, port);
        if (r.ok) {
          log.info('로컬 서버 시작', { id: spec.id, port });
          note(spec.id, `접속 가능: http://localhost:${port}`);
          return port;
        }
        last = r.err;
        if (!/listen|address|bind/i.test(r.err)) break;
        skip.add(port);
      }
      throw new Error(`로컬 서버를 시작하지 못했습니다. ${last.trim().split(/\r?\n/).pop() ?? ''}`);
    },
    stop(id: string): void {
      const p = procs.get(id);
      if (p) { kill(p.child); procs.delete(id); }
    },
    note,
    /** `after`번 줄 이후의 로그. total을 다음 호출의 after로 쓰면 새 줄만 받는다 */
    readLog(id: string, after: number): { total: number; lines: string[] } {
      const l = logs.get(id) ?? { first: 0, lines: [] };
      return { total: l.first + l.lines.length, lines: l.lines.slice(Math.max(0, after - l.first)) };
    },
    clearLog(id: string): void {
      const l = logs.get(id);
      if (l) { l.first += l.lines.length; l.lines = []; }
    },
    /** 실행 중인 프로젝트와 포트 */
    running: (): Record<string, number> => Object.fromEntries([...procs].map(([id, p]) => [id, p.port])),
    /** 앱 종료 시 모든 서버를 끈다 (남기면 포트가 계속 점유된다) */
    stopAll(): void {
      for (const p of procs.values()) kill(p.child);
      procs.clear();
    },
  };
}

export type Runner = ReturnType<typeof createRunner>;
