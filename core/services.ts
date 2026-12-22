/**
 * 화면(IPC)과 이후 MCP 브리지가 함께 쓰는 서비스 함수 모음.
 * UI에 의존하지 않으므로 테스트할 수 있다.
 * 작성일: 2026-12-15
 * 작성자: Claude
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { openDiffInVscode, openInVscode } from './editor';
import { connectDb, type ConnectDb } from './db';
import { createDbService } from './dbsvc';
import { createLocalStore, DEFAULT_EXCLUDES, ID_RE } from './local-state';
import { log } from './log';
import { isUnc, nasLogin, pathReachable, serverOf, shareOf } from './nas';
import { applyIniFromCache, cacheStatus, copyCache, ensureIni, exists, findPhpDirs, safeVersion } from './php';
import type { IniApply } from './php';
import { createRunner } from './runner';
import { connectSftp, localAbs, type Remote } from './sftp';
import { applySelected, changesOf, compileExcludes, createBaselineStore, initialInfo, initialRun, pruneMissing, takeSnapshot, type Ctx } from './sync';
import { createSettingsStore, type Vault } from './settings';
import { Store } from './store';
import { gitLogin, gitStatus, SAFE_REPO } from './git';
import { gitClone, installState, isEmptyDir, phpAtLeast, TKB_EXCLUDES, tkbRepo, tkbTarget } from './tkb';
import type { GitStatus, InitialMode, LocalState, PhpList, Project, ProjectRow, PublicSettings, SettingsPatch, StoreStatus, SyncProgress, SyncResult, SyncState, TkbStatus } from './types';
import { hasProdDb, hasSftp } from './types';

/** 저장소 연결 입력값 */
export interface StoreInput {
  storePath: string;
  nas: { server: string; user: string; password: string };
}

const validPort = (n: unknown) => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= 65535;

/**
 * 프로젝트 입력값을 검증한다. 신뢰 경계(화면 입력)에서 한 번 거른다.
 * @returns 오류 메시지, 문제 없으면 null
 */
export function validateProject(p: Project): string | null {
  if (!ID_RE.test(p.id)) return '잘못된 프로젝트 ID입니다.';
  if (!p.name.trim()) return '프로젝트명을 입력하세요.';
  // 운영서버(SFTP)는 선택 항목이다. IP를 입력했다면 나머지도 맞아야 한다
  if (hasSftp(p)) {
    if (!p.sftp.user.trim()) return 'SFTP 아이디를 입력하세요. (운영서버를 쓰지 않으면 IP도 비워 두세요.)';
    if (!validPort(p.sftp.port)) return '포트는 1~65535 사이 숫자여야 합니다.';
    if (!p.remoteRoot.trim().startsWith('/')) return '원격 루트 경로는 /로 시작해야 합니다. (예: /www)';
  }
  // DB는 개발DB가 필수이고 운영DB는 선택이다. "운영DB와 같음"(prodOnly)이면 prodDb 하나가 개발DB를 겸한다
  if (p.prodOnly) {
    if (!hasProdDb(p)) return '"운영DB와 같음"을 쓰려면 운영DB 정보(IP, DB 이름)를 먼저 입력하세요.';
  } else if (!p.devDb || !validPort(p.devDb.port) || !p.devDb.host.trim() || !p.devDb.name.trim()) {
    return '개발DB 정보(IP, 포트, DB 이름)를 입력하세요.';
  }
  if (hasProdDb(p) && (!validPort(p.prodDb.port) || !p.prodDb.name.trim())) return '운영DB 정보(IP, 포트, DB 이름)를 확인하세요.';
  return null;
}

