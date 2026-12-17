/**
 * SQL 분할·종류 판정·백업 대상 추출 테스트. 자동승인 정책의 기준이므로 우회 시도를 중심으로 확인한다.
 * 작성일: 2026-12-15
 * 작성자: Claude
 */
import { describe, expect, it } from 'vitest';
import { classify, parseSql, splitSql, tablesOf } from '../core/sql';

describe('splitSql', () => {
  it('문자열·주석·백틱 안의 ;는 나누지 않는다', () => {
    expect(splitSql("SELECT 'a;b'; SELECT \"c;d\"; SELECT `e;f` -- x;y\n; /* g;h */ SELECT 1")).toEqual([
      "SELECT 'a;b'", 'SELECT "c;d"', 'SELECT `e;f` -- x;y', '/* g;h */ SELECT 1',
    ]);
  });
  it("이스케이프(\\' , '')와 빈 문장·주석만 있는 문장을 처리한다", () => {
    expect(splitSql("INSERT INTO t VALUES ('it''s;ok', 'a\\';b');;  ; -- 끝")).toEqual(["INSERT INTO t VALUES ('it''s;ok', 'a\\';b')"]);
    expect(splitSql('  ')).toEqual([]);
  });
  it('루틴 정의는 내부 ; 때문에 나누지 않는다(뒤 전체가 한 문장)', () => {
    const r = splitSql('SELECT 1; CREATE PROCEDURE p() BEGIN INSERT INTO a VALUES (1); DELETE FROM b; END;');
    expect(r).toHaveLength(2);
    expect(r[1]).toContain('DELETE FROM b');
  });
});

describe('classify', () => {
  it.each([
    ['SELECT * FROM t', 'select'], ['  select 1', 'select'], ['(SELECT 1) UNION (SELECT 2)', 'select'],
    ['SHOW TABLES', 'select'], ['DESCRIBE t', 'select'], ['desc t', 'select'], ['EXPLAIN SELECT 1', 'select'],
    ['WITH c AS (SELECT 1) SELECT * FROM c', 'select'],
    ['INSERT INTO t VALUES (1)', 'dml'], ['update t set a=1', 'dml'], ['DELETE FROM t', 'dml'], ['REPLACE INTO t VALUES (1)', 'dml'],
    ['WITH c AS (SELECT 1) DELETE FROM t', 'dml'],
    ['CREATE TABLE t (a int)', 'ddl'], ['ALTER TABLE t ADD c int', 'ddl'], ['DROP TABLE t', 'ddl'], ['TRUNCATE TABLE t', 'ddl'],
    ['RENAME TABLE a TO b', 'ddl'], ['CREATE FUNCTION f() RETURNS int RETURN 1', 'ddl'], ['CREATE INDEX i ON t(a)', 'ddl'],
  ])('%s → %s', (sql, kind) => expect(classify(sql)).toBe(kind));

  it('판정할 수 없거나 위험한 것은 ddl(가장 엄격)', () => {
    for (const sql of ['CALL p()', 'SET @a=1', 'USE other', 'GRANT ALL ON *.* TO x', 'LOAD DATA INFILE "f" INTO TABLE t', 'ANALYZE TABLE t', 'FLUSH TABLES', 'FOO BAR', '']) {
      expect(classify(sql), sql).toBe('ddl');
    }
    expect(classify("SELECT * FROM t INTO OUTFILE 'x'")).toBe('ddl');
    expect(classify("SELECT 1 INTO DUMPFILE 'x'")).toBe('ddl');
  });

  it('주석·문자열로 종류를 속일 수 없다', () => {
    expect(classify('/* select */ DROP TABLE t')).toBe('ddl');
    expect(classify('-- select\nDROP TABLE t')).toBe('ddl');
    expect(classify("SELECT 'DROP TABLE t'")).toBe('select');
    // MariaDB가 실행하는 주석(/*! … */, /*M! … */)은 코드로 본다
    expect(classify('/*! DROP TABLE t */')).toBe('ddl');
    expect(classify('/*M!100100 DROP TABLE t */')).toBe('ddl');
    expect(classify('SELECT 1 /*! ; DROP TABLE t */')).toBe('ddl');
    expect(classify('SELECT 1;')).toBe('select'); // 끝의 ;는 정상
  });
});

describe('parseSql', () => {
  it('가장 위험한 종류로 판정하고 빈 SQL은 거부한다', () => {
    expect(parseSql('SELECT 1; SELECT 2').kind).toBe('select');
    expect(parseSql('SELECT 1; UPDATE t SET a=1').kind).toBe('dml');
    expect(parseSql('SELECT 1; UPDATE t SET a=1; ALTER TABLE t ADD c int').kind).toBe('ddl');
    expect(parseSql('SELECT 1; UPDATE t SET a=1; ALTER TABLE t ADD c int').stmts.map((s) => s.kind)).toEqual(['select', 'dml', 'ddl']);
    expect(() => parseSql('  ; -- 없음')).toThrow('비어 있습니다');
  });
});

describe('tablesOf (백업 대상)', () => {
  const t = (sql: string) => tablesOf(parseSql(sql).stmts).sort();
  it('주요 변경 구문에서 테이블 이름을 뽑는다', () => {
    expect(t('ALTER TABLE board ADD COLUMN c int')).toEqual(['board']);
    expect(t('DROP TABLE IF EXISTS a, `b`, c')).toEqual(['a', 'b', 'c']);
    expect(t('TRUNCATE log')).toEqual(['log']);
    expect(t('TRUNCATE TABLE db1.log')).toEqual(['log']);
    expect(t('RENAME TABLE old TO new')).toEqual(['old']);
    expect(t('INSERT IGNORE INTO `code` (a) VALUES (1)')).toEqual(['code']);
    expect(t('REPLACE code VALUES (1)')).toEqual(['code']);
    expect(t("UPDATE LOW_PRIORITY member SET grade='A'")).toEqual(['member']);
    expect(t('DELETE QUICK FROM log_tmp WHERE 1')).toEqual(['log_tmp']);
    expect(t('CREATE UNIQUE INDEX idx ON board(reg_date)')).toEqual(['board']);
  });
  it('조회와 CREATE TABLE은 대상이 없고, 여러 문장은 합친다', () => {
    expect(t('SELECT * FROM a')).toEqual([]);
    expect(t('CREATE TABLE n (a int)')).toEqual([]);
    expect(t('UPDATE a SET x=1; DELETE FROM b; UPDATE a SET y=2')).toEqual(['a', 'b']);
  });
});
