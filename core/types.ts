/**
 * 앱 전역 타입 정의.
 * 작성일: 2026-12-15
 * 작성자: Claude
 */

/** SFTP/DB 공통 접속 정보 */
export interface Endpoint {
  host: string;
  port: number;
  user: string;
  password: string;
}

/** DB 접속 정보 (DB 이름 포함) */
export interface DbInfo extends Endpoint {
  name: string;
}

/** 프로젝트의 도메인 하나 */
export interface Domain {
  /** 구분 이름 (예: "대표홈페이지") */
  label: string;
  url: string;
}

/**
 * 공유 프로젝트 정보. NAS 공유 저장소에 JSON으로 저장되는 유일한 프로젝트 데이터다.
 * (작업폴더·자동승인·이력 등은 작업자 PC 전용이라 여기에 넣지 않는다.)
 */
export interface Project {
  /** 고유 ID(UUID). 이름·도메인이 바뀌어도 같은 프로젝트임을 보장하는 기준 */
  id: string;
  /** 동시 저장 검사용 버전 번호. 저장할 때마다 1씩 증가 */
  rev: number;
  name: string;
  domains: Domain[];
  memo: string;
  /** PHP 버전 라벨 (예: "8.1"). 실제 경로는 각 PC가 NAS PHP 루트에서 찾는다 */
  phpVersion: string;
  /** 서버 쪽 루트 경로 (예: "/www") */
  remoteRoot: string;
  /** 동기화 제외 패턴. 팀 전체가 공유한다. 없으면(옛 프로젝트) 이 PC의 예전 값을 쓴다 */
  excludes?: string[];
  sftp: Endpoint;
  prodDb: DbInfo;
  /** true면 "운영DB와 같음": 개발DB는 따로 저장하지 않고 prodDb 하나가 개발DB를 겸한다 */
  prodOnly: boolean;
  devDb: DbInfo | null;
  /** 보관됨: 목록에서 숨기고 모든 담당자의 사용을 막는다. 복원하거나, 보관된 상태에서만 완전 삭제할 수 있다 */
  archived?: boolean;
  updatedBy: string;
  updatedAt: string;
}

/** Claude 요청 자동승인 3종 (작업자 PC 전용 설정) */
export interface AutoApprove {
  select: boolean;
  dml: boolean;
  ddl: boolean;
}

/** 목록을 오프라인에서도 그리기 위한 프로젝트 요약 사본 */
export interface NameCache {
  name: string;
  domains: string[];
  phpVersion: string;
  prodOnly: boolean;
}

/** 프로젝트별 작업자 PC 전용 기록 */
export interface LocalState {
  localPath: string;
  lastPort: number | null;
  autoApprove: AutoApprove;
  cache: NameCache | null;
  /** 즐겨찾기 (내 PC에서만 적용, 목록 맨 위에 표시) */
  favorite: boolean;
  /** 동기화 제외 패턴 (비교·업로드·다운로드에서 모두 빠진다) */
  excludes: string[];
  /** TKB-lite 세팅 진행 (이 PC 기준). null이면 세팅을 하지 않은 프로젝트 */
  tkb: TkbRecord | null;
}

/** failed=내려받기 실패, installing=소스를 받았고 설치 화면에서 설치 중, done=설치 끝 */
export interface TkbRecord {
  state: 'failed' | 'installing' | 'done';
  /** 설치 대상 DB (dev=개발DB, prod=운영DB) */
  target: 'dev' | 'prod';
  error?: string;
}

/** 상세 화면에 보여주는 TKB-lite 세팅 상태 */
export interface TkbStatus extends TkbRecord {
  /** 설치 화면에 입력할 DB 정보 */
  db: DbInfo;
  /** 로컬 서버가 떠 있으면 설치/관리자 화면 주소 */
  installUrl: string | null;
  adminUrl: string | null;
}

