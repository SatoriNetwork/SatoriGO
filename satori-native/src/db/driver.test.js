// Where SQLite behaves unlike DuckDB, or node:sqlite unlike the phone's op-sqlite, without saying so.
import { beforeEach, describe, expect, test } from 'vitest';
import { memoryConn } from '../../test/memory-db.js';
import { openDb } from './index.js';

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

  test('where SQLite has rolled back itself, the error told is the first one, and the next transaction runs', async () => {
    await conn.run('CREATE TABLE t (a INTEGER UNIQUE)');
    await expect(conn.transaction((tx) => tx.run('INSERT OR ROLLBACK INTO t VALUES (1), (1)'))).rejects.toThrow('UNIQUE');
    expect(await conn.transaction((tx) => tx.run('INSERT INTO t VALUES (2)'))).toBe(1);
  });

  test('close waits for what was asked before it', async () => {
    await conn.run('CREATE TABLE t (a INTEGER)');
    const wrote = conn.run('INSERT INTO t VALUES (1)');
    const closed = conn.close();
    expect(await wrote).toBe(1);
    await closed;
  });
});

describe('the database keeps what DuckDB kept to', () => {
  let db;
  beforeEach(async () => {
    db = await openDb(conn);
    await db.addObservations([{ stream_uuid: 'u', name: 'n', meta: null, ts: 1000, value: 1 }]);
  });
  const pred = (o) => ({ stream_uuid: 'u', made_at: 100, model: 'm', t1: 1, t2: 2, observed_at: '100', hash: 'h', ...o });

  test('a column holds only its type (STRICT), and a fraction for a whole-number column is rounded', async () => {
    await expect(conn.run("INSERT INTO observations VALUES ('u', 'soon', 1)")).rejects.toThrow();
    await expect(conn.run("INSERT INTO observations VALUES ('u', 2000, 'much')")).rejects.toThrow();
    await db.addObservations([{ stream_uuid: 'u', name: 'n', meta: null, ts: 2000.7, value: 2 }]);
    expect((await db.history('u')).map((o) => o.ts)).toEqual([1000, 2001]);
  });

  test('a row with no value is refused, not skipped like a second seen twice, and nothing of its call is kept', async () => {
    await expect(db.addObservations([{ stream_uuid: 'v', name: 'v', meta: null, ts: 1, value: 1 },
      { stream_uuid: 'v', name: 'v', meta: null, ts: 2, value: null }])).rejects.toThrow();
    expect([await db.history('v'), (await db.streams()).map((r) => r.uuid)]).toEqual([[], ['u']]);
  });

  test('an id is never used again, also after its row is gone', async () => {
    const [first] = await db.addPredictions([pred()]);
    await db.dropPending(1000);
    const [second] = await db.addPredictions([pred()]);
    expect(second).toBeGreaterThan(first);
    const a = await db.addActivity({ at: 1, kind: 'open', level: 'ok', data: {} });
    await db.pruneActivity(10);
    expect(await db.addActivity({ at: 2, kind: 'open', level: 'ok', data: {} })).toBeGreaterThan(a);
  });

  test('a yes or no comes back true or false, from every read of a relay stream', async () => {
    const sub = { uuid: 'r', stream_name: 's', provider_pubkey: 'p', name: 'S', cadence_seconds: 60, now: 1 };
    const of = (r) => [r.active, r.predict];
    expect(of(await db.subscribeRelay(sub))).toEqual([true, false]);
    await db.setRelayPredict('r', true);
    await db.unsubscribeRelay('r');
    expect(of(await db.relayStream('r'))).toEqual([false, true]);
    expect((await db.relayStreams()).map(of)).toEqual([[false, true]]);
  });

  test('a call sees the whole of the one asked before it, also one of several statements, and close lets both end', async () => {
    await db.subscribeRelay({ uuid: 'r', stream_name: 's', provider_pubkey: 'p', now: 1 });
    const wrote = db.addRelayPrediction({ stream_uuid: 'r', seq: 1, value: '1', made_at: 1, event_id: 'e', relays: 0 });
    const read = db.relayStream('r');
    const closed = db.close();
    await wrote;
    expect((await read).p_seq).toBe(1);
    await closed;
  });

  test("a prediction's stream is indexed, also in a database made before the index was", async () => {
    await conn.run('DROP INDEX predictions_stream');
    await openDb(conn);
    expect((await conn.all("SELECT name FROM pragma_index_list('predictions')")).map((r) => r.name)).toContain('predictions_stream');
  });

  test('more rows than one statement takes: all in one call', async () => {
    const list = Array.from({ length: 2500 }, (_, i) => ({ stream_uuid: `s${i}`, name: `n${i}`, meta: null, ts: 1, value: i }));
    expect(await db.addObservations(list)).toHaveLength(2500);
    const ids = await db.addPredictions(list.map((o) => pred({ stream_uuid: o.stream_uuid, obs_ts: 1 })));
    expect(ids).toEqual(Array.from({ length: 2500 }, (_, i) => ids[0] + i));
    expect(await db.unpredicted()).toEqual(['u']);
  });
});
