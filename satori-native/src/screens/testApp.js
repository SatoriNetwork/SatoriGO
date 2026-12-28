// For jest only (never imported by the app): the whole section as it runs, over stand-ins. Its own wiring (app.js), a
// database on Node's SQLite, the wallet's keys stood in for as app.test.js does, the phone, and what answers the network:
// a chain (test/fake-satori.js), the Satori Service, a relay, Safe's transaction service and the market's channels.
// A test imports this first.
/* global jest, expect, Buffer, require */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { act, render, waitFor } from '@testing-library/react-native';
import { NativeModules } from 'react-native';
import { getAddress } from 'viem';
import { createApp } from '../app.js';
import { openNodeDb } from '../db/driver-node.js';
import { openDb } from '../db/index.js';
import { evmAddress, publicKey } from '../keys/keys.js';
import { box } from '../parts/models.js';
import { state } from '../parts/state.js';
import Root from '../shell/Root.js';
import { walletProvider } from '../shell/walletProvider.js';
import { createStart } from '../shell/start.js';
import { fakeChannels } from '../../test/fake-channels.js';
import { fakeSafeService } from '../../test/fake-safe-service.js';
import { fakeSatori } from '../../test/fake-satori.js';

jest.mock('../platform/globals', () => require('../platform/store.js')); // its URL polyfill is Node's own URL here
jest.mock('../platform/env.js', () => ({ env: {} })); // the fake chain is Base Sepolia
jest.mock('../platform/phone', () => ({ phone: () => { throw new Error('the test stands up its own'); } }));
// The payment channels' contract is the market's own tests' stand-in (test/fake-channels.js).
jest.mock('../chain/channels.js', () => ({ ...jest.requireActual('../chain/channels.js'), createChannels: () => globalThis.testChannels }));

export const hex = (byte) => byte.repeat(32);
export const address = (byte) => evmAddress(publicKey(Uint8Array.from(Buffer.from(hex(byte), 'hex'))));
/** The first account's wallet address. */
export const ONE = address('11');
export const me = ONE.toLowerCase();
export const POOL_REEF = getAddress(`0x${'9a'.repeat(20)}`);
const POOL_ANCHOR = getAddress(`0x${'9b'.repeat(20)}`);
export const DEFAULTS = { central: 'https://central.test', rpc: 'https://rpc.test', relays: [], centralWrite: true, wss: {} };
export const RELAY = 'wss://relay.test';

/** A relay (NIP-01) in memory, as the app's WebSocket: `held` what others published, `sent` what the app did. */
function fakeRelay() {
  const held = [];
  const sent = [];
  const sockets = new Set();
  const matches = (f, e) => (!f.ids || f.ids.includes(e.id)) && (!f.authors || f.authors.includes(e.pubkey)) && (!f.kinds || f.kinds.includes(e.kind))
    && (f.since === undefined || e.created_at >= f.since) && (f.until === undefined || e.created_at <= f.until)
    && Object.entries(f).every(([k, want]) => k[0] !== '#' || e.tags.some((t) => t[0] === k[1] && want.includes(t[1])));
  class Socket {
    constructor() {
      this.subs = new Map();
      sockets.add(this);
      queueMicrotask(() => this.onopen?.());
    }
    say(m) { queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(m) })); }
    send(text) {
      const [kind, a, ...filters] = JSON.parse(text);
      if (kind === 'REQ') {
        this.subs.set(a, filters);
        for (const e of held) if (filters.some((f) => matches(f, e))) this.say(['EVENT', a, e]);
        this.say(['EOSE', a]);
      } else if (kind === 'CLOSE') this.subs.delete(a);
      else if (kind === 'EVENT') {
        sent.push(a);
        held.push(a);
        this.say(['OK', a.id, true, '']);
      }
    }
    close() { sockets.delete(this); }
  }
  /** Someone else's event, arriving now. */
  const publish = (e) => {
    held.push(e);
    for (const s of sockets) for (const [sub, filters] of s.subs) if (filters.some((f) => matches(f, e))) s.say(['EVENT', sub, e]);
  };
  return { held, sent, publish, Socket };
}

