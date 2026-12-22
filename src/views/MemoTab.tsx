/**
 * 메모 탭: 프로젝트 메모를 언제든 보고 고친다. 메모는 팀 전체가 공유한다.
 * 작성일: 2026-12-22
 * 작성자: Claude
 */
import { Info, Save, StickyNote } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Project } from '../../core/types';
import { api } from '../api';
import { Err } from '../ui';

export function MemoTab(props: { project: Project; active: boolean; onSaved: (p: Project) => void }) {
  const { id } = props.project;
  const [text, setText] = useState(props.project.memo);
  const [base, setBase] = useState(props.project.memo);   // 내가 보고 고치기 시작한 내용
  const [theirs, setTheirs] = useState<string | null>(null); // 저장 충돌 때 보여 줄 상대의 내용
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const dirty = text !== base;

  // 탭을 열 때 고치던 것이 없으면 다른 담당자가 바꾼 최신 내용을 다시 읽는다
  useEffect(() => {
    if (!props.active || dirty) return;
    void api.getProject(id).then((x) => {
      if (!x) return;
      setBase(x.memo); setText(x.memo); setTheirs(null); props.onSaved(x);
    }).catch((e) => setErr((e as Error).message));
  }, [props.active]);

  async function save() {
    setBusy(true); setErr('');
    try {
      const saved = await api.saveMemo(id, text, base);
      setBase(saved.memo); setTheirs(null); props.onSaved(saved);
    } catch (e) {
      setErr((e as Error).message);
      // 누가 먼저 저장했으면 그 내용을 보여 주고, 확인한 뒤 다시 저장하면 내 내용으로 바꾼다
      const latest = await api.getProject(id).catch(() => null);
      if (latest && latest.memo !== base) { setTheirs(latest.memo); setBase(latest.memo); }
    } finally { setBusy(false); }
  }

  return (
    <div className="sec">
      <h2><StickyNote /> 메모 <span className="r">팀 전체가 함께 봅니다</span></h2>
      <div style={{ padding: '12px 16px' }}>
        <textarea aria-label="메모" style={{ height: 380 }} value={text} onChange={(e) => setText(e.target.value)} />
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 8 }}>
          <button className="pri" disabled={!dirty || busy} onClick={() => void save()}><Save /> {theirs !== null ? '내 내용으로 저장' : '저장'}</button>
          {dirty && <span className="st s-warn">저장 안 됨</span>}
        </div>
        <Err msg={err} />
        {theirs !== null && (
          <>
            <div className="note" style={{ margin: '12px 0 8px' }}><Info /><span>아래는 다른 담당자가 저장한 내용입니다. 필요한 부분을 위 입력칸에 옮긴 뒤 저장하세요.</span></div>
            <textarea aria-label="다른 담당자가 저장한 메모" readOnly style={{ height: 200 }} value={theirs} />
          </>
        )}
      </div>
    </div>
  );
}
