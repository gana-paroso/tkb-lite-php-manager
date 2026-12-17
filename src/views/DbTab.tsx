/**
 * 프로젝트 상세 > DB 탭: Claude 요청 자동승인 설정, 실행 대기 요청, 운영 반영안 승인, 개발DB 변경 이력, 운영DB 실행 이력.
 * 이 화면의 모든 데이터는 이 PC에만 저장된다.
 * 작성일: 2026-12-15
 * 작성자: Claude
 */
import { Archive, Check, CircleX, Clock, Database, FolderOpen, History, Hourglass, Info, PackagePlus, Play, ScrollText, ShieldCheck, TriangleAlert, X, Zap } from 'lucide-react';
import { useEffect, useState } from 'react';
import { parseSql, tablesOf } from '../../core/sql';
import type { AutoApprove, DbRequest, DbState, HistoryEntry, Plan, SqlKind } from '../../core/types';
import { api } from '../api';
import { Err, Mine, fmtTime } from '../ui';

const KIND: Record<SqlKind, { label: string; cls: string }> = {
  select: { label: '조회', cls: 's-new' },
  dml: { label: '데이터 변경', cls: 's-up' },
  ddl: { label: '스키마 변경', cls: 's-conf' },
};
const KindBadge = ({ k }: { k: SqlKind }) => <span className={`st ${KIND[k].cls}`}>{KIND[k].label}</span>;
const short = (sql: string, n = 70) => { const one = sql.replace(/\s+/g, ' ').trim(); return one.length > n ? `${one.slice(0, n)}…` : one; };

/** 운영DB 승인 카드의 공통 본문: DDL 경고, 백업 계획, SQL */
function ProdBody(props: { sql: string; backupRoot: string }) {
  const { stmts } = parseSql(props.sql);
  const ddl = stmts.filter((s) => s.kind === 'ddl').length;
  const tables = tablesOf(stmts);
  return (
    <div className="rb">
      {ddl > 0 && <div className="risk w"><TriangleAlert /><span><b>스키마 변경 {ddl}건</b>이 포함되어 있습니다. MariaDB의 DDL은 자동 커밋되어 <b>롤백할 수 없습니다.</b></span></div>}
      <div className="risk i"><Archive /><span>{tables.length ? <>실행 전 영향 테이블 <span className="mono">{tables.join(', ')}</span> 을 자동 백업합니다. ({props.backupRoot})</> : '백업할 기존 테이블이 없습니다.'}</span></div>
      <div className="sql">{props.sql}</div>
    </div>
  );
}

