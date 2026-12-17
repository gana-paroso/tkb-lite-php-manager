/**
 * 로컬 서버 실행 상태와 실행/중지/VSCode 열기 동작. 목록과 상세 화면이 함께 쓴다.
 * 작성일: 2026-12-15
 * 작성자: Claude
 */
import { useEffect, useState } from 'react';
import { api, openUrl } from './api';

export function useRun(onError: (msg: string) => void) {
  const [running, setRunning] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState('');
  const refresh = () => api.running().then(setRunning);
  useEffect(() => { void refresh(); }, []);

  /** 실행 중이면 중지, 아니면 실행하고 브라우저를 연다 */
  async function toggle(id: string) {
    setBusy(id);
    try {
      if (running[id]) await api.stopProject(id);
      else openUrl((await api.runProject(id)).url);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy('');
      await refresh();
    }
  }

  const code = (id: string) => api.openVscode(id).catch((e: Error) => onError(e.message));
  return { running, busy, toggle, code, refresh };
}