/** The Satori Service: what it keeps for this app is in `kept`, what it was asked in `asked`. */
function fakeService(now) {
  const kept = { reward: null, pool: null, worker: POOL_ANCHOR };
  const asked = [];
  const series = (uuid, base) => Array.from({ length: 40 }, (_, i) => ({ id: i + 1, stream_uuid: uuid, value: String(base + (i % 5)),
    observed_at: new Date((now - (41 - i) * 3600) * 1000).toISOString(), ts: now - (41 - i) * 3600 }));
  const batch = [['u-btc', 'Bitcoin', 101.5], ['u-ether', 'Ether', 7.25]].map(([uuid, name, value]) => (
    { stream_uuid: uuid, stream: { uuid, name }, value, observed_at: new Date((now - 60) * 1000).toISOString() }));
  const answer = (method, url, body) => {
    const path = url.pathname.replace('/api/v1', '');
    asked.push({ method, path, body });
    if (path === '/auth/challenge') return { challenge: 'c1' };
    if (path === '/auth/login') return { access_token: 't1' };
    if (path === '/peer/register') return { peer_id: 'peer-77', message: 'ok', wallet_address: ONE };
    if (path === '/observations/batch') return batch;
    if (path === '/observations/history') {
      const uuid = url.searchParams.get('stream_uuid');
      return url.searchParams.get('since') ? [] : series(uuid, uuid === 'u-btc' ? 100 : 5);
    }
    if (path === '/predictions/batch') {
      const n = JSON.parse(body).predictions.length;
      return { total_submitted: n, successful: n, failed: 0 };
    }
    if (path === '/peer/relays') return [{ relay_url: RELAY }];
    if (path === '/peer/relay-config') return { max_streams: 60 };
    if (path === '/peer/reward-address') {
      if (method === 'POST') kept.reward = JSON.parse(body).reward_address;
      return { reward_address: kept.reward };
    }
    if (path === '/lender/status') return { pool_address: kept.pool, is_pool: false };
    if (path === '/pool/open') return { pools: [{ address: POOL_REEF, pool_name: 'Reef', commission: 5 }] };
    if (path === '/lender/lend') {
      kept.pool = method === 'POST' ? JSON.parse(body).pool_address : null;
      return {};
    }
    if (path === '/pool/membership') {
      if (method === 'DELETE') kept.worker = null;
      return { pool_address: kept.worker, pool_name: kept.worker ? 'Anchor' : null };
    }
    return null;
  };
  return { kept, asked, answer };
}

const fresh = JSON.stringify(state);
const offline = async () => { throw new TypeError('Network request failed'); };
let running = null;
let errors = [];
// For the whole file, never put back: the logic's last reads of the network end after its test has.
console.info = () => {};
console.warn = () => {};
console.error = (...x) => errors.push(x.map((e) => e?.stack ?? String(e)).join(' '));

/**
 * The section stood up anew, not yet on the screen and with nothing answering it until `answer()`: the state as at its
 * start, no database yet. `arrange(s)` sets the fake chain before anything reads it (`down`: it answers nothing);
 * `at`: fakeSatori's round, hour and ETH balances.
 * → { app, now, answer, chain: the fake's state and rpc, service, relay, safe: its Safe service,
 *     on: the accounts Satori is on for, kv, databases, platform: the phone, ask: what was put on the wallet's Sign
 *     screen, errors: what was logged as an error }
 */
