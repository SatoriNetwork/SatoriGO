// The section holds two secrets of each account in memory: the alias's key and the Nostr key, read from the wallet's
// vault. They go nowhere else: not to a log, an error, the database, the device's store, the clipboard, a share, a
// request or `state`. Run here with keys made for the test, over the start, the day's job with the app closed and the
// failures, with everything that leaves the logic searched for them. Each road reads what it is given at the time of
// the call, and `state` at each change: a stop forgets the keys, so what is only kept by reference reads empty later.
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NativeModules } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import { createDailyTask } from './dailytask.js';
import { openNodeDb } from './db/driver-node.js';
import { openDb } from './db/index.js';
import { evmAddress, publicKey } from './keys/keys.js';
import { linkMessage, recordFromEntry } from './keys/index.js';
import { vault } from './keys/vault.native.js';
import { nsec } from './nostr/event.js';
import { box as modelBox } from './parts/models.js';
import { subscribe } from './parts/reactive.js';
import { state } from './parts/state.js';
import { appPut, writeWallets } from './wallets.js';
import { recordedDay } from '../test/day.js';

vi.mock('react-native', () => ({ NativeModules: {} }));
// the device's store, every write noted
const device = vi.hoisted(() => ({ note() {} }));
vi.mock('./db/device-storage', () => ({
  openStorage: () => {
    const kept = new Map();
    return {
      getItemSync: (key) => kept.get(key),
      setItemSync: (key, value) => { device.note(key, value); kept.set(key, value); },
      removeItemSync: (key) => { kept.delete(key); },
      getAllKeys: () => [...kept.keys()],
    };
  },
}));

// ── the search ──

/** All that can be read of a value, as strings: an error's cause too, and bytes as hex. */
function read(value, out = [], seen = new Set()) {
  if (value === null || typeof value !== 'object') {
    if (typeof value !== 'function') out.push(String(value));
    return out;
  }
  if (seen.has(value)) return out;
  seen.add(value);
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
    const bytes = ArrayBuffer.isView(value) ? Buffer.from(value.buffer, value.byteOffset, value.byteLength) : Buffer.from(value);
    out.push(bytes.toString('hex'), bytes.toString('latin1'));
  } else if (Array.isArray(value) && value.length >= 16 && value.every((n) => Number.isInteger(n) && n >= 0 && n < 256)) {
    out.push(Buffer.from(value).toString('hex'));
  } else if (value[Symbol.iterator]) { // a list, a Map, a Set, a request's Headers
    for (const item of value) read(item, out, seen);
  } else {
    for (const key of Reflect.ownKeys(value)) {
      out.push(String(key));
      read(value[key], out, seen);
    }
  }
  return out;
}

/** The forms a secret (64 hex) could take, a piece of it too. → what of it is in `texts` */
function forms(secret) {
  const bytes = Buffer.from(secret, 'hex');
  const pieces = (text, n) => Array.from({ length: text.length - n + 1 }, (_, i) => text.slice(i, i + n));
  return {
    anyCase: [ // looked for in the text in lower case: hex with or without 0x, upper case, nsec
      ...pieces(secret, 16),
      ...pieces(nsec(secret).slice(5, -6), 16),
      [...bytes].join(','), BigInt(`0x${secret}`).toString(),
      [...bytes.subarray(0, 8)].map((b, i) => `"${i}":${b}`).join(','), // a byte array as JSON
    ],
    asIs: [...pieces(bytes.toString('base64').slice(0, 42), 20), ...pieces(bytes.toString('base64url').slice(0, 42), 20),
      bytes.subarray(0, 12).toString('latin1')],
  };
}

function found(secrets, sinks) {
  const hits = [];
  for (const [where, values] of Object.entries(sinks)) {
    const text = read(values).join('\n');
    const lower = text.toLowerCase();
    for (const [name, secret] of Object.entries(secrets)) {
      const { anyCase, asIs } = forms(secret);
      if (anyCase.some((f) => lower.includes(f)) || asIs.some((f) => text.includes(f))) hits.push(`${name} in ${where}`);
    }
  }
  return hits;
}

// ── a phone: two accounts, everything that leaves the logic noted ──

let dir, day, entries, secrets, sinks, app, down, refused, unwatch;

/** What a road is given, read now: it may be wiped, changed or forgotten after. */
const note = (road, given) => { for (const text of read(given)) sinks[road].add(text); };

const hex = () => randomBytes(32).toString('hex');
/** A second account, never opened before: the day's job runs it from its own file. */
function second() {
  const address = `0x${'2b'.repeat(20)}`;
  const alias = hex();
  const at = Math.floor(Date.now() / 1000);
  const message = linkMessage({ alias: evmAddress(publicKey(Buffer.from(alias, 'hex'))), wallet: address, issued: at });
  return { v: 1, address, name: 'Second', alias, nostr: hex(), link: { message, signature: `0x${'cd'.repeat(65)}` }, created: at - 1 };
}

