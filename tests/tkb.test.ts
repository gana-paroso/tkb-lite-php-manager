/**
 * TKB-lite 세팅 테스트: 버전·대상 DB 판정, 빈 폴더 검사, git clone, 사전 검사 거절 사유, 설치 완료 판정.
 * 저장소는 임시 로컬 git 저장소로 대신한다 (PM_TKB_REPO).
 * 작성일: 2026-12-17
 * 작성자: Claude
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { DbConn } from '../core/db';
import { createServices, validateProject } from '../core/services';
import { gitClone, installState, isEmptyDir, phpAtLeast, tkbTarget } from '../core/tkb';
import type { Project } from '../core/types';
import { putServerFile, startSftp, type TestServer } from './sftp-server';

let tmp: string;
let srvRoot: string;
let server: TestServer;
beforeAll(async () => { tmp = mkdtempSync(join(tmpdir(), 'pm-tkb-')); srvRoot = join(tmp, 'srv'); mkdirSync(srvRoot); server = await startSftp(srvRoot, { user: 'u', password: 'p' }); });
afterAll(async () => { await server.close(); rmSync(tmp, { recursive: true, force: true }); });
afterEach(() => { delete process.env.PM_TKB_REPO; rmSync(srvRoot, { recursive: true, force: true }); mkdirSync(srvRoot); });

const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, stdio: 'ignore' });
/** install.php와 config.sample.php만 있는 가짜 TKB-lite 저장소 */
function fakeRepo(): string {
  const dir = join(tmp, `repo-${Math.random().toString(36).slice(2)}`);
  mkdirSync(join(dir, 'config'), { recursive: true });
  writeFileSync(join(dir, 'install.php'), '<?php echo "install";');
  writeFileSync(join(dir, 'config', 'config.sample.php'), '<?php return [];');
  git(dir, 'init', '-q', '-b', 'main'); git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'init');
  return dir;
}

describe('판정 함수', () => {
  it('PHP는 8.5 이상만 통과', () => {
    expect(['8.5', '8.5.13', '8.6', '9.0'].every(phpAtLeast)).toBe(true);
    expect(['8.4', '8.4.20', '7.4', '', 'abc'].some(phpAtLeast)).toBe(false);
  });

  it('DB 검사: 개발DB 필수·운영DB 선택, 운영DB와 같음은 운영DB 필요', () => {
    const db = (host: string, name = 'n') => ({ host, port: 3306, user: 'u', password: '', name });
    const base = { id: '11111111-1111-4111-8111-111111111111', name: 'T', remoteRoot: '/', sftp: db(''), prodOnly: false } as unknown as Project;
    expect(validateProject({ ...base, prodDb: db(''), devDb: db('dev') })).toBeNull();                 // 개발DB만
    expect(validateProject({ ...base, prodDb: db('prod'), devDb: db('dev') })).toBeNull();             // 둘 다
    expect(validateProject({ ...base, prodDb: db('prod'), devDb: null, prodOnly: true })).toBeNull();   // 운영DB와 같음
    expect(validateProject({ ...base, prodDb: db(''), devDb: db('') })).toContain('개발DB');           // 둘 다 비면 불가
    expect(validateProject({ ...base, prodDb: db(''), devDb: null, prodOnly: true })).toContain('운영DB와 같음');
    expect(validateProject({ ...base, prodDb: db('prod', ''), devDb: db('dev') })).toContain('운영DB 정보');   // 운영DB는 입력했다면 DB 이름이 필요
  });

  it('설치 DB는 개발DB 우선, 없거나 운영DB만 사용이면 운영DB', () => {
    const db = (host: string) => ({ host, port: 3306, user: 'u', password: '', name: 'n' });
    const p = { prodDb: db('prod'), devDb: db('dev'), prodOnly: false } as Project;
    expect(tkbTarget(p)).toMatchObject({ kind: 'dev', db: { host: 'dev' } });
    expect(tkbTarget({ ...p, prodOnly: true })).toMatchObject({ kind: 'prod', db: { host: 'prod' } });
    expect(tkbTarget({ ...p, devDb: db('') })).toMatchObject({ kind: 'prod' });
    expect(tkbTarget({ ...p, devDb: null })).toMatchObject({ kind: 'prod' });
  });

  it('빈 폴더: 없거나 비어 있으면 true, 숨김 파일만 있어도 false', async () => {
    const d = join(tmp, 'e1');
    expect(await isEmptyDir(d)).toBe(true);
    mkdirSync(d);
    expect(await isEmptyDir(d)).toBe(true);
    writeFileSync(join(d, '.htaccess'), '');
    expect(await isEmptyDir(d)).toBe(false);
  });

  it('설치 상태: install.php가 있으면 pending, 없고 config.php가 있으면 done', () => {
    const d = join(tmp, 's1');
    mkdirSync(join(d, 'config'), { recursive: true });
    expect(installState(d)).toBe('none');
    writeFileSync(join(d, 'install.php'), '');
    expect(installState(d)).toBe('pending');
    writeFileSync(join(d, 'config', 'config.php'), '');   // 설치 도중에는 둘 다 있을 수 있다
    expect(installState(d)).toBe('pending');
    rmSync(join(d, 'install.php'));
    expect(installState(d)).toBe('done');
  });
});

