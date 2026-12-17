# PHP Manager 구현 계획서

작성일: 2026-12-15 · 상태: **초안 (사용자 확인 전, 코드 작성 시작 안 함)**
UI 기준: [mockup/index.html](mockup/index.html) (확정 시안)

## 0. 목적과 범위

소규모 PHP + MariaDB(Cafe24) 프로젝트를 여러 담당자(개발자·디자이너)가 공유 관리하고, Claude가 MCP로 소스 작업·SFTP 동기화·DB 반영을 돕는 **Windows 11 데스크톱 앱**.

| 구분 | 내용 |
|---|---|
| 포함 | 프로젝트 공유 관리, NAS PHP 버전 관리·로컬 실행, VSCode 열기, SFTP 양방향 동기화(변경 감지·초기 동기화), DB 변경 이력·운영 반영 승인, Claude용 MCP 서버 |
| 제외 (1차) | SSH 키 인증, 파일 **삭제** 동기화, 자동 배포, 충돌 병합(비교 후 직접 선택만), 담당자별 권한 구분 |

## 1. 아키텍처

```
┌─ Electron 앱 (엔진: 모든 로직과 비밀정보 보유) ──────────────┐
│  renderer(React) ──IPC──► main ──► core/* (설정·저장소·SFTP·DB…) │
│                              └─► api-server (127.0.0.1 + 토큰)   │
└──────────────────────────────────────▲───────────────────────┘
                                       │ HTTP(로컬)
        Claude Code ──stdio──► mcp/server.ts (얇은 브리지, 비밀정보 없음)
```

핵심 결정 (이유 포함)
1. **MCP 서버는 앱에 요청을 넘기는 브리지**다. 비밀번호 복호화(Electron `safeStorage`)는 앱 안에서만 가능하고, 승인 버튼도 앱 GUI에 있기 때문이다. 앱이 꺼져 있으면 MCP는 "앱을 먼저 실행하세요"를 반환한다.
2. **Claude에게 비밀번호를 절대 반환하지 않는다.** 접속은 앱 내부에서만 수행하고 결과만 돌려준다.
3. **로컬 저장은 JSON 파일**만 쓴다(`better-sqlite3` 등 네이티브 모듈 배제 → Electron 재빌드 문제 회피).
4. 암호화는 Node 내장 `crypto`(scrypt + AES-256-GCM)만 쓴다. 암호 라이브러리 추가 없음.
5. 로직은 `core/`에 두고 IPC와 HTTP API가 **같은 서비스 함수**를 호출한다(중복 구현 금지).

기술: Electron + TypeScript, React + Vite, `lucide`(아이콘), Pretendard/JetBrains Mono(번들), `ssh2`(SFTP), `mysql2`, `@modelcontextprotocol/sdk`, `zod`, 테스트 `vitest`.

## 2. 데이터 저장 위치

**원칙: 공유하는 것은 "프로젝트 정보"와 "PHP 모듈 경로"뿐이다. 그 외 모든 설정과 기록은 작업자 PC 고유다.**

