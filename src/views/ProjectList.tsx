/**
 * 프로젝트 목록: 공유 저장소 상태 표시줄, 상태 필터, 내 PC 상태 배지.
 * 작성일: 2026-12-15
 * 작성자: Claude
 */
import { AlertCircle, Archive, Check, Code, Eraser, HardDrive, Link, Play, Plus, RefreshCw, Search, Settings as Gear, Square, Star, Unlink, WifiOff } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ProjectRow, StoreStatus } from '../../core/types';
import { api } from '../api';
import type { View } from '../App';
import { Err } from '../ui';
import { useRun } from '../useRun';

type Filter = 'all' | 'ready' | 'need' | 'archived';

const stBadge = (r: ProjectRow) => {
  if (r.archived) return <span className="st s-up"><Archive /> 보관됨</span>;
  if (r.status === 'ready') return <span className="st s-new"><Check /> 설정됨</span>;
  if (r.status === 'need') return <span className="st s-warn"><AlertCircle /> 설정 필요</span>;
  if (r.status === 'gone') return <span className="st s-conf"><Unlink /> 공유에서 삭제됨</span>;
  return <span className="st s-up"><WifiOff /> 읽기 전용</span>;
};

export function ProjectList(props: { status: StoreStatus; onRetry: () => Promise<void>; go: (v: View) => void }) {
  const { status, go } = props;
  const [rows, setRows] = useState<ProjectRow[]>([]);
  const [filter, setFilter] = useState<Filter>('all');
  const [q, setQ] = useState('');
  const online = status.state === 'connected';
  const [err, setErr] = useState('');
  const { running, busy, toggle, code } = useRun(setErr);

  const load = () => api.listRows().then(setRows);
  useEffect(() => { void load(); }, [status]);

  // 보관된 프로젝트는 "보관됨" 칩에서만 보인다
  const inFilter = (r: ProjectRow, f: Filter) => (f === 'archived' ? r.archived : !r.archived && (f === 'all' || r.status === f));
  const count = (f: Filter) => rows.filter((r) => inFilter(r, f)).length;
  // 즐겨찾기가 맨 위, 그 안에서 프로젝트명 가나다 순
  const shown = rows
    .filter((r) => inFilter(r, filter) && (r.name + r.domain).toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => Number(b.favorite) - Number(a.favorite) || a.name.localeCompare(b.name, 'ko'));
  const star = async (r: ProjectRow) => {
    setRows((cur) => cur.map((x) => (x.id === r.id ? { ...x, favorite: !r.favorite } : x))); // 바로 반영하고 저장은 뒤에서
    try { await api.setFavorite(r.id, !r.favorite); } catch (e) { setErr((e as Error).message); } finally { void load(); }
  };

  return (
    <main>
      <div className="head">
        <h1>프로젝트</h1>
        <div className="tools">
          <div className="search"><Search /><input placeholder="프로젝트 검색" value={q} onChange={(e) => setQ(e.target.value)} /></div>
          <button className="pri" disabled={!online} onClick={() => go({ n: 'form' })}><Plus /> 새 프로젝트</button>
          <button title="설정" onClick={() => go({ n: 'settings' })} style={{ width: 32, padding: 0, justifyContent: 'center' }}><Gear /></button>
        </div>
      </div>
      <p className="sub">공유 저장소의 프로젝트 목록입니다. 행을 누르면 상세 화면으로 이동합니다.</p>
      <Err msg={err} />

      {online ? (
        <div className="strip"><HardDrive /> 공유 저장소 · <span className="ok">연결됨</span> · 프로젝트 {status.projectCount}개</div>
      ) : (
        <div className="strip warn">
          <WifiOff />
          {status.state === 'wrong-password' ? '마스터 비밀번호가 맞지 않습니다. 설정에서 확인하세요.' : `공유 저장소에 연결할 수 없습니다. ${status.message}`}
          이 PC에 설정된 프로젝트만 읽기 전용으로 표시합니다.
          <span style={{ marginLeft: 'auto' }}><button onClick={() => void props.onRetry()}><RefreshCw /> 다시 연결</button></span>
        </div>
      )}

      <div className="syncbar"><div className="chips">
        <span className={`chip ${filter === 'all' ? 'on' : ''}`} onClick={() => setFilter('all')}>전체 {count('all')}</span>
        <span className={`chip ${filter === 'ready' ? 'on' : ''}`} onClick={() => setFilter('ready')}>내 PC에 설정됨 {count('ready')}</span>
        <span className={`chip ${filter === 'need' ? 'on' : ''}`} onClick={() => setFilter('need')}>설정 필요 {count('need')}</span>
        {(count('archived') > 0 || filter === 'archived') && <span className={`chip ${filter === 'archived' ? 'on' : ''}`} onClick={() => setFilter('archived')}>보관됨 {count('archived')}</span>}
      </div></div>

      <div className="plist-wrap">
        <table className="plist">
          <thead><tr><th style={{ width: 36, padding: 0 }}></th><th>프로젝트</th><th>운영 도메인</th><th>PHP</th><th>DB</th><th>내 PC 상태</th><th>로컬 서버</th><th></th></tr></thead>
          <tbody>
            {shown.length === 0 && <tr><td colSpan={8} className="dim">{rows.length === 0 ? (online ? '등록된 프로젝트가 없습니다. "새 프로젝트"로 등록하세요.' : '표시할 프로젝트가 없습니다.') : '조건에 맞는 프로젝트가 없습니다.'}</td></tr>}
            {shown.map((r) => (
              <tr key={r.id} className={r.status === 'need' || r.status === 'gone' ? r.status : ''}
                onClick={() => r.archived || r.status === 'ready' || r.status === 'offline' ? go({ n: 'detail', id: r.id }) : r.status === 'need' ? go({ n: 'link', id: r.id }) : undefined}>
                <td style={{ padding: '0 0 0 10px', width: 36 }}>
                  <button className="ghost star" title={r.favorite ? '즐겨찾기 해제' : '즐겨찾기'} onClick={(e) => { e.stopPropagation(); void star(r); }}>
                    <Star className={r.favorite ? 'on' : ''} />
                  </button>
                </td>
                <td className="nm"><b>{r.name}</b></td>
                <td className="mono">{r.domain}</td>
                <td>{r.phpVersion}</td>
                <td><span className={`badge ${r.prodOnly ? 'b-prod' : 'b-dev'}`} style={{ margin: 0 }}>{r.prodOnly ? '운영DB와 동일' : '개발DB'}</span></td>
                <td>{stBadge(r)}</td>
                <td>{running[r.id] ? <><span className="dot on" style={{ display: 'inline-block' }} /> 실행 중 <span className="mono dim">:{running[r.id]}</span></> : <span className="dim">-</span>}</td>
                <td><div className="acts">
                  {!r.archived && (r.status === 'ready' || r.status === 'offline') && (
                    <>
                      <button className={running[r.id] ? '' : 'pri'} disabled={busy === r.id} onClick={(e) => { e.stopPropagation(); void toggle(r.id); }}>
                        {running[r.id] ? <><Square /> 중지</> : <><Play /> 로컬 실행</>}
                      </button>
                      <button onClick={(e) => { e.stopPropagation(); void code(r.id); }}><Code /> VSCode 열기</button>
                    </>
                  )}
                  {!r.archived && r.status === 'need' && <button className="pri" onClick={(e) => { e.stopPropagation(); go({ n: 'link', id: r.id }); }}><Link /> 내 PC에 연결</button>}
                  {r.status === 'gone' && <button onClick={async (e) => { e.stopPropagation(); await api.cleanLocal(r.id); void load(); }}><Eraser /> 내 PC 기록 정리</button>}
                </div></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </main>
  );
}
