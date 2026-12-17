/**
 * PHP 버전 탐색·검증, 로컬 캐시 복사/비교, PC별 php.ini 생성.
 * 작성일: 2026-12-15
 * 작성자: Claude
 */
import { execFile } from 'node:child_process';
import { access, cp, mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';

export interface PhpDir {
  version: string;
  dir: string;
  exe: string;
}

/** 캐시 상태: none=없음, fresh=원본과 같음, stale=원본과 다름, unknown=원본(NAS)을 읽을 수 없음 */
export type CacheState = 'none' | 'fresh' | 'stale' | 'unknown';

/** 프로젝트에 입력된 버전 라벨이 경로로 쓰이므로, 경로 탈출 문자를 막는다 */
export function safeVersion(v: string): string {
  if (!/^[\w.-]+$/.test(v) || v === '.' || v === '..') throw new Error(`잘못된 PHP 버전 이름입니다: ${v}`);
  return v;
}

/** 비동기 존재 확인 (NAS가 끊겨도 이벤트 루프를 막지 않기 위해 동기 existsSync를 쓰지 않는다) */
export const exists = (p: string): Promise<boolean> => access(p).then(() => true, () => false);

/** NAS PHP 루트의 하위 폴더 중 php.exe가 있는 것을 버전 순으로 돌려준다 */
export async function findPhpDirs(root: string): Promise<PhpDir[]> {
  const out: PhpDir[] = [];
  for (const e of await readdir(root, { withFileTypes: true })) {
    if (!e.isDirectory() || !/^[\w.-]+$/.test(e.name)) continue;
    const dir = join(root, e.name);
    const exe = join(dir, 'php.exe');
    if (await exists(exe)) out.push({ version: e.name, dir, exe });
  }
  return out.sort((a, b) => a.version.localeCompare(b.version, undefined, { numeric: true }));
}

/** php 실행 실패 원인을 안내 문구로 바꾼다 (가장 흔한 원인은 VC++ 런타임 미설치) */
export function mapPhpError(err: { code?: unknown; killed?: boolean }): string {
  if (err.code === 3221225781) return '실행할 수 없습니다. Visual C++ 재배포 패키지(PHP 버전에 맞는 vs16/vs17)가 이 PC에 설치되어 있는지 확인하세요.';
  if (err.code === 'ENOENT') return 'php.exe를 찾을 수 없습니다.';
  if (err.killed) return '응답이 없습니다. NAS가 느리거나 연결이 끊겼을 수 있습니다. 로컬 캐시 사용을 검토하세요.';
  return `실행에 실패했습니다. (코드 ${String(err.code)})`;
}

/** `php -v`의 첫 줄을 돌려준다. 실패하면 안내 문구를 담은 예외 */
export function phpVersionInfo(exe: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(exe, ['-v'], { timeout: 20000, windowsHide: true }, (err, stdout) => {
      if (err) return reject(new Error(mapPhpError(err)));
      resolve(stdout.split(/\r?\n/)[0]);
    });
  });
}

interface Sig { n: number; size: number; mtime: number }

/** 폴더 전체의 파일 수·크기 합·최신 수정시각(초)을 센다 */
async function signature(dir: string, acc: Sig = { n: 0, size: 0, mtime: 0 }): Promise<Sig> {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) await signature(p, acc);
    else {
      const s = await stat(p);
      acc.n++;
      acc.size += s.size;
      acc.mtime = Math.max(acc.mtime, Math.floor(s.mtimeMs / 1000));
    }
  }
  return acc;
}

/** 캐시와 NAS 원본을 비교한다. 원본을 읽을 수 없으면 캐시가 있을 때만 unknown */
export async function cacheStatus(src: string, dst: string): Promise<CacheState> {
  if (!(await exists(join(dst, 'php.exe')))) return 'none';
  try {
    const [a, b] = await Promise.all([signature(src), signature(dst)]);
    return a.n === b.n && a.size === b.size && a.mtime === b.mtime ? 'fresh' : 'stale';
  } catch {
    return 'unknown';
  }
}

/**
 * NAS 원본을 로컬 캐시로 복사한다. 임시 폴더에 다 복사한 뒤 바꿔치기하므로
 * 복사 도중 NAS가 끊겨도 기존 캐시는 그대로 남는다.
 */
