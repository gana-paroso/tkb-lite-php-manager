/**
 * 프로젝트별 작업자 PC 전용 기록 (local/<ID>.json).
 * 작업폴더, 마지막 포트, 자동승인 설정, 목록 오프라인 표시용 이름 사본을 저장한다.
 * 작성일: 2026-12-15
 * 작성자: Claude
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LocalState } from './types';

/** 프로젝트 ID 형식(UUID). NAS 파일명에서 온 값이라 경로 조작을 막기 위해 반드시 검사한다 */
export const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** 동기화 제외 기본값. DB 백업(.pm-backup)이 서버로 올라가는 사고를 막기 위해 기본 제외한다 */
export const DEFAULT_EXCLUDES = ['.git/**', '.vscode/**', '.pm-backup/**'];

const defaults = (): LocalState => ({
  localPath: '',
  lastPort: null,
  autoApprove: { select: false, dml: false, ddl: false }, // 신규 연결은 3종 모두 미체크
  cache: null,
  favorite: false,
  // 예전 버전이 이 PC에 저장한 값. 지금은 프로젝트(공유)의 excludes를 쓰고, 그 값이 없는 옛 프로젝트에서만 이 값을 따른다
  excludes: DEFAULT_EXCLUDES,
  tkb: null,
});

/**
 * 로컬 기록 저장소를 만든다.
 * @param dir 앱 데이터 폴더
 */
export function createLocalStore(dir: string) {
  const base = join(dir, 'local');
  const fileOf = (id: string) => {
    if (!ID_RE.test(id)) throw new Error('잘못된 프로젝트 ID입니다.');
    return join(base, `${id}.json`);
  };

  return {
    /** 기록이 있는지 */
    has: (id: string): boolean => existsSync(fileOf(id)),

    /** 기록을 읽는다. 없으면 기본값 */
    get(id: string): LocalState {
      const f = fileOf(id);
      if (!existsSync(f)) return defaults();
      return { ...defaults(), ...JSON.parse(readFileSync(f, 'utf8')) };
    },

    /** 일부 필드만 갱신해 저장한다 */
    save(id: string, patch: Partial<LocalState>): LocalState {
      const next = { ...this.get(id), ...patch };
      mkdirSync(base, { recursive: true });
      writeFileSync(fileOf(id), JSON.stringify(next, null, 2));
      return next;
    },

    /** 이 PC에 기록이 있는 프로젝트 ID 목록 */
    ids(): string[] {
      if (!existsSync(base)) return [];
      return readdirSync(base)
        .filter((f) => f.endsWith('.json'))
        .map((f) => f.slice(0, -5))
        .filter((id) => ID_RE.test(id));
    },

    /** 기록만 삭제한다(작업폴더의 실제 파일은 건드리지 않는다) */
    remove(id: string): void {
      rmSync(fileOf(id), { force: true });
    },
  };
}

export type LocalStore = ReturnType<typeof createLocalStore>;