export function DbTab(props: { id: string; active: boolean; localPath: string }) {
  const { id } = props;
  const [st, setSt] = useState<DbState | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirm, setConfirm] = useState<Set<string>>(new Set());
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [title, setTitle] = useState('');
  const [withSelect, setWithSelect] = useState(false);

  const load = async () => { try { setSt(await api.dbGet(id)); setErr(''); } catch (e) { setErr((e as Error).message); } };
  // 탭이 보이는 동안 2초마다 새로 읽는다 (Claude 요청이 들어오면 바로 보이도록)
  useEffect(() => {
    if (!props.active) return;
    void load();
    const t = setInterval(() => void load(), 2000);
    return () => clearInterval(t);
  }, [props.active, id]);

  /** 실행 버튼 공통 틀 */
  async function act(fn: () => Promise<{ ok: boolean; error: string } | null>, done: string) {
    setBusy(true);
    setNote(null);
    try {
      const r = await fn();
      setNote(r ? { ok: r.ok, text: r.ok ? done : r.error } : { ok: true, text: '거절했습니다. 실행하지 않았습니다.' });
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); await load(); }
  }
  const flip = (set: Set<string>, setter: (s: Set<string>) => void, k: string) => { const n = new Set(set); if (n.has(k)) n.delete(k); else n.add(k); setter(n); };

  if (!st) return <Err msg={err} />;
  const backupRoot = props.localPath ? `${props.localPath}\\.pm-backup\\` : '이 PC 앱 데이터 폴더';
  const tgt = st.target === 'dev' ? '개발DB' : '운영DB';

  const setAa = async (k: keyof AutoApprove, v: boolean) => {
    const next = { ...st.autoApprove, [k]: v };
    setSt({ ...st, autoApprove: next });
    try { await api.dbSetAutoApprove(id, next); } catch (e) { setErr((e as Error).message); await load(); }
  };
  const aaRow = (k: keyof AutoApprove, name: string, words: string, desc: string) => (
    <label className="opt" key={k}><input type="checkbox" checked={st.autoApprove[k]} onChange={(e) => void setAa(k, e.target.checked)} />
      <div><b>{name} <span className="mono dim" style={{ fontWeight: 400 }}>{words}</span></b><small>{desc}</small></div></label>
  );

  const devReqs = st.pending.filter((r) => r.target === 'dev');
  const prodReqs = st.pending.filter((r) => r.target === 'prod');
  const pendingPlans = st.plans.filter((x) => x.status === 'pending');
  const devHist = st.history.filter((h) => h.target === 'dev' && (withSelect || h.kind !== 'select'));
  const prodHist = st.history.filter((h) => h.target === 'prod');
  const canPick = (h: HistoryEntry) => h.ok && h.kind !== 'select' && !h.appliedAt;
  const selectable = devHist.filter(canPick);

  const approveBar = (key: string, onReject: () => void, onRun: () => void) => (
    <div className="rf">
      <label className="check"><input type="checkbox" checked={confirm.has(key)} onChange={() => flip(confirm, setConfirm, key)} /> SQL과 백업 계획을 확인했습니다</label>
      <div className="actions"><button className="danger" disabled={busy} onClick={onReject}><X /> 거절</button>
        <button className="go" disabled={busy || !confirm.has(key)} onClick={onRun}><Check /> 승인하고 운영DB에 실행</button></div>
    </div>
  );

  const planCard = (pl: Plan) => (
    <div className="req" key={pl.id}>
      <div className="rh"><b>반영안 #{pl.no} · {pl.title}</b><span className="st s-wait">승인 대기</span><span className="dim" style={{ marginLeft: 'auto' }}>작성: {pl.createdBy || '-'} · {fmtTime(Date.parse(pl.createdAt))}</span></div>
      <ProdBody sql={pl.sql} backupRoot={backupRoot} />
      {st.hasProd
        ? approveBar(pl.id, () => void act(() => api.dbResolvePlan(id, pl.id, 'reject'), ''), () => void act(() => api.dbResolvePlan(id, pl.id, 'run', true), `반영안 #${pl.no}을(를) 운영DB에 반영했습니다.`))
        : <div className="risk w" style={{ margin: 12 }}><TriangleAlert /><span><b>운영DB 정보가 없어 반영할 수 없습니다.</b> 수정 화면에서 운영DB를 입력하면 이 반영안을 실행할 수 있습니다. 반영안은 그대로 보관됩니다.</span></div>}
    </div>
  );

  const prodReqCard = (r: DbRequest) => (
    <div className="req" key={r.id}>
      <div className="rh"><KindBadge k={r.kind} /><b>{short(r.sql, 50)}</b><span className="st s-wait">승인 대기</span><span className="dim" style={{ marginLeft: 'auto' }}>요청: Claude · {fmtTime(Date.parse(r.at))}</span></div>
      <ProdBody sql={r.sql} backupRoot={backupRoot} />
      {approveBar(r.id, () => void act(() => api.dbResolveRequest(id, r.id, 'reject'), ''), () => void act(() => api.dbResolveRequest(id, r.id, 'run'), '운영DB에 실행했습니다.'))}
    </div>
  );

  const devReqCard = (r: DbRequest) => (
    <div className="req" key={r.id}>
      <div className="rh"><KindBadge k={r.kind} /><b>{short(r.sql, 50)}</b><span className="dim" style={{ marginLeft: 'auto' }}>요청: Claude · {fmtTime(Date.parse(r.at))}</span></div>
      <div className="rb">
        <div className="risk i"><Info /><span>"{KIND[r.kind].label}" 자동승인이 꺼져 있어 대기 중입니다. 대상 <span className="mono">{st.targetName}</span></span></div>
        <div className="sql">{r.sql}</div>
      </div>
      <div className="rf"><span className="dim">이 요청은 Claude를 실행 중인 <b>이 PC의 앱에서만</b> 실행할 수 있습니다. 실행하면 변경 이력에 기록됩니다.</span>
        <div className="actions"><button className="danger" disabled={busy} onClick={() => void act(() => api.dbResolveRequest(id, r.id, 'reject'), '')}><X /> 거절</button>
          <button className="pri" disabled={busy} onClick={() => void act(() => api.dbResolveRequest(id, r.id, 'run'), '실행했습니다.')}><Play /> 실행</button></div></div>
    </div>
  );

  const approvalCell = (h: HistoryEntry) => (h.approval === 'auto' ? <span className="st s-new"><Zap /> 자동승인</span> : <span className="dim">수동 · {h.approver || '-'}</span>);
  const resultCell = (h: HistoryEntry) => (h.ok
    ? <span className="ok"><Check style={{ verticalAlign: -3 }} /> 성공{h.kind === 'dml' ? ` · ${h.affected}행` : ''}</span>
    : <span style={{ color: 'var(--danger)' }} title={h.error}><CircleX style={{ verticalAlign: -3 }} /> 실패 · {short(h.error, 40)}</span>);

  return (
    <div>
      <Err msg={err} />
      {note && <div className={note.ok ? 'note' : 'err'} style={{ margin: '0 0 12px', display: 'block' }}>{note.text}</div>}

      <div className="sec"><h2><Zap /> Claude 요청 자동승인 <Mine /><span className="r">적용 대상: <b style={{ color: 'var(--text)' }}>{tgt} ({st.targetName})</b></span></h2>
        <div style={{ padding: '14px 16px' }}>
          <p className="dim" style={{ margin: '0 0 10px' }}>체크한 종류는 Claude가 요청하면 <b style={{ color: 'var(--text)' }}>승인 없이 바로 실행</b>하고 이력만 남깁니다. 체크하지 않은 종류는 대기 상태로 두고, 담당자가 <b style={{ color: 'var(--text)' }}>실행</b> 버튼을 눌러야 합니다.</p>
          {aaRow('select', '조회', 'SELECT · SHOW · DESCRIBE', '데이터를 읽기만 합니다. 변경 없음.')}
          {aaRow('dml', '데이터 변경', 'INSERT · UPDATE · DELETE', '행을 추가·수정·삭제합니다.')}
          {aaRow('ddl', '스키마 · 함수 변경', 'CREATE · ALTER · DROP · TRUNCATE', '테이블, 인덱스, 뷰, 함수, 프로시저, 트리거의 생성·수정·삭제. 롤백할 수 없습니다.')}
          {st.prodOnly && (st.autoApprove.dml || st.autoApprove.ddl) && (
            <div className="risk w" style={{ margin: '12px 0 0' }}><TriangleAlert /><span><b>운영DB에 바로 반영됩니다.</b> 이 프로젝트의 개발DB는 운영DB와 같은 DB라서 Claude의 변경이 승인 없이 운영 데이터에 실행됩니다. (실행 전 영향 테이블은 자동 백업합니다.)</span></div>
          )}
          <div className="dim" style={{ marginTop: 10, fontSize: 12 }}>이 설정은 내 PC의 Claude 요청에만 적용되며, 다른 담당자의 PC에는 영향을 주지 않습니다. 개발DB에서 운영DB로 반영하는 <b>반영안 실행</b>은 이 설정과 무관하게 항상 담당자가 승인해야 합니다.</div>
        </div></div>

      {devReqs.length > 0 && (
        <div className="sec"><h2><Hourglass /> Claude 실행 요청 · 개발DB <span className="r"><span className="st s-wait"><Clock /> {devReqs.length}건</span></span></h2>{devReqs.map(devReqCard)}</div>
      )}

      {(prodReqs.length > 0 || pendingPlans.length > 0) && (
        <div className="sec"><h2><ShieldCheck /> 운영 반영 승인 대기 <Mine /><span className="r"><span className="st s-wait"><Clock /> {prodReqs.length + pendingPlans.length}건</span></span></h2>
          {prodReqs.map(prodReqCard)}{pendingPlans.map(planCard)}</div>
      )}

      {st.prodOnly ? (
        <div className="sec"><h2><Database /> 운영DB와 같음</h2>
          <div className="note" style={{ margin: '14px 16px' }}><Info /><span>이 프로젝트의 개발DB는 운영DB와 같은 DB입니다. Claude는 <b>이 DB 1개만</b> 인식하며, 자동승인이 꺼진 종류는 위 승인 절차를 거쳐야만 실행됩니다.</span></div></div>
      ) : (
        <div className="sec"><h2><History /> 개발DB 변경 이력 <Mine />
          <span className="r">
            <label className="check" style={{ marginRight: 8 }}><input type="checkbox" checked={withSelect} onChange={(e) => setWithSelect(e.target.checked)} /> 조회 포함</label>
            <input type="text" placeholder="반영안 이름 (선택)" value={title} onChange={(e) => setTitle(e.target.value)} style={{ width: 180, marginRight: 8 }} />
            <button className="pri" disabled={busy || picked.size === 0} onClick={() => void act(async () => { await api.dbCreatePlan(id, [...picked], title); setPicked(new Set()); setTitle(''); return { ok: true, error: '' }; }, '반영안을 만들었습니다. 위의 승인 대기에서 확인하세요.')}><PackagePlus /> 선택 항목으로 반영안 만들기 ({picked.size})</button></span></h2>
          <div className="note" style={{ margin: '12px 16px 0' }}><Info /><span>Claude가 MCP로 개발DB에 실행한 SQL이 자동으로 기록됩니다. 운영에 반영할 항목을 선택해 반영안을 만들면 승인 대기로 올라갑니다. 이 PC에서 Claude가 실행한 SQL만 기록되며, <b>다른 담당자가 개발DB에 적용한 변경은 포함되지 않습니다.</b> DB 툴에서 직접 바꾼 변경도 기록되지 않습니다.</span></div>
          <div className="plist-wrap" style={{ margin: '12px 16px 16px' }}><table className="stable">
            <thead><tr><th style={{ paddingLeft: 14, width: 34 }}><input type="checkbox" disabled={selectable.length === 0} checked={selectable.length > 0 && selectable.every((h) => picked.has(h.id))}
              onChange={(e) => setPicked(e.target.checked ? new Set(selectable.map((h) => h.id)) : new Set())} /></th><th>시각</th><th>종류</th><th>SQL</th><th>개발DB 결과</th><th>승인</th><th>운영 반영</th></tr></thead>
            <tbody>
              {devHist.length === 0 && <tr><td colSpan={7} className="dim" style={{ paddingLeft: 14 }}>기록된 변경이 없습니다.</td></tr>}
              {devHist.map((h) => (
                <tr key={h.id}>
                  <td style={{ paddingLeft: 14 }}><input type="checkbox" disabled={!canPick(h)} checked={picked.has(h.id)} onChange={() => flip(picked, setPicked, h.id)} /></td>
                  <td className="dim">{fmtTime(Date.parse(h.at))}</td><td><KindBadge k={h.kind} /></td>
                  <td className="mono" title={h.sql}>{short(h.sql)}</td><td>{resultCell(h)}</td><td>{approvalCell(h)}</td>
                  <td className="dim">{h.appliedAt ? <span className="ok"><Check style={{ verticalAlign: -3 }} /> 반영됨 ({fmtTime(Date.parse(h.appliedAt))})</span> : !h.ok ? '반영 불가' : h.kind === 'select' ? '-' : '미반영'}</td>
                </tr>
              ))}
            </tbody></table></div>
        </div>
      )}

      <div className="sec"><h2><ScrollText /> 운영DB 실행 이력 <Mine /></h2>
        <div className="plist-wrap" style={{ margin: '12px 16px 16px' }}><table className="stable">
          <thead><tr><th style={{ paddingLeft: 14 }}>시각</th><th>내용</th><th>승인</th><th>결과</th><th>백업</th></tr></thead>
          <tbody>
            {prodHist.length === 0 && <tr><td colSpan={5} className="dim" style={{ paddingLeft: 14 }}>운영DB에 실행한 기록이 없습니다.</td></tr>}
            {prodHist.map((h) => (
              <tr key={h.id}>
                <td className="dim" style={{ paddingLeft: 14 }}>{fmtTime(Date.parse(h.at))}</td>
                <td title={h.sql}>{h.title || short(h.sql, 40)}</td><td>{approvalCell(h)}</td><td>{resultCell(h)}</td>
                <td>{h.backupDir ? <button className="ghost" onClick={() => void api.dbOpenBackup(id, h.id).catch((e: Error) => setErr(e.message))}><FolderOpen /> 열기</button> : <span className="dim">-</span>}</td>
              </tr>
            ))}
          </tbody></table></div></div>
    </div>
  );
}
