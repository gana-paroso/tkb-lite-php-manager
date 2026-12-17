/**
 * 구동 탭: 로컬 서버 실행/중지와 터미널 형태의 실행 로그(php -S 접근 로그, PHP 오류, 앱 안내).
 * 작성일: 2026-12-16
 * 작성자: Claude
 */
import { ExternalLink, Play, Square, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, openUrl } from '../api';

export function RunTab(props: { id: string; active: boolean; port?: number; busy: boolean; onToggle: () => void; refresh: () => Promise<unknown> }) {
  const [lines, setLines] = useState<string[]>([]);
  const after = useRef(0);
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  // 탭이 보이는 동안 1초마다 새 로그와 실행 상태를 가져온다
  useEffect(() => {
    if (!props.active) return;
    let alive = true;
    const tick = async () => {
      const r = await api.runLog(props.id, after.current);
      if (!alive) return;
      after.current = r.total;
      if (r.lines.length) setLines((cur) => [...cur, ...r.lines].slice(-2000));
      void props.refresh();
    };
    void tick();
    const t = setInterval(() => void tick(), 1000);
    return () => { alive = false; clearInterval(t); };
  }, [props.active, props.id]);

  // 맨 아래를 보고 있을 때만 새 줄을 따라 내려간다 (위로 올려 읽는 중에는 움직이지 않는다)
  useEffect(() => {
    const el = box.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [lines]);

  return (
    <div className="sec">
      <div className="runbar">
        <button className={props.port ? '' : 'pri'} disabled={props.busy} onClick={props.onToggle}>
          {props.port ? <><Square /> 중지</> : <><Play /> 로컬 실행</>}
        </button>
        {props.port
          ? <><span className="dot on" /> 실행 중 <a className="mono" onClick={() => openUrl(`http://localhost:${props.port}`)}>http://localhost:{props.port} <ExternalLink size={12} /></a></>
          : <span className="dim">중지됨</span>}
        <span style={{ flex: 1 }} />
        <button onClick={() => { void api.clearRunLog(props.id); setLines([]); }}><Trash2 /> 로그 지우기</button>
      </div>
      <div
        className="term mono"
        ref={box}
        onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24; }}
      >
        {lines.length === 0
          ? <span className="dim">실행하면 접속 로그와 PHP 오류가 여기에 표시됩니다.</span>
          : lines.map((t, i) => <div key={i} className={/\b(Fatal error|Parse error|Uncaught|Warning|Notice|Deprecated)\b|\[오류\]/.test(t) ? 'te' : t.includes('[앱]') ? 'ta' : undefined}>{t}</div>)}
      </div>
    </div>
  );
}
