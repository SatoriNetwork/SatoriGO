// Where SQLite behaves unlike DuckDB, or node:sqlite unlike the phone's op-sqlite, without saying so.
import { beforeEach, describe, expect, test } from 'vitest';
import { memoryConn } from '../../test/memory-db.js';

let conn;
beforeEach(async () => { conn = await memoryConn(); });

describe('the driver binds and runs as the phone does', () => {
  const one = async (sql, ...params) => (await conn.all(sql, params))[0];

  test('a whole number that fits 32 bits is an integer, any other a real; a boolean 1 or 0; undefined NULL', async () => {
    expect(await one('SELECT typeof(?) AS a, typeof(?) AS b, typeof(?) AS c, typeof(?) AS d', 7, 3e9, 0.5, -(2 ** 31)))
      .toEqual({ a: 'integer', b: 'real', c: 'real', d: 'integer' });
    expect(await one('SELECT ? / 2 AS half, ? AS yes, ? AS no, ? AS none', 7, true, false, undefined))
      .toEqual({ half: 3, yes: 1, no: 0, none: null });
  });

  test('a string of several statements runs them all; with parameters, or read by all(), it is refused', async () => {
    await conn.run("CREATE TABLE t (a TEXT); INSERT INTO t VALUES ('x;y'); INSERT INTO t VALUES ('it''s; z');");
    expect(await conn.all('SELECT a FROM t ORDER BY rowid')).toEqual([{ a: 'x;y' }, { a: "it's; z" }]);
    await expect(conn.run('INSERT INTO t VALUES (?); DELETE FROM t', ['q'])).rejects.toThrow('one statement');
    await expect(conn.all('SELECT 1; SELECT 2')).rejects.toThrow('one statement');
  });

  test('run: how many rows changed', async () => {
    await conn.run('CREATE TABLE t (a INTEGER)');
    expect(await conn.run('INSERT INTO t VALUES (1), (2), (3)')).toBe(3);
    expect(await conn.run('UPDATE t SET a = 9 WHERE a > ?', [1])).toBe(2);
    expect(await conn.run('DELETE FROM t WHERE a = ?', [5])).toBe(0);
  });

  test('a transaction with awaits in it is alone: another call waits, and stays when the transaction rolls back', async () => {
    await conn.run('CREATE TABLE t (a TEXT)');
    let other;
    const failed = conn.transaction(async (tx) => {
      await tx.run("INSERT INTO t VALUES ('mine')");
      other = conn.run("INSERT INTO t VALUES ('theirs')");
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(await tx.all('SELECT a FROM t')).toEqual([{ a: 'mine' }]);
      throw new Error('no');
    });
    await expect(failed).rejects.toThrow('no');
    await other;
    expect(await conn.all('SELECT a FROM t')).toEqual([{ a: 'theirs' }]);
  });
});
