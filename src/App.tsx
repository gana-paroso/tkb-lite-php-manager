/**
 * 화면 전환(목록 → 상세 → 등록/수정, 설정, 최초 실행)과 공유 저장소 연결 상태 관리.
 * 작성일: 2026-12-15
 * 작성자: Claude
 */
import { useEffect, useState } from 'react';
import type { StoreStatus } from '../core/types';
import { api } from './api';
import { UpdateBanner } from './UpdateBanner';
import { LinkProject } from './views/LinkProject';
import { ProjectDetail } from './views/ProjectDetail';
import { ProjectForm } from './views/ProjectForm';
import { ProjectList } from './views/ProjectList';
import { Settings } from './views/Settings';
import { Welcome } from './views/Welcome';

export type View =
  | { n: 'list' }
  | { n: 'detail'; id: string }
  | { n: 'form'; id?: string }
  | { n: 'link'; id: string }
  | { n: 'settings' }
  | { n: 'welcome' };

export function App() {
  const [status, setStatus] = useState<StoreStatus | null>(null);
  const [view, setView] = useState<View>({ n: 'list' });

  // 앱 시작: 저장된 설정으로 공유 저장소에 연결한다. 설정이 없으면 최초 실행 화면
  useEffect(() => {
    void api.unlock().then((s) => {
      setStatus(s);
      if (s.state === 'unconfigured') setView({ n: 'welcome' });
    });
  }, []);

  if (!status) {
    return <div className="win"><div className="body"><main><p className="sub">공유 저장소에 연결하는 중…</p></main></div></div>;
  }

  // 화면을 옮길 때마다 연결 상태(프로젝트 수)를 새로 읽는다
  const go = (v: View) => {
    setView(v);
    void api.getStatus().then(setStatus);
  };
  const retry = async () => setStatus(await api.unlock());

  return (
    <div className="win">
      <UpdateBanner />
      <div className="body">
        {view.n === 'welcome' && <Welcome onDone={(s) => { setStatus(s); go({ n: 'list' }); }} />}
        {view.n === 'list' && <ProjectList status={status} onRetry={retry} go={go} />}
        {view.n === 'detail' && <ProjectDetail id={view.id} go={go} />}
        {view.n === 'form' && <ProjectForm id={view.id} go={go} />}
        {view.n === 'link' && <LinkProject id={view.id} go={go} />}
        {view.n === 'settings' && <Settings status={status} onStatus={setStatus} go={go} />}
      </div>
    </div>
  );
}
