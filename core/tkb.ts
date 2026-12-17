/**
 * TKB-lite 최초 세팅: 사전 검사, GitHub clone, 설치 완료 판정.
 * 설치(DB 테이블·관리자 계정·config.php 생성, install.php 삭제, .git 교체)는 소스의 install.php가
 * 브라우저에서 직접 한다. 앱은 소스를 내려받고 로컬 서버를 띄워 주며, 끝났는지만 확인한다.
 * 작성일: 2026-12-17
 * 작성자: Claude
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { DbInfo, Project } from './types';

/** 재사용 모듈 저장소. 시험에서는 로컬 저장소로 바꿔 쓴다 */
/** 내려받을 저장소: 설정값(이 PC). PM_TKB_REPO는 자동 검증에서 임시 저장소를 쓰기 위한 재지정용 */
export const tkbRepo = (configured: string): string => process.env.PM_TKB_REPO || configured.trim();

/** 서버에 올리면 안 되는 파일 (저장소 안내 기준). TKB-lite 세팅 시 공유 제외 목록에 더한다 */
export const TKB_EXCLUDES = ['config/config.php', 'dev/**', 'README.md', 'dev-router.php', '.vscode/**', '.taste-skill/**'];

/** TKB-lite가 요구하는 최소 PHP */
const MIN_PHP: [number, number] = [8, 5];

/** "8.5.13" 같은 버전 라벨이 최소 버전 이상인지 */
export function phpAtLeast(version: string): boolean {
  const m = /^(\d+)\.(\d+)/.exec(version.trim());
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a > MIN_PHP[0] || (a === MIN_PHP[0] && b >= MIN_PHP[1]);
}

/** 설치 DB: 개발DB가 있으면 개발DB, 없거나 "운영DB와 같음"이면 운영DB */
export function tkbTarget(p: Project): { kind: 'dev' | 'prod'; db: DbInfo } {
  return !p.prodOnly && p.devDb?.host.trim() ? { kind: 'dev', db: p.devDb } : { kind: 'prod', db: p.prodDb };
}

/** 폴더가 없거나 숨김 파일까지 포함해 아무것도 없으면 true */
export async function isEmptyDir(dir: string): Promise<boolean> {
  try {
    return (await readdir(dir)).length === 0;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return true;
    throw e;
  }
}

/** git clone. 비공개 저장소라 이 PC의 git과 GitHub 로그인이 필요하다 */
export function gitClone(repo: string, dir: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile('git', ['clone', '--depth', '1', '--', repo, dir], { windowsHide: true, timeout: 180_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (err, _o, stderr) => {
      if (!err) return resolve();
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return reject(new Error('git이 설치되어 있지 않습니다. Git for Windows를 설치한 뒤 다시 시도하세요.'));
      const msg = stderr.trim().split(/\r?\n/).slice(-3).join(' ');
      reject(new Error(`소스를 내려받지 못했습니다. 저장소 접근 권한(GitHub 로그인)을 확인하세요. ${msg}`));
    });
  });
}

/** 설치 진행 상태: none=아직 내려받지 않음, pending=install.php가 남아 있음, done=설치 끝 */
export function installState(dir: string): 'none' | 'pending' | 'done' {
  if (existsSync(join(dir, 'install.php'))) return 'pending';
  return existsSync(join(dir, 'config', 'config.php')) ? 'done' : 'none';
}
