/**
 * M1 core 로직 테스트: 암호화, 공유 저장소, 로컬 기록, NAS 오류 매핑, 서비스 흐름.
 * 작성일: 2026-12-15
 * 작성자: Claude
 */
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decrypt, deriveKey, encrypt, newSalt } from '../core/crypto';
import { ID_RE, createLocalStore } from '../core/local-state';
import { maskSecrets } from '../core/log';
import { isUnc, mapNetUseError } from '../core/nas';
import { createServices, validateProject } from '../core/services';
import { Store, StoreConflictError, WrongPasswordError } from '../core/store';
import type { Project } from '../core/types';

let tmp: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'pm-test-'));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const vault = { enc: (s: string) => 'ENC:' + s, dec: (s: string) => s.slice(4) };

/** 테스트용 유효 프로젝트 */
function sample(svc = createServices(tmp, vault), over: Partial<Project> = {}): Project {
  const p = svc.newProject();
  return {
    ...p, name: '한빛상사', domain: 'hanbit.co.kr', phpVersion: '8.1',
    sftp: { host: '1.2.3.4', port: 22, user: 'hanbit', password: 'pw1' },
    prodDb: { host: '1.2.3.4', port: 3306, user: 'hanbit', password: 'pw2', name: 'hanbit' },
    devDb: { host: '192.168.0.2', port: 3306, user: 'dev', password: 'pw3', name: 'hanbit_dev' },
    ...over,
  };
}

describe('crypto', () => {
  it('암호화한 값은 같은 키로 복호화된다', () => {
    const key = deriveKey('master', newSalt());
    expect(decrypt(key, encrypt(key, '비밀 데이터')).toString()).toBe('비밀 데이터');
  });
  it('틀린 키로는 복호화에 실패한다', () => {
    const salt = newSalt();
    const env = encrypt(deriveKey('master', salt), 'x');
    expect(() => decrypt(deriveKey('wrong', salt), env)).toThrow();
  });
});

describe('메모 저장', () => {
  it('메모만 바꾸고, 그 사이 다른 사람이 바꾼 메모는 덮어쓰지 않는다', async () => {
    const svc = createServices(join(tmp, 'pc'), vault);
    await svc.createStore({ storePath: join(tmp, 'share'), nas: { server: '', user: '', password: '' }, masterPassword: 'm' });
    const p = await svc.saveProject(sample(svc, { memo: '처음' }));
    const a = await svc.saveMemo(p.id, 'A의 메모', '처음');
    expect(a).toMatchObject({ memo: 'A의 메모', rev: p.rev + 1, name: p.name, sftp: p.sftp });
    await expect(svc.saveMemo(p.id, 'B의 메모', '처음')).rejects.toThrow('먼저 메모를 저장');
    expect((await svc.getProject(p.id))!.memo).toBe('A의 메모');
    await svc.archiveProject(p.id);
    await expect(svc.saveMemo(p.id, 'x', 'A의 메모')).rejects.toThrow('보관된');
  });
});

