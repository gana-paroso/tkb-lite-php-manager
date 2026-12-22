/**
 * 설정: 편집기 경로, NAS 접속, 공유 저장소, PHP 버전(탐색·내려받기·업데이트·php.ini), 포트 대역.
 * 작성일: 2026-12-15
 * 작성자: Claude
 */
import { Bot, CheckCircle2, Code, Copy, Download, FileCog, FolderOpen, FolderSync, GitBranch, LogIn, HardDrive, HardDriveDownload, Network, Plug, RefreshCw, Save, ShieldCheck, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { GitStatus, PhpList, PhpRow, PublicSettings, StoreStatus } from '../../core/types';
import { api, pick, type AppInfo } from '../api';
import type { View } from '../App';
import { Back, Err, Field, Mine, Pw, Section, Shared } from '../ui';

export function Settings(props: { status: StoreStatus; onStatus: (s: StoreStatus) => void; go: (v: View) => void }) {
  const [cur, setCur] = useState<PublicSettings | null>(null);
  const [f, setF] = useState({ vscodePath: '', server: '', user: '', password: '', storePath: '', master: '', phpRoot: '', cacheDir: '', portFrom: '', portTo: '', tkbRepo: '' });
  const [app, setApp] = useState<AppInfo | null>(null);
  const [upd, setUpd] = useState('');
  const [git, setGit] = useState<GitStatus | null>(null);
  const [gitBusy, setGitBusy] = useState(false);
  const [gitNote, setGitNote] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [php, setPhp] = useState<PhpList | null>(null);
  /** 내려받기·업데이트 진행 중인 버전 */
  const [copying, setCopying] = useState('');
  const [mcpCmd, setMcpCmd] = useState('');
  const [copied, setCopied] = useState(false);
  const online = props.status.state === 'connected';

  useEffect(() => {
    void api.getSettings().then((s) => {
      setCur(s);
      setF((x) => ({
        ...x, vscodePath: s.vscodePath, server: s.nas.server, user: s.nas.user, storePath: s.storePath,
        cacheDir: s.cacheDir, portFrom: String(s.portFrom), portTo: String(s.portTo), tkbRepo: s.tkbRepo,
      }));
      void checkGit(s.tkbRepo);
    });
    void api.mcpCommand().then(setMcpCmd);
    void window.pm.appInfo().then(setApp);
    void api.getPhpRoot().then((v) => setF((x) => ({ ...x, phpRoot: v })));
    void loadPhp();
  }, []);

  const loadPhp = async () => setPhp(await api.listPhp());

  /** Git 설치·로그인 계정·저장소 접근 상태를 다시 조회한다 (입력 중인 주소 기준) */
  async function checkGit(repo: string) {
    setGitBusy(true);
    try { setGit(await api.gitStatus(repo)); } catch (e) { setMsg({ ok: false, text: (e as Error).message }); } finally { setGitBusy(false); }
  }

  /** 새 cmd 창을 열어 GitHub 로그인을 진행한다 */
  async function loginGit() {
    setGitNote('');
    try {
      await api.gitLogin(f.tkbRepo);
      setGitNote('열린 cmd 창과 브라우저에서 로그인을 진행하세요. 끝나면 [상태 확인]을 누르세요.');
    } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  }

  /** 바뀐 NAS PHP 루트를 먼저 저장한 뒤 다시 탐색한다 */
  async function rescan() {
    setMsg(null);
    try {
      if (online && f.phpRoot !== (await api.getPhpRoot())) await api.setPhpRoot(f.phpRoot);
      await loadPhp();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
  }

  /** 행 단위 작업 실행. 실패하면 상단에 메시지를 띄운다 */
  async function act(fn: () => Promise<unknown>) {
    setMsg(null);
    try { await fn(); } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  }

  const copy = (v: string) => act(async () => {
    setCopying(v);
    try {
      const ini = await api.syncPhpCache(v);
      await loadPhp();
      if (ini === 'created') setMsg({ ok: true, text: `PHP ${v}: NAS의 php.ini로 이 PC 전용 php.ini를 만들었습니다.` });
      if (ini === 'replaced') setMsg({ ok: true, text: `PHP ${v}: NAS의 php.ini가 바뀌어 이 PC 전용 php.ini에 반영했습니다. 이전 파일은 같은 폴더에 php.ini.bak-날짜로 보관했습니다. 실행 중인 로컬 서버는 다시 시작해야 적용됩니다.` });
    } finally { setCopying(''); }
  });

  if (!cur) return <main><Back label="프로젝트 목록" onClick={() => props.go({ n: 'list' })} /></main>;
  const set = (patch: Partial<typeof f>) => setF({ ...f, ...patch });

  /** 저장하고 저장소를 다시 연다. 비밀번호 칸이 비어 있으면 기존 값을 유지한다 */
  async function save() {
    setBusy(true);
    setMsg(null);
    try {
      const s = await api.saveSettings({
        vscodePath: f.vscodePath,
        cacheDir: f.cacheDir,
        tkbRepo: f.tkbRepo,
        portFrom: Number(f.portFrom),
        portTo: Number(f.portTo),
        storePath: f.storePath,
        nas: { server: f.server, user: f.user, password: f.password },
      });
      props.onStatus(s);
      if (s.state === 'connected') {
        if (f.phpRoot !== (await api.getPhpRoot())) await api.setPhpRoot(f.phpRoot);
        setMsg({ ok: true, text: '저장했습니다.' });
      } else {
        setMsg({ ok: false, text: `저장했지만 공유 저장소에 연결하지 못했습니다. ${s.message}` });
      }
      setCur(await api.getSettings());
      setF((x) => ({ ...x, password: '' }));
      await loadPhp();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function testNas() {
    setMsg(null);
    // 입력만 하고 저장하지 않은 NAS 계정도 확인할 수 있도록 먼저 저장한다(비밀번호는 비어 있으면 기존 유지)
    await api.saveSettings({ storePath: f.storePath, nas: { server: f.server, user: f.user, password: f.password } });
    setMsg(await api.testNas().then((r) => ({ ok: r.ok, text: r.message })));
  }

  const statusText = online ? <span className="ok"><CheckCircle2 style={{ verticalAlign: -3 }} /> 연결됨 · 프로젝트 {props.status.projectCount}개</span>
    : <span style={{ color: 'var(--danger)' }}>연결 안 됨</span>;

  return (
    <main>
      <Back label="프로젝트 목록" onClick={() => props.go({ n: 'list' })} />
      <div className="head"><h1>설정</h1></div>
      <p className="sub">이 화면의 설정은 모두 이 PC에만 적용됩니다. 단, <b>NAS PHP 루트 디렉토리</b>만 팀 전체에 공유됩니다.</p>
      {msg && (msg.ok ? <div className="note" style={{ margin: '0 0 12px' }}><ShieldCheck /><span>{msg.text}</span></div> : <Err msg={msg.text} />)}

      <Section icon={<Code />} title="편집기">
        <div className="grid">
          <Field label="VSCode 경로 (Code.exe)">
            <div style={{ display: 'flex', gap: 8 }}>
              <input type="text" className="mono" value={f.vscodePath} onChange={(e) => set({ vscodePath: e.target.value })} />
              <button onClick={async () => { const d = await pick.file(); if (d) set({ vscodePath: d }); }}><FolderOpen /> 찾아보기</button>
            </div>
          </Field>
        </div>
      </Section>

      <Section icon={<GitBranch />} title="TKB-lite 기본 모듈">
        <div className="grid">
          <Field label="저장소 주소 (git clone 주소, https://…)">
            <input type="text" className="mono" value={f.tkbRepo} placeholder="https://github.com/…/….git" onChange={(e) => set({ tkbRepo: e.target.value })} />
          </Field>
          <p className="sub c12" style={{ margin: 0 }}>프로젝트 등록의 `TKB-lite 세팅`이 소스를 내려받는 저장소입니다. 비공개 저장소는 이 PC에 git과 GitHub 로그인이 필요합니다.</p>
          <div className="c12" style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'center' }}>
            <span>Git {!git ? '…' : git.state === 'no-git' ? <span className="st s-conf">미설치</span> : <span className="st s-new">설치됨 {git.version}</span>}</span>
            <span>로그인 계정 {!git ? '…' : git.state === 'no-git' || git.state === 'no-gcm' ? <span className="st s-up">확인 불가</span>
              : git.accounts.length ? <span className="st s-new mono">{git.accounts.join(', ')}</span> : <span className="st s-warn">없음</span>}</span>
            <span>저장소 접근 {!git ? '…' : git.state === 'ok' ? <span className="st s-new">가능</span> : git.state === 'no-repo' ? <span className="st s-up">미확인</span> : <span className="st s-conf">불가</span>}</span>
          </div>
          {git && git.state !== 'ok' && <p className="sub c12" style={{ margin: 0 }}>{git.message}</p>}
          {gitNote && <p className="sub c12" style={{ margin: 0 }}>{gitNote}</p>}
          <div className="c12" style={{ display: 'flex', gap: 8 }}>
            <button disabled={gitBusy} onClick={() => void checkGit(f.tkbRepo)}><RefreshCw /> {gitBusy ? '확인하는 중…' : '상태 확인'}</button>
            <button disabled={!f.tkbRepo.trim() || git?.state === 'no-git'} onClick={() => void loginGit()}><LogIn /> 깃 로그인</button>
          </div>
        </div>
      </Section>

      <Section icon={<HardDrive />} title="NAS 접속 (선택)" right={statusText}>
        <div className="grid">
          <div className="note c12">
            <CheckCircle2 />
            <span>
              {cur.nas.user
                ? <>저장된 계정: <b className="mono">{cur.nas.user}</b> ({cur.nas.hasPassword ? '비밀번호 저장됨' : '비밀번호 없음'}). 이 계정으로 NAS에 로그인합니다.</>
                : <>Windows의 기존 NAS 연결을 사용 중입니다. <b>입력하지 않아도 됩니다.</b> NAS에 접근할 수 없을 때만 계정을 입력하세요.</>}
            </span>
          </div>
          <Field span={4} label="NAS 서버 주소"><input type="text" className="mono" placeholder="\\NAS" value={f.server} onChange={(e) => set({ server: e.target.value })} /></Field>
          <Field span={3} label="아이디"><input type="text" className="mono" value={f.user} onChange={(e) => set({ user: e.target.value })} /></Field>
          <Field span={3} label="비밀번호"><Pw value={f.password} placeholder={cur.nas.hasPassword ? '(저장됨 · 변경 시에만 입력)' : ''} onChange={(v) => set({ password: v })} /></Field>
          <div className="c2" style={{ alignSelf: 'end' }}><button style={{ width: '100%', justifyContent: 'center' }} onClick={testNas}><Plug /> 연결 확인</button></div>
          <div className="note"><HardDriveDownload /><span>공유 저장소와 PHP 버전 관리가 <b>같은 NAS 계정</b>을 사용합니다. 이 계정 정보는 이 PC에만 저장됩니다.</span></div>
        </div>
      </Section>

      <Section icon={<FolderSync />} title="공유 저장소" right={<Mine />}>
        <div className="grid">
          <Field label="저장소 폴더 (NAS)"><input type="text" className="mono" value={f.storePath} onChange={(e) => set({ storePath: e.target.value })} /></Field>
          <div className="note"><ShieldCheck /><span>프로젝트 정보(SFTP·DB 비밀번호 포함)는 이 폴더에 프로젝트별 JSON 파일로 암호화 없이 저장됩니다. 폴더 접근 권한을 담당자로 제한하세요.</span></div>
        </div>
      </Section>

      <Section icon={<HardDrive />} title="PHP 버전 관리" right={<><Shared /> <button onClick={rescan}><RefreshCw /> 다시 탐색</button></>}>
        <div className="grid">
          <Field label="NAS PHP 루트 디렉토리 (팀 공유)">
            <input type="text" className="mono" placeholder="\\NAS\php" disabled={!online} value={f.phpRoot} onChange={(e) => set({ phpRoot: e.target.value })} />
          </Field>
          <Field span={8} label={<>로컬 캐시 폴더 <Mine /></>}>
            <div style={{ display: 'flex', gap: 8 }}>
              <input type="text" className="mono" value={f.cacheDir} onChange={(e) => set({ cacheDir: e.target.value })} />
              <button onClick={async () => { const d = await pick.folder(); if (d) set({ cacheDir: d }); }}><FolderOpen /> 찾아보기</button>
            </div>
          </Field>
          <div className="note"><HardDriveDownload /><span>PHP는 NAS에서 직접 실행할 수 없어(확장 모듈이 로드되지 않음) <b>이 PC로 내려받은 버전만</b> 실행하고 프로젝트에서 선택할 수 있습니다. NAS 원본이 바뀌면 "원본과 다름"으로 표시되니 "업데이트"로 갱신하세요. php.ini는 이 PC 전용 파일이며 NAS 원본은 수정하지 않습니다.</span></div>
        </div>
        {php && !php.nasOk && (
          <div className="err" style={{ margin: '0 16px 12px' }}>NAS에 연결할 수 없습니다. 이 PC에 복사해 둔 버전만 표시합니다.</div>
        )}
        <table>
          <thead><tr><th style={{ paddingLeft: 16 }}>버전</th><th>NAS 경로</th><th>이 PC</th><th></th></tr></thead>
          <tbody>
            {php && php.rows.length === 0 && <tr><td colSpan={4} className="dim" style={{ paddingLeft: 16 }}>{php.nasOk ? 'NAS PHP 루트에서 php.exe가 있는 하위 폴더를 찾지 못했습니다.' : '표시할 PHP 버전이 없습니다.'}</td></tr>}
            {php?.rows.map((r) => <PhpRowView key={r.version} r={r} nasOk={php.nasOk} copying={copying === r.version}
              onCopy={() => copy(r.version)} onIni={() => act(() => api.openIni(r.version))} />)}
          </tbody>
        </table>
      </Section>

      <Section icon={<Bot />} title="Claude에 연결" right={<Mine />}>
        <div style={{ padding: '14px 16px' }}>
          <p className="dim" style={{ margin: '0 0 10px' }}>Claude Code가 이 앱의 프로젝트(소스 동기화, DB 요청)를 다루게 하려면, 아래 명령을 터미널에서 한 번 실행하세요. 이후 <b style={{ color: 'var(--text)' }}>이 앱이 실행 중일 때만</b> Claude가 사용할 수 있고, 앱이 꺼져 있으면 "앱을 먼저 실행하세요"라고 안내합니다.</p>
          <div className="sql mono" style={{ wordBreak: 'break-all' }}>{mcpCmd}</div>
          <div style={{ marginTop: 10, display: 'flex', gap: 10, alignItems: 'center' }}>
            <button disabled={!mcpCmd} onClick={() => { void navigator.clipboard.writeText(mcpCmd).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }); }}><Copy /> 명령 복사</button>
            {copied && <span className="ok"><CheckCircle2 style={{ verticalAlign: -3 }} /> 복사했습니다</span>}
          </div>
          <div className="dim" style={{ marginTop: 10, fontSize: 12 }}>비밀번호는 Claude에게 전달되지 않습니다. 앱을 다른 폴더로 옮기거나 다시 설치하면 이 명령을 다시 실행해야 합니다. 설치된 경로는 이 PC에서만 유효합니다.</div>
          <div style={{ marginTop: 14, borderTop: '1px solid var(--line)', paddingTop: 10, fontSize: 12.5 }}>
            <b>사용 가이드</b>
            <ol style={{ margin: '6px 0 0', paddingLeft: 20, lineHeight: 1.8 }}>
              <li><b>명령 복사</b>를 누르고 터미널에서 실행합니다. VSCode 터미널(<span className="mono">Ctrl+`</span>)에서 실행해도 됩니다. <span className="mono">claude</span> 명령(Claude Code)이 설치되어 있어야 합니다.</li>
              <li><span className="mono">--scope user</span>는 어느 작업폴더에서 열어도 연결되게 합니다.</li>
              <li>Claude Code에서 <span className="mono">/mcp</span>를 입력해 <span className="mono">php-manager</span>가 연결되었는지 확인합니다. VSCode의 Claude Code 확장에서도 같습니다.</li>
              <li>"already exists"가 나오면 <span className="mono">claude mcp remove php-manager</span>를 실행한 뒤 다시 등록합니다.</li>
              <li>설치한 앱에서 명령을 복사하고, 사용하는 동안 앱을 켜 둡니다(트레이에 있으면 됩니다).</li>
              <li>GitHub Copilot 등 VSCode 자체 MCP 기능에는 이 명령이 적용되지 않습니다.</li>
            </ol>
          </div>
        </div>
      </Section>

      <Section icon={<Network />} title="로컬 서버 포트 대역" right={<Mine />}>
        <div className="grid">
          <Field span={3} label="시작 포트"><input type="text" className="mono" value={f.portFrom} onChange={(e) => set({ portFrom: e.target.value.replace(/\D/g, '') })} /></Field>
          <Field span={3} label="끝 포트"><input type="text" className="mono" value={f.portTo} onChange={(e) => set({ portTo: e.target.value.replace(/\D/g, '') })} /></Field>
          <div className="note"><HardDriveDownload /><span>프로젝트 실행 시 대역 안의 빈 포트를 자동 선택합니다. 프로젝트별로 마지막 사용 포트를 우선 시도합니다.</span></div>
        </div>
      </Section>

      <Section icon={<RefreshCw />} title="앱 버전">
        <div className="grid">
          <div className="c12" style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <span className="mono">v{app?.version ?? '-'}</span>
            <button onClick={async () => { setUpd('확인하는 중…'); setUpd(await window.pm.checkUpdate()); }}><RefreshCw /> 업데이트 확인</button>
            <span className="sub" style={{ margin: 0 }}>{upd}</span>
          </div>
          <p className="sub c12" style={{ margin: 0 }}>새 버전은 앱을 켠 뒤 자동으로 확인해 받고, 창 위쪽 안내에서 재시작하면 설치됩니다.</p>
        </div>
      </Section>

      <div className="actions" style={{ justifyContent: 'flex-end' }}>
        <button className="pri" disabled={busy} onClick={save}><Save /> 저장</button>
      </div>
    </main>
  );
}

/** PHP 버전 표의 한 줄 */
function PhpRowView(props: { r: PhpRow; nasOk: boolean; copying: boolean; onCopy: () => void; onIni: () => void }) {
  const { r } = props;
  const cache = {
    none: <span style={{ color: 'var(--sub)' }}>내려받지 않음</span>,
    fresh: <span className="ok"><CheckCircle2 style={{ verticalAlign: -3 }} /> 최신</span>,
    stale: <span style={{ color: 'var(--warn)' }}><TriangleAlert style={{ verticalAlign: -3 }} /> 원본과 다름</span>,
    unknown: <span style={{ color: 'var(--sub)' }}>원본 확인 불가</span>,
  }[r.cache];
  return (
    <tr>
      <td style={{ paddingLeft: 16 }}>{r.version}</td>
      <td className="mono">{r.source ? `${r.source}\\php.exe` : '(NAS 연결 안 됨)'}</td>
      <td>{cache}</td>
      <td style={{ whiteSpace: 'nowrap', textAlign: 'right' }}>
        {/* 내려받기: 아직 없을 때. 업데이트: NAS 원본과 달라졌을 때만 누를 수 있다 */}
        <button className={r.cache === 'none' || r.cache === 'stale' ? 'pri' : ''} style={{ marginRight: 6 }}
          disabled={!props.nasOk || props.copying || r.cache === 'fresh' || r.cache === 'unknown'} onClick={props.onCopy}>
          {r.cache === 'none' ? <Download /> : <RefreshCw />} {props.copying ? (r.cache === 'none' ? '내려받는 중…' : '업데이트 중…') : r.cache === 'none' ? '내려받기' : '업데이트'}
        </button>
        <button title="VSCode로 php.ini 열기" onClick={props.onIni}><FileCog /> php.ini 열기</button>
      </td>
    </tr>
  );
}