| 구분 | 데이터 | 위치 | 비고 |
|---|---|---|---|
| **공유** | 프로젝트 정보(프로젝트명, 도메인, 메모, SFTP/DB 접속정보, 원격 루트, PHP 버전 라벨) | NAS `\\NAS\php-manager\data\<ID>.pmproj` | 암호화, `rev` 번호로 동시 저장 검사 |
| **공유** | 저장소 메타(KDF 파라미터, 마스터 비밀번호 검증값) + **NAS PHP 루트 경로** | NAS `store.json` | PHP 루트 변경은 전원에게 적용됨(UI에 "팀 공유" 표시) |
| 내 PC | NAS 계정, 마스터 비밀번호, 공유 저장소 경로, VSCode 경로, 로컬 캐시 폴더·사용 여부, 포트 대역 | `%APPDATA%\php-manager\settings.json` | 비밀번호류는 `safeStorage` 암호문. 공유 저장소 경로는 저장소를 찾기 위한 시작점이라 반드시 로컬 |
| 내 PC | 작업폴더, 마지막 포트, 동기화 기준, **자동승인 설정**, **DB 변경 이력·반영안·운영 실행 이력·대기 중인 Claude 요청** | `%APPDATA%\php-manager\local\<ID>.json` | 동기화 기준은 파일별 `{size,lMtime,lHash,rSize,rMtime}` |
| 내 PC | PC별 php.ini | `%APPDATA%\php-manager\ini\<버전>\php.ini` | 실행 시 `-c`로 지정 |
| 내 PC | 로그 | `%APPDATA%\php-manager\logs\` | |

## 3. 파일 목록과 주요 로직

> 규칙: 로그는 `core/log.ts`만 사용(`console.log` 금지), 새 함수에는 JSDoc(작성일·작성자·설명)과 비즈니스 로직 한국어 주석.

### 3-1. 프로젝트 설정·빌드
| 파일 | 내용 |
|---|---|
| `package.json`, `tsconfig.json`, `vite.config.ts` | 의존성·빌드·`npm run dev/build/test` 스크립트 |
| `.gitignore` | `node_modules`, `dist`, `*.pmproj` 등 (현재 git 저장소 아님, §7-5) |

### 3-2. `core/` — UI 비의존 로직 (테스트 대상)
| 파일 | 주요 로직 |
|---|---|
| `types.ts` | `Project`, `LocalState`, `Settings`, `SyncEntry`, `DbRequest` 등 타입 |
| `log.ts` | 파일 로거 (레벨, 날짜별 파일, **비밀번호 마스킹**) |
| `crypto.ts` | `encrypt/decrypt(buf, masterPw)`: scrypt로 키 파생, AES-256-GCM, 포맷 `{v,salt,iv,tag,data}` |
| `settings.ts` | 로컬 설정 읽기/쓰기, `safeStorage`로 비밀번호 필드 암·복호화 |
| `nas.ts` | `net use \\NAS /user:ID PW`로 SMB 로그인(인자 배열로 spawn, 셸 미사용), 연결 확인, 오류 1219(다른 계정 이미 연결) 안내 |
| `store.ts` | 공유 저장소: 초기화(새로 만들기)/연결(검증값으로 마스터 비밀번호 확인), **NAS PHP 루트 경로 읽기/저장(`store.json`)**, 프로젝트 목록·읽기·저장(`rev` 불일치 시 충돌 오류, 임시파일→rename 원자적 쓰기), 중복 경고(SFTP 호스트+ID+루트 일치) |
| `local-state.ts` | `local/<ID>.json` 읽기/쓰기(작업폴더·동기화 기준·자동승인·DB 이력/반영안/대기 요청), 목록 상태 판정(사용 가능/설정 필요/공유에서 삭제됨), 연결 실패와 파일 없음 구분 |
| `php.ts` | NAS 루트 하위 `*/php.exe` 탐색·`php -v` 검증, 로컬 캐시 복사/원본 비교(파일 수·크기·수정시각), PC별 php.ini 생성·`-c` 지정, `php -S` 실행/중지(자식 프로세스 맵, 종료 시 `taskkill /T`), 포트 선택(대역 안에서 마지막 포트 우선, `net.createServer`로 바인딩 시험) |
| `editor.ts` | VSCode 실행(`Code.exe <폴더>` / php.ini 열기), 분리 실행 |
| `sftp.ts` | `ssh2` 연결, 재귀 목록(제외 패턴 적용), stat, 업/다운로드(임시파일→rename, 동시 4개), 모든 경로를 원격 루트·로컬 작업폴더 안으로 정규화(경로 탈출 차단) |
| `sync.ts` | **3자 비교**: 로컬·서버를 각각 기준 기록과 비교. 로컬은 크기·수정시각이 바뀐 파일만 해시(sha1). 서버는 크기·수정시각. 판정: 내가 수정 / 서버에서 수정 / 충돌 / 새 파일(양쪽). 업로드 직후 서버 stat을 다시 읽어 기준 갱신. 100개 처리마다 기준 중간 저장(이어받기). 기본 제외: `.git/**`, `.vscode/**`, `.pm-backup/**`(DB 백업이 서버로 올라가는 사고 방지) |
| `initial-sync.ts` | 기준 없음 상태 분류 A(서버 0개)/B(로컬 0개)/C(양쪽). A: 루트 경로 재확인 후 전체 업로드. B: 폴더가 비었는지 확인 후 전체 다운로드. C: ①내용 비교(같은 경로·같은 크기는 서버 파일을 받아 해시 비교, 같으면 변경없음/다르면 충돌) ②서버 기준(로컬을 `<폴더>_backup_날짜`로 백업 후 덮어쓰기) |
| `db.ts` | `mysql2` 연결, SQL 분할(따옴표·주석 인식), **3종 분류**: `select`(SELECT/SHOW/DESCRIBE/EXPLAIN) · `dml`(INSERT/UPDATE/DELETE/REPLACE) · `ddl`(CREATE/ALTER/DROP/TRUNCATE/RENAME — 테이블·인덱스·뷰·함수·프로시저·트리거). 여러 문장이면 가장 위험한 종류(ddl>dml>select)로 판정, **판정 불가는 ddl로 취급**(가장 엄격). 조회 실행은 읽기 전용 연결(`SET SESSION TRANSACTION READ ONLY`) + 결과 행 수 상한(200) |
| `approvals.ts` | **자동승인 정책 판정**: Claude 요청의 종류가 **이 PC의** `local/<ID>.json`의 `autoApprove`(`{select,dml,ddl}`)에서 체크되어 있으면 즉시 실행하고 이력(승인=자동)만 기록, 아니면 대기 요청을 만들고 담당자가 `실행`을 누를 때만 실행(승인=수동+승인자). 대상 DB는 **개발DB가 있으면 개발DB, 없으면 운영DB**. 개발DB→운영DB **반영안 실행은 자동승인과 무관하게 항상 수동 승인**. 실행 시 영향 테이블 자동 백업(`SHOW CREATE TABLE` + INSERT 덤프, 큰 테이블은 경고) → DML은 트랜잭션, DDL은 롤백 불가 경고 → 문장별 결과·승인 방식·승인자 기록 |
| `services.ts` | 위 모듈을 묶은 서비스 함수 집합(IPC·HTTP API 공용). 개발DB 유무(`prodOnly`)에 따라 MCP에 보이는 DB를 1개로 제한 |

### 3-3. `electron/`
| 파일 | 내용 |
|---|---|
| `main.ts` | 창 생성(`contextIsolation`, CSP), IPC 등록, API 서버 시작, 앱 종료 시 자식 PHP 프로세스 정리 |
| `preload.ts` | `contextBridge`로 services 호출 노출 |
| `api-server.ts` | `127.0.0.1` 임의 포트 + 토큰, 포트·토큰을 `%APPDATA%\php-manager\api.json`에 기록, 엔드포인트는 MCP 도구와 1:1 |

### 3-4. `mcp/`
| 파일 | 내용 |
|---|---|
| `server.ts` | stdio MCP 서버. 도구 정의(zod 스키마) → `api.json`을 읽어 앱 API 호출 → 결과 반환(비밀번호 마스킹). 앱 미실행 시 안내 오류 |

### 3-5. `src/` — React UI (시안 이식)
| 파일 | 내용 |
|---|---|
| `main.tsx`, `App.tsx`, `styles.css`, `fonts/` | 화면 전환 상태, 시안 CSS 이식, 폰트 번들 |
| `views/Welcome.tsx` | 최초 실행: NAS 계정 + 새 저장소 만들기/기존 저장소 연결 |
| `views/ProjectList.tsx` | 목록, 상태 배지·필터, 공유 저장소 상태 표시줄, 연결 끊김 처리 |
| `views/ProjectForm.tsx` | 등록/수정, 개발DB 체크박스("운영DB만 사용"), 접속 테스트 |
| `views/LinkProject.tsx` | 공유 프로젝트 최초 연결(작업폴더 지정) |
| `views/ProjectDetail.tsx` + `OverviewTab.tsx` `SyncTab.tsx` `DbTab.tsx` | 상세(개요/동기화/DB), 초기 동기화 화면, 승인 화면 |
| `views/Settings.tsx` | 편집기, NAS 접속, 공유 저장소, PHP 버전·캐시·php.ini, 포트 대역 |

### 3-6. `tests/` (vitest)
`crypto.test.ts`(암·복호화 왕복, 틀린 비밀번호 거부), `sync.test.ts`(판정 표 전 경우), `sql.test.ts`(select/dml/ddl 분류, 다중 문장·주석, 판정 불가→ddl), `approvals.test.ts`(자동승인 3종 × 체크 조합 표, 설정이 다른 PC에 영향을 주지 않는지), `ports.test.ts`(점유 포트 건너뛰기), `paths.test.ts`(경로 탈출 차단)

## 4. MCP 도구

| 도구 | 동작 | 안전장치 |
|---|---|---|
| `list_projects` | 내 PC에 설정된 프로젝트 목록 | 비밀번호 제외 |
| `get_project` | 프로젝트 상세(이 PC의 자동승인 설정 포함) | 비밀번호 마스킹 |
| `sync_status` | 로컬↔서버 변경 파일 목록 | 읽기 전용 |
| `sftp_upload` | 지정 파일 업로드 | **내가 수정/새 파일만** 허용, 서버에서 수정·충돌 파일은 거부(앱에서 해결), 작업폴더 밖 경로 거부 |
| `sftp_download` | 지정 파일 다운로드 | 로컬 변경이 있는 파일 덮어쓰기 거부 |
| `db_execute` | SQL 실행 요청(조회·변경 통합). 앱이 종류를 판정해 **자동승인 체크면 즉시 실행+이력, 아니면 대기** | 종류 판정은 앱이 수행(Claude가 지정 불가). 대기 시 `pending`과 `requestId` 반환(최대 60초 대기 후 반환) |
| `db_result` | `db_execute`가 `pending`으로 돌려준 요청의 처리 결과 확인(done/rejected/expired/pending). 60초 안에 승인되지 않은 요청을 이어서 확인하려고 추가 | 요청 ID는 이 PC의 앱 메모리에만 있다 |

**Claude Code 연결(개발 중)**: 앱을 실행한 뒤 `claude mcp add php-manager -- node D:\dev\repo\php-manager\dist-electron\mcp\server.js` (M6: 설정 화면의 "Claude에 연결" 카드가 앱 실행 파일을 Node처럼 실행하는 등록 명령을 보여 주고 복사할 수 있게 한다. 설치 파일은 `npm run dist` → `release/PHP Manager Setup <버전>.exe`). 앱이 꺼져 있으면 도구가 "앱을 먼저 실행하세요"를 돌려준다.
| `request_status` | 요청 상태 조회(대기/실행/거절, 결과) | |

대상 DB는 개발DB가 있으면 개발DB, "운영DB만 사용" 프로젝트에서는 운영DB 1개뿐이다. 후자에서 변경 종류(dml·ddl)를 자동승인하면 **승인 없이 운영 데이터에 실행**되므로 UI가 경고를 표시한다. 개발DB→운영DB 반영은 Claude가 요청할 수 없고 담당자가 앱에서 반영안을 만들어 승인한다.

## 5. 마일스톤과 성공 기준

| 단계 | 범위 | 성공 기준 (검증 방법) |
|---|---|---|
| **M1** | 뼈대, 설정(NAS·공유 저장소), 프로젝트 목록/등록/수정, 암호화 저장 | 테스트 통과. 두 번째 PC(또는 다른 Windows 계정)에서 같은 NAS를 연결하면 등록된 프로젝트가 보이고, 틀린 마스터 비밀번호는 거부됨 |
| **M2** | PHP 버전 탐색·캐시·php.ini, 로컬 실행(포트 자동), VSCode 열기 | 두 프로젝트 동시 실행 시 서로 다른 포트, 앱 종료 후 php 프로세스가 남지 않음 |
| **M3** | SFTP 동기화(비교, 업/다운로드, 초기 동기화 A/B/C) | 테스트 서버에서 판정표 전 경우 재현, 업로드 직후 "서버에서 수정"으로 잘못 나오지 않음, 중간 중단 후 이어받기 |
| **M4** | DB 접속, 개발DB 이력, 반영안, 승인·실행·백업 | 자동승인이 꺼진 종류는 `실행`을 누르기 전까지 실행되지 않음, 켜진 종류는 즉시 실행되고 이력에 "자동승인"으로 남음, 혼합 SQL은 가장 위험한 종류로 판정, 반영안 실행은 항상 수동 승인, 실패 시 이력·백업 남음, DDL 경고 표시 |
| **M5** | api-server + MCP 서버 | Claude Code에서 도구 목록 확인, 위 안전장치 거부 케이스 동작 |
| **M6** | 설치 파일(electron-builder), "Claude에 연결" 안내 버튼 | 설치 후 클린 PC에서 실행 |

각 단계가 끝날 때마다 시안과 비교해 보여드리고 확인받은 뒤 다음 단계로 진행한다.

## 6. 구현 시 참고할 위험

1. **NAS가 끊기면** 공유 저장소와 PHP 루트가 동시에 막힌다 → "NAS에 연결할 수 없음" 하나로 표시. 로컬 캐시된 PHP는 계속 실행 가능("로컬 캐시로 실행 중" 표시).
2. **SMB 오류 1219**: 같은 NAS에 다른 계정으로 이미 연결된 PC에서는 로그인이 거부될 수 있다.
3. **`net use`의 비밀번호**가 명령줄 인자로 잠깐 노출된다(대안 `cmdkey` 검토 후 M1에서 결정).
4. Cafe24 SFTP의 **수정시각 정밀도**(초 단위 가능성)와 시간대는 M3 초반에 실서버로 측정한다.
5. DDL은 자동 커밋되므로 **여러 SQL 중 일부만 성공**하는 경우가 있다 → 실행 이력에 문장별 결과를 남기고 UI에 부분 성공을 표시.
6. 큰 테이블 백업은 시간·용량 문제 → 행 수 임계값 초과 시 담당자 확인.
7. 동기화 기준 JSON이 커질 수 있다(수만 파일) → 제외 목록과 증분 저장으로 완화.
8. 마스터 비밀번호 분실은 복구 불가(시안에 경고 있음).
9. **반영안 누락 위험**: 이력이 PC별이라, 담당자 A가 개발DB에 적용한 스키마 변경을 담당자 B의 PC는 모른다. B가 운영 반영안을 만들면 A의 변경이 빠질 수 있다. 완화책(선택): 운영 반영 전 개발DB와 운영DB의 스키마 차이를 비교해 보여주는 기능, 또는 변경 이력만 공유 저장소에 두는 예외. 1차는 원칙대로 PC별 저장.

## 7. 확인이 필요한 결정 (기본값으로 진행 예정)

| # | 질문 | 기본값 |
|---|---|---|
| 1 | Claude의 `sftp_upload`에 앱 승인을 요구할까? (운영서버에 바로 반영되는 작업) | 요구하지 않음. 단 서버 변경·충돌 파일은 차단하고 모든 업로드를 로그에 기록 |
| 2 | DB 변경 이력·반영안·실행 이력의 저장 위치 | **이 PC에만 저장**(공유 원칙). 단 다른 담당자가 개발DB에 적용한 변경은 내 반영안에 없음 → §6-9 |
| 3 | 파일 삭제 동기화 | 1차 제외(삭제는 표시도 하지 않음) |
| 4 | 코드 주석의 **작성자** 표기 값 | 미정 (알려주세요) |
| 5 | 프로젝트 폴더가 git 저장소가 아님 | `git init`은 요청 시에만 수행 |
| 6 | 자동승인의 적용 대상 DB와 범위 | Claude가 직접 대상으로 삼는 DB(개발DB 있으면 개발DB, 없으면 운영DB)에만 적용. 개발→운영 반영안 실행은 항상 수동. 신규 프로젝트 기본값은 **3종 모두 미체크** |
| 7 | 대기 중인 Claude 요청, 실행 이력의 작업자 표시 | 모두 이 PC에만 존재. 앱을 닫으면 대기 요청은 만료 처리해 Claude에 `expired` 반환. 작업자 이름은 Windows 계정명 |

## 8. 제외 범위 (재확인)
SSH 키 인증 · 파일 삭제 동기화 · 자동 배포 · 충돌 병합 도구 · 담당자별 권한 · 모바일/macOS.