const databases = (before) => ({
  open: async (path) => {
    const driver = openNodeDb(join(dir, path.replace('opfs://', '')), { before });
    const noted = (on) => ({
      run: (sql, params) => { note('sql', [sql, params]); return on.run(sql, params); },
      all: (sql, params) => { note('sql', [sql, params]); return on.all(sql, params); },
    });
    return openDb({ ...noted(driver), transaction: (fn) => driver.transaction((tx) => fn(noted(tx))), close: driver.close });
  },
});

const make = ({ before } = {}) => createApp({ db: databases(before),
  keys: { accounts: vault.accounts, read: vault.read, record: recordFromEntry, restKey: async () => vault },
  platform: { version: 'android-1+abc', onWake: () => () => {}, reload() {},
    copy: async (...a) => note('clipboard', a), share: async (...a) => note('share', a) } });

/** The day's job as Kotlin starts it, the app closed. */
const job = async (run = true) => createDailyTask({ app: () => app, say: async (text) => note('said', text),
  sleep: async () => {} })({ run });

const until = (check) => vi.waitFor(check, { timeout: 20_000, interval: 20 });

/** All noted so far, and what is on disk now. */
function search() {
  const files = readdirSync(dir).map((name) => [name, readFileSync(join(dir, name)).toString('latin1')]);
  return found(secrets, { ...sinks, files });
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'satori-secrets-'));
  day = recordedDay();
  const first = await day.vault.read(day.address);
  first.created = Math.floor(Date.now() / 1000);
  entries = [first, second()];
  secrets = { "the first's alias key": first.alias, "the first's Nostr key": first.nostr,
    "the second's alias key": entries[1].alias, "the second's Nostr key": entries[1].nostr };
  sinks = Object.fromEntries(['logs', 'requests', 'sql', 'device', 'clipboard', 'share', 'said', 'shown']
    .map((road) => [road, new Set()]));
  device.note = (...a) => note('device', a);
  down = {};
  refused = new Set(); // what a relay was asked and said no to
  NativeModules.SatoriKeys = {
    accounts: async () => JSON.stringify(entries.map((e) => ({ address: e.address, name: e.name }))),
    read: async (a) => {
      const entry = entries.find((e) => e.address.toLowerCase() === a.toLowerCase());
      return entry ? JSON.stringify(entry) : null;
    },
  };
  for (const level of ['debug', 'log', 'info', 'warn', 'error', 'trace']) {
    vi.spyOn(console, level).mockImplementation((...a) => note('logs', a));
  }
  vi.stubGlobal('fetch', async (url, init = {}) => {
    note('requests', [String(url?.url ?? url), init.method, init.headers, init.body]);
    if (down.network) throw new TypeError('Network request failed');
    const rpc = String(init.body ?? '').includes('"jsonrpc"');
    if (down.servers && !rpc) return new Response('{"detail":"the server broke"}', { status: 500 });
    if (down.servers && rpc && String(init.body).includes('eth_sendRawTransaction')) {
      const [{ id }] = [JSON.parse(init.body)].flat();
      return new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: 'insufficient funds' } }),
        { headers: { 'content-type': 'application/json' } });
    }
    return day.fetch(url, init);
  });
  const Relay = day.WebSocket;
  vi.stubGlobal('WebSocket', class extends Relay {
    constructor(url, protocols) {
      super();
      note('requests', [String(url), protocols]);
    }

    send(text) {
      note('requests', text);
      const [type, a] = JSON.parse(text);
      if (!down.relays || (type !== 'EVENT' && type !== 'REQ')) return super.send(text);
      refused.add(type);
      const reply = type === 'EVENT' ? ['OK', a.id, false, 'blocked: not here'] : ['CLOSED', a, 'error: broke'];
      setTimeout(() => { for (const m of [['NOTICE', 'bad req'], reply]) this.onmessage?.({ data: JSON.stringify(m) }); }, 0);
    }
  });
  Object.assign(state, { tab: 'home', screen: 'loading', fatal: '' });
  unwatch = subscribe(() => note('shown', [state, modelBox])); // what a screen can show, at each change
  await day.seed({ open: databases().open, appPut, writeWallets }); // yesterday: the first account's database, and the run due
});