/** 작업자 PC 전용 설정 (비밀번호는 평문으로 메모리에서만 다룬다) */
export interface Settings {
  storePath: string;
  nas: { server: string; user: string; password: string };
  vscodePath: string;
  userName: string;
  /** 로컬 서버 포트 대역 */
  portFrom: number;
  portTo: number;
  /** PHP 로컬 캐시 폴더 (NAS의 PHP를 내려받아 두는 곳. 실행은 항상 여기서 한다) */
  cacheDir: string;
  /** TKB-lite 기본 모듈 저장소의 git 주소 (https://…). 비어 있으면 TKB-lite 세팅을 쓸 수 없다 */
  tkbRepo: string;
}

/** Git 상태: no-git 미설치, no-gcm 자격 증명 관리자 없음, no-repo 주소 없음/잘못됨, no-account 로그인 없음, denied 계정은 있으나 접근 불가, ok 접근 가능 */
export type GitState = 'no-git' | 'no-gcm' | 'no-repo' | 'no-account' | 'denied' | 'ok';

export interface GitStatus {
  state: GitState;
  /** git 버전 (미설치면 빈 문자열) */
  version: string;
  /** 로그인된 GitHub 계정 이름 (토큰은 읽지 않는다) */
  accounts: string[];
  message: string;
}

/** 화면에 내려보내는 설정 (비밀번호는 설정 여부만 노출) */
export interface PublicSettings {
  storePath: string;
  nas: { server: string; user: string; hasPassword: boolean };
  vscodePath: string;
  userName: string;
  portFrom: number;
  portTo: number;
  cacheDir: string;
  tkbRepo: string;
}

/** 설정 저장 요청. 비밀번호가 undefined면 기존 값을 유지한다 */
export interface SettingsPatch {
  storePath?: string;
  nas?: { server?: string; user?: string; password?: string };
  vscodePath?: string;
  portFrom?: number;
  portTo?: number;
  cacheDir?: string;
  tkbRepo?: string;
}

export type StoreState = 'unconfigured' | 'connected' | 'unreachable';

export interface StoreStatus {
  state: StoreState;
  message: string;
  projectCount: number;
}

/** 목록 행 상태: ready=사용 가능, need=설정 필요, gone=공유에서 삭제됨, offline=연결 불가(읽기 전용) */
export type RowStatus = 'ready' | 'need' | 'gone' | 'offline';

/** 설정 화면의 PHP 버전 한 줄. cache는 core/php.ts의 CacheState */
export interface PhpRow {
  version: string;
  /** NAS 원본 폴더 (NAS를 읽을 수 없으면 빈 문자열) */
  source: string;
  cache: 'none' | 'fresh' | 'stale' | 'unknown';
}

export interface PhpList {
  nasOk: boolean;
  rows: PhpRow[];
}

/** 변경 종류: 내가 수정 / 내 PC에 새 파일 / 서버에서 수정 / 서버에 새 파일 / 충돌(양쪽 수정·양쪽 새 파일) */
export type ChangeKind = 'mine' | 'new-local' | 'theirs' | 'new-remote' | 'conflict';

export interface Change {
  path: string;
  kind: ChangeKind;
  lSize: number | null;
  /** 로컬 수정시각(ms) */
  lMtime: number | null;
  rSize: number | null;
  /** 서버 수정시각(초) */
  rMtime: number | null;
}

/** 초기 동기화 방식: A=서버 비어 있음(전체 업로드), B=로컬 비어 있음(전체 다운로드), C-compare=내용 비교로 기준 만들기, C-server=서버 기준으로 맞추기 */
export type InitialMode = 'A' | 'B' | 'C-compare' | 'C-server';

export interface InitialInfo {
  /** 상황: A=서버 0개, B=로컬 0개, C=양쪽 모두 있음 */
  kind: 'A' | 'B' | 'C';
  local: { count: number; size: number };
  remote: { count: number; size: number };
  /** C에서: 같은 경로 / 내 PC에만 / 서버에만 */
  same: number;
  localOnly: number;
  remoteOnly: number;
  /** 이전에 중단된 초기 동기화 모드 (있으면 이어받기) */
  resume: InitialMode | null;
}

export interface SyncState {
  initialized: boolean;
  lastSync: string | null;
  excludes: string[];
  initial: InitialInfo | null;
  changes: Change[];
}

export interface SyncProgress {
  running: boolean;
  label: string;
  done: number;
  total: number;
  current: string;
}

