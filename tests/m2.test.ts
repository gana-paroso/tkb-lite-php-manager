/**
 * M2 테스트: PHP 탐색·캐시·php.ini, 포트 선택, 로컬 서버 실행/중지, 서비스 연결.
 * 실제 PHP(C:\php\8.3)가 없으면 실행 테스트는 건너뛴다.
 * 작성일: 2026-12-15
 * 작성자: Claude
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyIniFromCache, cacheStatus, copyCache, defaultIni, ensureIni, findPhpDirs, mapPhpError, phpVersionInfo, safeVersion } from '../core/php';
import { canBind, createRunner, pickPort } from '../core/runner';
import { createServices } from '../core/services';

const REAL_PHP = 'C:\\php\\8.3\\php.exe';
const hasPhp = existsSync(REAL_PHP);

let tmp: string;
beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), 'pm-m2-')); });
// taskkill은 비동기라 PHP 프로세스가 잠시 폴더를 잡고 있을 수 있어 재시도한다
afterEach(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));

/** php.exe 하나만 있는 가짜 PHP 폴더 (실행하지 않는 테스트용) */
function fakePhp(root: string, version: string, body = 'x'): string {
  const dir = join(root, version);
  mkdirSync(join(dir, 'ext'), { recursive: true });
  writeFileSync(join(dir, 'php.exe'), body);
  writeFileSync(join(dir, 'ext', 'a.dll'), 'dll');
  return dir;
}

