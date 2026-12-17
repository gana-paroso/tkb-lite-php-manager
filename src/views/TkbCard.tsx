/**
 * 상세 개요의 TKB-lite 세팅 카드: 설치 안내(DB 정보), 설치 화면/관리자 화면 열기, 실패 시 다시 시도.
 * 작성일: 2026-12-17
 * 작성자: Claude
 */
import { Rocket } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { TkbStatus } from '../../core/types';
import { api, openUrl } from '../api';
import { Err, Pw, Section } from '../ui';

export function TkbCard(props: { id: string; refresh: () => Promise<void> }) {
  const [s, setS] = useState<TkbStatus | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () => api.tkbStatus(props.id).then(setS, (e: Error) => setErr(e.message));

  // 설치 중에는 설치가 끝났는지 3초마다 확인한다
  useEffect(() => {
    void load();
    const t = setInterval(() => { void load(); }, 3000);
    return () => clearInterval(t);
  }, [props.id]);

  if (!s) return <Err msg={err} />;

  /** 로컬 서버를 (필요하면) 띄우고 해당 주소를 연다 */
  async function open(path: string) {
    setBusy(true);
    setErr('');
    try {
      const r = await api.runProject(props.id);
      openUrl(r.url + path);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
      await props.refresh();
      await load();
    }
  }

  async function retry() {
    setBusy(true);
    setErr('');
    try {
      await api.tkbStart(props.id);
      await open('/install.php');
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
      await load();
    }
  }

  const label = s.target === 'dev' ? '개발DB' : '운영DB';
  return (
    <Section icon={<Rocket />} title="TKB-lite 세팅" right={s.state === 'done' ? '설치 완료' : s.state === 'installing' ? '설치 대기 중' : '실패'}>
      <div style={{ padding: '12px 16px' }}>
      <Err msg={err} />
      {s.state === 'failed' && (
        <>
          <Err msg={s.error ?? ''} />
          <div className="actions"><button className="pri" disabled={busy} onClick={() => void retry()}>다시 시도</button></div>
        </>
      )}
      {s.state === 'installing' && (
        <>
          <p className="sub">소스를 내려받았습니다. 설치 화면에서 아래 {label} 정보와 사이트·관리자 정보를 입력하면 테이블과 설정 파일이 만들어집니다. 끝나면 이 카드가 자동으로 "설치 완료"로 바뀝니다.</p>
          <div className="kv">
            <div className="k">{label} 호스트</div><div className="mono">{s.db.host}:{s.db.port}</div>
            <div className="k">DB 이름</div><div className="mono">{s.db.name}</div>
            <div className="k">아이디</div><div className="mono">{s.db.user}</div>
            <div className="k">비밀번호</div><div style={{ maxWidth: 260 }}><Pw value={s.db.password} onChange={() => undefined} /></div>
          </div>
          <div className="actions" style={{ marginTop: 10 }}><button className="pri" disabled={busy} onClick={() => void open('/install.php')}>설치 화면 열기</button></div>
        </>
      )}
      {s.state === 'done' && (
        <>
          <p className="sub">TKB-lite 설치가 끝났습니다. 운영서버에는 아직 아무것도 올리지 않았습니다. 동기화 탭의 초기 업로드로 올리세요. 서버용 config.php는 서버에 직접 만들어야 합니다.</p>
          <div className="actions"><button disabled={busy} onClick={() => void open('/mng/login')}>관리자 화면 열기</button></div>
        </>
      )}
      </div>
    </Section>
  );
}
