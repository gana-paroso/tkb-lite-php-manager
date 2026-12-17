/**
 * 최초 실행: 공유 저장소 설정 (새로 만들기 / 기존 저장소 연결).
 * 폴더 경로만 입력해 연결을 테스트하고, 접근할 수 없을 때만 NAS 아이디·비밀번호를 묻는다.
 * 작성일: 2026-12-15
 * 작성자: Claude
 */
import { CheckCircle2, FolderPlus, FolderSync, Link, Plug, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import type { StoreStatus } from '../../core/types';
import { api } from '../api';
import { Err, Field, Pw, Section } from '../ui';

/** 연결 테스트 상태: idle=아직, login=계정 필요, ok=연결됨(viaLogin이면 입력한 계정으로 연결) */
type Test = { state: 'idle' | 'login' | 'ok'; message: string; viaLogin: boolean };
const idle: Test = { state: 'idle', message: '', viaLogin: false };

function StoreCard(props: { kind: 'create' | 'connect'; onDone: (s: StoreStatus) => void; onErr: (m: string) => void }) {
  const create = props.kind === 'create';
  const [path, setPath] = useState('');
  const [user, setUser] = useState('');
  const [pw, setPw] = useState('');
  const [master, setMaster] = useState('');
  const [master2, setMaster2] = useState('');
  const [test, setTest] = useState<Test>(idle);
  const [busy, setBusy] = useState(false);

  /** 경로(또는 계정)를 바꾸면 이전 테스트 결과는 무효 */
  const edit = (fn: () => void) => { fn(); setTest(idle); props.onErr(''); };

  async function runTest() {
    props.onErr('');
    setBusy(true);
    try {
      const r = await api.testNasPath(path, test.state === 'login' && user.trim() ? { user: user.trim(), password: pw } : undefined);
      setTest({ state: r.ok ? 'ok' : r.needLogin ? 'login' : 'idle', message: r.message, viaLogin: r.ok && test.state === 'login' });
      if (!r.ok && !r.needLogin) props.onErr(r.message);
    } catch (e) { props.onErr((e as Error).message); } finally { setBusy(false); }
  }

  async function run() {
    props.onErr('');
    if (!master) return props.onErr('마스터 비밀번호를 입력하세요.');
    if (create && master !== master2) return props.onErr('마스터 비밀번호 확인이 일치하지 않습니다.');
    setBusy(true);
    try {
      // 입력한 계정으로 연결한 경우에만 계정을 저장한다 (기존 Windows 연결을 쓰면 저장하지 않는다)
      const nas = test.viaLogin ? { server: '', user: user.trim(), password: pw } : { server: '', user: '', password: '' };
      const input = { storePath: path.trim(), nas, masterPassword: master };
      const s = await (create ? api.createStore(input) : api.connectStore(input));
      if (s.state !== 'connected') return props.onErr(s.message || '저장소에 연결하지 못했습니다.');
      props.onDone(s);
    } catch (e) { props.onErr((e as Error).message); } finally { setBusy(false); }
  }

  return (
    <Section icon={create ? <FolderPlus /> : <FolderSync />} title={create ? '새 저장소 만들기' : '기존 저장소 연결'}>
      <div className="grid">
        <Field label="저장소 폴더">
          <div style={{ display: 'flex', gap: 8 }}>
            <input type="text" className="mono" style={{ flex: 1 }} placeholder="\\NAS\php-manager\data" value={path} onChange={(e) => edit(() => setPath(e.target.value))} />
            <button disabled={busy || !path.trim()} onClick={runTest}><Plug /> 연결 테스트</button>
          </div>
        </Field>
        {test.state === 'login' && (
          <>
            <div className="note c12" style={{ background: 'var(--warn-bg)', color: 'var(--warn)' }}><TriangleAlert /><span>{test.message}</span></div>
            <Field span={6} label="NAS 아이디"><input type="text" className="mono" value={user} onChange={(e) => setUser(e.target.value)} /></Field>
            <Field span={6} label="NAS 비밀번호"><Pw value={pw} onChange={setPw} /></Field>
          </>
        )}
        {test.state === 'ok' && (
          <>
            <div className="note c12"><CheckCircle2 className="ok" /><span>{test.message}</span></div>
            <Field label="마스터 비밀번호"><Pw value={master} onChange={setMaster} /></Field>
            {create && <Field label="마스터 비밀번호 확인"><Pw value={master2} onChange={setMaster2} /></Field>}
            {create && <div className="note c12" style={{ background: 'var(--warn-bg)', color: 'var(--warn)' }}><TriangleAlert /><span>마스터 비밀번호를 잃으면 복구할 수 없습니다. 안전한 곳에 따로 보관하세요.</span></div>}
            <div className="c12"><button className="pri" disabled={busy} onClick={run}>{create ? <><FolderPlus /> 저장소 만들기</> : <><Link /> 연결</>}</button></div>
          </>
        )}
        {test.state === 'idle' && <div className="dim c12" style={{ fontSize: 12 }}>폴더 경로를 입력하고 연결 테스트를 누르세요. 이미 Windows에 NAS가 연결되어 있으면 계정 입력 없이 진행됩니다.</div>}
        {test.state === 'login' && <div className="c12"><button className="pri" disabled={busy || !user.trim()} onClick={runTest}><Plug /> 로그인하고 다시 테스트</button></div>}
      </div>
    </Section>
  );
}

export function Welcome(props: { onDone: (s: StoreStatus) => void }) {
  const [err, setErr] = useState('');
  return (
    <main>
      <div className="center">
        <h1>공유 저장소 설정</h1>
        <p className="sub">처음 한 번만 설정합니다. 팀에서 가장 먼저 사용하는 사람은 "새로 만들기", 이미 만들어져 있다면 "기존 저장소 연결"을 선택하세요.</p>
        <Err msg={err} />
        <div className="two">
          <StoreCard kind="create" onDone={props.onDone} onErr={setErr} />
          <StoreCard kind="connect" onDone={props.onDone} onErr={setErr} />
        </div>
      </div>
    </main>
  );
}
