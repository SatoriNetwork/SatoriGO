// The database on a real file system (opfs.js): Node's SQLite stands for the phone's, on files in a temporary folder.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { openOpfsDb } from './opfs.js';

const phone = vi.hoisted(() => ({ dir: '', closed: 0, full: false, missing: false, says: null }));
vi.mock('./driver-app.js', async (actual) => {
  const app = await actual();
  const { openNodeDb } = await import('./driver-node.js');
  return {
    openPhoneDb: (name) => {
      if (phone.missing) return app.openPhoneDb(name);
      // says: what SQLite says at every statement, and the close then fails too
      const conn = openNodeDb(`${phone.dir}/${name}`, { before: () => { if (phone.says) throw new Error(phone.says); } });
      if (phone.full) conn.run('PRAGMA max_page_count = 1'); // calls run in order: before anything opens it
      const close = async () => {
        phone.closed += 1;
        await conn.close();
        if (phone.says) throw new Error('closing failed too');
      };
      return { ...conn, close };
    },
  };
});

beforeEach(() => Object.assign(phone, { dir: mkdtempSync(join(tmpdir(), 'satori-db-')), closed: 0, full: false, missing: false, says: null }));
afterEach(() => rmSync(phone.dir, { recursive: true, force: true }));
const FIRST = 'satori-mvp.duckdb';
const PATH = `opfs://${FIRST}`;
const file = (name = FIRST) => join(phone.dir, name);
const row = { stream_uuid: 'u', name: 'n', meta: null, ts: 1000, value: 1 };
/** A wallet's database with a row in it, closed. */
const written = async (path = PATH) => {
  const db = await openOpfsDb(path);
  await db.addObservations([row]);
  await db.close();
};
const failure = (path = PATH) => openOpfsDb(path).then(() => { throw new Error('it opened'); }, (err) => err);

describe("a database file a wallet, in the app's own folder", () => {
  test("the site's path names a file of that name, one a wallet", async () => {
    await written();
    await written('opfs://satori-2.duckdb');
    expect(readdirSync(phone.dir).sort()).toEqual(['satori-2.duckdb', FIRST]);
  });

  test('opening says its step, recovered nothing, and what was written is there at the next open', async () => {
    await written();
    const steps = [];
    const db = await openOpfsDb(PATH, { onStep: (e) => steps.push(e) });
    expect([steps, db.recovered]).toEqual([[{ step: 'open' }], null]);
    expect(await db.history('u')).toEqual([{ ts: 1000, value: 1 }]);
    await db.close();
  });
});

describe('a file that will not open is left where it is', () => {
  const damage = {
    'its header gone': (bytes) => bytes.fill(0x5a, 0, 100),
    'its list of tables broken': (bytes) => bytes.fill(0x5a, 100, 4096),
  };
  // a journal whose header was never written: SQLite has nothing to apply from it
  const journals = { 'no journal': null, 'a journal beside it': Buffer.concat([Buffer.alloc(512), Buffer.alloc(512, 7)]) };
  const cases = Object.keys(damage).flatMap((how) => Object.keys(journals).map((journal) => [how, journal]));

  test.each(cases)('damaged on disk (%s, %s): dbFile, every byte kept, and a fresh name beside it opens', async (how, journal) => {
    await written();
    const bytes = readFileSync(file());
    damage[how](bytes);
    writeFileSync(file(), bytes);
    if (journals[journal]) writeFileSync(file(`${FIRST}-journal`), journals[journal]);
    const kept = () => [readFileSync(file()).equals(bytes),
      existsSync(file(`${FIRST}-journal`)) ? readFileSync(file(`${FIRST}-journal`)).equals(journals[journal]) : null];
    const same = [true, journals[journal] ? true : null];

    expect((await failure()).dbFile).toBe(true);
    expect(phone.closed).toBe(2); // the written one's, and the failed open's
    expect(kept()).toEqual(same);

    const fresh = await openOpfsDb('opfs://satori-1-1798000000000.db');
    expect(await fresh.history('u')).toEqual([]);
    expect(await fresh.addObservations([row])).toHaveLength(1);
    await fresh.close();
    expect(kept()).toEqual(same);
  });

  test("a newer version's database is no damage", async () => {
    const db = await openOpfsDb(PATH);
    await db.set('schema_version', 99);
    await db.set('schema_min', 99);
    await db.close();
    const err = await failure();
    expect([err.newer, err.dbFile]).toEqual([true, undefined]);
  });

  test('a database another holds is no damage', async () => {
    await written();
    const other = new DatabaseSync(file());
    other.exec('BEGIN EXCLUSIVE');
    const err = await failure();
    other.close();
    expect(err.message).toMatch(/database is locked/);
    expect(err.dbFile).toBeUndefined();
  });

  test('a full disk is no damage', async () => {
    phone.full = true;
    const err = await failure();
    expect(err.message).toMatch(/database or disk is full/);
    expect(err.dbFile).toBeUndefined();
  });

  test.each(['disk I/O error', 'out of memory'])('SQLite saying "%s" is no damage, and is what is told though the close fails too', async (says) => {
    await written();
    phone.says = says;
    const err = await failure();
    expect([err.message, err.dbFile, phone.closed]).toEqual([says, undefined, 2]);
  });

  test('no database in this build of the app is no damage', async () => {
    phone.missing = true;
    const err = await failure();
    expect(err.message).toBe('The Satori section has no database in this version of the app yet.');
    expect(err.dbFile).toBeUndefined();
  });
});

test("the phone's SQLite opens its file in the app's own files folder, never its cache, and hands on what op-sqlite answers", async () => {
  const opened = [];
  const asked = [];
  vi.doMock('@op-engineering/op-sqlite', () => ({
    ANDROID_FILES_PATH: '/the/files',
    open: (options) => {
      opened.push(options);
      return {
        execute: async (sql, params) => { asked.push([sql, params]); return { rows: [{ a: 7 }], rowsAffected: 3 }; },
        close: () => asked.push('closed'),
      };
    },
  }));
  const { openPhoneDb } = await import('./driver-phone.js');
  const db = openPhoneDb('satori-2.duckdb');
  expect(opened).toEqual([{ name: 'satori-2.duckdb', location: '/the/files' }]);
  expect([await db.all('SELECT a FROM t WHERE b = ?', [1]), await db.run('DELETE FROM t WHERE b = ?', [2])]).toEqual([[{ a: 7 }], 3]);
  await db.close();
  expect(asked).toEqual([['SELECT a FROM t WHERE b = ?', [1]], ['DELETE FROM t WHERE b = ?', [2]], 'closed']);
});