export interface SyncResult {
  done: number;
  failed: { path: string; error: string }[];
  cancelled: boolean;
}

export interface ProjectRow {
  id: string;
  name: string;
  domains: string[];
  phpVersion: string;
  prodOnly: boolean;
  status: RowStatus;
  favorite: boolean;
  /** 보관됨: 목록에서 숨기고 사용을 막는다 (복원하거나 완전 삭제할 수 있다) */
  archived: boolean;
}

// ---------------------------------------------------------------- DB (M4)

/** SQL 종류: 조회 / 데이터 변경 / 스키마·함수 변경(판정 불가 포함) */
export type SqlKind = 'select' | 'dml' | 'ddl';
/** Claude가 직접 다루는 DB: 개발DB가 있으면 dev, "운영DB만 사용"이면 prod */
export type DbTarget = 'dev' | 'prod';

export interface StmtResult {
  sql: string;
  ok: boolean;
  affected?: number;
  /** 조회 결과 (최대 200행). 이력에는 저장하지 않는다 */
  rows?: Record<string, unknown>[];
  truncated?: boolean;
  error?: string;
}

export interface ExecResult {
  ok: boolean;
  kind: SqlKind;
  results: StmtResult[];
  error: string;
  /** 실행 전에 만든 백업 폴더 (운영DB 변경일 때만) */
  backupDir: string | null;
}

/** 이 PC에 쌓이는 실행 이력 (개발DB 변경 이력 + 운영DB 실행 이력) */
export interface HistoryEntry {
  id: string;
  at: string;
  target: DbTarget;
  kind: SqlKind;
  sql: string;
  ok: boolean;
  affected: number;
  error: string;
  approval: 'auto' | 'manual';
  /** 수동 승인자(Windows 계정명). 자동승인이면 빈 문자열 */
  approver: string;
  /** 운영 실행 이력의 표시 이름 (반영안 제목 또는 "Claude 요청") */
  title: string;
  planId: string | null;
  backupDir: string | null;
  /** 개발DB 항목이 운영에 반영된 시각 */
  appliedAt: string | null;
}

/** 개발DB 변경을 묶은 운영 반영안 */
export interface Plan {
  id: string;
  no: number;
  title: string;
  entryIds: string[];
  sql: string;
  status: 'pending' | 'done' | 'failed' | 'rejected';
  createdAt: string;
  createdBy: string;
  resolvedAt: string | null;
  error: string;
}

/** 담당자의 실행 버튼을 기다리는 Claude 요청 (메모리에만 있고 앱을 닫으면 사라진다) */
export interface DbRequest {
  id: string;
  at: string;
  kind: SqlKind;
  target: DbTarget;
  sql: string;
  stmts: { sql: string; kind: SqlKind }[];
  /** 운영DB 변경이면 실행 전에 백업할 테이블 */
  tables: string[];
}

export interface DbState {
  target: DbTarget;
  targetName: string;
  /** 개발DB가 운영DB와 같은 DB (운영DB와 같음 체크) */
  prodOnly: boolean;
  /** 운영DB 정보가 있는지. 없으면 운영 반영안을 실행할 수 없다 */
  hasProd: boolean;
  autoApprove: AutoApprove;
  pending: DbRequest[];
  plans: Plan[];
  history: HistoryEntry[];
}

/** Claude(MCP)가 받는 결과 */
export type DbOutcome =
  | { status: 'done'; result: ExecResult }
  | { status: 'pending'; requestId: string; kind: SqlKind }
  | { status: 'rejected' | 'expired' };

/** 운영서버(SFTP) 정보가 입력되어 있는지. 비어 있으면 동기화 없이 로컬에서만 쓰는 프로젝트다 */
export const hasSftp = (p: Pick<Project, 'sftp'>): boolean => p.sftp.host.trim() !== '';

/** 운영DB 정보가 입력되어 있는지. 비어 있으면 개발DB만 쓰는 프로젝트다 ("운영DB와 같음"일 때는 그 DB가 prodDb에 들어 있다) */
export const hasProdDb = (p: Pick<Project, 'prodDb'>): boolean => p.prodDb.host.trim() !== '';