describe('php 탐색·캐시', () => {
  it('php.exe가 있는 하위 폴더만 버전 순으로 찾는다', async () => {
    fakePhp(tmp, '8.2'); fakePhp(tmp, '5.4'); fakePhp(tmp, '8.10');
    mkdirSync(join(tmp, 'docs'));
    expect((await findPhpDirs(tmp)).map((d) => d.version)).toEqual(['5.4', '8.2', '8.10']);
  });

  it('버전 이름의 경로 탈출을 막는다', () => {
    expect(safeVersion('8.1')).toBe('8.1');
    for (const bad of ['..', '../x', 'a\\b', '', 'a b']) expect(() => safeVersion(bad)).toThrow();
  });

  it('캐시 상태: 없음 → 복사 후 최신 → 원본 변경 시 다름', async () => {
    const src = fakePhp(join(tmp, 'nas'), '8.1');
    const dst = join(tmp, 'cache', '8.1');
    expect(await cacheStatus(src, dst)).toBe('none');
    await copyCache(src, dst);
    expect(await cacheStatus(src, dst)).toBe('fresh');
    writeFileSync(join(src, 'ext', 'new.dll'), 'added');
    expect(await cacheStatus(src, dst)).toBe('stale');
    await copyCache(src, dst); // 다시 복사하면 최신, 임시 폴더는 남지 않는다
    expect(await cacheStatus(src, dst)).toBe('fresh');
    expect(existsSync(`${dst}.tmp`)).toBe(false);
  });

  it('복사에 실패하면 기존 캐시가 그대로 남는다', async () => {
    const src = fakePhp(join(tmp, 'nas'), '8.1');
    const dst = join(tmp, 'cache', '8.1');
    await copyCache(src, dst);
    await expect(copyCache(join(tmp, 'nas', 'missing'), dst)).rejects.toThrow();
    expect(existsSync(join(dst, 'php.exe'))).toBe(true);
  });

  it('원본을 읽을 수 없으면 캐시 상태는 unknown', async () => {
    const src = fakePhp(join(tmp, 'nas'), '8.1');
    const dst = join(tmp, 'cache', '8.1');
    await copyCache(src, dst);
    expect(await cacheStatus(join(tmp, 'gone'), dst)).toBe('unknown');
  });

  it('php.ini는 버전에 맞는 확장 표기로 만들고 기존 파일은 덮어쓰지 않는다', () => {
    expect(defaultIni('8.1')).toContain('extension=mysqli');
    expect(defaultIni('5.4')).toContain('extension=php_mysqli.dll');
    const f = ensureIni(tmp, '8.1');
    writeFileSync(f, '; 내가 수정함');
    expect(ensureIni(tmp, '8.1')).toBe(f);
    expect(readFileSync(f, 'utf8')).toBe('; 내가 수정함');
  });

  it('NAS php.ini 반영: 없으면 만들고, NAS 내용이 바뀐 때만 백업 후 교체한다', () => {
    const cache = join(tmp, 'c', '8.5');
    const pc = join(tmp, 'pcdata');
    mkdirSync(cache, { recursive: true });
    expect(applyIniFromCache(pc, '8.5', cache)).toBe('none');           // 캐시에 php.ini가 없으면 아무것도 안 함
    expect(existsSync(join(pc, 'ini'))).toBe(false);

    writeFileSync(join(cache, 'php.ini'), 'output_buffering = 4096\r\n');
    expect(applyIniFromCache(pc, '8.5', cache)).toBe('created');
    const f = join(pc, 'ini', '8.5', 'php.ini');
    expect(readFileSync(f, 'utf8')).toBe('output_buffering = 4096\r\n');

    writeFileSync(f, '; 이 PC에서 고침');                                   // 같은 NAS 내용이면 PC 파일을 건드리지 않는다
    expect(applyIniFromCache(pc, '8.5', cache)).toBe('same');
    expect(readFileSync(f, 'utf8')).toBe('; 이 PC에서 고침');

    writeFileSync(join(cache, 'php.ini'), 'output_buffering = 65536\r\n'); // NAS가 바뀌면 백업 후 교체
    expect(applyIniFromCache(pc, '8.5', cache)).toBe('replaced');
    expect(readFileSync(f, 'utf8')).toBe('output_buffering = 65536\r\n');
    const baks = readdirSync(join(pc, 'ini', '8.5')).filter((n) => n.startsWith('php.ini.bak-'));
    expect(baks).toHaveLength(1);
    expect(readFileSync(join(pc, 'ini', '8.5', baks[0]), 'utf8')).toBe('; 이 PC에서 고침');
    expect(applyIniFromCache(pc, '8.5', cache)).toBe('same');            // 다시 반영해도 변화 없음
  });

  it('표식이 없는 기존 php.ini는 첫 반영 때 백업 후 교체한다', () => {
    const cache = join(tmp, 'c2', '8.5');
    const pc = join(tmp, 'pcdata2');
    mkdirSync(cache, { recursive: true });
    writeFileSync(join(cache, 'php.ini'), 'extension=fileinfo\r\n');
    const f = ensureIni(pc, '8.5');                                      // 예전 앱이 만든 기본 php.ini
    expect(applyIniFromCache(pc, '8.5', cache)).toBe('replaced');
    expect(readFileSync(f, 'utf8')).toBe('extension=fileinfo\r\n');
    expect(readdirSync(join(pc, 'ini', '8.5')).some((n) => n.startsWith('php.ini.bak-'))).toBe(true);
  });

  it('VC++ 런타임 없음 오류를 안내한다', () => {
    expect(mapPhpError({ code: 3221225781 })).toContain('Visual C++');
    expect(mapPhpError({ code: 'ENOENT' })).toContain('찾을 수 없');
  });
});

describe('포트 선택', () => {
  /** 포트를 직접 점유한다 */
  const hold = (port: number) => new Promise<() => Promise<void>>((res) => {
    const s = createServer();
    s.listen(port, '127.0.0.1', () => res(() => new Promise<void>((r) => s.close(() => r()))));
  });

  it('점유된 포트는 건너뛰고, 이전 포트가 비어 있으면 우선한다', async () => {
    const base = 18000 + Math.floor(Math.random() * 500);
    const release = await hold(base);
    try {
      expect(await canBind(base)).toBe(false);
      expect(await pickPort(base, base + 5, null)).toBe(base + 1);
      expect(await pickPort(base, base + 5, base + 3)).toBe(base + 3);
      expect(await pickPort(base, base + 5, base)).toBe(base + 1); // 이전 포트가 점유됐으면 새로 잡는다
      expect(await pickPort(base, base + 5, base + 50)).toBe(base + 1); // 대역 밖 이전 포트는 무시
    } finally { await release(); }
  });

  it('대역에 빈 포트가 없으면 오류', async () => {
    const base = 18600 + Math.floor(Math.random() * 300);
    const release = await hold(base);
    try { await expect(pickPort(base, base, null)).rejects.toThrow('사용할 수 있는 포트'); } finally { await release(); }
  });
});