export async function copyCache(src: string, dst: string): Promise<void> {
  const tmp = `${dst}.tmp`;
  await rm(tmp, { recursive: true, force: true });
  await mkdir(dirname(dst), { recursive: true });
  try {
    await cp(src, tmp, { recursive: true, preserveTimestamps: true });
    await rm(dst, { recursive: true, force: true });
    await rename(tmp, dst);
  } catch (e) {
    await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'EBUSY' || code === 'EPERM') throw new Error('실행 중인 PHP가 있어 교체할 수 없습니다. 로컬 서버를 중지한 뒤 다시 시도하세요.');
    throw e;
  }
}

/** 버전 라벨의 "주.부"가 7.2 이상이면 확장 모듈 이름에 php_ 접두어가 필요 없다 */
function modernExt(version: string): boolean {
  const m = /^(\d+)\.(\d+)/.exec(version);
  return !m || +m[1] > 7 || (+m[1] === 7 && +m[2] >= 2);
}

/** 기본 php.ini 내용. 확장 모듈 표기는 PHP 버전에 맞춘다 */
export function defaultIni(version: string): string {
  const ext = (n: string) => (modernExt(version) ? `extension=${n}` : `extension=php_${n}.dll`);
  return [
    '; PHP Manager가 만든 이 PC 전용 php.ini 입니다. 자유롭게 수정하세요. (NAS 원본은 바뀌지 않습니다)',
    '; extension_dir은 실행할 때 앱이 지정하므로 여기에 적지 않아도 됩니다.',
    'date.timezone = Asia/Seoul',
    'display_errors = On',
    'error_reporting = E_ALL & ~E_DEPRECATED',
    ...['mysqli', 'mbstring', 'pdo_mysql', 'curl', 'openssl'].map(ext),
    '',
  ].join('\r\n');
}

/** PC별 php.ini 경로 (파일이 있는지는 보지 않는다) */
function iniFile(dataDir: string, version: string): string {
  return join(dataDir, 'ini', safeVersion(version), 'php.ini');
}

/** PC별 php.ini 경로를 돌려준다. 없으면 기본 내용으로 만든다 */
export function ensureIni(dataDir: string, version: string): string {
  const file = iniFile(dataDir, version);
  if (!existsSync(file)) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, defaultIni(version));
  }
  return file;
}

/** none=캐시에 php.ini 없음, created=새로 만듦, same=NAS 내용이 그대로라 건드리지 않음, replaced=NAS 내용으로 교체(이전 파일은 백업) */
export type IniApply = 'none' | 'created' | 'same' | 'replaced';

/**
 * NAS PHP 폴더의 php.ini(로컬 캐시로 복사된 것)를 이 PC 전용 php.ini에 반영한다.
 * - 이 PC 전용 파일이 없으면 NAS 내용으로 만든다.
 * - NAS의 php.ini 내용이 지난번에 반영한 것과 달라졌을 때만 교체한다(지난번 내용의 해시를 php.ini.src에 적어 둔다).
 *   다른 PHP 파일만 바뀐 업데이트에서는 이 PC에서 고친 php.ini를 건드리지 않는다.
 * - 교체 전에 기존 파일을 php.ini.bak-날짜로 보관한다. 이 PC에서 직접 고친 내용은 자동으로 합쳐지지 않는다.
 * 작성일: 2026-12-17
 * 작성자: Claude
 * @param cacheDir 이 버전의 로컬 캐시 폴더 (그 안의 php.ini가 NAS 원본 사본)
 */
export function applyIniFromCache(dataDir: string, version: string, cacheDir: string): IniApply {
  const src = join(cacheDir, 'php.ini');
  if (!existsSync(src)) return 'none';
  const body = readFileSync(src);
  const hash = createHash('sha256').update(body).digest('hex');
  const file = iniFile(dataDir, version);
  const mark = `${file}.src`;
  mkdirSync(dirname(file), { recursive: true });
  if (!existsSync(file)) {
    writeFileSync(file, body);
    writeFileSync(mark, hash);
    return 'created';
  }
  if (existsSync(mark) && readFileSync(mark, 'utf8').trim() === hash) return 'same';
  const same = readFileSync(file).equals(body);
  if (!same) {
    const t = new Date();
    const p = (n: number) => String(n).padStart(2, '0');
    copyFileSync(file, `${file}.bak-${t.getFullYear()}${p(t.getMonth() + 1)}${p(t.getDate())}-${p(t.getHours())}${p(t.getMinutes())}${p(t.getSeconds())}`);
    writeFileSync(file, body);
  }
  writeFileSync(mark, hash);
  return same ? 'same' : 'replaced';
}
