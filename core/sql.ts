/**
 * SQL 문장 분할, 종류 판정(select/dml/ddl), 백업 대상 테이블 추출.
 * 종류 판정은 Claude의 자동승인 정책의 기준이므로 "의심스러우면 ddl(가장 엄격)"로 판정한다.
 * 작성일: 2026-12-15
 * 작성자: Claude
 */
import type { SqlKind } from './types';

export interface Stmt {
  /** 실제로 서버에 보낼 원문 */
  sql: string;
  kind: SqlKind;
}

const RANK: Record<SqlKind, number> = { select: 0, dml: 1, ddl: 2 };
const SELECT_WORDS = new Set(['select', 'show', 'describe', 'desc', 'explain']);
const DML_WORDS = new Set(['insert', 'update', 'delete', 'replace']);
/** 내부에 ;가 들어가는 루틴 정의 (이 뒤는 나누지 않는다) */
const ROUTINE = /^\s*create\s+(or\s+replace\s+)?(definer\s*=\s*\S+\s+)?(procedure|function|trigger|event)\b/i;

/**
 * 문자열 내용과 주석을 지운 "코드 모양" 사본을 만든다. 키워드 검색용이다.
 * - '...' "..." 내용은 비운다 (백틱 식별자는 테이블 이름 추출을 위해 남긴다)
 * - 일반 주석은 공백으로, 실행되는 주석(/*! … *\/, /*M! … *\/)은 안쪽을 코드로 취급한다
 *   (MariaDB는 이 주석 안의 SQL을 실행하므로, 주석으로 보고 지나치면 판정을 속일 수 있다)
 */
export function codeOf(sql: string): string {
  let out = '';
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i];
    const d = sql[i + 1];
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      while (j < n) {
        if (sql[j] === '\\' && c !== '`') j += 2;
        else if (sql[j] === c) { if (sql[j + 1] === c) j += 2; else break; } else j++;
      }
      out += c === '`' ? sql.slice(i, j + 1) : `${c}${c}`;
      i = j + 1;
    } else if ((c === '-' && d === '-' && /\s|^$/.test(sql[i + 2] ?? '')) || c === '#') {
      const j = sql.indexOf('\n', i);
      i = j < 0 ? n : j;
      out += ' ';
    } else if (c === '/' && d === '*') {
      const j = sql.indexOf('*/', i + 2);
      const end = j < 0 ? n : j;
      const m = /^[M]?!\d*/.exec(sql.slice(i + 2, end));
      out += m ? ` ${codeOf(sql.slice(i + 2 + m[0].length, end))} ` : ' ';
      i = j < 0 ? n : j + 2;
    } else { out += c; i++; }
  }
  return out;
}

/**
 * 여러 문장을 ;로 나눈다 (따옴표·주석 안의 ;는 무시).
 * shortcut: DELIMITER 구문은 지원하지 않는다. CREATE PROCEDURE/FUNCTION/TRIGGER/EVENT는 내부의 ;가
 * 많으므로 그 뒤를 한 문장으로 취급한다(루틴 정의는 요청의 마지막 문장이어야 한다).
 */
export function splitSql(sql: string): string[] {
  const out: string[] = [];
  let cur = '';
  let i = 0;
  const n = sql.length;
  const flush = () => { if (codeOf(cur).trim()) out.push(cur.trim()); cur = ''; };
  while (i < n) {
    const c = sql[i];
    const d = sql[i + 1];
    let end = i + 1;
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      while (j < n) {
        if (sql[j] === '\\' && c !== '`') j += 2;
        else if (sql[j] === c) { if (sql[j + 1] === c) j += 2; else break; } else j++;
      }
      end = Math.min(j + 1, n);
    } else if ((c === '-' && d === '-' && /\s|^$/.test(sql[i + 2] ?? '')) || c === '#') {
      const j = sql.indexOf('\n', i);
      end = j < 0 ? n : j;
    } else if (c === '/' && d === '*') {
      const j = sql.indexOf('*/', i + 2);
      end = j < 0 ? n : j + 2;
    } else if (c === ';') {
      if (ROUTINE.test(codeOf(cur))) { cur += sql.slice(i); i = n; break; }
      flush();
      i++;
      continue;
    }
    cur += sql.slice(i, end);
    i = end;
  }
  flush();
  return out;
}

