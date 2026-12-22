/**
 * 프로젝트 상세 (M1: 개요 탭만). 동기화/DB 탭은 M3/M4에서 추가한다.
 * 작성일: 2026-12-15
 * 작성자: Claude
 */
import { Archive, ArrowLeftRight, Code, Database, ExternalLink, Info, LayoutList, Pencil, Play, Plug, Square, StickyNote, Terminal } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { LocalState, Project } from '../../core/types';
import { hasProdDb, hasSftp } from '../../core/types';
import { api } from '../api';
import type { View } from '../App';
import { Back, Err } from '../ui';
import { openUrl } from '../api';
import { useRun } from '../useRun';
import { DbTab } from './DbTab';
import { MemoTab } from './MemoTab';
import { RunTab } from './RunTab';
import { SyncTab } from './SyncTab';
import { TkbCard } from './TkbCard';

export function ProjectDetail(props: { id: string; go: (v: View) => void }) {
  const [p, setP] = useState<Project | null>(null);
  const [l, setL] = useState<LocalState | null>(null);
  const [err, setErr] = useState('');
  const [runErr, setRunErr] = useState('');
  const [tab, setTab] = useState<'ov' | 'run' | 'sync' | 'db' | 'memo'>('ov');
  // 동기화 탭은 처음 열 때 만들고 이후에는 숨기기만 한다 (진행 중인 작업과 비교 결과를 유지하려고)
  const [syncOpened, setSyncOpened] = useState(false);
  const [dbOpened, setDbOpened] = useState(false);
  // 보관된 프로젝트의 완전 삭제: 프로젝트명을 똑같이 입력해야 한다
  const [delName, setDelName] = useState('');
  const { running, busy, toggle, code, refresh } = useRun(setRunErr);

  useEffect(() => {
    void api.getLocal(props.id).then(setL);
    api.getProject(props.id).then((x) => (x ? setP(x) : setErr('공유 저장소에서 프로젝트를 찾을 수 없습니다.'))).catch((e) => setErr((e as Error).message));
  }, [props.id]);

  const back = <Back label="프로젝트 목록" onClick={() => props.go({ n: 'list' })} />;
  if (err) return <main>{back}<div className="err">{err}</div></main>;
  if (!p || !l) return <main>{back}<p className="sub">불러오는 중…</p></main>;

  /** 보관/복원/삭제 뒤 공유 정보를 다시 읽는다 */
  const reload = () => api.getProject(props.id).then((x) => setP(x));
  const doRestore = async () => { try { await api.restoreProject(p.id); await reload(); } catch (e) { setErr((e as Error).message); } };
  const doDelete = async () => { try { await api.deleteProject(p.id, delName); props.go({ n: 'list' }); } catch (e) { setErr((e as Error).message); } };

  // 보관된 프로젝트는 사용할 수 없고, 복원 또는 완전 삭제만 할 수 있다
  if (p.archived) {
    return (
      <main>
        {back}
        <div className="head"><h1>{p.name} <span className="st s-up"><Archive /> 보관됨</span></h1>
          <div className="actions"><button className="pri" onClick={() => void doRestore()}>복원</button></div></div>
        <p className="sub"><span className="mono">{p.domains[0]?.url}</span> · 보관 {p.updatedAt.slice(0, 10)} {p.updatedBy}</p>
        <div className="note" style={{ margin: '12px 0' }}><Info /><span>보관된 프로젝트는 목록에서 숨겨지고 모든 담당자가 동기화·로컬 실행·Claude 연결을 쓸 수 없습니다. 접속 정보는 그대로 남아 있어 복원하면 바로 다시 쓸 수 있습니다.</span></div>
        <div className="sec"><h2><Info /> 완전 삭제</h2>
          <div style={{ padding: '12px 16px' }}>
            <p className="sub" style={{ marginTop: 0 }}>공유 저장소에서 이 프로젝트 정보(접속 정보 포함)를 지웁니다. <b>되돌릴 수 없습니다.</b> 아직 이 프로젝트를 연결해 둔 담당자의 목록에는 "공유에서 삭제됨"으로 표시됩니다.
              작업폴더 파일, 운영서버 파일, DB는 지워지지 않습니다. 계속하려면 프로젝트명 <b>{p.name}</b> 을(를) 입력하세요.</p>
            <div style={{ display: 'flex', gap: 8, maxWidth: 480 }}>
              <input type="text" value={delName} placeholder="프로젝트명" onChange={(e) => setDelName(e.target.value)} />
              <button className="danger" disabled={delName.trim() !== p.name.trim()} onClick={() => void doDelete()}>완전 삭제</button>
            </div>
          </div></div>
      </main>
    );
  }

  return (
    <main>
      {back}
      <div className="head">
        <h1>{p.name}</h1>
        <div className="actions">
          <button onClick={() => void code(p.id)}><Code /> VSCode 열기</button>
          <button className={running[p.id] ? '' : 'pri'} disabled={busy === p.id} onClick={() => void toggle(p.id)}>
            {running[p.id] ? <><Square /> 중지</> : <><Play /> 로컬 실행</>}
          </button>
          <button onClick={() => props.go({ n: 'form', id: p.id })}><Pencil /> 수정</button>
        </div>
      </div>
      <p className="sub">
        <span className="mono">{p.domains[0]?.url}</span> · 마지막 수정 {p.updatedAt.slice(0, 10)} {p.updatedBy}
        {running[p.id] && <> · <span className="dot on" style={{ display: 'inline-block' }} /> 로컬 서버 실행 중 <a className="mono" style={{ color: 'var(--accent)', cursor: 'pointer' }} onClick={() => openUrl(`http://localhost:${running[p.id]}`)}>http://localhost:{running[p.id]}</a></>}
      </p>
      <Err msg={runErr} />

      <div className="tabs">
        <div className={`tab ${tab === 'ov' ? 'on' : ''}`} onClick={() => setTab('ov')}><LayoutList /> 개요</div>
        <div className={`tab ${tab === 'run' ? 'on' : ''}`} onClick={() => setTab('run')}><Terminal /> 구동</div>
        <div className={`tab ${tab === 'sync' ? 'on' : ''}`} onClick={() => { setTab('sync'); setSyncOpened(true); }}><ArrowLeftRight /> 동기화</div>
        <div className={`tab ${tab === 'db' ? 'on' : ''}`} onClick={() => { setTab('db'); setDbOpened(true); }}><Database /> DB</div>
        <div className={`tab ${tab === 'memo' ? 'on' : ''}`} onClick={() => setTab('memo')}><StickyNote /> 메모</div>
      </div>

      <div hidden={tab !== 'run'}>
        <RunTab id={p.id} active={tab === 'run'} port={running[p.id]} busy={busy === p.id} onToggle={() => void toggle(p.id)} refresh={refresh} />
      </div>

      {dbOpened && (
        <div hidden={tab !== 'db'}>
          <DbTab id={p.id} active={tab === 'db'} localPath={l.localPath} />
        </div>
      )}

      {syncOpened && (
        <div hidden={tab !== 'sync'}>
          {hasSftp(p)
            ? <SyncTab id={p.id} localPath={l.localPath} remoteRoot={p.remoteRoot} sftpLabel={`${p.sftp.user}@${p.sftp.host}`} />
            : <div className="sec"><p className="sub" style={{ padding: 16 }}>이 프로젝트에는 운영서버(SFTP) 정보가 없어 동기화를 쓸 수 없습니다. 수정 화면에서 서버 정보를 입력하면 이 탭에서 올리고 내려받을 수 있습니다.</p></div>}
        </div>
      )}

      {/* 탭을 옮겨도 쓰던 내용이 남도록 숨기기만 한다 */}
      <div hidden={tab !== 'memo'}>
        <MemoTab project={p} active={tab === 'memo'} onSaved={setP} />
      </div>

      <div hidden={tab !== 'ov'}>

      {l.tkb && <TkbCard id={p.id} refresh={refresh} />}

      <div className="sec"><h2><Info /> 기본 정보</h2>
        <div className="kv">
          <div className="k">운영 도메인</div>
          <div>
            {p.domains.length === 0 && '-'}
            {p.domains.map((d, i) => (
              <div key={i} style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 4 }}>
                {d.label && <b>{d.label}</b>}<span className="mono">{d.url}</span>
                <button onClick={() => openUrl(d.url)}><ExternalLink /> 바로가기</button>
              </div>
            ))}
          </div>
          <div className="k">PHP 버전</div><div>{p.phpVersion || '-'}</div>
          <div className="k">로컬 작업폴더 <span className="dim">(이 PC)</span></div><div className="mono">{l.localPath || '-'}</div>
        </div></div>

      <div className="sec"><h2><Plug /> 접속 정보 <span className="r">비밀번호는 표시하지 않습니다</span></h2>
        <div className="kv">
          <div className="k">SFTP</div><div className="mono">{hasSftp(p) ? `${p.sftp.user}@${p.sftp.host}:${p.sftp.port} · ${p.remoteRoot}` : '없음 (로컬 전용)'}</div>
          <div className="k">운영 DB</div><div className="mono">{hasProdDb(p) ? `${p.prodDb.user}@${p.prodDb.host}:${p.prodDb.port} / ${p.prodDb.name}` : '없음 (운영 반영안 실행 불가)'}</div>
          <div className="k">개발 DB</div><div className="mono">{p.prodOnly || !p.devDb ? '운영 DB와 같음' : `${p.devDb.user}@${p.devDb.host}:${p.devDb.port} / ${p.devDb.name}`}</div>
        </div></div>

      </div>
    </main>
  );
}