/** 주소가 빈 도메인은 버리고, http(s)가 없으면 https를 붙여 바로가기가 열리게 한다 */
const cleanDomains = (list: Project['domains']) => list
  .map((d) => ({ label: d.label.trim(), url: d.url.trim() }))
  .filter((d) => d.url)
  .map((d) => (/^https?:\/\//i.test(d.url) ? d : { ...d, url: `https://${d.url}` }));

/**
 * 서비스 묶음을 만든다.
 * @param dataDir 앱 데이터 폴더 (%APPDATA%\php-manager)
 * @param vault 비밀 문자열 암·복호화 어댑터
 */
export function createServices(dataDir: string, vault: Vault, connect: ConnectDb = connectDb) {
  const settings = createSettingsStore(dataDir, vault);
  const local = createLocalStore(dataDir);
  const runner = createRunner();
  const baselines = createBaselineStore(dataDir);
  /** 프로젝트별 동기화 진행 상황(메모리), 취소 요청, 작업 중 표시 */
  const progress = new Map<string, SyncProgress>();
  const cancels = new Set<string>();
  const busy = new Set<string>();
  let store: Store | null = null;
  const dbs = createDbService({ dataDir, getProject: async (id) => (await requireStore().read(id)) ?? null, local, userName: () => settings.load().userName, connect });
  let status: StoreStatus = { state: 'unconfigured', message: '', projectCount: 0 };

  /**
   * UNC 경로면 NAS 접근을 준비한다. 이미 접근할 수 있으면(Windows의 기존 연결 포함) 로그인하지 않고,
   * 접근할 수 없고 계정이 있을 때만 SMB 로그인한다. 서버 주소를 비우면 경로에서 뽑는다.
   */
  async function login(nas: StoreInput['nas'], path: string): Promise<void> {
    if (!isUnc(path) || (await pathReachable(shareOf(path)))) return;
    if (nas.user) await nasLogin(nas.server || serverOf(path), nas.user, nas.password);
  }

  function requireStore(): Store {
    if (!store) throw new Error('공유 저장소에 연결되어 있지 않습니다. 설정에서 NAS 연결을 확인하세요.');
    return store;
  }

  /** 저장된 설정으로 공유 저장소를 연다. 실패 사유를 상태로 돌려준다 */
  async function unlock(): Promise<StoreStatus> {
    const s = settings.load();
    store = null;
    if (!s.storePath) {
      return (status = { state: 'unconfigured', message: '', projectCount: 0 });
    }
    try {
      await login(s.nas, s.storePath);
      if (!(await pathReachable(s.storePath))) throw new Error('NAS에 연결할 수 없습니다. 네트워크와 NAS 계정을 확인하세요.');
      store = await Store.open(s.storePath);
      status = { state: 'connected', message: '', projectCount: (await store.list()).length };
    } catch (e) {
      status = { state: 'unreachable', message: (e as Error).message, projectCount: 0 };
      log.warn('공유 저장소 연결 실패', { state: status.state, message: status.message });
    }
    return status;
  }

  /**
   * 실행할 PHP 경로. 항상 이 PC에 내려받은(로컬 캐시) PHP를 쓴다.
   * NAS(UNC) 경로의 PHP는 확장 모듈(mbstring, mysqli 등)을 불러오지 못하기 때문이다.
   */
  async function resolvePhp(version: string): Promise<string> {
    const exe = join(settings.load().cacheDir, safeVersion(version), 'php.exe');
    if (await exists(exe)) return exe;
    throw new Error(`PHP ${version}이(가) 이 PC에 내려받아져 있지 않습니다. 설정의 "PHP 버전 관리"에서 "내려받기"를 먼저 하세요.`);
  }

  /** 이 PC에 남은 프로젝트 기록을 모두 지운다: 로컬 서버 중지, 작업자 PC 기록, 동기화 기준, DB 이력 */
  async function forgetLocal(id: string): Promise<void> {
    local.remove(id);   // ID 형식 검사를 겸한다 (아래 경로에 쓰기 전에 먼저 호출)
    runner.stop(id);
    baselines.remove(id);
    await rm(join(dataDir, 'db', `${id}.json`), { force: true });
  }

  /** 보관 표시를 켜거나 끈다 (공유 저장소에 저장되어 모든 담당자에게 적용) */
  async function setArchived(id: string, archived: boolean): Promise<void> {
    const p = await requireStore().read(id);
    if (!p) throw new Error('공유 저장소에서 프로젝트를 찾을 수 없습니다.');
    await requireStore().save({ ...p, archived, updatedBy: settings.load().userName, updatedAt: new Date().toISOString() });
    if (archived) runner.stop(id);
    log.info(archived ? '프로젝트 보관' : '프로젝트 복원', { id });
  }

  /** TKB-lite 세팅 사전 검사: PHP 8.5+, 설치 DB 접속, 로컬 폴더 비어 있음, 운영서버 루트 비어 있음 */
  async function tkbCheck(p: Project, localPath: string): Promise<void> {
    if (!tkbRepo(settings.load().tkbRepo)) throw new Error('설정에서 TKB-lite 저장소 주소를 먼저 입력하세요.');
    if (!p.phpVersion) throw new Error('PHP 버전을 선택하세요.');
    if (!phpAtLeast(p.phpVersion)) throw new Error(`TKB-lite는 PHP 8.5 이상이 필요합니다. (선택한 버전: ${p.phpVersion})`);
    await resolvePhp(p.phpVersion);
    const { kind, db } = tkbTarget(p);
    const label = kind === 'dev' ? '개발DB' : '운영DB';
    if (!db.host.trim() || !db.user.trim() || !db.name.trim()) throw new Error(`${label} 정보(IP, 아이디, DB 이름)를 입력하세요.`);
    try {
      await (await connect(db)).close();
    } catch (e) {
      throw new Error(`${label}에 접속할 수 없습니다: ${(e as Error).message}`);
    }
    const dir = localPath.trim();
    if (!dir) throw new Error('로컬 작업폴더를 입력하세요.');
    if (!(await isEmptyDir(dir))) throw new Error('로컬 작업폴더가 비어 있지 않습니다. 빈 폴더를 지정하세요. (숨김 파일 포함)');
    if (!hasSftp(p)) return;   // 운영서버 정보가 없으면 서버 확인은 건너뛴다
    let remote: Remote;
    try {
      remote = await connectSftp(p.sftp, p.remoteRoot);
    } catch (e) {
      throw new Error(`운영서버에 접속할 수 없어 비어 있는지 확인하지 못했습니다: ${(e as Error).message}`);
    }
    try {
      const names = [...(await remote.list(() => false)).keys()];
      if (names.length) throw new Error(`운영서버 루트(${p.remoteRoot})에 이미 파일이 있습니다. (예: ${names[0]}) 서버에 소스가 있는 프로젝트라면 TKB-lite 세팅을 체크하지 말고 등록한 뒤, 동기화 탭에서 내려받으세요.`);
    } finally {
      remote.close();
    }
  }

  /**
   * 프로젝트의 SFTP에 연결해 동기화 작업을 실행한다. 프로젝트당 한 번에 하나만 허용한다.
   * 작업이 끝나면(성공·실패 모두) 연결을 닫고 진행 상태를 "끝남"으로 바꾼다.
   */
  async function withSync<T>(id: string, label: string, fn: (ctx: Ctx) => Promise<T>): Promise<T> {
    // 검사와 등록 사이에 await가 끼면 동시에 두 번 들어올 수 있으므로, 먼저 동기적으로 자리를 잡는다
    if (busy.has(id)) throw new Error('이미 이 프로젝트의 동기화 작업이 진행 중입니다.');
    busy.add(id);
    cancels.delete(id);
    progress.set(id, { running: true, label, done: 0, total: 0, current: '' });
    let remote: Remote | undefined;
    try {
      const l = local.get(id);
      if (!l.localPath || !(await exists(l.localPath))) throw new Error('이 PC의 작업폴더가 지정되지 않았거나 존재하지 않습니다.');
      const p = await requireStore().read(id);
      if (!p) throw new Error('공유 저장소에서 프로젝트를 찾을 수 없습니다.');
      if (!hasSftp(p)) throw new Error('이 프로젝트에는 운영서버(SFTP) 정보가 없습니다. 수정 화면에서 입력하면 동기화를 사용할 수 있습니다.');
      remote = await connectSftp(p.sftp, p.remoteRoot);
      const base = baselines.load(id);
      return await fn({
        root: l.localPath, remote, base, skip: compileExcludes(p.excludes ?? l.excludes),
        save: () => baselines.save(id, base),
        progress: (done, total, current) => progress.set(id, { running: true, label, done, total, current }),
        cancelled: () => cancels.has(id),
      });
    } finally {
      remote?.close();
      busy.delete(id);
      cancels.delete(id);
      progress.set(id, { ...progress.get(id)!, running: false });
    }
  }

  /** 성공한 연결 정보만 설정에 저장한다 */
  function persist(input: StoreInput): void {
    const cur = settings.load();
    // 계정이 있는데 서버 주소가 비어 있으면 경로에서 뽑아 설정 화면에 채운다
    const nas = input.nas.user && !input.nas.server ? { ...input.nas, server: serverOf(input.storePath) } : input.nas;
    settings.save({ ...cur, storePath: input.storePath, nas });
  }

  return {
    // ---- DB (자동승인·Claude 요청·이력·반영안) ----
    ...dbs,

    /**
     * Claude Code에 이 앱의 MCP 서버를 등록하는 명령.
     * 앱 실행 파일을 Node처럼 실행(ELECTRON_RUN_AS_NODE)하므로 설치된 PC에 Node.js가 없어도 된다.
     */
    mcpCommand(): string {
      const server = join(__dirname, '..', 'mcp', 'server.js');
      return `claude mcp add --scope user --env ELECTRON_RUN_AS_NODE=1 php-manager -- "${process.execPath}" "${server}"`;
    },

    // ---- 설정 ----
    /** 화면용 설정 (비밀번호는 설정 여부만) */
    getSettings(): PublicSettings {
      const s = settings.load();
      return {
        storePath: s.storePath,
        nas: { server: s.nas.server, user: s.nas.user, hasPassword: !!s.nas.password },
        vscodePath: s.vscodePath,
        userName: s.userName,
        portFrom: s.portFrom,
        portTo: s.portTo,
        cacheDir: s.cacheDir,
        tkbRepo: s.tkbRepo,
      };
    },

    /** 설정 저장. 비밀번호가 undefined/빈 문자열이면 기존 값 유지. 저장 후 저장소를 다시 연다 */
    async saveSettings(patch: SettingsPatch): Promise<StoreStatus> {
      const cur = settings.load();
      const portFrom = patch.portFrom ?? cur.portFrom;
      const portTo = patch.portTo ?? cur.portTo;
      if (!Number.isInteger(portFrom) || !Number.isInteger(portTo) || portFrom < 1024 || portTo > 65535 || portFrom > portTo) {
        throw new Error('포트 대역은 1024~65535 사이의 숫자이고, 시작 포트가 끝 포트보다 클 수 없습니다.');
      }
      const tkbRepo = (patch.tkbRepo ?? cur.tkbRepo).trim();
      if (tkbRepo && !SAFE_REPO.test(tkbRepo)) throw new Error('TKB-lite 저장소 주소는 https:// 로 시작하는 git 주소여야 하고, & ^ % 같은 특수문자는 쓸 수 없습니다.');
      settings.save({
        ...cur,
        storePath: patch.storePath ?? cur.storePath,
        nas: {
          server: patch.nas?.server ?? cur.nas.server,
          user: patch.nas?.user ?? cur.nas.user,
          password: patch.nas?.password || cur.nas.password,
        },
        vscodePath: patch.vscodePath ?? cur.vscodePath,
        portFrom,
        portTo,
        cacheDir: patch.cacheDir?.trim() || cur.cacheDir,
        tkbRepo,
      });
      return unlock();
    },

    /**
     * 최초 화면의 "연결 테스트": 경로만으로 접근되면(기존 Windows 연결 포함) 성공,
     * 접근할 수 없으면 계정이 필요하다고 알린다. 계정을 주면 로그인한 뒤 다시 확인한다.
     */
    async testNasPath(path: string, nas?: { user: string; password: string }): Promise<{ ok: boolean; needLogin: boolean; message: string }> {
      const p = path.trim();
      if (!p) return { ok: false, needLogin: false, message: '저장소 폴더를 입력하세요.' };
      if (!isUnc(p)) return { ok: true, needLogin: false, message: '이 PC의 폴더입니다.' };
      if (await pathReachable(shareOf(p))) return { ok: true, needLogin: false, message: '연결되었습니다. (Windows의 기존 NAS 연결을 사용합니다)' };
      if (!nas?.user) return { ok: false, needLogin: true, message: 'NAS에 접근할 수 없습니다. NAS 아이디와 비밀번호를 입력하세요.' };
      try {
        await nasLogin(serverOf(p), nas.user, nas.password);
      } catch (e) {
        return { ok: false, needLogin: true, message: (e as Error).message };
      }
      return (await pathReachable(shareOf(p)))
        ? { ok: true, needLogin: false, message: '로그인하고 연결했습니다.' }
        : { ok: false, needLogin: true, message: '로그인했지만 공유 폴더에 접근할 수 없습니다. 경로와 권한을 확인하세요.' };
    },

    /** 현재 저장된 NAS 계정으로 로그인하고 저장소 경로 접근을 확인한다 */
    async testNas(): Promise<{ ok: boolean; message: string }> {
      const s = settings.load();
      try {
        await login(s.nas, s.storePath);
        if (!s.storePath || !(await pathReachable(s.storePath))) return { ok: false, message: '저장소 폴더에 접근할 수 없습니다.' };
        return { ok: true, message: 'NAS 연결 확인됨' };
      } catch (e) {
        return { ok: false, message: (e as Error).message };
      }
    },

    // ---- 공유 저장소 ----
    /** 앱 시작 시 호출: 저장된 설정으로 연결을 시도한다 */
    unlock,

    /** 현재 연결 상태. 연결되어 있으면 프로젝트 수를 새로 센다(등록·삭제가 반영되도록) */
    async getStatus(): Promise<StoreStatus> {
      if (store && status.state === 'connected') status = { ...status, projectCount: (await store.list()).length };
      return status;
    },

    /** 최초 실행: 새 저장소를 만든다 */
    async createStore(input: StoreInput): Promise<StoreStatus> {
      await login(input.nas, input.storePath);
      await Store.create(input.storePath);
      persist(input);
      return unlock();
    },

    /** 최초 실행: 기존 저장소에 연결한다 (열 수 있어야 저장) */
    async connectStore(input: StoreInput): Promise<StoreStatus> {
      await login(input.nas, input.storePath);
      await Store.open(input.storePath); // 저장소가 아니면 여기서 예외, 설정은 저장하지 않음
      persist(input);
      return unlock();
    },

    /** 팀 공유 NAS PHP 루트 */
    getPhpRoot: (): string => store?.phpRoot ?? '',
    setPhpRoot: (v: string) => requireStore().setPhpRoot(v),

    // ---- PHP 버전 / 로컬 캐시 ----
    /** NAS PHP 루트의 버전 목록과 캐시 상태. NAS를 읽을 수 없으면 캐시에 있는 버전만 보여준다 */
    async listPhp(): Promise<PhpList> {
      const s = settings.load();
      const root = store?.phpRoot ?? '';
      try {
        if (!root) throw new Error('NAS PHP 루트 미설정');
        const dirs = await findPhpDirs(root);
        const rows = await Promise.all(dirs.map(async (d) => ({ version: d.version, source: d.dir, cache: await cacheStatus(d.dir, join(s.cacheDir, d.version)) })));
        return { nasOk: true, rows };
      } catch {
        const names = await readdir(s.cacheDir).catch(() => [] as string[]);
        const rows = [];
        for (const v of names) if (await exists(join(s.cacheDir, v, 'php.exe'))) rows.push({ version: v, source: '', cache: 'unknown' as const });
        return { nasOk: false, rows };
      }
    },

    /** NAS 원본을 로컬 캐시로 (다시) 복사하고, NAS의 php.ini가 바뀌었으면 이 PC 전용 php.ini에도 반영한다 */
    async syncPhpCache(version: string): Promise<IniApply> {
      const root = store?.phpRoot;
      if (!root) throw new Error('NAS PHP 루트가 설정되지 않았거나 NAS에 연결되어 있지 않습니다.');
      const src = join(root, safeVersion(version));
      if (!(await exists(join(src, 'php.exe')))) throw new Error(`NAS에서 PHP ${version}을(를) 찾을 수 없습니다.`);
      const dst = join(settings.load().cacheDir, version);
      await copyCache(src, dst);
      const ini = applyIniFromCache(dataDir, version, dst);
      log.info('PHP 로컬 캐시 복사', { version, ini });
      return ini;
    },

    /** 이 PC 전용 php.ini를 VSCode로 연다 (없으면 기본 내용으로 만든다) */
    openIni(version: string): void {
      openInVscode(settings.load().vscodePath, ensureIni(dataDir, version));
    },

    // ---- 로컬 실행 / VSCode ----
    /** 프로젝트를 로컬 PHP 서버로 실행한다. 포트는 설정한 대역에서 자동 선택 */
    async runProject(id: string): Promise<{ port: number; url: string }> {
      const l = local.get(id);
      if (!l.localPath || !(await exists(l.localPath))) throw new Error('이 PC의 작업폴더가 지정되지 않았거나 존재하지 않습니다.');
      const version = (store && status.state === 'connected' ? (await store.read(id))?.phpVersion : undefined) ?? l.cache?.phpVersion;
      if (!version) throw new Error('프로젝트에 PHP 버전이 지정되지 않았습니다. 수정 화면에서 지정하세요.');
      try {
        const exe = await resolvePhp(version);
        const s = settings.load();
        const port = await runner.start({
          id, exe, docRoot: l.localPath, ini: ensureIni(dataDir, version), extDir: join(dirname(exe), 'ext'),
          from: s.portFrom, to: s.portTo, preferred: l.lastPort,
          router: (await exists(join(l.localPath, 'dev-router.php'))) ? join(l.localPath, 'dev-router.php') : undefined,
        });
        local.save(id, { lastPort: port });
        return { port, url: `http://localhost:${port}` };
      } catch (e) {
        runner.note(id, `[오류] ${(e as Error).message}`);
        throw e;
      }
    },
    /** 구동 화면의 로그. after는 마지막으로 받은 total (처음엔 0) */
    runLog: (id: string, after: number): { total: number; lines: string[] } => runner.readLog(id, after),
    clearRunLog: (id: string): void => runner.clearLog(id),
    stopProject: (id: string): void => runner.stop(id),
    /** 실행 중인 프로젝트 ID → 포트 */
    running: (): Record<string, number> => runner.running(),
    /** 앱 종료 시 호출: 모든 로컬 서버를 끈다 */
    shutdown: (): void => runner.stopAll(),

    /** 작업폴더를 VSCode로 연다 */
    openVscode(id: string): void {
      openInVscode(settings.load().vscodePath, local.get(id).localPath);
    },

    // ---- Git 상태·로그인 (설정 화면. repo는 입력 중인 주소) ----
    gitStatus: (repo: string): Promise<GitStatus> => gitStatus(tkbRepo(repo)),
    /** 새 cmd 창에서 GitHub 로그인을 진행한다 (창만 띄우고 바로 돌아온다) */
    gitLogin: (repo: string): Promise<void> => gitLogin(tkbRepo(repo), join(dataDir, 'run')),

    // ---- TKB-lite 최초 세팅 ----
    /** 세팅 사전 검사. 하나라도 안 맞으면 이유를 담아 던진다 (저장 전에도 부른다) */
    tkbCheck: (p: Project, localPath: string): Promise<void> => tkbCheck(p, localPath),

    /** 소스를 내려받는다. 설치(DB·관리자·config.php)는 이어서 브라우저의 install.php에서 한다 */
    async tkbStart(id: string): Promise<void> {
      const p = await requireStore().read(id);
      if (!p) throw new Error('공유 저장소에서 프로젝트를 찾을 수 없습니다.');
      const dir = local.get(id).localPath;
      const target = tkbTarget(p).kind;
      try {
        await tkbCheck(p, dir);
        // 서버에 올리면 안 되는 파일을 공유 제외 목록에 더한다
        const excludes = [...new Set([...(p.excludes ?? []), ...TKB_EXCLUDES])];
        if (excludes.length !== (p.excludes ?? []).length) await requireStore().save({ ...p, excludes, updatedBy: settings.load().userName, updatedAt: new Date().toISOString() });
        await mkdir(dir, { recursive: true });
        await gitClone(tkbRepo(settings.load().tkbRepo), dir);
      } catch (e) {
        local.save(id, { tkb: { state: 'failed', target, error: (e as Error).message } });
        throw e;
      }
      local.save(id, { tkb: { state: 'installing', target } });
      log.info('TKB-lite 소스 내려받음', { id, target });
    },

    /** 세팅 상태. 설치가 끝났으면(install.php 삭제, config.php 생성) 완료로 바꾼다. 세팅한 적이 없으면 null */
    async tkbStatus(id: string): Promise<TkbStatus | null> {
      const l = local.get(id);
      if (!l.tkb) return null;
      let rec = l.tkb;
      if (rec.state === 'installing' && l.localPath && installState(l.localPath) === 'done') {
        rec = { ...rec, state: 'done' };
        local.save(id, { tkb: rec });
      }
      const p = await requireStore().read(id);
      if (!p) return null;
      const port = runner.running()[id];
      const base = port ? `http://localhost:${port}` : null;
      return { ...rec, db: tkbTarget(p).db, installUrl: base && `${base}/install.php`, adminUrl: base && `${base}/mng/login` };
    },

    // ---- SFTP 동기화 ----
    /** 양쪽을 스캔해 상태를 돌려준다. 기준이 없으면 초기 동기화 정보, 있으면 변경 목록 */
    syncStatus: (id: string): Promise<SyncState> => withSync(id, '변경 파일 비교', async (ctx) => {
      const snap = await takeSnapshot(ctx);
      const excludes = (await requireStore().read(id))?.excludes ?? local.get(id).excludes;
      if (!ctx.base.initialized) return { initialized: false, lastSync: null, excludes, initial: initialInfo(snap, ctx.base), changes: [] };
      return { initialized: true, lastSync: ctx.base.lastSync, excludes, initial: null, changes: await changesOf(ctx, snap) };
    }),

    /**
     * 로컬 이력 동기화: 내 PC에서 사라진 파일을 동기화 이력에서 정리한다. 서버 파일은 지우지 않는다.
     * @returns 이력에서 정리한 경로. 서버에 아직 있으면 이어지는 비교에서 "서버에 새 파일"로 표시된다
     */
    syncRefreshHistory: (id: string): Promise<string[]> => withSync(id, '내 PC 이력 정리', async (ctx) => {
      if (!ctx.base.initialized) throw new Error('먼저 초기 동기화를 완료하세요.');
      const gone = pruneMissing(ctx);
      log.info('로컬 이력 동기화', { id, removed: gone.length });
      return gone;
    }),

    /**
     * 선택한 파일을 업로드/다운로드한다. 허용되지 않는 상태(서버에서 수정된 파일 업로드 등)는 막힌다.
     * force는 충돌 파일을 한쪽으로 덮어쓸 때만(화면에서 비교 후 직접 선택) 쓴다.
     */
    syncApply: (id: string, req: { upload: string[]; download: string[]; force?: boolean }): Promise<SyncResult> => withSync(id, '파일 전송', async (ctx) => {
      if (!ctx.base.initialized) throw new Error('먼저 초기 동기화를 완료하세요.');
      const res = await applySelected(ctx, await takeSnapshot(ctx), req);
      log.info('동기화 전송', { id, done: res.done, failed: res.failed.length, force: !!req.force });
      return res;
    }),

    /** 초기 동기화. A(서버 비어 있음)와 B(로컬 비어 있음)는 확인(confirmed)이 있어야 시작한다 */
    syncInitial: (id: string, mode: InitialMode, confirmed: boolean): Promise<SyncResult> => withSync(id, '초기 동기화', async (ctx) => {
      if (ctx.base.initialized) throw new Error('이미 초기 동기화가 끝났습니다.');
      const snap = await takeSnapshot(ctx);
      const info = initialInfo(snap, ctx.base);
      if (info.resume && info.resume !== mode) throw new Error(`이전에 중단된 작업(${info.resume})을 먼저 이어서 진행하세요.`);
      if (!info.resume) {
        if (mode === 'A' && info.remote.count > 0) throw new Error('서버에 파일이 있어 초기 업로드를 할 수 없습니다.');
        if (mode === 'B' && info.local.count > 0) throw new Error('작업폴더에 파일이 있어 초기 다운로드를 할 수 없습니다.');
        if ((mode === 'C-compare' || mode === 'C-server') && (info.local.count === 0 || info.remote.count === 0)) throw new Error('한쪽이 비어 있어 이 방식은 사용할 수 없습니다.');
      }
      if ((mode === 'A' || mode === 'B') && !confirmed) throw new Error('경로를 확인했다는 체크가 필요합니다.');
      const res = await initialRun(ctx, mode, snap);
      log.info('초기 동기화', { id, mode, done: res.done, failed: res.failed.length, cancelled: res.cancelled });
      return res;
    }),

    syncProgress: (id: string): SyncProgress => progress.get(id) ?? { running: false, label: '', done: 0, total: 0, current: '' },
    /** 진행 중인 전송을 멈춘다 (처리 중인 파일은 끝내고 중단, 나중에 이어받기 가능) */
    syncCancel: (id: string): void => { if (busy.has(id)) cancels.add(id); },

    /** 제외 패턴을 저장한다. 프로젝트(공유 저장소)에 저장되어 모든 담당자에게 적용된다 */
    async syncSetExcludes(id: string, patterns: string[]): Promise<string[]> {
      const clean = patterns.map((p) => String(p).trim()).filter(Boolean);
      if (clean.some((p) => p.length > 200 || p.includes('..'))) throw new Error('제외 패턴이 올바르지 않습니다.');
      const store = requireStore();
      const p = await store.read(id);
      if (!p) throw new Error('공유 저장소에서 프로젝트를 찾을 수 없습니다.');
      await store.save({ ...p, excludes: clean, updatedBy: settings.load().userName, updatedAt: new Date().toISOString() });
      log.info('동기화 제외 목록 저장', { id, count: clean.length });
      return clean;
    },

    /** 서버 파일을 임시로 받아 내 파일과 VSCode 비교 화면으로 연다 */
    syncCompare: (id: string, path: string): Promise<void> => withSync(id, '서버 파일 받는 중', async (ctx) => {
      const mine = localAbs(ctx.root, path);
      const theirs = join(tmpdir(), `pm-diff-${randomBytes(4).toString('hex')}`, `서버-${basename(path)}`);
      await ctx.remote.download(path, theirs);
      openDiffInVscode(settings.load().vscodePath, mine, theirs);
    }),

    // ---- 프로젝트 ----
    /** 목록: 공유 프로젝트 + 내 PC 기록을 ID로 맞춰 상태를 판정한다. 연결 불가 시 내 PC 기록만 읽기 전용으로 */
    async listRows(): Promise<ProjectRow[]> {
      if (status.state !== 'connected' || !store) {
        return local.ids().flatMap((id) => {
          const c = local.get(id).cache;
          return c && local.get(id).localPath ? [{ id, ...c, domains: c.domains ?? [], status: 'offline' as const, favorite: local.get(id).favorite, archived: false }] : [];
        });
      }
      const projects = await store.list();
      const known = new Set(projects.map((p) => p.id));
      const rows: ProjectRow[] = projects.map((p) => {
        const cache = { name: p.name, domains: p.domains.map((d) => d.url), phpVersion: p.phpVersion, prodOnly: p.prodOnly };
        let ready = false;
        let favorite = false;
        if (local.has(p.id)) {
          const l = local.get(p.id);
          ready = !!l.localPath;
          favorite = l.favorite;
          if (JSON.stringify(l.cache) !== JSON.stringify(cache)) local.save(p.id, { cache });
        }
        return { id: p.id, ...cache, status: ready ? 'ready' : 'need', favorite, archived: !!p.archived };
      });
      // 내 PC 기록은 있는데 공유에는 없는 프로젝트 → 누군가 삭제함
      for (const id of local.ids()) {
        if (known.has(id)) continue;
        const c = local.get(id).cache ?? { name: id, domains: [], phpVersion: '', prodOnly: false };
        rows.push({ id, ...c, domains: c.domains ?? [], status: 'gone', favorite: local.get(id).favorite, archived: false });
      }
      return rows;
    },

    /** 빈 프로젝트 양식 (ID 발급) */
    newProject(): Project {
      const ep = (port: number) => ({ host: '', port, user: '', password: '' });
      return {
        id: randomUUID(), rev: 0, name: '', domains: [{ label: '대표홈페이지', url: '' }], memo: '', phpVersion: '', remoteRoot: '/www', excludes: [...DEFAULT_EXCLUDES],
        sftp: ep(22), prodDb: { ...ep(3306), name: '' }, prodOnly: false, devDb: { ...ep(3306), name: '' },
        updatedBy: '', updatedAt: '',
      };
    },

    getProject: (id: string): Promise<Project | null> => requireStore().read(id),

    /** 같은 서버 경로를 쓰는 다른 프로젝트의 이름 (없으면 null) */
    async checkDuplicate(p: Project): Promise<string | null> {
      return (await requireStore().findDuplicate(p))?.name ?? null;
    },

    /** 검증 후 저장. 작업자 이름과 시각을 기록한다 */
    /**
     * 메모만 저장한다. 메모는 팀이 함께 쓰는 정보라, 화면에서 보던 내용(base) 뒤에 누가 바꿨으면 덮어쓰지 않는다.
     * 작성일: 2026-12-22
     * 작성자: Claude
     */
    async saveMemo(id: string, memo: string, base: string): Promise<Project> {
      const current = await requireStore().read(id);
      if (!current) throw new Error('공유 저장소에서 프로젝트를 찾을 수 없습니다.');
      if (current.archived) throw new Error('보관된 프로젝트입니다. 복원한 뒤 수정하세요.');
      if (current.memo !== base) throw new Error('다른 담당자가 먼저 메모를 저장했습니다.');
      const s = settings.load();
      // 다른 항목은 지금 저장소에 있는 값을 그대로 둔다
      const saved = await requireStore().save({ ...current, memo, updatedBy: s.userName, updatedAt: new Date().toISOString() });
      log.info('메모 저장', { id, rev: saved.rev, by: s.userName });
      return saved;
    },

    async saveProject(p: Project): Promise<Project> {
      const err = validateProject(p);
      if (err) throw new Error(err);
      const s = settings.load();
      const saved = await requireStore().save({
        ...p,
        domains: cleanDomains(p.domains),
        devDb: p.prodOnly ? null : p.devDb,
        updatedBy: s.userName,
        updatedAt: new Date().toISOString(),
      });
      log.info('프로젝트 저장', { id: saved.id, rev: saved.rev, by: s.userName });
      return saved;
    },

    /** 보관: 목록에서 숨기고 모든 담당자의 사용(동기화·실행·Claude)을 막는다. 공유 정보는 그대로 남아 복원할 수 있다 */
    archiveProject: (id: string): Promise<void> => setArchived(id, true),
    /** 보관 해제 */
    restoreProject: (id: string): Promise<void> => setArchived(id, false),

    /**
     * 완전 삭제: 보관된 프로젝트만, 프로젝트명을 똑같이 입력해야 한다. 공유 저장소에서 지우고 내 PC 기록도 지운다.
     * 작업폴더 파일, 운영서버 파일, DB는 건드리지 않는다.
     */
    async deleteProject(id: string, confirmName: string): Promise<void> {
      const p = await requireStore().read(id);
      if (!p) throw new Error('공유 저장소에서 프로젝트를 찾을 수 없습니다.');
      if (!p.archived) throw new Error('먼저 보관한 프로젝트만 삭제할 수 있습니다.');
      if (confirmName.trim() !== p.name.trim()) throw new Error('입력한 프로젝트명이 일치하지 않습니다.');
      await requireStore().remove(id);
      await forgetLocal(id);
      log.info('프로젝트 삭제', { id });
    },

    // ---- 내 PC 전용 기록 ----
    getLocal: (id: string): LocalState => local.get(id),
    saveLocal: (id: string, patch: Partial<LocalState>): LocalState => local.save(id, patch),
    /** 내 PC 기록만 지운다(동기화 기준, DB 이력 포함). 공유 정보와 작업폴더 파일은 그대로. "공유에서 삭제됨" 정리와 "내 PC에서 연결 해제"에 쓴다 */
    cleanLocal: (id: string): Promise<void> => forgetLocal(id),

    /** 작업폴더를 지정한다(없으면 만든다) */
    /** 즐겨찾기 켜기/끄기. 내 PC에만 저장된다 */
    setFavorite(id: string, on: boolean): void {
      local.save(id, { favorite: !!on });
    },

    async setLocalPath(id: string, localPath: string): Promise<LocalState> {
      await mkdir(localPath, { recursive: true });
      return local.save(id, { localPath });
    },
  };
}

export type Services = ReturnType<typeof createServices>;
