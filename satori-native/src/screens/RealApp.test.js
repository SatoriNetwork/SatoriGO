// The built screens over the real app (src/app.js, its actions and logic), as a person meets them: the wallet's keys, the
// database, the phone and the network stood in for. What a screen reads is what the logic writes, or a test here fails.
// The phone's URL polyfill is not for Node, whose URL is the standard's already.
jest.mock('react-native-url-polyfill/auto', () => ({}));

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { webcrypto } from 'node:crypto';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { BackHandler, NativeModules } from 'react-native';
import { createApp } from '../app.js';
import { openNodeDb } from '../db/driver-node.js';
import { openDb } from '../db/index.js';
import { evmAddress, publicKey } from '../keys/keys.js';
import { fakeSatori, E18 } from '../../test/fake-satori.js';
import { state } from '../parts/state.js';
import Root from '../shell/Root.js';
import { createStart } from '../shell/start.js';

jest.setTimeout(60_000);
jest.spyOn(BackHandler, 'addEventListener').mockImplementation(() => ({ remove: () => {} }));

const hex = (byte) => byte.repeat(32);
const address = (byte) => evmAddress(publicKey(Uint8Array.from(Buffer.from(hex(byte), 'hex'))));
const ONE = address('11');
const ALIAS = address('3a');
const DEFAULTS = { central: 'https://central.test', rpc: 'https://rpc.test', relays: [], centralWrite: false, wss: {} };

const fresh = JSON.stringify(state);
let dir, on, kv, list, platform, keys, databases, app, errors;
// For the whole file, never put back: the logic's last reads of the network end after its test has.
console.info = () => {};
console.warn = () => {};
console.error = (...x) => errors.push(x.map((e) => e?.stack ?? String(e)).join(' '));

beforeEach(() => {
  globalThis.crypto ??= webcrypto;
  Object.assign(state, { lastCard: undefined, cached: null }, JSON.parse(fresh));
  dir = mkdtempSync(join(tmpdir(), 'satori-screens-'));
  on = [ONE];
  kv = new Map();
  list = null;
  errors = [];
  globalThis.fetch = jest.fn(async () => { throw new TypeError('Network request failed'); });
  platform = { copy: jest.fn(async () => {}), share: jest.fn(async () => {}), reload: jest.fn(), onWake: () => () => {}, version: 'android-1+abc' };
  keys = {
    accounts: async () => on.map((a) => ({ address: a, name: 'Savings' })),
    read: async (a) => (on.includes(a) ? { address: a, alias: hex('3a'), nostr: hex('3b'), link: { message: `link ${a}`, signature: `0x${'ab'.repeat(65)}` } } : null),
    record: ({ address: a, alias, nostr, link }) => ({ v: 1, created: 1_700_000_000, alias, nostr, from: 'wallet',
      wallet: { kind: 'connected', address: a, rdns: 'io.satorinet.go', name: 'Satori GO' }, link }),
    restKey: async () => ({ read: (a) => keys.read(a) }),
  };
  databases = { open: async (path) => openDb(openNodeDb(join(dir, path.replace('opfs://', '')))) };
  NativeModules.SatoriFrame = { wallet: jest.fn(), secret: jest.fn(), reload: jest.fn() };
  app = createApp({ db: databases, keys, platform, defaults: DEFAULTS, store: {
    appGet: async (k) => kv.get(k),
    appPut: async (k, v) => void kv.set(k, v),
    readWallets: async () => list,
    writeWallets: async (next) => void (list = next),
  } });
});

afterEach(async () => {
  await app.stop(); // the screens are unmounted by the testing library's own cleanup, before this
  jest.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

const open = () => render(<Root section={createStart(() => app)} />);
const settle = () => act(() => new Promise((r) => setTimeout(r, 150)));

const go = async (tab) => { await act(async () => { app.actions.go(tab); }); await settle(); };
/** A chain that answers; the Satori Service stays unreachable. */
function chain() {
  const { s, rpc } = fakeSatori({ eth: { [ONE]: 10n ** 17n, [ALIAS]: 10n ** 16n } });
  s.balance[ONE.toLowerCase()] = 25n * E18;
  globalThis.fetch = jest.fn(async (url, init = {}) => {
    const request = url?.url ? url : null;
    if (!String(request ? request.url : url).startsWith(DEFAULTS.rpc)) throw new TypeError('Network request failed');
    const body = init.body ?? (await request.text());
    return new Response(JSON.stringify(await rpc.http(JSON.parse(body))), { headers: { 'content-type': 'application/json' } });
  });
}

test('a fresh install with the network down draws every page', async () => {
  await open();
  await settle();
  expect(state.screen).toBe('home');
  for (const tab of ['home', 'game', 'service', 'contract', 'streams', 'models', 'market', 'wallet', 'settings']) {
    await go(tab);
    expect(screen.getByTestId(`page-${tab}`)).toBeTruthy();
    expect(screen.queryByText('This page could not be shown')).toBeNull();
  }
  expect(errors).toEqual([]);
});

test('Stake, which only the wallet can sign, says so where it was pressed', async () => {
  chain();
  await open();
  await settle();
  await go('wallet');
  await act(() => new Promise((r) => setTimeout(r, 500)));
  await fireEvent.press(screen.getByTestId('base-stake'));
  await settle();
  expect(screen.getByTestId('base-action-error')).toHaveTextContent('Unlock the wallet first', { exact: true });
});

test.each([
  ['base', 'Base RPC'],
  ['relays', 'Your relays (Nostr; one per line, ws:// or wss://)'],
])('Home\'s "Open Settings" for %s opens Advanced at that setting', async (section, field) => {
  await open();
  await settle();
  await act(async () => { app.actions.act({ do: 'go', tab: 'settings', section }); });
  await settle();
  expect(screen.getByLabelText(field)).toBeTruthy();
});
