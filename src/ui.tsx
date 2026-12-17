/**
 * 화면 공용 조각. 시안(mockup/index.html)의 클래스와 구조를 그대로 쓴다.
 * 작성일: 2026-12-15
 * 작성자: Claude
 */
import { useState, type ReactNode } from 'react';
import { ArrowLeft, Eye, EyeOff, Lock, Users } from 'lucide-react';

/** 비밀번호 입력 + 보기 토글 */
export function Pw(props: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  const [show, setShow] = useState(false);
  const Icon = show ? EyeOff : Eye;
  return (
    <div className="pw">
      <input type={show ? 'text' : 'password'} value={props.value} placeholder={props.placeholder} onChange={(e) => props.onChange(e.target.value)} />
      <Icon onClick={() => setShow(!show)} />
    </div>
  );
}

/** "이 PC에만 저장" 표시 */
export const Mine = () => (
  <span className="lock"><Lock /> 이 PC에만 저장 · 공유되지 않음</span>
);

/** "팀 공유" 표시 */
export const Shared = () => (
  <span className="lock" style={{ color: 'var(--accent)' }}><Users /> 팀 공유</span>
);

/** 라벨 + 입력 한 칸 (12칸 그리드 중 span 칸) */
export function Field(props: { label: ReactNode; span?: number; children: ReactNode }) {
  return (
    <div className={`c${props.span ?? 12}`}>
      <label>{props.label}</label>
      {props.children}
    </div>
  );
}

/** 카드 섹션 */
export function Section(props: { icon: ReactNode; title: ReactNode; right?: ReactNode; children: ReactNode }) {
  return (
    <div className="sec">
      <h2>{props.icon} {props.title}{props.right && <span className="r">{props.right}</span>}</h2>
      {props.children}
    </div>
  );
}

export const Back = (props: { label: string; onClick: () => void }) => (
  <button className="ghost back" onClick={props.onClick}><ArrowLeft /> {props.label}</button>
);

export const Err = (props: { msg: string }) => (props.msg ? <div className="err">{props.msg}</div> : null);

const pad = (n: number) => String(n).padStart(2, '0');
/** 월-일 시:분 표기 */
export const fmtTime = (ms: number): string => { const d = new Date(ms); return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };

/** 숫자 입력 문자열 → 숫자 (빈 값이면 0 → 검증에서 걸러진다) */
export const toPort = (v: string): number => Number(v.replace(/\D/g, '')) || 0;