describe('git clone', () => {
  it('빈 폴더에 내려받고, 없는 저장소는 안내 문구로 실패', async () => {
    const dst = join(tmp, 'clone1');
    await gitClone(fakeRepo(), dst);
    expect(existsSync(join(dst, 'install.php'))).toBe(true);
    await expect(gitClone(join(tmp, 'no-such-repo'), join(tmp, 'clone2'))).rejects.toThrow('소스를 내려받지 못했습니다');
  });
});

describe('services: TKB-lite 세팅', () => {
  const vault = { enc: (s: string) => 'ENC:' + s, dec: (s: string) => s.slice(4) };
  const nas = { server: '', user: '', password: '' };
  let dbFail = false;
  const connect = async (): Promise<DbConn> => {
    if (dbFail) throw new Error('접속 거부');
    return { run: async () => ({ rows: [], affected: 0 }), escape: String, close: async () => undefined };
  };
  beforeEach(() => { dbFail = false; });

  async function setup(phpVersion = '8.5.13') {
    const pc = join(tmp, `pc-${Math.random().toString(36).slice(2)}`);
    const svc = createServices(pc, vault, connect);
    await svc.createStore({ storePath: join(tmp, `share-${Math.random().toString(36).slice(2)}`), nas, masterPassword: 'm' });
    await svc.saveSettings({ tkbRepo: 'https://example.com/tkb.git' });  // 저장소 주소는 이 PC 설정 (실제 clone은 PM_TKB_REPO로 대체)
    const cache = join(pc, 'phpcache', '8.5.13');                         // 내려받은 PHP인 척
    mkdirSync(cache, { recursive: true });
    writeFileSync(join(cache, 'php.exe'), 'x');
    const work = join(tmp, `work-${Math.random().toString(36).slice(2)}`);
    const p: Project = {
      ...svc.newProject(), name: 'T', phpVersion, remoteRoot: '/',
      sftp: { host: '127.0.0.1', port: server.port, user: 'u', password: 'p' },
      prodDb: { host: 'h', port: 3306, user: 'u', password: '', name: 'd' }, prodOnly: true,
    };
    return { svc, p, work };
  }

  it('저장소 주소 설정: 비어 있으면 세팅을 막고, https 가 아니면 저장하지 않는다', async () => {
    const { svc, p, work } = await setup();
    await expect(svc.saveSettings({ tkbRepo: 'git@example.com:a/b.git' })).rejects.toThrow('https://');
    await expect(svc.saveSettings({ tkbRepo: '--upload-pack=x' })).rejects.toThrow('https://');
    expect(svc.getSettings().tkbRepo).toBe('https://example.com/tkb.git');   // 실패한 저장은 값을 바꾸지 않는다
    await svc.saveSettings({ tkbRepo: '' });
    await expect(svc.tkbCheck(p, work)).rejects.toThrow('저장소 주소를 먼저 입력');
  });

  it('사전 검사: 조건이 안 맞으면 이유를 알려준다', async () => {
    const { svc, p, work } = await setup();
    await expect(svc.tkbCheck({ ...p, phpVersion: '' }, work)).rejects.toThrow('PHP 버전을 선택');
    await expect(svc.tkbCheck({ ...p, phpVersion: '8.4' }, work)).rejects.toThrow('8.5 이상');
    await expect(svc.tkbCheck({ ...p, phpVersion: '8.6' }, work)).rejects.toThrow('내려받아져 있지 않습니다');
    await expect(svc.tkbCheck({ ...p, prodDb: { ...p.prodDb, name: '' } }, work)).rejects.toThrow('운영DB 정보');
    dbFail = true;
    await expect(svc.tkbCheck(p, work)).rejects.toThrow('운영DB에 접속할 수 없습니다: 접속 거부');
    dbFail = false;
    await expect(svc.tkbCheck(p, '  ')).rejects.toThrow('로컬 작업폴더를 입력');
    mkdirSync(work); writeFileSync(join(work, 'a.txt'), '');
    await expect(svc.tkbCheck(p, work)).rejects.toThrow('비어 있지 않습니다');
    rmSync(work, { recursive: true });
    putServerFile(srvRoot, 'index.html', 'x');
    await expect(svc.tkbCheck(p, work)).rejects.toThrow('(예: index.html)');
    await expect(svc.tkbCheck({ ...p, remoteRoot: '/none' }, work)).rejects.toThrow('원격 루트 경로를 찾을 수 없습니다');
    await expect(svc.tkbCheck({ ...p, sftp: { ...p.sftp, password: 'bad' } }, work)).rejects.toThrow('운영서버에 접속할 수 없어');
  });

  it('운영서버(SFTP) 정보가 없어도 저장·세팅할 수 있고 동기화만 막힌다', async () => {
    process.env.PM_TKB_REPO = fakeRepo();
    const { svc, p, work } = await setup();
    const local = { ...p, sftp: { host: '', port: 22, user: '', password: '' } };
    await svc.tkbCheck(local, work);                                     // 서버 확인은 건너뛴다
    const saved = await svc.saveProject(local);
    expect(await svc.checkDuplicate(local)).toBeNull();                  // 서버 경로가 없으니 중복 비교도 없다
    await svc.setLocalPath(saved.id, work);
    await svc.tkbStart(saved.id);
    expect((await svc.tkbStatus(saved.id))?.state).toBe('installing');
    await expect(svc.syncStatus(saved.id)).rejects.toThrow('운영서버(SFTP) 정보가 없습니다');
    // IP를 입력했다면 아이디도 있어야 한다
    await expect(svc.saveProject({ ...local, sftp: { ...local.sftp, host: '1.2.3.4' } })).rejects.toThrow('SFTP 아이디');
  });

  it('개발DB가 있으면 개발DB로 접속을 검사한다', async () => {
    const { svc, p, work } = await setup();
    const dev = { ...p, prodOnly: false, devDb: { host: 'dev', port: 3306, user: 'u', password: '', name: 'dd' } };
    dbFail = true;
    await expect(svc.tkbCheck(dev, work)).rejects.toThrow('개발DB에 접속할 수 없습니다');
  });

  it('세팅 시작 → 소스·제외목록 반영 → 설치 끝나면 완료', async () => {
    process.env.PM_TKB_REPO = fakeRepo();
    const { svc, p, work } = await setup();
    const saved = await svc.saveProject(p);
    await svc.setLocalPath(saved.id, work);
    expect(await svc.tkbStatus(saved.id)).toBeNull();                  // 세팅 전에는 카드가 없다

    await svc.tkbStart(saved.id);
    expect(existsSync(join(work, 'install.php'))).toBe(true);
    expect(existsSync(join(work, '.git'))).toBe(true);                  // .git 교체는 install.php가 한다
    const st = await svc.tkbStatus(saved.id);
    expect(st).toMatchObject({ state: 'installing', target: 'prod', db: { host: 'h', name: 'd' }, installUrl: null });
    const ex = (await svc.getProject(saved.id))!.excludes;
    expect(ex).toEqual(expect.arrayContaining(['config/config.php', 'dev/**', 'README.md', 'dev-router.php', '.git/**']));

    rmSync(join(work, 'install.php'));                                  // install.php가 하는 일을 흉내
    writeFileSync(join(work, 'config', 'config.php'), '<?php return [];');
    expect((await svc.tkbStatus(saved.id))?.state).toBe('done');
    expect(svc.getLocal(saved.id).tkb?.state).toBe('done');             // 이 PC에 기록된다
  });

  it('내려받기 실패는 failed로 남고, 폴더를 비운 뒤 다시 시도할 수 있다', async () => {
    process.env.PM_TKB_REPO = join(tmp, 'no-such-repo');
    const { svc, p, work } = await setup();
    const saved = await svc.saveProject(p);
    await svc.setLocalPath(saved.id, work);
    await expect(svc.tkbStart(saved.id)).rejects.toThrow('소스를 내려받지 못했습니다');
    expect(await svc.tkbStatus(saved.id)).toMatchObject({ state: 'failed', error: expect.stringContaining('소스를 내려받지 못했습니다') });

    process.env.PM_TKB_REPO = fakeRepo();
    await svc.tkbStart(saved.id);
    expect((await svc.tkbStatus(saved.id))?.state).toBe('installing');
    expect(readFileSync(join(work, 'install.php'), 'utf8')).toContain('install');
  });
});