afterEach(async () => {
  await app?.stop().catch(() => {});
  app = null;
  unwatch();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

const run = () => [...sinks.said].map((t) => JSON.parse(t)).find((s) => 'ran' in s || 'failed' in s);
const logged = (words) => expect(read(sinks.logs).join('\n')).toContain(words);

describe("the section's two secrets go nowhere", () => {
  it('the search finds a secret in each form it could take', () => {
    const [alias] = Object.values(secrets);
    const bytes = Uint8Array.from(Buffer.from(alias, 'hex'));
    const planted = [alias, `0x${alias.toUpperCase()}`, `key ${alias.slice(10, 30)}`, bytes, [...bytes], { k: bytes.buffer },
      String(bytes), JSON.stringify(bytes), nsec(alias), nsec(alias).toUpperCase(), Buffer.from(bytes).toString('base64'),
      Buffer.from(bytes).toString('base64url'), BigInt(`0x${alias}`), Buffer.from(bytes).toString('latin1'),
      new Error('x', { cause: new Error(`not JSON: ${alias}`) }), new Map([['k', alias]]), { [alias]: 1 }];
    for (const [i, value] of planted.entries()) expect(found({ it: alias }, { here: value }), `form ${i}`).toEqual(['it in here']);
    expect(found(secrets, { here: [hex(), publicKey(bytes), evmAddress(publicKey(bytes))] })).toEqual([]);
  });

  it('at the start, with its day’s run', async () => {
    app = make();
    await app.start();
    await until(() => expect(state.daily?.last?.left).toBe(0));
    await until(() => expect(state.health).toBeTruthy());
    expect(state.screen).toBe('home');
    expect(day.seen.sent).toBeGreaterThan(0); // the keys were at work: signed in to the Service,
    expect(day.seen.events).toBeGreaterThan(0); // published to a relay,
    expect(day.chain.s.batches).toHaveLength(1); // and signed a batch
    await app.actions.copy(state.alias);
    await app.stop();
    expect(sinks.sql.size).toBeGreaterThan(0);
    expect(sinks.device.size).toBeGreaterThan(0);
    expect(search()).toEqual([]);
  }, 120_000);

  it('in the day’s run with the app closed', async () => {
    app = make();
    await job(true);
    await job(false);
    expect(run()).toMatchObject({ ran: true, wallets: 2, left: 0 });
    expect(day.chain.s.batches).toHaveLength(1);
    expect(search()).toEqual([]);
  }, 120_000);

  it.each([
    ['there is no network', 'network', 'Network request failed'],
    ['the Service and the chain refuse', 'servers', 'the server broke'],
  ])('when %s', async (_, what, said) => {
    down[what] = true;
    app = make();
    await job(true);
    await app.stop();
    app = make();
    await app.start();
    await until(() => expect(state.central.registration?.ok).toBe(false));
    await until(() => expect(state.daily?.last).toBeTruthy());
    await app.stop();
    logged(said);
    expect(search()).toEqual([]);
  }, 120_000);

  it('when only the relays refuse', async () => {
    down.relays = true;
    app = make();
    await job(true);
    expect(run()).toMatchObject({ ran: true, left: 0 });
    expect([...refused].sort()).toEqual(['EVENT', 'REQ']);
    logged('closed subscription');
    logged('notice: bad req');
    expect(search()).toEqual([]);
  }, 120_000);

  it('when the database fails a write, or will not open', async () => {
    let statements = 0; // the file opens, then fills up in the middle
    app = make({ before: () => { if (++statements > 60) throw new Error('database or disk is full'); } });
    await job(true);
    await app.stop();
    logged('database or disk is full');
    app = make({ before: () => { throw Object.assign(new Error('file is not a database'), { dbFile: true }); } });
    await app.start();
    expect(state.fatal).not.toBe('');
    await job(true);
    expect(search()).toEqual([]);
  }, 120_000);

  it.each([
    ['upper case', (k) => k.toUpperCase()],
    ['with 0x', (k) => `0x${k}`],
    ['cut short', (k) => k.slice(0, 40)],
  ])('when the vault gives keys %s', async (_, spoil) => {
    entries = entries.map((e) => ({ ...e, alias: spoil(e.alias), nostr: spoil(e.nostr) }));
    app = make();
    await app.start();
    expect(state.fatal).toContain('not readable');
    await job(true);
    expect(search()).toEqual([]);
  }, 60_000);

  it('when the vault cannot be read, or an account is off', async () => {
    const vaultOf = { ...NativeModules.SatoriKeys };
    const said = 'The app did not start: The Satori keys on this phone could not be read. Try again. If that keeps happening, '
      + 'turn Satori off for every account in the wallet (Settings, then Satori), and only then on again: the same keys come back.';
    NativeModules.SatoriKeys.read = async () => { throw new Error('The Satori keys could not be read (KeyStoreException).'); };
    app = make();
    await app.start();
    expect(state.fatal).toBe(said);
    await job(true);
    await app.stop();
    NativeModules.SatoriKeys = { ...vaultOf, accounts: async () => { throw new Error('keystore'); } };
    app = make();
    await app.start();
    expect(state.fatal).toBe(said);
    await job(true);
    await app.stop();
    NativeModules.SatoriKeys = { ...vaultOf, read: async () => null };
    app = make();
    await app.start();
    expect(state.screen).toBe('setup');
    await job(true);
    logged('could not be read');
    expect(search()).toEqual([]);
  }, 60_000);
});
