/**
 * 공유 프로젝트 최초 연결: 이 PC의 작업폴더를 지정한다.
 * 초기 동기화(A/B/C)는 M3에서 이 화면 다음 단계로 이어 붙인다.
 * 작성일: 2026-12-15
 * 작성자: Claude
 */
import { FolderGit2, FolderOpen, Info, Link } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Project } from '../../core/types';
import { hasSftp } from '../../core/types';
import { api, pick } from '../api';
import type { View } from '../App';
import { Back, Err, Field, Mine, Section } from '../ui';

export function LinkProject(props: { id: string; go: (v: View) => void }) {
  const [p, setP] = useState<Project | null>(null);
  const [dir, setDir] = useState('');
  const [err, setErr] = useState('');

  useEffect(() => {
    api.getProject(props.id).then((x) => (x ? setP(x) : setErr('공유 저장소에서 프로젝트를 찾을 수 없습니다.'))).catch((e) => setErr((e as Error).message));
  }, [props.id]);

  const back = () => props.go({ n: 'list' });

  async function connect() {
    setErr('');
    if (!dir.trim()) return setErr('작업폴더를 지정하세요.');
    try {
      await api.setLocalPath(props.id, dir.trim());
      props.go({ n: 'detail', id: props.id });
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  return (
    <main>
      <Back label="프로젝트 목록" onClick={back} />
      <div className="head"><h1>내 PC에 연결</h1></div>
      <p className="sub">공유 저장소에 등록된 프로젝트입니다. 이 PC에서 작업할 폴더를 지정하면 사용할 수 있습니다.</p>
      <Err msg={err} />
      {p && (
        <>
          <Section icon={<FolderGit2 />} title={p.name} right={<>공유 정보 (읽기 전용) · 등록: {p.updatedBy}</>}>
            <div className="kv">
              <div className="k">운영 도메인</div><div className="mono">{p.domains.map((d) => d.url).join(', ') || '-'}</div>
              <div className="k">SFTP</div><div className="mono">{hasSftp(p) ? `${p.sftp.user}@${p.sftp.host}:${p.sftp.port} · ${p.remoteRoot}` : '없음 (로컬 전용)'}</div>
              <div className="k">PHP 버전</div><div>{p.phpVersion || '-'}</div>
            </div>
          </Section>
          <Section icon={<FolderOpen />} title="이 PC의 작업폴더" right={<Mine />}>
            <div className="grid">
              <Field label="작업폴더">
                <div style={{ display: 'flex', gap: 8 }}>
                  <input type="text" className="mono" placeholder="D:\work\project" value={dir} onChange={(e) => setDir(e.target.value)} />
                  <button onClick={async () => { const d = await pick.folder(); if (d) setDir(d); }}><FolderOpen /> 찾아보기</button>
                </div>
              </Field>
              <div className="note"><Info /><span>폴더가 없으면 새로 만듭니다. 서버와의 초기 동기화는 이후 단계(M3)에서 이 화면에 이어집니다.</span></div>
            </div>
          </Section>
          <div className="actions" style={{ justifyContent: 'flex-end' }}>
            <button onClick={back}>취소</button>
            <button className="pri" onClick={connect}><Link /> 연결</button>
          </div>
        </>
      )}
    </main>
  );
}
