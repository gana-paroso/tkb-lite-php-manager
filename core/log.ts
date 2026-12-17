/**
 * 파일 로거. console.* 대신 이 모듈만 사용한다.
 * 작성일: 2026-12-15
 * 작성자: Claude
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

let logDir: string | null = null;

/** 비밀번호류 키 이름 (대소문자 무시) */
const SECRET_KEY = /pass|pw|secret|token/i;

/**
 * 로그 폴더를 지정한다. 지정 전에는 로그를 남기지 않는다(테스트 등).
 * @param dir 로그를 쓸 폴더
 */
export function initLog(dir: string): void {
  mkdirSync(dir, { recursive: true });
  logDir = dir;
}

/**
 * 객체 안의 비밀번호류 값을 가린 사본을 만든다.
 * @param value 로그에 남길 값
 */
export function maskSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(maskSecrets);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEY.test(k) ? '***' : maskSecrets(v);
    }
    return out;
  }
  return value;
}

function write(level: string, msg: string, meta?: unknown): void {
  if (!logDir) return;
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  const line = `${now.toISOString()} [${level}] ${msg}${meta === undefined ? '' : ' ' + JSON.stringify(maskSecrets(meta))}\n`;
  try {
    appendFileSync(join(logDir, `app-${day}.log`), line);
  } catch {
    // 로그 기록 실패가 앱 동작을 막으면 안 되므로 무시한다
  }
}

export const log = {
  info: (msg: string, meta?: unknown) => write('INFO', msg, meta),
  warn: (msg: string, meta?: unknown) => write('WARN', msg, meta),
  error: (msg: string, meta?: unknown) => write('ERROR', msg, meta),
};
