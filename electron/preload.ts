/**
 * 렌더러에 노출하는 최소 API. 서비스 호출과 대화상자 두 가지뿐이다.
 * 작성일: 2026-12-15
 * 작성자: Claude
 */
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('pm', {
  /** 서비스 함수 호출. 실패하면 원래 메시지를 담은 Error로 던진다 */
  async call(name: string, ...args: unknown[]): Promise<unknown> {
    const r = await ipcRenderer.invoke('svc', name, args);
    if (!r.ok) throw Object.assign(new Error(r.error.message), { name: r.error.name });
    return r.data;
  },
  openUrl: (url: string): Promise<void> => ipcRenderer.invoke('openUrl', url),
  pickFolder: (): Promise<string | null> => ipcRenderer.invoke('pickFolder'),
  pickFile: (): Promise<string | null> => ipcRenderer.invoke('pickFile'),
  appInfo: (): Promise<unknown> => ipcRenderer.invoke('appInfo'),
  checkUpdate: (): Promise<string> => ipcRenderer.invoke('updateCheck'),
  installUpdate: (): Promise<void> => ipcRenderer.invoke('updateInstall'),
  /** 업데이트 상태 변화를 구독한다. 돌려준 함수로 해제 */
  onUpdate: (cb: (s: unknown) => void): (() => void) => {
    const h = (_e: unknown, s: unknown) => cb(s);
    ipcRenderer.on('update', h);
    return () => { ipcRenderer.removeListener('update', h); };
  },
});
