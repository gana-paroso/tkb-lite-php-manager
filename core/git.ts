/**
 * Git 상태 확인과 GitHub 로그인 도우미 (Windows, Git Credential Manager 기준).
 * 상태: Git 설치 여부, 로그인된 계정, TKB-lite 저장소를 읽을 수 있는지. 로그인은 새 cmd 창에서 한다.
 * 토큰은 읽지 않는다 (계정 이름만 조회). 로그인 자체는 GCM이 기본 브라우저로 진행한다.
 * 작성일: 2026-12-18
 * 작성자: Claude
 */
import { execFile, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GitStatus } from './types';

/** 명령 실행기. 시험에서는 가짜로 바꿔 끼운다 */
export type Run = (file: string, args: string[], env?: NodeJS.ProcessEnv) => Promise<{ code: number; stdout: string; stderr: string }>;

const run: Run = (file, args, env) => new Promise((resolve, reject) => {
  execFile(file, args, { timeout: 25_000, windowsHide: true, env: { ...process.env, ...env } }, (err, stdout, stderr) => {
    if (err && (err as NodeJS.ErrnoException).code === 'ENOENT') return reject(err);
    resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, stdout, stderr });
  });
});

/** PATH에 없을 때(방금 설치해서 실행 중인 앱이 모를 때)를 위한 기본 설치 위치 */
const GIT_FALLBACKS = ['C:\\Program Files\\Git\\cmd\\git.exe', `${process.env.LOCALAPPDATA ?? ''}\\Programs\\Git\\cmd\\git.exe`];

/** cmd 파일에 넣어도 안전한 주소만 허용한다 (& ^ % " 같은 cmd 특수문자 제외) */
export const SAFE_REPO = /^https:\/\/[A-Za-z0-9._~:/@+=-]+$/;

/** 로그인 창이 뜨지 않게 하는 설정 (상태 조회는 조용히 해야 한다) */
const QUIET = { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' };

/** 사용 가능한 git 실행 파일과 버전. 없으면 null */
async function findGit(r: Run, extra: string[]): Promise<{ exe: string; version: string } | null> {
  for (const exe of ['git', ...extra]) {
    try {
      const v = await r(exe, ['--version']);
      if (v.code === 0) return { exe, version: v.stdout.trim().replace(/^git version /, '') };
    } catch { /* 이 위치에는 없다 → 다음 후보 */ }
  }
  return null;
}

/**
 * 현재 상태를 조회한다. 저장소 접근은 로그인 창이 뜨지 않는 읽기 전용 조회(ls-remote)로 확인한다.
 * @param repo 확인할 저장소 주소 (비어 있으면 접근 확인은 건너뛴다)
 */
export async function gitStatus(repo: string, r: Run = run, fallbacks: string[] = GIT_FALLBACKS): Promise<GitStatus> {
  const git = await findGit(r, fallbacks);
  if (!git) return { state: 'no-git', version: '', accounts: [], message: 'Git이 설치되어 있지 않습니다. Git for Windows를 설치한 뒤 [상태 확인]을 누르세요.' };

  // 계정 목록: Git Credential Manager가 없거나 오래되어 명령이 없으면 gcm=false
  let accounts: string[] = [];
  let gcm = false;
  try {
    const l = await r(git.exe, ['credential-manager', 'github', 'list'], QUIET);
    gcm = l.code === 0;
    if (gcm) accounts = l.stdout.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  } catch { /* gcm=false */ }

  const base = { version: git.version, accounts };
  const url = repo.trim();
  if (!url) return { ...base, state: 'no-repo', message: '저장소 주소를 입력하면 접근 가능 여부를 확인합니다.' };
  if (!SAFE_REPO.test(url)) return { ...base, state: 'no-repo', message: '저장소 주소 형식이 올바르지 않습니다. https:// 로 시작하는 주소를 입력하세요.' };

  let ok = false;
  try { ok = (await r(git.exe, ['ls-remote', '--exit-code', '--', url, 'HEAD'], QUIET)).code === 0; } catch { /* 접근 불가로 처리 */ }
  if (ok) return { ...base, state: 'ok', message: '저장소에 접근할 수 있습니다.' };
  if (!gcm) return { ...base, state: 'no-gcm', message: 'Git Credential Manager를 쓸 수 없습니다. Git for Windows를 기본 옵션으로 설치했는지 확인하세요.' };
  if (accounts.length === 0) return { ...base, state: 'no-account', message: '로그인된 GitHub 계정이 없습니다. [깃 로그인]을 누르세요.' };
  return { ...base, state: 'denied', message: '로그인된 계정으로는 이 저장소를 읽을 수 없습니다. 권한이 있는 계정으로 다시 로그인하세요. (다른 계정으로 바꾸려면 먼저 git credential-manager github logout 계정이름)' };
}

/** 로그인 창에서 실행할 cmd 스크립트. 한글이 깨지지 않게 UTF-8 코드 페이지로 바꾼다 */
export function loginScript(gitExe: string, repo: string): string {
  if (!SAFE_REPO.test(repo)) throw new Error('저장소 주소에 사용할 수 없는 문자가 있습니다. https:// 로 시작하는 주소를 확인하세요.');
  return [
    '@echo off', 'chcp 65001 >nul', 'title tkb-lite-php manager - Git 로그인',
    `set "GIT=${gitExe}"`,
    'echo GitHub 로그인을 시작합니다. 브라우저 창이 열리면 저장소 접근 권한이 있는 계정으로 로그인하세요.', 'echo.',
    '"%GIT%" credential-manager github login --browser', 'echo.',
    'echo 저장소 접근을 확인합니다...',
    `"%GIT%" ls-remote --exit-code -- ${repo} HEAD >nul 2>&1`,
    'if errorlevel 1 (echo [실패] 이 계정으로는 저장소를 읽을 수 없습니다. 권한이 있는 계정으로 다시 로그인하세요.) else (echo [성공] 저장소에 접근할 수 있습니다.)',
    'echo.', 'echo 이 창을 닫고 앱 설정 화면에서 [상태 확인]을 누르세요.',
  ].join('\r\n') + '\r\n';
}

/**
 * 새 cmd 창에서 스크립트를 실행한다. 창은 결과를 볼 수 있게 열어 둔다(keepOpen=false는 시험용).
 * @param dir 스크립트 파일을 둘 폴더
 * @returns 만든 스크립트 경로
 */
export function openCmdWindow(script: string, dir: string, opts: { keepOpen?: boolean; minimized?: boolean } = {}): string {
  if (process.platform !== 'win32') throw new Error('Windows에서만 쓸 수 있습니다.');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'git-login.cmd');
  writeFileSync(file, script, 'utf8');
  const args = ['/d', '/c', 'start', 'tkb-lite-php manager', ...(opts.minimized ? ['/min'] : []), 'cmd.exe', opts.keepOpen === false ? '/c' : '/k', file];
  spawn('cmd.exe', args, { detached: true, stdio: 'ignore' }).unref();
  return file;
}

/** [깃 로그인]: git을 찾아 로그인 창을 띄운다 */
export async function gitLogin(repo: string, dir: string, r: Run = run): Promise<void> {
  const git = await findGit(r, GIT_FALLBACKS);
  if (!git) throw new Error('Git이 설치되어 있지 않습니다. Git for Windows를 먼저 설치하세요.');
  openCmdWindow(loginScript(git.exe, repo.trim()), dir);
}