describe.skipIf(!hasPhp)('실제 PHP 실행', () => {
  it('php -v 로 버전을 확인한다', async () => {
    expect(await phpVersionInfo(REAL_PHP)).toMatch(/^PHP 8\.3/);
  });

  it('두 프로젝트를 동시에 실행하면 서로 다른 포트이고, 응답하며, 중지하면 포트가 풀린다', async () => {
    const runner = createRunner();
    const roots = ['a', 'b'].map((n) => { const d = join(tmp, n); mkdirSync(d); writeFileSync(join(d, 'index.php'), `<?php echo "hello-${n}-" . PHP_VERSION;`); return d; });
    const ini = ensureIni(tmp, '8.3');
    const spec = (id: string, docRoot: string) => ({ id, exe: REAL_PHP, docRoot, ini, extDir: 'C:\\php\\8.3\\ext', from: 18900, to: 18999, preferred: null });
    try {
      const [pa, pb] = [await runner.start(spec('a', roots[0])), await runner.start(spec('b', roots[1]))];
      expect(pa).not.toBe(pb);
      expect(await runner.start(spec('a', roots[0]))).toBe(pa); // 이미 실행 중이면 같은 포트
      expect(await (await fetch(`http://localhost:${pa}/`)).text()).toContain('hello-a-8.3');
      expect(await (await fetch(`http://localhost:${pb}/`)).text()).toContain('hello-b-8.3');
      expect(runner.running()).toEqual({ a: pa, b: pb });
      runner.stop('a');
      for (let i = 0; i < 30 && !(await canBind(pa)); i++) await new Promise((r) => setTimeout(r, 100));
      expect(await canBind(pa)).toBe(true);
    } finally { runner.stopAll(); }
    // 두 서버가 모두 내려갔는지(포트 해제) 확인한 뒤 끝낸다. 남아 있으면 임시 폴더를 지울 수 없다
    for (const p of [18900, 18901]) for (let i = 0; i < 30 && !(await canBind(p)); i++) await new Promise((r) => setTimeout(r, 100));
    expect(await canBind(18900) && await canBind(18901)).toBe(true);
  }, 30000);
});