/** 한 문장의 종류를 판정한다. 판정할 수 없으면 ddl */
export function classify(stmt: string): SqlKind {
  const code = codeOf(stmt).trim();
  // 주석 속에 숨은 두 번째 문장(;)이 있으면 의심스러우므로 가장 엄격하게
  if (code.replace(/;\s*$/, '').includes(';')) return 'ddl';
  const word = /^[(\s]*([a-z]+)/i.exec(code)?.[1].toLowerCase() ?? '';
  if (SELECT_WORDS.has(word)) return /\binto\s+(outfile|dumpfile)\b/i.test(code) ? 'ddl' : 'select';
  if (word === 'with') return /\b(insert|update|delete|replace)\b/i.test(code) ? 'dml' : 'select';
  return DML_WORDS.has(word) ? 'dml' : 'ddl';
}

/** SQL 전체를 문장으로 나누고 각각 판정한다. 비어 있으면 오류 */
export function parseSql(sql: string): { stmts: Stmt[]; kind: SqlKind } {
  const stmts = splitSql(sql).map((s) => ({ sql: s, kind: classify(s) }));
  if (stmts.length === 0) throw new Error('실행할 SQL이 비어 있습니다.');
  const kind = stmts.reduce<SqlKind>((k, s) => (RANK[s.kind] > RANK[k] ? s.kind : k), 'select');
  return { stmts, kind };
}

const NAME = '((?:`[^`]+`|[\\w$]+)(?:\\s*\\.\\s*(?:`[^`]+`|[\\w$]+))?)';
const BACKUP_PATTERNS: RegExp[] = [
  new RegExp(`^(?:alter|drop)\\s+(?:online\\s+|ignore\\s+)?table\\s+(?:if\\s+exists\\s+)?${NAME}((?:\\s*,\\s*${NAME})*)`, 'i'),
  new RegExp(`^truncate\\s+(?:table\\s+)?${NAME}`, 'i'),
  new RegExp(`^rename\\s+table\\s+${NAME}`, 'i'),
  new RegExp(`^(?:insert|replace)\\s+(?:(?:low_priority|delayed|high_priority|ignore)\\s+)*(?:into\\s+)?${NAME}`, 'i'),
  new RegExp(`^update\\s+(?:(?:low_priority|ignore)\\s+)*${NAME}`, 'i'),
  new RegExp(`^delete\\s+(?:(?:low_priority|quick|ignore)\\s+)*from\\s+${NAME}`, 'i'),
  new RegExp(`^create\\s+(?:unique\\s+|fulltext\\s+|spatial\\s+)?index\\s+\\S+\\s+on\\s+${NAME}`, 'i'),
];

/**
 * 변경 SQL이 건드리는 테이블 이름 (실행 전 백업 대상). 스키마 접두어는 떼고 백틱을 벗긴다.
 * shortcut: 정규식 기반이라 다중 테이블 UPDATE/DELETE의 JOIN 쪽 테이블, 서브쿼리, 트리거가 건드리는
 * 테이블은 찾지 못한다. 정확한 구문 분석이 필요해지면 SQL 파서를 도입한다.
 */
export function tablesOf(stmts: Stmt[]): string[] {
  const names = new Set<string>();
  const clean = (raw: string) => raw.split('.').pop()!.trim().replace(/^`|`$/g, '');
  for (const s of stmts) {
    if (s.kind === 'select') continue;
    const code = codeOf(s.sql).trim();
    for (const re of BACKUP_PATTERNS) {
      const m = re.exec(code);
      if (!m) continue;
      names.add(clean(m[1]));
      // ALTER/DROP TABLE a, b 의 나머지 이름들
      if (m[2]) for (const x of m[2].split(',')) if (x.trim()) names.add(clean(x));
      break;
    }
  }
  return [...names].filter(Boolean);
}
