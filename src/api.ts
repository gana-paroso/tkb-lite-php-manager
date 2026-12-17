/**
 * 렌더러에서 메인 프로세스 서비스를 부르는 얇은 래퍼. 타입은 core/services에서 가져온다.
 * 작성일: 2026-12-15
 * 작성자: Claude
 */
import type { Services } from '../core/services';
import type { UpdateState } from '../electron/updater';

export type { UpdateState };
export interface AppInfo { version: string; update: UpdateState }

declare global {
  interface Window {
    pm: {
      call(name: string, ...args: unknown[]): Promise<unknown>;
      openUrl(url: string): Promise<void>;
      pickFolder(): Promise<string | null>;
      pickFile(): Promise<string | null>;
      appInfo(): Promise<AppInfo>;
      checkUpdate(): Promise<string>;
      installUpdate(): Promise<void>;
      onUpdate(cb: (s: UpdateState) => void): () => void;
    };
  }
}

/** 동기 함수도 IPC를 거치면 Promise가 되므로 반환 타입을 모두 Promise로 맞춘다 */
type Api = { [K in keyof Services]: (...a: Parameters<Services[K]>) => Promise<Awaited<ReturnType<Services[K]>>> };

export const api = new Proxy({}, {
  get: (_t, name) => (...args: unknown[]) => window.pm.call(String(name), ...args),
}) as Api;

export const openUrl = (url: string) => window.pm.openUrl(url);

export const pick = {
  folder: () => window.pm.pickFolder(),
  file: () => window.pm.pickFile(),
};
