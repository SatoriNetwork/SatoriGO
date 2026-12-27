// For jest only (never imported by the app): the whole section as it runs, over the site's test doubles. Its own wiring
// (app.js), a database on Node's SQLite, the wallet's keys stood in for as app.test.js does, a chain (test/fake-satori.js)
// and Safe's transaction service behind fetch. The Satori Service and the relays are down. A test imports this first.
/* global jest, expect, Buffer, require */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { act, render, waitFor } from '@testing-library/react-native';
import { createApp } from '../app.js';
import { openNodeDb } from '../db/driver-node.js';
import { openDb } from '../db/index.js';
import { evmAddress, publicKey } from '../keys/keys.js';
import { state } from '../parts/state.js';
import Root from '../shell/Root.js';
import { createStart } from '../shell/start.js';
import { fakeSafeService } from '../../test/fake-safe-service.js';
import { fakeSatori } from '../../test/fake-satori.js';

jest.setTimeout(60_000);
jest.mock('../platform/globals', () => require('../platform/store.js')); // its URL polyfill is Node's own URL here
jest.mock('../platform/env.js', () => ({ env: {} })); // the fake chain is Base Sepolia
jest.mock('../platform/phone', () => ({ phone: () => { throw new Error('the test stands up its own'); } }));

const hex = (byte) => byte.repeat(32);
/** The account's wallet address. */
export const ME = evmAddress(publicKey(Uint8Array.from(Buffer.from(hex('11'), 'hex'))));
export const me = ME.toLowerCase();
const RPC = 'https://rpc.test';
const DEFAULTS = { central: 'https://central.test', rpc: RPC, relays: [], centralWrite: false, wss: {} };
const entry = { address: ME, alias: hex('3a'), nostr: hex('3b'), link: { message: `link ${ME}`, signature: `0x${'ab'.repeat(65)}` } };

let running = null;

/**
 * The section started. `arrange(s)` sets the fake chain before anything reads it (`down`: it answers nothing).
 * → { app, chain: the fake's state and rpc, safe: its Safe service, errors: what was logged as an error }
 */
export async function standUp({ arrange = () => {}, down = false, eth = { [me]: 10n ** 16n } } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'satori-screens-'));
  const { s, rpc } = fakeSatori({ eth });
  arrange(s);
  rpc.state.down = down;
  const safe = fakeSafeService();
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const to = String(url?.url ?? url);
    if (to.startsWith(RPC)) return new Response(JSON.stringify(await rpc.http(JSON.parse(init.body))), { headers: { 'content-type': 'application/json' } });
    if (to.includes('/tx-service/')) return safe.fetch(to, init);
    throw new TypeError('no network in this test');
  };
  const errors = [];
  Object.assign(console, { info: () => {}, warn: () => {} }); // for good: the relays' last words may come after a test
  jest.spyOn(console, 'error').mockImplementation((...x) => errors.push(x.map((e) => e?.stack ?? String(e)).join(' ')));
  const kv = new Map();
  let list = null;
  const keys = {
    accounts: async () => [{ address: ME, name: '' }],
    read: async () => entry,
    record: ({ address, alias, nostr, link }) => ({ v: 1, created: 1_700_000_000, alias, nostr, from: 'wallet',
      wallet: { kind: 'connected', address, rdns: 'io.satorinet.go', name: 'Satori GO' }, link }),
    restKey: async () => ({ read: (a) => keys.read(a) }),
  };
  const app = createApp({
    db: { open: async (path) => openDb(openNodeDb(join(dir, path.replace('opfs://', '')))) },
    keys,
    platform: { copy: async () => {}, share: async () => {}, reload: () => {}, onWake: () => () => {}, version: 'android-1+abc' },
    defaults: DEFAULTS,
    store: { appGet: async (k) => kv.get(k), appPut: async (k, v) => void kv.set(k, v), readWallets: async () => list, writeWallets: async (next) => void (list = next) },
  });
  Object.assign(state, { tab: 'home', screen: 'loading', section: '' });
  running = { app, dir, real };
  return { app, chain: { s, rpc }, safe, errors };
}

/** The section on the screen, its start awaited. */
export async function draw(app) {
  await render(<Root section={createStart(() => app)} />);
  await until(() => expect(state.screen).toBe('home'));
}

export const until = (check) => waitFor(check, { timeout: 4000, interval: 20 });
export const go = (app, page) => act(async () => { app.actions.go(page); });

export async function takeDown() {
  if (!running) return;
  const { app, dir, real } = running;
  running = null;
  await act(() => app.stop());
  globalThis.fetch = real;
  rmSync(dir, { recursive: true, force: true });
}
