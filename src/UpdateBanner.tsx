/**
 * 자동 업데이트 안내 배너: 새 버전을 받는 중이거나 받기가 끝났을 때만 화면 맨 위에 보인다.
 * 작성일: 2026-12-17
 * 작성자: Claude
 */
import { useEffect, useState } from 'react';
import type { UpdateState } from './api';

export function UpdateBanner() {
  const [u, setU] = useState<UpdateState>({ state: 'idle' });

  useEffect(() => {
    void window.pm.appInfo().then((i) => setU(i.update));
    return window.pm.onUpdate(setU);
  }, []);

  if (u.state === 'idle') return null;
  return (
    <div className="update-bar">
      {u.state === 'downloading' ? `새 버전 ${u.version}을(를) 받고 있습니다 (${u.percent}%)` : `새 버전 ${u.version}이(가) 준비되었습니다`}
      {u.state === 'ready' && (
        <button onClick={() => {
          if (window.confirm('앱이 종료된 뒤 새 버전으로 다시 시작합니다.\n실행 중인 로컬 서버와 Claude 연결(MCP)이 잠시 끊깁니다. 업데이트할까요?')) void window.pm.installUpdate();
        }}>재시작하여 업데이트</button>
      )}
    </div>
  );
}