describe('Store (공유 저장소)', () => {
  it('저장한 프로젝트를 읽고 목록에 나온다. 파일에는 평문이 없다', async () => {
    const root = join(tmp, 'share');
    const store = await Store.create(root, 'master');
    const svc = createServices(tmp, vault);
    const saved = await store.save(sample(svc));
    expect(saved.rev).toBe(1);
    expect((await store.list()).map((p) => p.name)).toEqual(['한빛상사']);
    expect(readFileSync(join(root, `${saved.id}.pmproj`), 'utf8')).not.toContain('hanbit');
  });
  it('틀린 마스터 비밀번호는 거부한다', async () => {
    const root = join(tmp, 'share');
    await Store.create(root, 'master');
    await expect(Store.open(root, 'wrong')).rejects.toBeInstanceOf(WrongPasswordError);
    await expect(Store.open(root, 'master')).resolves.toBeTruthy();
  });
  it('이미 저장소가 있는 폴더에는 새로 만들 수 없다', async () => {
    const root = join(tmp, 'share');
    await Store.create(root, 'master');
    await expect(Store.create(root, 'other')).rejects.toThrow('이미 저장소');
  });
  it('오래된 rev로 저장하면 충돌 오류', async () => {
    const store = await Store.create(join(tmp, 'share'), 'master');
    const first = await store.save(sample());
    await store.save({ ...first, name: 'A가 수정' }); // rev 2
    await expect(store.save({ ...first, name: 'B가 수정' })).rejects.toBeInstanceOf(StoreConflictError);
  });
  it('같은 SFTP 호스트+아이디+루트면 중복으로 찾는다', async () => {
    const store = await Store.create(join(tmp, 'share'), 'master');
    await store.save(sample());
    const other = sample(undefined, { name: '다른이름' });
    expect((await store.findDuplicate(other))?.name).toBe('한빛상사');
    expect(await store.findDuplicate(sample(undefined, { remoteRoot: '/other' }))).toBeNull();
  });
  it('PHP 루트는 저장소 메타에 공유된다', async () => {
    const root = join(tmp, 'share');
    const a = await Store.create(root, 'master');
    await a.setPhpRoot('\\\\NAS\\php');
    expect((await Store.open(root, 'master')).phpRoot).toBe('\\\\NAS\\php');
  });
  it('경로 조작용 ID는 거부한다', async () => {
    const store = await Store.create(join(tmp, 'share'), 'master');
    await expect(store.read('..\\..\\evil')).rejects.toThrow('잘못된 프로젝트 ID');
  });
});

describe('local-state (내 PC 기록)', () => {
  it('기본값은 자동승인 3종 모두 미체크', () => {
    const l = createLocalStore(tmp);
    const id = '3f9c1a2b-0000-4000-8000-000000000001';
    expect(l.get(id).autoApprove).toEqual({ select: false, dml: false, ddl: false });
  });
  it('저장·목록·삭제, 잘못된 ID는 거부', () => {
    const l = createLocalStore(tmp);
    const id = '3f9c1a2b-0000-4000-8000-000000000001';
    l.save(id, { localPath: 'D:\\work\\x' });
    expect(l.ids()).toEqual([id]);
    l.remove(id);
    expect(l.ids()).toEqual([]);
    expect(() => l.get('../x')).toThrow();
    expect(ID_RE.test(id)).toBe(true);
  });
});

describe('nas / log', () => {
  it('UNC 경로 판별', () => {
    expect(isUnc('\\\\NAS\\php')).toBe(true);
    expect(isUnc('D:\\x')).toBe(false);
  });
  it('net use 오류를 안내 문구로 바꾼다', () => {
    expect(mapNetUseError('System error 1219 has occurred.')).toContain('다른 계정');
    expect(mapNetUseError('System error 1326 has occurred.')).toContain('비밀번호');
    expect(mapNetUseError('System error 53 has occurred.')).toContain('찾을 수 없');
  });
  it('로그에서 비밀번호류 키를 가린다', () => {
    expect(maskSecrets({ user: 'a', password: 'x', nested: { dbPw: 'y' } })).toEqual({ user: 'a', password: '***', nested: { dbPw: '***' } });
  });
});

