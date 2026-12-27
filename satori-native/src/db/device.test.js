// The device's small store (device.js): what the site keeps in localStorage and IndexedDB.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { get, set } from './device.js';

describe('the device store: get and set, with no setup', () => {
  test('a key never set is null', () => {
    expect(get('nothing')).toBe(null);
  });

  test('a string set is read back at once, the last one wins, and other keys keep theirs', () => {
    set('a', 'one');
    set('b', '');
    set('a', 'two');
    expect([get('a'), get('b')]).toEqual(['two', '']);
  });

  test('null removes; removing what is not there is fine', () => {
    set('c', 'x');
    set('c', null);
    set('never', null);
    expect(get('c')).toBe(null);
  });

  test('what is not a string is kept as one, as localStorage keeps it', () => {
    set('d', 1798000000);
    expect(get('d')).toBe('1798000000');
  });
});

describe("the phone's file", () => {
  test("is satori-device.db in the app's own files folder, never its cache", async () => {
    const opened = [];
    vi.doMock('@op-engineering/op-sqlite', () => ({
      ANDROID_FILES_PATH: '/the/files',
      Storage: class { constructor(options) { opened.push(options); } },
    }));
    const { openStorage } = await import('./device-storage.android.js');
    openStorage();
    expect(opened).toEqual([{ name: 'satori-device.db', location: '/the/files' }]);
  });
});

/** op-sqlite 19.1.1's Storage (its src/Storage.ts), on Node's SQLite: the same statements, the same refusal. */
class Storage {
  constructor({ name, location }) {
    this.db = new DatabaseSync(`${location}/${name}`);
    this.db.exec('PRAGMA mmap_size=268435456');
    this.db.exec('CREATE TABLE IF NOT EXISTS storage (key TEXT PRIMARY KEY, value TEXT) WITHOUT ROWID');
  }
  getItemSync(key) {
    const value = this.db.prepare('SELECT value FROM storage WHERE key = ?').get(key)?.value;
    if (value !== undefined && typeof value !== 'string') throw new Error('Value must be a string or undefined');
    return value;
  }
  setItemSync(key, value) { this.db.prepare('INSERT OR REPLACE INTO storage (key, value) VALUES (?, ?)').run(key, value); }
  removeItemSync(key) { this.db.prepare('DELETE FROM storage WHERE key = ?').run(key); }
  getAllKeys() { return this.db.prepare('SELECT key FROM storage').all().map((r) => r.key); }
}

describe("the phone's file, damaged", () => {
  let dir;
  const file = (name = 'satori-device.db') => join(dir, name);
  /** The store as a start of the app loads it. */
  const start = async () => {
    vi.resetModules();
    return import('./device.js');
  };
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'satori-device-'));
    vi.doMock('@op-engineering/op-sqlite', () => ({ ANDROID_FILES_PATH: dir, Storage }));
    vi.doMock('./device-storage', () => import('./device-storage.android.js'));
  });
  afterEach(() => {
    vi.doUnmock('./device-storage');
    rmSync(dir, { recursive: true, force: true });
  });

  /** Keys enough for several pages, the first of them in the first leaf and the last in the last. */
  const written = async () => {
    const store = await start();
    for (let i = 100; i < 160; i++) store.set(`k${i}`, 'v'.repeat(500));
    store.set('app:wallets', 'the list');
  };
  const damage = {
    'its header gone': (bytes) => bytes.fill(0x5a, 0, 100),
    'its list of tables broken': (bytes) => bytes.fill(0x5a, 100, 4096),
    'one page of its rows broken': (bytes) => bytes.fill(0x5a, bytes.length - 4096),
  };

  test.each(Object.keys(damage))('%s: the app loads, the file is kept byte for byte, and another takes its place', async (how) => {
    await written();
    const bytes = readFileSync(file());
    damage[how](bytes);
    writeFileSync(file(), bytes);

    const store = await start();
    expect(store.get('app:wallets')).toBe(null); // what it kept is lost
    store.set('satori-models-sort', 'name');
    expect((await start()).get('satori-models-sort')).toBe('name'); // and what is kept from here on stays
    expect(readFileSync(file()).equals(bytes)).toBe(true);
    expect(existsSync(file('satori-device-2.db'))).toBe(true);
  });

  test('a file another holds is no damage: that call fails, no new file is made, and a later one reads it', async () => {
    await written();
    const other = new DatabaseSync(file());
    other.exec('BEGIN EXCLUSIVE');
    const store = await start(); // loads all the same
    expect(() => store.get('app:wallets')).toThrow('database is locked');
    other.close();
    expect(store.get('app:wallets')).toBe('the list');
    expect(existsSync(file('satori-device-2.db'))).toBe(false);
  });
});
