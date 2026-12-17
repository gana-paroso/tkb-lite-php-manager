/**
 * NAS(SMB) 로그인과 경로 접근 확인.
 * 공유 저장소와 PHP 루트가 같은 NAS 계정을 쓰므로, 연결 실패는 한 가지 오류로 다룬다.
 * 작성일: 2026-12-15
 * 작성자: Claude
 */
import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';

/** UNC 경로(\\서버\공유)인지 판별한다 */
export function isUnc(p: string): boolean {
  return p.startsWith('\\\\');
}

/** UNC 경로의 서버 부분 (\\서버\공유\폴더 → \\서버) */
export const serverOf = (p: string): string => /^\\\\[^\\]+/.exec(p)?.[0] ?? '';

/** UNC 경로의 공유 루트 (\\서버\공유\폴더 → \\서버\공유). 새로 만들 폴더가 아직 없어도 연결 여부를 볼 수 있다 */
export const shareOf = (p: string): string => /^\\\\[^\\]+\\[^\\]+/.exec(p)?.[0] ?? serverOf(p);

/**
 * `net use` 오류 메시지를 사용자용 한국어 안내로 바꾼다.
 * @param text net use의 stderr/stdout
 */
export function mapNetUseError(text: string): string {
  if (/\b1219\b/.test(text)) return '이미 같은 NAS에 다른 계정으로 연결되어 있습니다. Windows 탐색기의 연결을 끊고(net use * /delete) 다시 시도하세요.';
  if (/\b1326\b|\b86\b/.test(text)) return 'NAS 아이디 또는 비밀번호가 올바르지 않습니다.';
  if (/\b53\b|\b67\b|\b1203\b/.test(text)) return 'NAS를 찾을 수 없습니다. 서버 주소와 네트워크(VPN)를 확인하세요.';
  return 'NAS 연결에 실패했습니다: ' + text.trim().split(/\r?\n/)[0];
}

/**
 * NAS에 SMB 로그인한다. 셸을 거치지 않고 인자 배열로 실행한다.
 * shortcut: net use는 비밀번호가 명령줄 인자로 잠깐 노출됨, 문제 되면 cmdkey/WNetAddConnection2로 교체.
 * @param server 예: \\NAS
 */
export function nasLogin(server: string, user: string, password: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile('net', ['use', server, password, `/user:${user}`], { windowsHide: true }, (err, stdout, stderr) => {
      if (!err) return resolve();
      reject(new Error(mapNetUseError(`${stderr}\n${stdout}\n${err.message}`)));
    });
  });
}

/** 경로에 접근할 수 있는지 확인한다 */
export async function pathReachable(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}
