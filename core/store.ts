/**
 * NAS 공유 저장소. 프로젝트 1개 = 암호화 파일 1개(<ID>.pmproj), 저장소 메타 = store.json.
 * 공유하는 정보는 프로젝트 정보와 NAS PHP 루트 경로뿐이다.
 * 작성일: 2026-12-15
 * 작성자: Claude
 */
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { decrypt, deriveKey, encrypt, newSalt, type Envelope } from './crypto';
import { ID_RE } from './local-state';
import { log } from './log';
import type { Project } from './types';

/** 마스터 비밀번호 검증용 고정 문자열 */
const VERIFIER_TEXT = 'php-manager-ok';

/** store.json 내용. PHP 루트는 비밀이 아니므로 평문 */
interface Meta {
  v: 1;
  salt: string;
  verifier: Envelope;
  phpRoot: string;
}

export class WrongPasswordError extends Error {
  constructor() {
    super('마스터 비밀번호가 올바르지 않습니다.');
    this.name = 'WrongPasswordError';
  }
}

export class StoreConflictError extends Error {
  constructor() {
    super('다른 담당자가 먼저 수정했거나 삭제했습니다. 목록을 새로 불러온 뒤 다시 시도하세요.');
    this.name = 'StoreConflictError';
  }
}

/** 중복 판단용 정규화: 호스트는 소문자, 루트 경로는 끝 슬래시 제거 */
const norm = (p: Project) => `${p.sftp.host.trim().toLowerCase()}|${p.sftp.user.trim()}|${p.remoteRoot.trim().replace(/\/+$/, '')}`;

export class Store {
  private constructor(
    private readonly root: string,
    private readonly key: Buffer,
    private meta: Meta,
  ) {}

  /**
   * 새 저장소를 만든다. 이미 store.json이 있으면 거부한다(다른 팀의 저장소를 덮어쓰지 않기 위해).
   * @param root 저장소 폴더
   * @param masterPassword 팀 공통 마스터 비밀번호
   */
  static async create(root: string, masterPassword: string): Promise<Store> {
    await mkdir(root, { recursive: true });
    if (existsSync(join(root, 'store.json'))) {
      throw new Error('이 폴더에는 이미 저장소가 있습니다. "기존 저장소 연결"을 사용하세요.');
    }
    const salt = newSalt();
    const key = deriveKey(masterPassword, salt);
    const meta: Meta = { v: 1, salt, verifier: encrypt(key, VERIFIER_TEXT), phpRoot: '' };
    await writeFile(join(root, 'store.json'), JSON.stringify(meta, null, 2));
    log.info('공유 저장소 생성', { root });
    return new Store(root, key, meta);
  }

  /**
   * 기존 저장소를 연다. 검증용 암호문을 풀어 마스터 비밀번호가 맞는지 확인한다.
   * @throws WrongPasswordError 비밀번호가 틀린 경우
   */
  static async open(root: string, masterPassword: string): Promise<Store> {
    const file = join(root, 'store.json');
    if (!existsSync(file)) throw new Error('저장소 폴더에 store.json이 없습니다. 경로를 확인하세요.');
    const meta = JSON.parse(await readFile(file, 'utf8')) as Meta;
    const key = deriveKey(masterPassword, meta.salt);
    try {
      if (decrypt(key, meta.verifier).toString() !== VERIFIER_TEXT) throw new WrongPasswordError();
    } catch {
      throw new WrongPasswordError();
    }
    return new Store(root, key, meta);
  }

  /** 팀 공유 NAS PHP 루트 경로 */
  get phpRoot(): string {
    return this.meta.phpRoot;
  }

  /** NAS PHP 루트 경로를 저장한다(전원에게 적용) */
  async setPhpRoot(value: string): Promise<void> {
    this.meta = { ...this.meta, phpRoot: value.trim() };
    await writeFile(join(this.root, 'store.json'), JSON.stringify(this.meta, null, 2));
  }

  private fileOf(id: string): string {
    if (!ID_RE.test(id)) throw new Error('잘못된 프로젝트 ID입니다.');
    return join(this.root, `${id}.pmproj`);
  }

  private async readFile(file: string): Promise<Project> {
    return JSON.parse(decrypt(this.key, JSON.parse(await readFile(file, 'utf8'))).toString()) as Project;
  }

  /** 프로젝트 하나를 읽는다. 없으면 null */
  async read(id: string): Promise<Project | null> {
    const f = this.fileOf(id);
    return existsSync(f) ? this.readFile(f) : null;
  }

  /** 모든 프로젝트를 읽는다. 손상된 파일은 건너뛰고 로그만 남긴다 */
  async list(): Promise<Project[]> {
    const out: Project[] = [];
    for (const name of await readdir(this.root)) {
      if (!name.endsWith('.pmproj') || !ID_RE.test(name.slice(0, -7))) continue;
      try {
        out.push(await this.readFile(join(this.root, name)));
      } catch (e) {
        log.warn('프로젝트 파일을 읽지 못해 건너뜀', { name, error: String(e) });
      }
    }
    return out.sort((a, b) => a.name.localeCompare(b.name, 'ko'));
  }

  /**
   * 저장한다. 파일의 rev가 편집 시작 때의 rev와 다르면(그 사이 누가 수정/삭제) 충돌로 거부한다.
   * shortcut: NAS에는 파일 잠금이 없어 확인과 쓰기 사이 틈이 남음, 동시 저장이 잦아지면 잠금 파일 도입.
   * @param p 편집한 프로젝트(rev는 읽을 때 값 그대로)
   * @returns rev가 1 증가한 저장본
   */
  async save(p: Project): Promise<Project> {
    const file = this.fileOf(p.id);
    const current = existsSync(file) ? await this.readFile(file) : null;
    if (p.rev !== (current ? current.rev : 0)) throw new StoreConflictError();
    const next: Project = { ...p, rev: p.rev + 1 };
    const tmp = `${file}.tmp`;
    await writeFile(tmp, JSON.stringify(encrypt(this.key, JSON.stringify(next))));
    await rename(tmp, file); // 임시 파일에 쓴 뒤 교체해서 쓰다 끊겨도 기존 파일이 깨지지 않게 한다
    return next;
  }

  /** 프로젝트를 공유 저장소에서 삭제한다 */
  async remove(id: string): Promise<void> {
    await rm(this.fileOf(id), { force: true });
  }

  /** 같은 SFTP 호스트+아이디+루트 경로를 쓰는 다른 프로젝트를 찾는다(중복 등록 경고용) */
  async findDuplicate(p: Project): Promise<Project | null> {
    if (!p.sftp.host.trim()) return null;   // 운영서버 정보가 없는 프로젝트는 비교할 서버 경로가 없다
    const key = norm(p);
    return (await this.list()).find((x) => x.id !== p.id && !x.archived && norm(x) === key) ?? null;
  }
}