describe.skipIf(!hasPhp)('구동 로그', () => {
  it('시작 안내·접근 로그·PHP 오류를 줄 번호와 함께 모으고, 지우기와 이어받기가 동작한다', async () => {
    const runner = createRunner();
    const root = join(tmp, 'logsite'); mkdirSync(root);
    writeFileSync(join(root, 'index.php'), '<?php echo "ok";');
    writeFileSync(join(root, 'bad.php'), '<?php undefined_fn_xyz();');
    const spec = { id: 'L', exe: REAL_PHP, docRoot: root, ini: ensureIni(tmp, '8.3'), extDir: 'C:\\php\\8.3\\ext', from: 18950, to: 18999, preferred: null };
    try {
      const port = await runner.start(spec);
      await fetch(`http://localhost:${port}/`);
      await fetch(`http://localhost:${port}/bad.php`);
      let all = { total: 0, lines: [] as string[] };
      for (let i = 0; i < 30 && !all.lines.some((t) => t.includes('undefined_fn_xyz')); i++) { await new Promise((r) => setTimeout(r, 100)); all = runner.readLog('L', 0); }
      const text = all.lines.join('\n');
      expect(text).toContain('[앱] 서버 시작');
      expect(text).toContain(`접속 가능: http://localhost:${port}`);
      expect(text).toMatch(/\[200\]: GET \//); // php -S 접근 로그
      expect(text).toContain('Call to undefined function undefined_fn_xyz()'); // PHP 오류
      expect(runner.readLog('L', all.total).lines).toEqual([]); // 이미 본 줄은 다시 주지 않는다
      runner.clearLog('L');
      expect(runner.readLog('L', 0).lines).toEqual([]);
      runner.note('L', '확인');
      expect(runner.readLog('L', all.total).lines).toHaveLength(1);
    } finally { runner.stopAll(); }
    for (let i = 0; i < 30 && !(await canBind(18950)); i++) await new Promise((r) => setTimeout(r, 100));
  }, 30000);

  it('로그는 최대 2000줄만 보관하고 줄 번호는 이어진다', () => {
    const runner = createRunner();
    for (let i = 0; i < 2105; i++) runner.note('X', `n${i}`);
    const r = runner.readLog('X', 0);
    expect(r.total).toBe(2105);
    expect(r.lines).toHaveLength(2000);
    expect(r.lines[0]).toContain('n105');
    expect(runner.readLog('X', 2100).lines).toHaveLength(5);
  });
});

describe('services (M2)', () => {
  const vault = { enc: (s: string) => 'ENC:' + s, dec: (s: string) => s.slice(4) };
  const nas = { server: '', user: '', password: '' };

  it('포트 대역·캐시 설정 저장과 검증', async () => {
    const svc = createServices(tmp, vault);
    expect(svc.getSettings()).toMatchObject({ portFrom: 8001, portTo: 8999 });
    await svc.saveSettings({ portFrom: 9000, portTo: 9100 });
    expect(svc.getSettings()).toMatchObject({ portFrom: 9000, portTo: 9100 });
    await expect(svc.saveSettings({ portFrom: 9200, portTo: 9100 })).rejects.toThrow('포트 대역');
    await expect(svc.saveSettings({ portFrom: 80 })).rejects.toThrow('포트 대역');
  });

  it('PHP 목록·캐시 복사·NAS 단절 시 캐시로 실행 가능한 버전 표시', async () => {
    const phpRoot = join(tmp, 'nasphp');
    fakePhp(phpRoot, '8.1'); fakePhp(phpRoot, '5.4');
    const svc = createServices(join(tmp, 'pc'), vault);
    await svc.createStore({ storePath: join(tmp, 'share'), nas, masterPassword: 'm' });
    await svc.setPhpRoot(phpRoot);
    let list = await svc.listPhp();
    expect(list.nasOk).toBe(true);
    expect(list.rows.map((r) => [r.version, r.cache])).toEqual([['5.4', 'none'], ['8.1', 'none']]);
    expect(await svc.syncPhpCache('8.1')).toBe('none');                  // fakePhp에는 php.ini가 없다
    expect((await svc.listPhp()).rows.find((r) => r.version === '8.1')?.cache).toBe('fresh');
    writeFileSync(join(phpRoot, '8.1', 'php.ini'), 'output_buffering = 65536\r\n');
    expect((await svc.listPhp()).rows.find((r) => r.version === '8.1')?.cache).toBe('stale');
    expect(await svc.syncPhpCache('8.1')).toBe('created');               // NAS php.ini → 이 PC 전용 php.ini
    expect(readFileSync(join(tmp, 'pc', 'ini', '8.1', 'php.ini'), 'utf8')).toBe('output_buffering = 65536\r\n');
    await expect(svc.syncPhpCache('../x')).rejects.toThrow('잘못된 PHP 버전');

    rmSync(phpRoot, { recursive: true }); // NAS 단절
    list = await svc.listPhp();
    expect(list.nasOk).toBe(false);
    expect(list.rows).toEqual([{ version: '8.1', source: '', cache: 'unknown' }]);
  });

  it('VSCode 경로 미지정·작업폴더 미지정 오류 안내', async () => {
    const svc = createServices(tmp, vault);
    expect(() => svc.openVscode('3f9c1a2b-0000-4000-8000-000000000001')).toThrow('VSCode 경로');
    expect(() => svc.openIni('8.1')).toThrow('VSCode 경로');
  });

  it.skipIf(!hasPhp)('프로젝트 실행: 작업폴더의 PHP를 NAS/캐시에서 찾아 띄우고 마지막 포트를 기억한다', async () => {
    const phpRoot = join(tmp, 'nasphp');
    mkdirSync(phpRoot);
    const svc = createServices(join(tmp, 'pc'), vault);
    await svc.createStore({ storePath: join(tmp, 'share'), nas, masterPassword: 'm' });
    await svc.setPhpRoot(phpRoot);
    const p = svc.newProject();
    const saved = await svc.saveProject({
      ...p, name: 'T', phpVersion: '8.3',
      sftp: { host: 'h', port: 22, user: 'u', password: '' }, prodDb: { host: 'h', port: 3306, user: 'u', password: '', name: 'd' }, prodOnly: true,
    });
    const work = join(tmp, 'work');
    await svc.setLocalPath(saved.id, work);
    writeFileSync(join(work, 'index.php'), '<?php echo "ok-" . PHP_MAJOR_VERSION;');
    await svc.saveSettings({ portFrom: 19100, portTo: 19200, cacheDir: join(tmp, 'cache') });
    // 캐시에 실제 PHP를 두고 NAS(phpRoot)는 비워 둔다 → "NAS 끊김, 로컬 캐시로 실행"
    mkdirSync(join(tmp, 'cache'), { recursive: true });
    await copyCache('C:\\php\\8.3', join(tmp, 'cache', '8.3'));
    try {
      const r = await svc.runProject(saved.id);
      expect(r.port).toBeGreaterThanOrEqual(19100);
      expect(await (await fetch(r.url)).text()).toBe('ok-8');
      expect(svc.running()).toEqual({ [saved.id]: r.port });
      expect(svc.getLocal(saved.id).lastPort).toBe(r.port);
      svc.stopProject(saved.id);
    } finally { svc.shutdown(); }
  }, 60000);

  // NAS(UNC)의 PHP는 확장 모듈을 못 불러오므로 "내려받기" 후에만 실행된다 (이 PC의 관리 공유로 NAS를 흉내)
  it.skipIf(!existsSync('\\\\127.0.0.1\\C$\\php\\8.3\\php.exe'))('내려받기 전에는 실행 불가, 내려받은 뒤에는 확장 모듈이 동작한다', async () => {
    const svc = createServices(join(tmp, 'pc'), vault);
    await svc.createStore({ storePath: join(tmp, 'share'), nas, masterPassword: 'm' });
    await svc.setPhpRoot('\\\\127.0.0.1\\C$\\php');
    const saved = await svc.saveProject({
      ...svc.newProject(), name: 'T', phpVersion: '8.3',
      sftp: { host: 'h', port: 22, user: 'u', password: '' }, prodDb: { host: 'h', port: 3306, user: 'u', password: '', name: 'd' }, prodOnly: true,
    });
    const work = join(tmp, 'work');
    await svc.setLocalPath(saved.id, work);
    writeFileSync(join(work, 'index.php'), '<?php echo function_exists("mb_internal_encoding") ? "mb-ok" : "mb-missing";');
    await svc.saveSettings({ portFrom: 19300, portTo: 19400, cacheDir: join(tmp, 'cache2') });
    // 내려받기 전: NAS에 있어도 실행하지 않고 안내한다
    await expect(svc.runProject(saved.id)).rejects.toThrow('내려받기');
    expect((await svc.listPhp()).rows.find((r) => r.version === '8.3')?.cache).toBe('none');
    await svc.syncPhpCache('8.3');
    expect((await svc.listPhp()).rows.find((r) => r.version === '8.3')?.cache).toBe('fresh');
    try {
      const r = await svc.runProject(saved.id);
      expect(await (await fetch(r.url)).text()).toBe('mb-ok');
      svc.stopProject(saved.id);
    } finally { svc.shutdown(); }
  }, 120000);
});
