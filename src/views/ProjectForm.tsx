/**
 * 프로젝트 등록/수정. 작업폴더만 이 PC 전용이고 나머지는 공유 저장소에 저장된다.
 * 작성일: 2026-12-15
 * 작성자: Claude
 */
import { Archive, Database, DatabaseZap, FolderOpen, Info, Plus, Save, Server, Trash2, Unlink } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { DbInfo, Endpoint, PhpList, Project } from '../../core/types';
import { api, openUrl, pick } from '../api';
import type { View } from '../App';
import { Back, Err, Field, Mine, Pw, Section, toPort } from '../ui';

export function ProjectForm(props: { id?: string; go: (v: View) => void }) {
  const [p, setP] = useState<Project | null>(null);
  const [localPath, setLocalPath] = useState('');
  // TKB-lite 세팅 (새 프로젝트 등록 때만)
  const [tkb, setTkb] = useState(false);
  // 설정의 PHP 버전 목록. 수기 입력 대신 여기서 고르게 한다
  const [php, setPhp] = useState<PhpList | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const editing = !!props.id;

  useEffect(() => {
    (async () => {
      if (props.id) {
        const x = await api.getProject(props.id);
        if (!x) return setErr('공유 저장소에서 프로젝트를 찾을 수 없습니다.');
        setP({ ...x, devDb: x.devDb ?? (await api.newProject()).devDb });
        setLocalPath((await api.getLocal(props.id)).localPath);
      } else {
        setP(await api.newProject());
      }
    })().catch((e) => setErr((e as Error).message));
  }, [props.id]);

  useEffect(() => { api.listPhp().then(setPhp, () => setPhp({ nasOk: false, rows: [] })); }, []);

  const back = () => props.go(props.id ? { n: 'detail', id: props.id } : { n: 'list' });
  if (!p) return <main><Back label="돌아가기" onClick={back} /><Err msg={err} />{!err && <p className="sub">불러오는 중…</p>}</main>;

  const up = (patch: Partial<Project>) => setP({ ...p, ...patch });
  const upEp = (k: 'sftp' | 'prodDb', patch: Partial<DbInfo>) => setP({ ...p, [k]: { ...p[k], ...patch } });
  const upDomain = (i: number, patch: { label?: string; url?: string }) => up({ domains: p.domains.map((d, j) => (j === i ? { ...d, ...patch } : d)) });
  const upDev = (patch: Partial<DbInfo>) => setP({ ...p, devDb: { ...(p.devDb as DbInfo), ...patch } });

  async function save() {
    if (!p) return;
    setErr('');
    setBusy(true);
    try {
      // 세팅 조건이 안 맞으면 프로젝트를 저장하기 전에 멈춘다
      if (tkb) await api.tkbCheck(p, localPath);
      const dup = await api.checkDuplicate(p);
      if (dup && !window.confirm(`같은 서버 경로를 쓰는 프로젝트가 이미 있습니다: ${dup}\n그래도 저장할까요?`)) return;
      const saved = await api.saveProject(p);
      if (localPath.trim()) await api.setLocalPath(saved.id, localPath.trim());
      if (tkb) {
        // 실패해도 프로젝트는 저장된 상태다. 상세 화면의 TKB-lite 카드에서 다시 시도할 수 있다
        try {
          await api.tkbStart(saved.id);
          openUrl(`${(await api.runProject(saved.id)).url}/install.php`);
        } catch { /* 상세 화면 카드에 상태가 표시된다 */ }
      }
      props.go({ n: 'detail', id: saved.id });
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  /** 보관: 모든 담당자의 목록에서 숨기고 사용을 막는다. 복원하거나 보관 상태에서 완전 삭제할 수 있다 */
  async function archive() {
    if (!p || !window.confirm(`"${p.name}" 프로젝트를 보관합니다.\n모든 담당자의 목록에서 숨겨지고 동기화·로컬 실행·Claude 연결을 쓸 수 없게 됩니다. 보관된 프로젝트에서 복원하거나 완전 삭제할 수 있습니다.`)) return;
    try {
      await api.archiveProject(p.id);
      props.go({ n: 'list' });
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  /** 내 PC에서만 연결을 끊는다. 다른 담당자와 공유 정보에는 영향이 없다 */
  async function unlink() {
    if (!p || !window.confirm(`"${p.name}" 프로젝트의 이 PC 기록(동기화 기준, DB 이력, 작업폴더 지정)을 지웁니다.\n공유 정보와 다른 담당자는 영향이 없고, 작업폴더의 파일도 그대로 남습니다. 계속할까요?`)) return;
    try {
      await api.cleanLocal(p.id);
      props.go({ n: 'list' });
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  const ep = (k: 'sftp' | 'prodDb', v: Endpoint) => (
    <>
      <Field span={4} label="IP / 호스트"><input type="text" className="mono" value={v.host} onChange={(e) => upEp(k, { host: e.target.value })} /></Field>
      <Field span={2} label="포트"><input type="text" className="mono" value={v.port || ''} onChange={(e) => upEp(k, { port: toPort(e.target.value) })} /></Field>
      <Field span={3} label="아이디"><input type="text" className="mono" value={v.user} onChange={(e) => upEp(k, { user: e.target.value })} /></Field>
      <Field span={3} label="비밀번호"><Pw value={v.password} onChange={(x) => upEp(k, { password: x })} /></Field>
    </>
  );

  return (
    <main>
      <Back label={editing ? '상세로' : '프로젝트 목록'} onClick={back} />
      <div className="head">
        <h1>{editing ? '프로젝트 수정' : '새 프로젝트'}</h1>
        {editing && <div className="actions">
          <button className="ghost" onClick={unlink}><Unlink /> 내 PC에서 연결 해제</button>
          <button className="ghost danger" onClick={archive}><Archive /> 보관</button>
        </div>}
      </div>
      <p className="sub">이 화면의 항목은 접속정보를 포함해 공유 저장소에 저장됩니다(암호화하지 않음). 단, 로컬 작업폴더는 이 PC에만 저장됩니다.</p>
      <Err msg={err} />

      <Section icon={<Info />} title="기본 정보">
        <div className="grid">
          <Field span={6} label="프로젝트명"><input type="text" value={p.name} onChange={(e) => up({ name: e.target.value })} /></Field>
          <Field label="운영서버 도메인">
            {p.domains.map((d, i) => (
              <div key={i} style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                <input type="text" aria-label="도메인 이름" placeholder="이름 (예: 대표홈페이지)" style={{ width: 180 }} value={d.label} onChange={(e) => upDomain(i, { label: e.target.value })} />
                <input type="text" aria-label="도메인 주소" className="mono" placeholder="https://" style={{ flex: 1 }} value={d.url} onChange={(e) => upDomain(i, { url: e.target.value })} />
                <button title="도메인 삭제" onClick={() => up({ domains: p.domains.filter((_, j) => j !== i) })}><Trash2 /></button>
              </div>
            ))}
            <button onClick={() => up({ domains: [...p.domains, { label: '', url: '' }] })}><Plus /> 도메인 추가</button>
          </Field>
          <Field span={6} label="PHP 버전">
            <select className="mono" value={p.phpVersion} onChange={(e) => up({ phpVersion: e.target.value })}>
              <option value="">선택하세요</option>
              {/* 이 PC에 내려받은 버전만 고를 수 있다 (실행은 내려받은 PHP로만 한다) */}
              {php?.rows.filter((r) => r.cache !== 'none').map((r) => <option key={r.version} value={r.version}>{r.version}</option>)}
              {/* 다른 PC에서 지정했거나 NAS를 읽을 수 없어 목록에 없는 값은 지우지 않고 남겨 둔다 */}
              {p.phpVersion && !php?.rows.some((r) => r.version === p.phpVersion && r.cache !== 'none') && <option value={p.phpVersion}>{p.phpVersion} (이 PC에 내려받지 않음)</option>}
            </select>
            {php && !php.rows.some((r) => r.cache !== 'none') && <div className="dim" style={{ marginTop: 4 }}>내려받은 PHP가 없습니다. 설정의 "PHP 버전 관리"에서 먼저 내려받으세요.</div>}
          </Field>
          <Field span={6} label={<>로컬 작업폴더 <Mine /></>}>
            <div style={{ display: 'flex', gap: 8 }}>
              <input type="text" className="mono" value={localPath} onChange={(e) => setLocalPath(e.target.value)} />
              <button onClick={async () => { const d = await pick.folder(); if (d) setLocalPath(d); }}><FolderOpen /> 찾아보기</button>
            </div>
          </Field>
          {!editing && (
            <Field label="TKB-lite 세팅">
              <label className="check"><input type="checkbox" checked={tkb} onChange={(e) => setTkb(e.target.checked)} /> TKB-lite 기본 모듈로 세팅</label>
              {tkb && <div className="dim" style={{ marginTop: 4 }}>
                GitHub에서 소스를 로컬 작업폴더에 내려받고 설치 화면을 엽니다. 필수: PHP 8.5 이상, DB 접속 가능, 비어 있는 로컬 폴더(운영서버 정보를 입력했다면 비어 있는 서버 루트도).
                서버에 이미 소스가 있는 프로젝트는 체크하지 말고 등록한 뒤 동기화 탭에서 내려받으세요.
                설치 DB는 {p.prodOnly ? '운영DB(개발DB와 같음)' : '개발DB'}입니다. 운영서버에는 올리지 않습니다.
              </div>}
            </Field>
          )}
        </div>
      </Section>

      <Section icon={<Server />} title="SSH / SFTP (운영서버, 선택)">
        <div className="grid">
          {!p.sftp.host.trim() && <div className="note"><Info /><span>비워 두면 동기화 없이 로컬에서만 쓰는 프로젝트로 등록됩니다. 나중에 수정 화면에서 입력할 수 있습니다.</span></div>}
          {ep('sftp', p.sftp)}
          <Field label="원격 루트 경로"><input type="text" className="mono" value={p.remoteRoot} onChange={(e) => up({ remoteRoot: e.target.value })} /></Field>
        </div>
      </Section>

      <Section icon={<Database />} title="운영 DB (MariaDB, 선택)">
        <div className="grid">
          {!p.prodDb.host.trim() && <div className="note"><Info /><span>비워 두면 개발DB만 쓰는 프로젝트로 등록됩니다. 개발DB에서 한 변경을 운영에 반영하는 반영안은 운영DB를 입력한 뒤에 실행할 수 있습니다.</span></div>}
          {ep('prodDb', p.prodDb)}
          <Field span={6} label="DB 이름"><input type="text" className="mono" value={p.prodDb.name} onChange={(e) => upEp('prodDb', { name: e.target.value })} /></Field>
        </div>
      </Section>

      <Section icon={<DatabaseZap />} title="개발 DB (필수)"
        right={<label className="check"><input type="checkbox" checked={p.prodOnly} disabled={!p.prodOnly && !p.prodDb.host.trim()} title={!p.prodDb.host.trim() ? '운영 DB를 먼저 입력하세요' : undefined} onChange={(e) => up({ prodOnly: e.target.checked })} /> 운영 DB와 같음</label>}>
        <div className="grid" style={{ opacity: p.prodOnly ? 0.55 : 1 }}>
          {/* "운영 DB와 같음"이면 운영 DB 값을 그대로 보여 주고 고치지 못하게 한다 (저장은 운영 DB 한 벌로 한다) */}
          {p.devDb && (() => {
            const d = p.prodOnly ? p.prodDb : p.devDb;
            return (
              <>
                <Field span={4} label="IP / 호스트"><input type="text" className="mono" disabled={p.prodOnly} value={d.host} onChange={(e) => upDev({ host: e.target.value })} /></Field>
                <Field span={2} label="포트"><input type="text" className="mono" disabled={p.prodOnly} value={d.port || ''} onChange={(e) => upDev({ port: toPort(e.target.value) })} /></Field>
                <Field span={3} label="아이디"><input type="text" className="mono" disabled={p.prodOnly} value={d.user} onChange={(e) => upDev({ user: e.target.value })} /></Field>
                <Field span={3} label="비밀번호"><Pw value={d.password} onChange={(v) => { if (!p.prodOnly) upDev({ password: v }); }} /></Field>
                <Field span={6} label="DB 이름"><input type="text" className="mono" disabled={p.prodOnly} value={d.name} onChange={(e) => upDev({ name: e.target.value })} /></Field>
              </>
            );
          })()}
          <div className="note"><Info /><span>{p.prodOnly
            ? '개발 DB가 운영 DB와 같은 DB입니다. Claude는 이 DB 1개만 인식하고, 모든 변경 쿼리는 자동승인 설정에 따라 실행되거나 담당자 승인을 거칩니다. 운영 데이터이므로 실행 전에 영향 테이블을 백업합니다.'
            : 'Claude는 개발DB에만 쿼리를 반영합니다. 적용한 SQL은 변경 이력에 쌓이고, 운영 배포 시 운영 반영안으로 담당자 승인을 거칩니다.'}</span></div>
        </div>
      </Section>

      <div className="actions" style={{ justifyContent: 'flex-end' }}>
        <button onClick={back}>취소</button>
        <button className="pri" disabled={busy} onClick={save}><Save /> 저장</button>
      </div>
    </main>
  );
}
