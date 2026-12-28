// The keys in the section as it runs: none is written to a file it keeps or said in a log, and a read that fails is never
// taken for "off". The wallet's vault and the phone are stood in for; the database is a real file.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { openNodeDb } from '../db/driver-node.js';
import { openDb } from '../db/index.js';
import { state } from '../parts/state.js';
import { restKey } from './atrest.js';
import { generateSecret, publicKey, evmAddress } from './keys.js';
import { recordFromEntry } from './index.js';

const hex = () => Buffer.from(generateSecret()).toString('hex');
const address = evmAddress(publicKey(generateSecret()));
const entry = { v: 1, address, name: 'Savings', alias: hex(), nostr: hex(), link: { message: 'link', signature: `0x${'ab'.repeat(65)}` },
  created: 100 };
const vault = { accounts: async () => [{ address, name: entry.name }], read: async () => entry };

let dir, kv, list, wake, keys, platform, app, logged;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'satori-keys-'));
  kv = new Map();
  list = null;
  logged = ['log', 'info', 'warn', 'error', 'debug'].map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('no network in this test'); }));
  // As the phone gives them (platform/phone.native.js), the vault stood in for.
  keys = { ...vault, record: recordFromEntry, restKey: async () => ({ read: (a) => keys.read(a) }) };
  platform = { copy: vi.fn(), share: vi.fn(), reload: vi.fn(), onWake: (fn) => { wake = fn; return () => {}; }, version: 'android-1+abc' };
  app = createApp({ db: { open: async (path) => openDb(openNodeDb(join(dir, path.replace('opfs://', '')))) }, keys, platform,
    defaults: { central: 'https://central.test', rpc: 'https://rpc.test', relays: [], centralWrite: false, wss: {} },
    store: { appGet: async (k) => kv.get(k), appPut: async (k, v) => void kv.set(k, v), readWallets: async () => list,
      writeWallets: async (next) => void (list = next) } });
  state.tab = 'home';
  state.screen = 'loading';
});

afterEach(async () => {
  await app.stop();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

it("is the phone's way of sealing that the section is given", async () => {
  expect(await restKey()).toHaveProperty('read');
});

it('writes neither key nor the link to any file or log, through a start and a day’s run', async () => {
  await app.start();
  await app.runDaily();
  expect(state).toMatchObject({ screen: 'home', wallet: address });
  const files = readdirSync(dir).map((f) => readFileSync(join(dir, f)));
  expect(files.length).toBeGreaterThan(0);
  const elsewhere = JSON.stringify([...kv, list]);
  const said = inspect(logged.flatMap((spy) => spy.mock.calls), { depth: 10, maxStringLength: Infinity, maxArrayLength: Infinity });
  for (const secret of [entry.alias, entry.nostr, entry.link.signature.slice(2)]) {
    for (const form of [Buffer.from(secret), Buffer.from(secret, 'hex')]) {
      expect(files.some((bytes) => bytes.includes(form))).toBe(false);
    }
    expect(elsewhere).not.toContain(secret);
    expect(said).not.toContain(secret);
  }
}, 30_000);

it('takes a heartbeat whose read of the accounts fails for nothing: the section stays, on its account', async () => {
  await app.start();
  keys.accounts = async () => { throw new Error('the key store did not answer'); };
  wake();
  await vi.waitFor(() => expect(console.error).toHaveBeenCalledWith('[satori] tick', expect.any(Error)));
  expect(platform.reload).not.toHaveBeenCalled();
  expect(state).toMatchObject({ screen: 'home', wallet: address });
});

it('says a start that cannot read them failed, never that Satori is off', async () => {
  for (const part of ['accounts', 'read']) {
    const failed = vi.fn(async () => { throw new Error('the key store did not answer'); });
    Object.assign(keys, vault, { [part]: failed });
    await app.start(); // the second time: the screen's "Try again"
    expect(failed).toHaveBeenCalled();
    expect(state).toMatchObject({ screen: 'fatal', fatal: 'The app did not start: the key store did not answer' });
  }
});
