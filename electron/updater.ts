/**
 * 자동 업데이트(GitHub Releases). 앱을 켠 5초 뒤와 이후 4시간마다 확인하고, 받는 것은 백그라운드로 한다.
 * 설치는 사용자가 "재시작하여 업데이트"를 누르거나 앱을 종료할 때 된다. 개발 실행(npm start)에서는 확인하지 않는다.
 * 트레이에 숨어 있는 앱은 시작 확인이 다시 일어나지 않으므로, 창을 다시 열 때 마지막 확인이 30분 넘었으면 한 번 더 확인한다.
 * 작성일: 2026-12-17
 * 작성자: Claude
 */
import { app } from 'electron';
import { autoUpdater } from 'electron-updater';
import { log } from '../core/log';

export type UpdateState =
  | { state: 'idle' }
  | { state: 'downloading'; version: string; percent: number }
  | { state: 'ready'; version: string };

let state: UpdateState = { state: 'idle' };
let lastCheck = 0;

const STALE_MS = 30 * 60 * 1000;

/** 확인을 시작한다. 실패(오프라인 등)는 로그만 남기고 조용히 넘어간다 */
function check(): Promise<void> {
  lastCheck = Date.now();
  return autoUpdater.checkForUpdates().then(() => undefined, (e: Error) => log.warn('업데이트 확인 실패', { error: e.message }));
}

/** 상태가 바뀔 때마다 onChange를 호출한다 */
export function initUpdater(onChange: (s: UpdateState) => void): void {
  if (!app.isPackaged) return;
  const set = (s: UpdateState) => { state = s; onChange(s); };
  autoUpdater.logger = { info: (m: unknown) => log.info(String(m)), warn: (m: unknown) => log.warn(String(m)), error: (m: unknown) => log.error(String(m)) };
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('update-available', (i) => { if (state.state !== 'ready') set({ state: 'downloading', version: i.version, percent: 0 }); });
  autoUpdater.on('download-progress', (p) => { if (state.state === 'downloading') set({ ...state, percent: Math.round(p.percent) }); });
  autoUpdater.on('update-downloaded', (i) => set({ state: 'ready', version: i.version }));
  setTimeout(() => void check(), 5000);
  setInterval(() => void check(), 4 * 60 * 60 * 1000);
}

export const getUpdateState = (): UpdateState => state;

/** 창을 다시 열 때: 마지막 확인이 30분 넘었으면 한 번 더 확인한다 */
export function recheckIfStale(): void {
  if (app.isPackaged && Date.now() - lastCheck > STALE_MS) void check();
}

/** 설정 화면의 "업데이트 확인" 버튼. 사용자에게 보여줄 한 줄 결과를 돌려준다 */
export async function checkNow(): Promise<string> {
  if (!app.isPackaged) return '개발 실행에서는 업데이트를 확인하지 않습니다.';
  if (state.state !== 'idle') return `새 버전 ${state.version}을(를) ${state.state === 'ready' ? '받았습니다. 재시작하면 설치됩니다.' : '받는 중입니다.'}`;
  lastCheck = Date.now();
  try {
    const r = await autoUpdater.checkForUpdates();
    return r?.isUpdateAvailable ? `새 버전 ${r.updateInfo.version}을(를) 받기 시작했습니다.` : '최신 버전입니다.';
  } catch (e) {
    const msg = (e as Error).message;
    log.warn('업데이트 확인 실패', { error: msg });
    return msg.includes('No published versions') ? '아직 공개된 새 버전이 없습니다.' : '업데이트를 확인하지 못했습니다. 인터넷 연결을 확인하세요.';
  }
}

/** 앱을 종료하고 새 버전으로 다시 시작한다 */
export const installUpdate = (): void => autoUpdater.quitAndInstall(true, true);
