/**
 * MariaDB 접속과 SQL 실행, 실행 전 테이블 백업.
 * 비밀번호는 이 모듈 안에서만 쓰고 결과·오류 메시지에 싣지 않는다.
 * 작성일: 2026-12-15
 * 작성자: Claude
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createConnection } from 'mysql2/promise';
import type { DbInfo, ExecResult, SqlKind, StmtResult } from './types';
import type { Stmt } from './sql';

/** 조회 결과 행 수 상한 */
export const ROW_LIMIT = 200;
/** 백업할 수 있는 테이블 최대 행 수 */
export const BACKUP_ROW_LIMIT = 200_000;

/** 서비스가 쓰는 최소 연결 인터페이스 (테스트에서 가짜로 바꿔 끼운다) */
export interface DbConn {
  /** 한 문장 실행. 조회 계열이면 rows, 그 외에는 affected */
  run(sql: string): Promise<{ rows: Record<string, unknown>[] | null; affected: number }>;
  escape(v: unknown): string;
  close(): Promise<void>;
}

export type ConnectDb = (info: DbInfo) => Promise<DbConn>;

/** 접속 오류를 안내 문구로 바꾼다 (비밀번호·호스트 정보는 싣지 않는다) */
function mapDbError(e: unknown): Error {
  const err = e as { code?: string; message?: string };
  const m: Record<string, string> = {
    ER_ACCESS_DENIED_ERROR: 'DB 아이디 또는 비밀번호가 올바르지 않습니다.',
    ER_BAD_DB_ERROR: 'DB 이름을 찾을 수 없습니다.',
    ECONNREFUSED: 'DB 서버가 접속을 거부했습니다. IP와 포트를 확인하세요.',
    ETIMEDOUT: 'DB 서버에 연결할 수 없습니다(시간 초과). 외부 접속 허용 IP 등록 여부를 확인하세요.',
    ENOTFOUND: 'DB 서버 주소를 찾을 수 없습니다.',
    PROTOCOL_CONNECTION_LOST: 'DB 연결이 끊어졌습니다.',
  };
  return new Error((err.code && m[err.code]) || err.message || 'DB 오류');
}

/** mysql2로 실제 연결한다 */
export const connectDb: ConnectDb = async (info) => {
  let c;
  try {
    c = await createConnection({
      host: info.host, port: info.port, user: info.user, password: info.password, database: info.name,
      connectTimeout: 10_000, charset: 'utf8mb4',
      // 날짜·큰 숫자는 문자열로 받아 백업 덤프와 화면 표시에서 값이 바뀌지 않게 한다
      dateStrings: true, supportBigNumbers: true, bigNumberStrings: true,
    });
  } catch (e) {
    throw mapDbError(e);
  }
  return {
    async run(sql) {
      try {
        const [res] = await c.query(sql);
        return Array.isArray(res) ? { rows: res as Record<string, unknown>[], affected: 0 } : { rows: null, affected: (res as { affectedRows?: number }).affectedRows ?? 0 };
      } catch (e) {
        throw mapDbError(e);
      }
    },
    escape: (v) => c.escape(v),
    close: () => c.end().catch(() => undefined),
  };
};

/**
 * 문장들을 순서대로 실행한다. 첫 실패에서 멈추고 나머지는 실행하지 않는다.
 * - 조회: 읽기 전용 세션에서 실행 (함수 속 쓰기도 DB가 막는다), 행 수 상한 적용
 * - 데이터 변경만 있는 요청: 하나의 트랜잭션 (실패하면 전체 롤백)
 * - 스키마 변경 포함: MariaDB의 DDL은 자동 커밋되어 롤백할 수 없으므로 앞서 성공한 문장은 남는다
 * shortcut: 조회 결과는 전부 가져온 뒤 자른다. 아주 큰 결과는 메모리를 쓴다(LIMIT을 붙여 요청하게 한다).
 */
export async function execute(conn: DbConn, stmts: Stmt[], kind: SqlKind): Promise<Omit<ExecResult, 'backupDir'>> {
  const results: StmtResult[] = [];
  const tx = kind === 'dml';
  if (kind === 'select') await conn.run('SET SESSION TRANSACTION READ ONLY');
  if (tx) await conn.run('START TRANSACTION');
  for (const [i, s] of stmts.entries()) {
    try {
      const r = await conn.run(s.sql);
      if (r.rows) results.push({ sql: s.sql, ok: true, rows: r.rows.slice(0, ROW_LIMIT), truncated: r.rows.length > ROW_LIMIT });
      else results.push({ sql: s.sql, ok: true, affected: r.affected });
    } catch (e) {
      results.push({ sql: s.sql, ok: false, error: (e as Error).message });
      let note = '';
      if (tx) { await conn.run('ROLLBACK').catch(() => undefined); note = ' 변경은 모두 롤백되었습니다.'; }
      else if (kind === 'ddl' && i > 0) note = ` 앞의 ${i}건은 이미 적용되었습니다(스키마 변경은 롤백되지 않습니다).`;
      return { ok: false, kind, results, error: `${i + 1}번째 문장 실패: ${(e as Error).message}.${note}`.replace('..', '.') };
    }
  }
  if (tx) await conn.run('COMMIT');
  return { ok: true, kind, results, error: '' };
}

/** 테이블 이름이 안전한 식별자인지 (백업 파일명·쿼리에 쓰므로) */
const SAFE_TABLE = /^[\w$\u0080-￿]+$/;

/**
 * 변경 전에 테이블을 파일로 백업한다 (구조 + INSERT). 없는 테이블은 건너뛴다.
 * shortcut: 행 수가 BACKUP_ROW_LIMIT를 넘으면 백업을 만들지 않고 중단한다(담당자가 직접 백업해야 한다).
 * @returns 백업한 테이블 이름들
 */
export async function backupTables(conn: DbConn, tables: string[], dir: string): Promise<string[]> {
  const done: string[] = [];
  for (const t of tables) {
    if (!SAFE_TABLE.test(t)) continue;
    const q = `\`${t}\``;
    let create: string;
    try {
      const r = await conn.run(`SHOW CREATE TABLE ${q}`);
      create = String(r.rows?.[0]?.['Create Table'] ?? r.rows?.[0]?.['Create View'] ?? '');
    } catch { continue; } // 아직 없는 테이블(CREATE 대상)
    if (!create) continue;
    const cnt = Number((await conn.run(`SELECT COUNT(*) AS n FROM ${q}`)).rows?.[0]?.n ?? 0);
    if (cnt > BACKUP_ROW_LIMIT) throw new Error(`테이블 ${t}이(가) ${cnt.toLocaleString()}행으로 커서 자동 백업할 수 없습니다. DB 도구로 직접 백업한 뒤 진행하세요.`);
    const rows = cnt ? (await conn.run(`SELECT * FROM ${q}`)).rows ?? [] : [];
    let sql = `-- ${t} 백업 (${new Date().toISOString()}, ${rows.length}행)\nDROP TABLE IF EXISTS ${q};\n${create};\n`;
    for (let i = 0; i < rows.length; i += 200) {
      const batch = rows.slice(i, i + 200).map((r) => `(${Object.values(r).map((v) => conn.escape(v)).join(',')})`);
      sql += `INSERT INTO ${q} VALUES\n${batch.join(',\n')};\n`;
    }
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${t}.sql`), sql);
    done.push(t);
  }
  return done;
}
