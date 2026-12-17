/**
 * 공유 저장소 암호화. Node 내장 crypto만 사용한다 (scrypt 키 파생 + AES-256-GCM).
 * 작성일: 2026-12-15
 * 작성자: Claude
 */
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';

/** 암호문 봉투. 모든 값은 base64 */
export interface Envelope {
  v: 1;
  iv: string;
  tag: string;
  data: string;
}

/**
 * 저장소 단위 salt를 새로 만든다.
 * @returns base64 salt
 */
export function newSalt(): string {
  return randomBytes(16).toString('base64');
}

/**
 * 마스터 비밀번호에서 256비트 키를 파생한다. 저장소를 열 때 한 번만 호출한다(scrypt는 의도적으로 느림).
 * @param password 마스터 비밀번호
 * @param saltB64 저장소 salt(base64)
 */
export function deriveKey(password: string, saltB64: string): Buffer {
  // N=2^15, r=8 → 약 32MB 메모리. 기본 maxmem(32MB)을 넘으므로 여유 있게 지정한다.
  return scryptSync(password, Buffer.from(saltB64, 'base64'), 32, { N: 32768, r: 8, p: 1, maxmem: 128 * 1024 * 1024 });
}

/**
 * AES-256-GCM으로 암호화한다. 매번 새 IV를 쓴다.
 * @param key deriveKey 결과
 * @param plain 평문
 */
export function encrypt(key: Buffer, plain: string | Buffer): Envelope {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([c.update(plain), c.final()]);
  return { v: 1, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
}

/**
 * 복호화한다. 키가 틀리거나 데이터가 변조되면 예외가 발생한다(GCM 인증 실패).
 * @param key deriveKey 결과
 * @param env encrypt 결과
 */
export function decrypt(key: Buffer, env: Envelope): Buffer {
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(env.iv, 'base64'));
  d.setAuthTag(Buffer.from(env.tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(env.data, 'base64')), d.final()]);
}
