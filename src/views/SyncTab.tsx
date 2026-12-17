/**
 * 프로젝트 상세 > 동기화 탭: 변경 파일 비교·선택 업로드/다운로드, 초기 동기화(A/B/C) 화면.
 * 작성일: 2026-12-15
 * 작성자: Claude
 */
import { AlertCircle, ArrowLeftRight, ArrowDown, ArrowUp, Check, Download, FileDiff, FilePlus, FilterX, GitCompare, History, Monitor, Pause, Pencil, Play, ScanSearch, Server, TriangleAlert, Upload } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Change, ChangeKind, InitialMode, SyncProgress, SyncResult, SyncState } from '../../core/types';
import { api } from '../api';
import { Err, fmtTime } from '../ui';

const fmtSize = (n: number) => (n < 1024 ? `${n}B` : n < 1048576 ? `${(n / 1024).toFixed(1)}KB` : `${(n / 1048576).toFixed(1)}MB`);
const cell = (size: number | null, ms: number | null) => (size === null || ms === null ? '—' : `${fmtTime(ms)} · ${fmtSize(size)}`);

const UP: ChangeKind[] = ['mine', 'new-local'];
const DOWN: ChangeKind[] = ['theirs', 'new-remote'];

const badge = (k: ChangeKind) => ({
  mine: <span className="st s-up"><ArrowUp /> 내가 수정</span>,
  'new-local': <span className="st s-new"><FilePlus /> 내 PC에 새 파일</span>,
  theirs: <span className="st s-down"><ArrowDown /> 서버에서 수정</span>,
  'new-remote': <span className="st s-new"><FilePlus /> 서버에 새 파일</span>,
  conflict: <span className="st s-conf"><TriangleAlert /> 충돌 (양쪽 수정)</span>,
}[k]);

type Filter = 'all' | 'mine' | 'server' | 'conf';
const inFilter = (c: Change, f: Filter) => f === 'all' || (f === 'mine' && UP.includes(c.kind)) || (f === 'server' && DOWN.includes(c.kind)) || (f === 'conf' && c.kind === 'conflict');