export function standUp({ arrange = () => {}, down = false, at = { eth: { [me]: 10n ** 16n } } } = {}) {
  globalThis.fetch = offline;
  globalThis.testChannels = undefined;
  Object.assign(state, { lastCard: undefined, cached: null, section: '' }, JSON.parse(fresh));
  Object.assign(box, { list: [], detail: null, retrains: {} });
  errors = [];
  const dir = mkdtempSync(join(tmpdir(), 'satori-screens-'));
  const now = Math.floor(Date.now() / 1000);
  const chain = fakeSatori(at);
  arrange(chain.s);
  chain.rpc.state.down = down;
  const service = fakeService(now);
  const relay = fakeRelay();
  const safe = fakeSafeService();
  const on = [ONE];
  const kv = new Map();
  let list = null;
  const platform = { copy: jest.fn(async () => {}), share: jest.fn(async () => {}), reload: jest.fn(), onWake: () => () => {}, version: 'android-1+abc' };
  const keys = {
    accounts: async () => on.map((a) => ({ address: a, name: a === ONE ? 'Savings' : 'Spare' })),
    read: async (a) => (on.includes(a) ? { address: a, alias: hex(a === ONE ? '3a' : '4a'), nostr: hex(a === ONE ? '3b' : '4b'),
      link: { message: `link ${a}`, signature: `0x${'ab'.repeat(65)}` } } : null),
    record: ({ address: a, alias, nostr, link }) => ({ v: 1, created: 1_700_000_000, alias, nostr, from: 'wallet',
      wallet: { kind: 'connected', address: a, rdns: 'io.satorinet.go', name: 'Satori GO' }, link }),
    restKey: async () => ({ read: (a) => keys.read(a) }),
  };
  const databases = { open: async (path) => openDb(openNodeDb(join(dir, path.replace('opfs://', '')))) };
  // The wallet's Sign screen, stood in for as a person who presses Reject: `ask` is what was put to them.
  const ask = jest.fn(async () => { throw Object.assign(new Error('Declined in the wallet app.'), { code: '4001' }); });
  NativeModules.SatoriFrame = { wallet: jest.fn(), reload: jest.fn(), touched: jest.fn(), ask };
  // as the phone's, but the fake chain is Base Sepolia, where the app's wallet signs for Base
  const provider = (address) => {
    const wallet = walletProvider(address);
    return { request: async (args) => (args.method === 'eth_chainId' ? '0x14a34' : wallet.request(args)) };
  };
  const app = createApp({ db: databases, keys, platform, provider, defaults: DEFAULTS, store: {
    appGet: async (k) => kv.get(k),
    appPut: async (k, v) => void kv.set(k, v),
    readWallets: async () => list,
    writeWallets: async (next) => void (list = next),
  } });

  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  /** The chain, the Satori Service, the relay, the Safe's service and the channels answering. */
  function answer() {
    globalThis.testChannels = fakeChannels(() => Math.floor(Date.now() / 1000));
    globalThis.WebSocket = relay.Socket;
    globalThis.fetch = jest.fn(async (input, init = {}) => {
      const request = input?.url ? input : null;
      const url = new URL(String(request ? request.url : input));
      const body = init.body ?? (request ? await request.text() : undefined);
      if (url.origin === DEFAULTS.rpc) return json(await chain.rpc.http(JSON.parse(body)));
      if (url.pathname.includes('/tx-service/')) return safe.fetch(String(url), { method: init.method, body });
      if (url.origin === DEFAULTS.central) {
        const said = service.answer(init.method ?? 'GET', url, body);
        return said == null ? json({ detail: 'Not found' }, 404) : json(said);
      }
      return offline();
    });
    return globalThis.testChannels;
  }

  running = { app, dir };
  return { app, now, answer, chain, service, relay, safe, on, kv, databases, platform, ask, errors };
}

/** The section on the screen. */
export const open = (app) => render(<Root section={createStart(() => app)} />);
/** The same, its start awaited. */
export async function draw(app) {
  await open(app);
  await until(() => expect(state.screen).toBe('home'));
}

export const until = (check) => waitFor(check, { timeout: 20_000 });
export const go = (app, page) => act(async () => { app.actions.go(page); });

export async function takeDown() {
  if (!running) return;
  const { app, dir } = running;
  running = null;
  await act(() => app.stop());
  globalThis.fetch = offline; // never the real one: reads the logic has under way outlive the stop
  rmSync(dir, { recursive: true, force: true });
}