describe('services (저장소 흐름)', () => {
  const nas = { server: '', user: '', password: '' };

  it('새 저장소 생성 → 프로젝트 저장 → 목록은 "설정 필요", 작업폴더 지정 후 "사용 가능"', async () => {
    const svc = createServices(tmp, vault);
    const st = await svc.createStore({ storePath: join(tmp, 'share'), nas, masterPassword: 'm' });
    expect(st.state).toBe('connected');
    const saved = await svc.saveProject(sample(svc));
    expect((await svc.getStatus()).projectCount).toBe(1); // 등록 직후 개수가 반영된다
    expect((await svc.listRows())[0]).toMatchObject({ id: saved.id, status: 'need' });
    await svc.setLocalPath(saved.id, join(tmp, 'work'));
    expect((await svc.listRows())[0].status).toBe('ready');
    expect(existsSync(join(tmp, 'work'))).toBe(true);
  });

  it('다른 담당자 PC(다른 데이터 폴더)에서 같은 저장소에 연결하면 같은 프로젝트가 보이고 내 PC 설정은 비어 있다', async () => {
    const a = createServices(join(tmp, 'pcA'), vault);
    await a.createStore({ storePath: join(tmp, 'share'), nas, masterPassword: 'm' });
    const saved = await a.saveProject(sample(a));
    await a.setLocalPath(saved.id, join(tmp, 'workA'));
    a.saveLocal(saved.id, { autoApprove: { select: true, dml: false, ddl: false } });

    const b = createServices(join(tmp, 'pcB'), vault);
    await b.connectStore({ storePath: join(tmp, 'share'), nas, masterPassword: 'm' });
    const rows = await b.listRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: saved.id, status: 'need' });
    expect(b.getLocal(saved.id).autoApprove.select).toBe(false); // A의 자동승인 설정은 B에 영향 없음
  });

  it('즐겨찾기는 내 PC에만 저장되고, 설정 전(연결 전) 프로젝트에도 걸 수 있다', async () => {
    const a = createServices(join(tmp, 'pcA'), vault);
    await a.createStore({ storePath: join(tmp, 'share'), nas, masterPassword: 'm' });
    const saved = await a.saveProject(sample(a));
    expect((await a.listRows())[0].favorite).toBe(false);
    a.setFavorite(saved.id, true);
    expect((await a.listRows())[0]).toMatchObject({ status: 'need', favorite: true }); // 작업폴더가 없어도 즐겨찾기만 켠 상태로 "설정 필요"가 유지된다
    const b = createServices(join(tmp, 'pcB'), vault);
    await b.connectStore({ storePath: join(tmp, 'share'), nas, masterPassword: 'm' });
    expect((await b.listRows())[0].favorite).toBe(false); // 다른 담당자 PC에는 영향 없음
    a.setFavorite(saved.id, false);
    expect((await a.listRows())[0].favorite).toBe(false);
    expect(() => a.setFavorite('../x', true)).toThrow('잘못된 프로젝트 ID');
  });

  it('틀린 마스터 비밀번호로는 연결·저장되지 않는다', async () => {
    const a = createServices(join(tmp, 'pcA'), vault);
    await a.createStore({ storePath: join(tmp, 'share'), nas, masterPassword: 'm' });
    const b = createServices(join(tmp, 'pcB'), vault);
    await expect(b.connectStore({ storePath: join(tmp, 'share'), nas, masterPassword: 'bad' })).rejects.toThrow('마스터 비밀번호');
    expect(b.getSettings().storePath).toBe('');
  });

  it('공유에서 삭제된 프로젝트는 "gone", 저장소 연결이 끊기면 내 PC 기록만 "offline"', async () => {
    const a = createServices(join(tmp, 'pcA'), vault);
    await a.createStore({ storePath: join(tmp, 'share'), nas, masterPassword: 'm' });
    const saved = await a.saveProject(sample(a));
    await a.setLocalPath(saved.id, join(tmp, 'workA'));
    await a.listRows(); // 이름 사본 갱신

    const b = createServices(join(tmp, 'pcB'), vault);
    await b.connectStore({ storePath: join(tmp, 'share'), nas, masterPassword: 'm' });
    await b.setLocalPath(saved.id, join(tmp, 'workB'));
    await b.listRows();
    await a.archiveProject(saved.id);
    await a.deleteProject(saved.id, saved.name);
    expect((await b.listRows())[0]).toMatchObject({ id: saved.id, status: 'gone', name: '한빛상사' });

    // 저장소 폴더가 사라진 상황(연결 불가)
    rmSync(join(tmp, 'share'), { recursive: true });
    await b.unlock();
    expect((await b.getStatus()).state).toBe('unreachable');
    expect((await b.listRows())[0].status).toBe('offline');
  });

  it('보관 → 복원 → (보관 상태에서만) 이름 입력 후 완전 삭제, 내 PC 연결 해제는 내 PC 기록만 지운다', async () => {
    const a = createServices(join(tmp, 'pcA'), vault);
    await a.createStore({ storePath: join(tmp, 'share'), nas, masterPassword: 'm' });
    const saved = await a.saveProject(sample(a));
    await a.setLocalPath(saved.id, join(tmp, 'workA'));
    const b = createServices(join(tmp, 'pcB'), vault);
    await b.connectStore({ storePath: join(tmp, 'share'), nas, masterPassword: 'm' });
    await b.setLocalPath(saved.id, join(tmp, 'workB'));

    await expect(a.deleteProject(saved.id, saved.name)).rejects.toThrow('먼저 보관');   // 보관 전에는 삭제 불가
    await a.archiveProject(saved.id);
    expect((await b.listRows())[0]).toMatchObject({ id: saved.id, archived: true });     // 다른 담당자에게도 보관됨
    expect((await b.getProject(saved.id))?.archived).toBe(true);
    await expect(a.deleteProject(saved.id, '다른 이름')).rejects.toThrow('일치하지 않습니다');

    await a.restoreProject(saved.id);
    expect((await b.listRows())[0].archived).toBe(false);
    // 같은 서버 경로 중복 검사에서 보관된 프로젝트는 빠진다
    await a.archiveProject(saved.id);
    expect(await a.checkDuplicate({ ...sample(a), id: '22222222-2222-4222-8222-222222222222' })).toBeNull();

    // 연결 해제: B의 PC 기록(작업폴더·DB 이력)만 지워지고 공유 정보는 남는다
    await b.cleanLocal(saved.id);
    expect(b.getLocal(saved.id).localPath).toBe('');
    expect(await b.getProject(saved.id)).not.toBeNull();

    await a.deleteProject(saved.id, `  ${saved.name} `);                                // 앞뒤 공백은 무시
    expect(await a.getProject(saved.id)).toBeNull();
    expect(a.getLocal(saved.id).localPath).toBe('');
  });

  it('운영DB만 사용이면 개발DB를 저장하지 않고, 개발DB가 없으면 검증 오류', async () => {
    const svc = createServices(tmp, vault);
    await svc.createStore({ storePath: join(tmp, 'share'), nas, masterPassword: 'm' });
    const saved = await svc.saveProject(sample(svc, { prodOnly: true }));
    expect(saved.devDb).toBeNull();
    expect(validateProject(sample(svc, { prodOnly: false, devDb: null }))).toContain('개발DB');
    expect(validateProject(sample(svc, { name: ' ' }))).toContain('프로젝트명');
    expect(validateProject(sample(svc, { remoteRoot: 'www' }))).toContain('/로 시작');
  });

  it('저장된 비밀번호를 복호화할 수 없으면 멈추지 않고 미설정 상태로 시작한다', async () => {
    const a = createServices(tmp, vault);
    await a.createStore({ storePath: join(tmp, 'share'), nas, masterPassword: 'm' });
    const broken = { enc: vault.enc, dec: () => { throw new Error('decrypt 실패'); } };
    const b = createServices(tmp, broken); // 같은 설정 파일, 키만 달라진 상황
    expect((await b.unlock()).state).toBe('unconfigured');
    expect(b.getSettings().hasMasterPassword).toBe(false);
  });

  it('설정 파일에는 비밀번호가 평문으로 남지 않는다 (Vault 암호문)', async () => {
    const svc = createServices(tmp, vault);
    await svc.createStore({ storePath: join(tmp, 'share'), nas: { server: '', user: 'u', password: 'nas-pw' }, masterPassword: 'master-pw' });
    const raw = readFileSync(join(tmp, 'settings.json'), 'utf8');
    expect(raw).not.toContain('"nas-pw"');
    expect(raw).toContain('ENC:nas-pw'); // 테스트용 vault는 접두어만 붙이므로 암호문 필드에 들어갔는지만 확인
    expect(JSON.stringify(svc.getSettings())).not.toContain('nas-pw'); // 화면용 설정에는 노출되지 않는다
  });
});
