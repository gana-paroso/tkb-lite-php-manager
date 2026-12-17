/**
 * 작업자 PC 전용 설정 저장소 (settings.json).
 * 비밀번호는 Vault(Electron safeStorage = Windows DPAPI)로 암호화해서 저장한다.
 * 작성일: 2026-12-15
 * 작성자: Claude
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { log } from './log';
import type { Settings } from './types';

/** 비밀 문자열 암·복호화 어댑터. 앱에서는 safeStorage, 테스트에서는 단순 변환을 주입한다 */
export interface Vault {
  enc(plain: string): string;
  dec(cipher: string): string;
}

/** 디스크에 저장되는 형태 (비밀번호는 암호문) */
interface Stored {
  storePath: string;
  nas: { server: string; user: string; passwordEnc: string };
  masterPasswordEnc: string;
  vscodePath: string;
  userName: string;
  portFrom: number;
  portTo: number;
  cacheDir: string;
  tkbRepo: string;
}

/**
 * 설정 저장소를 만든다.
 * @param dir 앱 데이터 폴더 (%APPDATA%\php-manager)
 * @param vault 비밀 문자열 암·복호화 어댑터
 */
export function createSettingsStore(dir: string, vault: Vault) {
  const file = join(dir, 'settings.json');

  const empty = (): Stored => ({
    storePath: '',
    nas: { server: '', user: '', passwordEnc: '' },
    masterPasswordEnc: '',
    vscodePath: '',
    userName: userInfo().username, // 이력의 작업자 이름 기본값: Windows 계정명
    portFrom: 8001,
    portTo: 8999,
    cacheDir: join(dir, 'phpcache'),
    tkbRepo: '',
  });

  function readStored(): Stored {
    if (!existsSync(file)) return empty();
    return { ...empty(), ...JSON.parse(readFileSync(file, 'utf8')) };
  }

  /**
   * 암호문을 복호화한다. Windows 계정/암호화 키가 바뀌어 복호화할 수 없으면 빈 값으로 취급한다.
   * 예외를 그대로 던지면 앱이 시작 화면에서 멈추므로, 사용자가 비밀번호를 다시 입력하도록 유도한다.
   */
  function open(cipher: string): string {
    if (!cipher) return '';
    try {
      return vault.dec(cipher);
    } catch {
      log.warn('저장된 비밀번호를 복호화할 수 없어 비워 둡니다');
      return '';
    }
  }

  return {
    /** 설정을 읽어 비밀번호를 복호화해 돌려준다 */
    load(): Settings {
      const s = readStored();
      return {
        storePath: s.storePath,
        nas: { server: s.nas.server, user: s.nas.user, password: open(s.nas.passwordEnc) },
        masterPassword: open(s.masterPasswordEnc),
        vscodePath: s.vscodePath,
        userName: s.userName,
        portFrom: s.portFrom,
        portTo: s.portTo,
        cacheDir: s.cacheDir,
        tkbRepo: s.tkbRepo,
      };
    },

    /** 설정 전체를 저장한다 */
    save(v: Settings): void {
      const s: Stored = {
        storePath: v.storePath,
        nas: { server: v.nas.server, user: v.nas.user, passwordEnc: v.nas.password ? vault.enc(v.nas.password) : '' },
        masterPasswordEnc: v.masterPassword ? vault.enc(v.masterPassword) : '',
        vscodePath: v.vscodePath,
        userName: v.userName,
        portFrom: v.portFrom,
        portTo: v.portTo,
        cacheDir: v.cacheDir,
        tkbRepo: v.tkbRepo,
      };
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(s, null, 2));
    },
  };
}

export type SettingsStore = ReturnType<typeof createSettingsStore>;