export function SyncTab(props: { id: string; localPath: string; remoteRoot: string; sftpLabel: string }) {
  const { id } = props;
  const [st, setSt] = useState<SyncState | null>(null);
  const [busy, setBusy] = useState(false);
  const [prog, setProg] = useState<SyncProgress | null>(null);
  const [err, setErr] = useState('');
  const [result, setResult] = useState<SyncResult | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [cmode, setCmode] = useState<'C-compare' | 'C-server'>('C-compare');
  const [confirmA, setConfirmA] = useState(false);
  const [exText, setExText] = useState<string | null>(null);
  const [histNote, setHistNote] = useState('');

  // 작업 중에는 진행 상황을 0.5초마다 읽어 온다
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => void api.syncProgress(id).then(setProg), 500);
    return () => clearInterval(t);
  }, [busy, id]);

  /** 작업을 실행하는 공통 틀: 진행 표시, 오류 표시 */
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setErr('');
    setProg(null);
    try { await fn(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }

  const load = async () => {
    const s = await api.syncStatus(id);
    setSt(s);
    // 기본 선택: 내가 수정한 파일만. 서버 변경은 직접 체크해야 한다
    setChecked(new Set(s.changes.filter((c) => UP.includes(c.kind)).map((c) => c.path)));
  };
  // 다시 비교할 때는 이전 전송 결과 메시지를 지운다
  const scan = () => run(async () => { setResult(null); await load(); });
  useEffect(() => { void scan(); }, [id]);

  const report = (r: SyncResult) => setResult(r);

  const initial = (mode: InitialMode) => run(async () => {
    setResult(null);
    report(await api.syncInitial(id, mode, true));
    await load();
  });

  const apply = (upload: string[], download: string[], force = false) => run(async () => {
    setResult(null);
    report(await api.syncApply(id, { upload, download, force }));
    await load();
  });

  /** 로컬 이력 동기화: 내 PC에서 사라진 파일을 이력에서 정리한 뒤 바로 다시 비교한다. 되살릴 파일은 미리 체크해 둔다 */
  const refreshHistory = () => run(async () => {
    setResult(null);
    setHistNote('');
    const gone = await api.syncRefreshHistory(id);
    await load();
    // 정리한 파일 중 서버에 아직 있는 것(= "서버에 새 파일")은 한 번에 다시 받을 수 있게 선택해 둔다
    setChecked((c) => new Set([...c, ...gone]));
    setHistNote(gone.length === 0
      ? '이력과 내 PC의 파일이 일치합니다. 정리할 파일이 없습니다.'
      : `내 PC에서 사라진 파일 ${gone.length.toLocaleString()}개를 이력에서 정리했습니다. 서버에 아직 있는 파일은 "서버에 새 파일"로 표시되며, 선택해 두었으니 "선택 다운로드"로 되살릴 수 있습니다. 서버 파일은 지우지 않았습니다.`);
  });

  const saveExcludes = () => run(async () => {
    await api.syncSetExcludes(id, (exText ?? '').split(/\r?\n/));
    setExText(null);
    await load();
  });

  const toggle = (p: string) => setChecked((s) => { const n = new Set(s); if (n.has(p)) n.delete(p); else n.add(p); return n; });

  const pct = prog && prog.total > 0 ? Math.round((prog.done / prog.total) * 100) : 0;
  // 비교·업로드·다운로드·초기 동기화·제외 목록 저장 등 모든 작업은 시간이 걸리므로, 끝날 때까지 화면 위에 로딩 표시를 덮어 클릭을 막는다
  const overlay = busy && (
    <div className="loading">
      <div className="loadbox">
        <div className="spin" />
        <div className="ltitle">{prog?.label || '준비 중'}</div>
        {prog && prog.total > 0 ? (
          <>
            <div className="prog" style={{ width: '100%' }}><i style={{ width: `${pct}%` }} /></div>
            <div className="dim lrow"><span className="mono">{prog.current}</span><span>{prog.done.toLocaleString()} / {prog.total.toLocaleString()}개 · {pct}%</span></div>
            <button onClick={() => void api.syncCancel(id)}><Pause /> 중지 (나중에 이어받기)</button>
            <div className="dim" style={{ fontSize: 12 }}>이어받기 지원 · 연결이 끊기면 다시 실행해 이어서 진행합니다</div>
          </>
        ) : <span className="dim">서버와 내 PC의 파일 목록을 읽는 중입니다… 파일이 많으면 시간이 걸릴 수 있습니다.</span>}
      </div>
    </div>
  );

  const resultBox = result && !busy && (
    <div className={result.failed.length ? 'err' : 'note'} style={{ margin: '0 0 12px', display: 'block' }}>
      {result.done}개 처리됨{result.cancelled ? ' · 중지됨 (다시 실행하면 이어서 진행합니다)' : ''}{result.failed.length ? ` · 실패 ${result.failed.length}개` : ''}
      {result.failed.slice(0, 10).map((f) => <div key={f.path} className="mono">{f.path}: {f.error}</div>)}
      {result.failed.length > 10 && <div>… 외 {result.failed.length - 10}개</div>}
    </div>
  );

  if (!st) return <div className="busywrap" style={{ minHeight: 300 }}>{overlay}<Err msg={err} />{!busy && err && <button onClick={() => void scan()}><ScanSearch /> 다시 시도</button>}</div>;

  // 제외 목록 편집기: 초기 동기화 화면과 일반 비교 화면이 함께 쓴다 (언제든 바꿀 수 있다)
  const exEditor = exText !== null ? (
    <div style={{ padding: '0 16px 12px' }}>
      <textarea className="mono" style={{ width: '100%', height: 110 }} value={exText} onChange={(e) => setExText(e.target.value)} />
      <div style={{ marginTop: 8, display: 'flex', gap: 8 }}><button className="pri" disabled={busy} onClick={saveExcludes}>저장 후 다시 세기</button><button onClick={() => setExText(null)}>취소</button></div>
      <div className="dim" style={{ marginTop: 6 }}>한 줄에 하나. 예: <span className="mono">/upload/**</span> · <span className="mono">*.log</span> · <span className="mono">data/cache/**</span></div>
    </div>
  ) : <div className="tags">{st.excludes.map((e) => <span key={e} className="tag">{e}</span>)}</div>;

  // ------------------------------------------------------------ 초기 동기화
  if (!st.initialized && st.initial) {
    const i = st.initial;

    return (
      <div className="busywrap">
        <Err msg={err} />
        {resultBox}
        {overlay}
        <div className="hero"><AlertCircle />
          <div><b>아직 동기화 기준이 없습니다.</b><br /><span className="dim">최초 1회 초기 동기화로 기준을 만들어야, 이후 "내가 수정 / 서버에서 수정 / 충돌"을 구분할 수 있습니다.</span></div></div>

        <div className="two">
          <div className="sec stat"><span className="dim"><Monitor style={{ width: 14, height: 14, verticalAlign: -2 }} /> 내 PC · <span className="mono">{props.localPath}</span></span>
            <div className={`big ${i.local.count === 0 ? 'zero' : ''}`}>{i.local.count.toLocaleString()}개</div><span className="dim">{fmtSize(i.local.size)}</span></div>
          <div className="sec stat"><span className="dim"><Server style={{ width: 14, height: 14, verticalAlign: -2 }} /> 서버 · <span className="mono">{props.remoteRoot}</span></span>
            <div className={`big ${i.remote.count === 0 ? 'zero' : ''}`}>{i.remote.count.toLocaleString()}개</div><span className="dim">{fmtSize(i.remote.size)}</span></div>
        </div>

        <div className="sec"><h2><FilterX /> 제외 목록 <span className="r">
          <button disabled={busy} onClick={() => setExText(st.excludes.join('\n'))}><Pencil /> 편집</button>
          <button disabled={busy} onClick={() => void scan()}><ScanSearch /> 다시 세기</button></span></h2>
          {exEditor}
          <div className="dim" style={{ padding: '0 16px 12px' }}>제외한 경로는 비교, 업로드, 다운로드에서 모두 빠집니다. 파일 수와 용량은 제외 후 기준입니다.</div></div>

        {i.resume && (
          <div className="sec"><h2><History /> 중단된 초기 동기화가 있습니다</h2>
            <div style={{ padding: '14px 16px' }}>
              <p style={{ margin: '0 0 10px' }}>이전에 시작한 초기 동기화(<span className="mono">{i.resume}</span>)가 끝나지 않았습니다. 이어서 진행하면 끝난 파일은 건너뜁니다.</p>
              <button className="pri" disabled={busy} onClick={() => void initial(i.resume!)}><Play /> 이어서 진행</button></div></div>
        )}

        {!i.resume && i.kind === 'A' && (
          <div className="sec"><h2><Upload /> 내 PC → 서버 초기 업로드 <span className="r"><span className="st s-up">추천</span></span></h2>
            <div style={{ padding: '14px 16px' }}>
              <p style={{ margin: '0 0 10px' }}>서버에 파일이 없으므로 내 PC의 <b>{i.local.count.toLocaleString()}개 ({fmtSize(i.local.size)})</b>를 전부 올립니다. 완료되면 이 상태가 동기화 기준이 됩니다.</p>
              <label className="check" style={{ marginBottom: 12 }}><input type="checkbox" checked={confirmA} onChange={(e) => setConfirmA(e.target.checked)} /> 서버 루트 경로 <span className="mono">{props.remoteRoot}</span> 가 맞습니다 (경로를 잘못 입력해도 빈 폴더로 보입니다)</label>
              <div><button className="pri" disabled={busy || !confirmA} onClick={() => void initial('A')}><Upload /> 초기 업로드 시작</button></div></div></div>
        )}

        {!i.resume && i.kind === 'B' && (
          <div className="sec"><h2><Download /> 서버 → 내 PC 초기 다운로드 <span className="r"><span className="st s-down">추천</span></span></h2>
            <div style={{ padding: '14px 16px' }}>
              <p style={{ margin: '0 0 10px' }}>내 PC 작업폴더가 비어 있으므로 서버의 <b>{i.remote.count.toLocaleString()}개 ({fmtSize(i.remote.size)})</b>를 전부 내려받습니다. 완료되면 이 상태가 동기화 기준이 됩니다.</p>
              <div className="dim" style={{ marginBottom: 12 }}><Check className="ok" style={{ width: 14, height: 14, verticalAlign: -2 }} /> 작업폴더 <span className="mono">{props.localPath}</span> 가 비어 있음을 확인했습니다.</div>
              <button className="pri" disabled={busy} onClick={() => void initial('B')}><Download /> 초기 다운로드 시작</button></div></div>
        )}

        {!i.resume && i.kind === 'C' && (
          <div className="sec"><h2><GitCompare /> 양쪽에 모두 파일이 있습니다</h2>
            <div style={{ padding: '14px 16px' }}>
              <p className="dim" style={{ margin: '0 0 12px' }}>같은 경로 <b style={{ color: 'var(--text)' }}>{i.same.toLocaleString()}개</b> · 내 PC에만 <b style={{ color: 'var(--text)' }}>{i.localOnly.toLocaleString()}개</b> · 서버에만 <b style={{ color: 'var(--text)' }}>{i.remoteOnly.toLocaleString()}개</b>. 누가 바꿨는지 알 수 없으므로 기준 만드는 방법을 선택하세요.</p>
              <label className={`opt ${cmode === 'C-compare' ? 'rec' : ''}`}><input type="radio" checked={cmode === 'C-compare'} onChange={() => setCmode('C-compare')} />
                <div><b>내용 비교로 기준 만들기 <span className="st s-up" style={{ marginLeft: 6 }}>안전</span></b>
                  <small>크기가 같은 파일은 서버 파일을 내려받아 내용(해시)을 비교합니다. 같으면 "변경 없음", 다르면 "충돌"로 표시해 직접 결정합니다. 크기가 다른 파일은 바로 충돌로 표시합니다.</small></div></label>
              <label className={`opt ${cmode === 'C-server' ? 'rec' : ''}`}><input type="radio" checked={cmode === 'C-server'} onChange={() => setCmode('C-server')} />
                <div><b>서버 기준으로 맞추기 <span className="st s-conf" style={{ marginLeft: 6 }}>내 PC 덮어씀</span></b>
                  <small>서버 파일을 모두 내려받아 내 PC를 서버와 같게 만듭니다. 덮어쓰기 전 <span className="mono">{props.localPath}_backup_날짜</span> 에 백업합니다. 내 PC에만 있는 파일은 그대로 둡니다.</small></div></label>
              <button className="pri" disabled={busy} onClick={() => void initial(cmode)}><Play /> 시작</button></div></div>
        )}
      </div>
    );
  }

  // ------------------------------------------------------------ 일반 비교
  const cnt = (f: Filter) => st.changes.filter((c) => inFilter(c, f)).length;
  const shown = st.changes.filter((c) => inFilter(c, filter));
  // 전체 선택: 지금 보이는(필터 적용) 목록에서 선택할 수 있는 파일(충돌 제외)을 한 번에 체크/해제한다
  const selectable = shown.filter((c) => c.kind !== 'conflict').map((c) => c.path);
  const nChecked = selectable.filter((p) => checked.has(p)).length;
  const allChecked = selectable.length > 0 && nChecked === selectable.length;
  const toggleAll = () => setChecked((cur) => { const n = new Set(cur); for (const p of selectable) { if (allChecked) n.delete(p); else n.add(p); } return n; });
  const upList = st.changes.filter((c) => UP.includes(c.kind) && checked.has(c.path)).map((c) => c.path);
  const downList = st.changes.filter((c) => DOWN.includes(c.kind) && checked.has(c.path)).map((c) => c.path);
  const forceOne = (c: Change, dir: 'up' | 'down') => {
    const msg = dir === 'up' ? `"${c.path}" 의 서버 파일을 내 파일로 덮어씁니다. 서버에서 바뀐 내용은 사라집니다. 계속할까요?` : `"${c.path}" 의 내 파일을 서버 파일로 덮어씁니다. 내가 바꾼 내용은 사라집니다. 계속할까요?`;
    if (window.confirm(msg)) void (dir === 'up' ? apply([c.path], [], true) : apply([], [c.path], true));
  };

  return (
    <div className="busywrap">
      <Err msg={err} />
      {resultBox}
      {overlay}
      <div className="strip">
        <span><History style={{ verticalAlign: -3 }} /> 마지막 동기화 <b style={{ color: 'var(--text)' }}>{st.lastSync ? fmtTime(Date.parse(st.lastSync)) : '-'}</b> 기준</span>
        <span className="mono">{props.localPath}</span><ArrowLeftRight /><span className="mono">{props.sftpLabel}:{props.remoteRoot}</span>
      </div>
      {histNote && <div className="note" style={{ margin: '0 0 12px' }}><History /><span>{histNote}</span></div>}
      <div className="syncbar">
        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <button disabled={busy} onClick={() => void scan()}><ScanSearch /> 변경 파일 비교</button>
          <button disabled={busy} title="폴더에서 직접 지운 파일을 이력에서 정리합니다. 서버 파일은 지우지 않습니다." onClick={() => void refreshHistory()}><History /> 로컬 이력 동기화</button>
          <div className="chips">
            <span className={`chip ${filter === 'all' ? 'on' : ''}`} onClick={() => setFilter('all')}>전체 {cnt('all')}</span>
            <span className={`chip ${filter === 'mine' ? 'on' : ''}`} onClick={() => setFilter('mine')}><ArrowUp style={{ width: 13, height: 13 }} /> 내 변경 {cnt('mine')}</span>
            <span className={`chip ${filter === 'server' ? 'on' : ''}`} onClick={() => setFilter('server')}><ArrowDown style={{ width: 13, height: 13 }} /> 서버 변경 {cnt('server')}</span>
            <span className={`chip ${filter === 'conf' ? 'on' : ''}`} onClick={() => setFilter('conf')}><TriangleAlert style={{ width: 13, height: 13 }} /> 충돌 {cnt('conf')}</span>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button disabled={busy || downList.length === 0} onClick={() => void apply([], downList)}><Download /> 선택 다운로드 ({downList.length})</button>
          <button className="pri" disabled={busy || upList.length === 0} onClick={() => void apply(upList, [])}><Upload /> 선택 업로드 ({upList.length})</button>
        </div>
      </div>
      <div className="plist-wrap sscroll">
        <table className="stable">
          <thead><tr><th style={{ paddingLeft: 14, width: 34 }}>
              <input type="checkbox" title="보이는 목록 전체 선택/해제 (충돌 파일 제외)" disabled={busy || selectable.length === 0} checked={allChecked}
                ref={(el) => { if (el) el.indeterminate = nChecked > 0 && !allChecked; }} onChange={toggleAll} />
            </th><th>상태</th><th>경로</th><th>내 PC (수정/크기)</th><th>서버 (수정/크기)</th><th></th></tr></thead>
          <tbody>
            {shown.length === 0 && <tr><td colSpan={6} className="dim" style={{ paddingLeft: 14 }}>{st.changes.length === 0 ? '변경된 파일이 없습니다.' : '조건에 맞는 파일이 없습니다.'}</td></tr>}
            {shown.map((c) => (
              <tr key={c.path} className={c.kind === 'conflict' ? 'conf' : ''}>
                <td style={{ paddingLeft: 14 }}>{c.kind === 'conflict' ? <span className="dim">—</span> : <input type="checkbox" checked={checked.has(c.path)} onChange={() => toggle(c.path)} />}</td>
                <td>{badge(c.kind)}</td>
                <td className="mono">/{c.path}</td>
                <td className="dim">{cell(c.lSize, c.lMtime)}</td>
                <td className="dim">{cell(c.rSize, c.rMtime !== null ? c.rMtime * 1000 : null)}</td>
                <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                  {c.kind === 'conflict' && (
                    <>
                      <button disabled={busy} onClick={() => void run(async () => { await api.syncCompare(id, c.path); })}><FileDiff /> 비교</button>{' '}
                      <button disabled={busy} title="서버 파일을 내 파일로 덮어씁니다" onClick={() => forceOne(c, 'up')}><Upload /> 내 것 올리기</button>{' '}
                      <button disabled={busy} title="내 파일을 서버 파일로 덮어씁니다" onClick={() => forceOne(c, 'down')}><Download /> 서버 것 받기</button>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="sec" style={{ marginTop: 14 }}><h2><FilterX /> 제외 목록 <span className="r">
        <button disabled={busy} onClick={() => setExText(st.excludes.join('\n'))}><Pencil /> 편집</button></span></h2>
        {exEditor}
        <div className="dim" style={{ padding: '0 16px 12px' }}>제외한 경로는 비교, 업로드, 다운로드에서 모두 빠집니다. 프로젝트에 저장되어 모든 담당자에게 공유됩니다. 바꾸면 다른 담당자의 비교에도 적용됩니다.</div></div>
      <p className="sub" style={{ marginTop: 10 }}><b>서버에서 수정</b>은 마지막 동기화 이후 다른 담당자나 디자이너가 운영서버에서 바꾼 파일입니다. <b>충돌</b>은 양쪽이 모두 바뀐 파일이라 자동 선택하지 않으며, 비교 후 직접 결정합니다. 삭제된 파일은 표시하지 않습니다.</p>
    </div>
  );
}
