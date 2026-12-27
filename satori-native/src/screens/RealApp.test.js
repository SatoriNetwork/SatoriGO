// The built screens over the real app (src/app.js, its actions and logic), as a person meets them: the wallet's keys, the
// database, the phone, the chain, the Satori Service, the relays and the Safe's service stood in for. What a screen reads
// is what the logic writes, or a test here fails: each card shows a value the logic wrote, and no test reads a field of
// the state that is not there (parts/testWatch.js).
// The phone's URL polyfill is not for Node, whose URL is the standard's already.
jest.mock('react-native-url-polyfill/auto', () => ({}));
jest.mock('../parts/state.js', () => {
  const real = jest.requireActual('../parts/state.js');
  const { watched } = jest.requireActual('../parts/testWatch.js');
  return { ...real, useAppState: () => watched(real.useAppState()) };
});
jest.mock('../parts/models.js', () => {
  const real = jest.requireActual('../parts/models.js');
  return { ...real, box: jest.requireActual('../parts/testWatch.js').watched(real.box, 'box') };
});
// The payment channels' contract is the market's own tests' stand-in (test/fake-channels.js).
jest.mock('../chain/channels.js', () => ({ ...jest.requireActual('../chain/channels.js'), createChannels: () => globalThis.testChannels }));

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { webcrypto } from 'node:crypto';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { BackHandler, NativeModules } from 'react-native';
import { encodeFunctionData, getAddress } from 'viem';
import { createApp } from '../app.js';
import * as abi from '../chain/abi.js';
import { DEFAULTS as CHAIN } from '../chain/config.js';
import { safeTx, safeTxHash } from '../chain/safe.js';
import { openNodeDb } from '../db/driver-node.js';
import { openDb } from '../db/index.js';
import { evmAddress, publicKey, signDigest } from '../keys/keys.js';
import { signBinding } from '../neuron/market.js';
import { nostrPubkey, signEvent } from '../nostr/event.js';
import { announceEvent, observationEvent, predMetadata, subscriptionEvent } from '../nostr/satori.js';
import { fakeChannels } from '../../test/fake-channels.js';
import { fakeSafeService } from '../../test/fake-safe-service.js';
import { fakeSatori, E18, SAFE, SAFE_OWNERS, SPLIT_C } from '../../test/fake-satori.js';
import { box } from '../parts/models.js';
import { state } from '../parts/state.js';
import { absentReads } from '../parts/testWatch.js';
import Root from '../shell/Root.js';
import { createStart } from '../shell/start.js';

jest.setTimeout(60_000);
jest.spyOn(BackHandler, 'addEventListener').mockImplementation(() => ({ remove: () => {} }));

const hex = (byte) => byte.repeat(32);
const address = (byte) => evmAddress(publicKey(Uint8Array.from(Buffer.from(hex(byte), 'hex'))));
const lc = (a) => a.toLowerCase();
const ONE = address('11');
const TWO = address('22');
const ONE_FILE = `satori-${ONE.toLowerCase()}.db`; // ONE's database, as app.js names it
const ALIAS = address('3a');
const POOL_REEF = getAddress(`0x${'9a'.repeat(20)}`);
const POOL_ANCHOR = getAddress(`0x${'9b'.repeat(20)}`);
const REWARD_TO = getAddress(`0x${'7e'.repeat(20)}`);
const DEFAULTS = { central: 'https://central.test', rpc: 'https://rpc.test', relays: [], centralWrite: true, wss: {} };
const RELAY = 'wss://relay.test';
const PROVIDER = '3'.repeat(63) + '1'; // Nostr secrets made for this test
const PREDICTOR = '4'.repeat(63) + '1';
const BUYER = '5'.repeat(63) + '1';
const SATS = 10n ** 10n;
// What the logic writes only when there is something to say: read where it is absent, and rightly.
const ONLY_WHEN = new Set([
  'central.history.at', // once a backfill has run
  'base.lastCheck.sent', 'base.lastCheck.skipped', // the check's outcome is one of sent, skipped or an error
  'work.base', // while the Base flow works
  // the open model: parts/drill.js works these out where the model has none; `as` is a published output's
  'box.detail.algorithms', 'box.detail.description', 'box.detail.kindLabel', 'box.detail.outputs[].as', 'box.list[].outputs[].as',
  'box.retrains.*', // a stream Retrain was not pressed on
  'central.lastPoll.error', 'central.lastPoll.local', 'central.lastSubmit.error', 'day.error', // on a failure
  'health.action.dismiss', 'cached.health.action.dismiss', // Home's next-step card alone has one
  'reward.whose', // once the Satori Service has answered
  'game.picks.*', // a stream not called yet
  'daily.last.wallets[].game.retry', 'daily.last.wallets[].offchain.retry', // a part to be tried again
]);

const fresh = JSON.stringify(state);
let dir, on, kv, list, platform, keys, databases, app, errors;
// For the whole file, never put back: the logic's last reads of the network end after its test has.
console.info = () => {};
console.warn = () => {};
console.error = (...x) => errors.push(x.map((e) => e?.stack ?? String(e)).join(' '));

const offline = async () => { throw new TypeError('Network request failed'); };

beforeEach(() => {
  globalThis.crypto ??= webcrypto;
  Object.assign(state, { lastCard: undefined, cached: null, section: '' }, JSON.parse(fresh));
  Object.assign(box, { list: [], detail: null, retrains: {} });
  dir = mkdtempSync(join(tmpdir(), 'satori-screens-'));
  on = [ONE];
  kv = new Map();
  list = null;
  errors = [];
  globalThis.fetch = jest.fn(offline);
  globalThis.testChannels = undefined;
  platform = { copy: jest.fn(async () => {}), share: jest.fn(async () => {}), reload: jest.fn(), onWake: () => () => {}, version: 'android-1+abc' };
  keys = {
    accounts: async () => on.map((a) => ({ address: a, name: a === ONE ? 'Savings' : 'Spare' })),
    read: async (a) => (on.includes(a) ? { address: a, alias: hex(a === ONE ? '3a' : '4a'), nostr: hex(a === ONE ? '3b' : '4b'),
      link: { message: `link ${a}`, signature: `0x${'ab'.repeat(65)}` } } : null),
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
  expect(absentReads().filter((x) => !ONLY_WHEN.has(x.split(' ')[0].replace(/(picks|retrains)\.[\w-]+$/, '$1.*')))).toEqual([]);
});

const open = () => render(<Root section={createStart(() => app)} />);
const settle = () => act(() => new Promise((r) => setTimeout(r, 150)));
const go = async (tab) => { await act(async () => { app.actions.go(tab); }); await settle(); };
const press = async (el) => { await fireEvent.press(el); await settle(); };
const type = async (el, text) => { await fireEvent.changeText(el, text); };
const id = (testID) => screen.getByTestId(testID);
/** What the element says, once it says it. */
const says = (testID, what) => waitFor(() => expect(id(testID)).toHaveTextContent(what, { exact: false }), { timeout: 20_000 });
const shows = (what) => waitFor(() => expect(screen.getAllByText(what, { exact: false }).length).toBeGreaterThan(0), { timeout: 20_000 });
const until = (check) => waitFor(check, { timeout: 20_000 });

// ── the world: what answers the app ──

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

/** The chain: the account holds SATORI and ETH, and every special key, so that every page shows. */
function fakeChain(now) {
  const { s, rpc } = fakeSatori({ round: Math.floor(now / 86_400), hour: Math.floor((now % 86_400) / 3600), eth: { [ONE]: 10n ** 17n, [ALIAS]: 10n ** 16n } });
  const me = lc(ONE);
  s.balance[me] = 25n * E18;
  s.rewards[me] = 3n * E18;
  s.airdrop[me] = 2n * E18;
  s.referral[me] = `0x${'ee'.repeat(20)}`;
  Object.assign(s, { admin: me, appoint: me, wiring: me, publisher: me });
  s.safe.owners = [me, ...SAFE_OWNERS.slice(1)];
  s.splitters[SPLIT_C].slots[0].payee = me;
  s.splitters[SPLIT_C].authority = me;
  s.balance[SPLIT_C] = 8n * E18;
  const round = Math.floor(now / 86_400);
  s.streams[2] = { game: 2, named: false, cadence: 1440, name: 'gold', history: [{ hour: (round - 1) * 24, value: 4n * E18 }, { hour: round * 24, value: 5n * E18 }] };
  s.approved[2] = true;
  s.weights[2] = 3n * E18;
  s.streak[`${me}:2`] = 4;
  s.threshold[2] = 3;
  return { s, rpc };
}

const signed = (secret, template) => signEvent(template, secret);

/** What others have published: a stream to follow, one for sale, and someone's predictions of the first. */
function announcements(now) {
  const meta = (stream, name, secret, more = {}) => ({ stream_name: stream, nostr_pubkey: nostrPubkey(secret), name, description: `${name}, for this test`,
    created_at: now - 600, cadence_seconds: 3600, tags: [], ...more });
  const sale = { price_per_obs: 1000, metadata: { market: { chain: 84532, contract: CHAIN.channels, token: CHAIN.token, payee: TWO } } };
  return [
    signed(PROVIDER, announceEvent(meta('walk', 'Walk', PROVIDER), now - 500)),
    signed(PROVIDER, announceEvent(meta('tide', 'Tide', PROVIDER, sale), now - 500)),
    signed(PROVIDER, observationEvent({ stream: 'walk', value: '5.5', seq: 1, timestamp: now - 120 })),
    signed(PREDICTOR, announceEvent(predMetadata({ sub: { stream_name: 'walk', provider_pubkey: nostrPubkey(PROVIDER), name: 'Walk', cadence_seconds: 3600,
      pred_created_at: now - 400 }, pubkey: nostrPubkey(PREDICTOR), aliasPubkey: '02ab' }), now - 400)),
  ];
}

/** Two streams we bought, as the market keeps them: one open, one stopped. */
async function seedBought(now, channels) {
  const channel = async () => (await channels.openChannel({ wallet: { evmAddress: ONE }, alias: { evmAddress: ALIAS }, payee: TWO, deposit: 5000n * SATS })).id;
  const open = await channel();
  const stopped = await channel();
  channels.map.get(stopped).closeRequestedAt = now - 3600;
  const bought = (channelId, stream, name, status) => ({ pubkey: nostrPubkey(PROVIDER), stream, name, channel: channelId, price: String(1000n * SATS),
    deposit: String(5000n * SATS), cumulative: String(2000n * SATS), settled: String(1000n * SATS), seq: 2, status, closeAt: status === 'open' ? null : now - 60, grace: 86_400 });
  const db = await databases.open(`opfs://${ONE_FILE}`);
  await db.set('market', { prices: {}, settledAt: now, sales: {}, buys: { [open]: bought(open, 'surf', 'Surf', 'open'), [stopped]: bought(stopped, 'wind', 'Wind', 'stopped') } });
  await db.close();
  return { open, stopped };
}

/** Someone buys our `stream`: a channel to the wallet, and the subscription naming it with their alias's binding. */
async function buyFrom(w, stream) {
  const secret = Uint8Array.from(Buffer.from(hex('6c'), 'hex'));
  const alias = { evmAddress: address('6c'), signDigest: (h) => signDigest(secret, h) };
  const { id: channel } = await w.channels.openChannel({ wallet: { evmAddress: TWO }, alias, payee: ONE, deposit: 5000n * SATS });
  w.relay.publish(signed(BUYER, subscriptionEvent({ stream, provider: nostrPubkey(hex('3b')), subscriber: nostrPubkey(BUYER), now: Math.floor(Date.now() / 1000),
    paymentChannel: { chain: CHAIN.chainId, contract: CHAIN.channels, id: channel, binding: signBinding(alias, channel, nostrPubkey(BUYER)) } })));
}

/** The whole world up: the account on, the chain, the Satori Service, the relay and the Safe's service answering. */
async function world({ before } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const chain = fakeChain(now);
  const service = fakeService(now);
  const relay = fakeRelay();
  relay.held.push(...announcements(now));
  const safes = fakeSafeService();
  const data = encodeFunctionData({ abi: abi.tokenAbi, functionName: 'setFreezeAuthority', args: [TWO] });
  const tx = safeTx({ safe: SAFE, to: CHAIN.token, data, nonce: '0' });
  safes.txs.push({ safe: tx.safe, safeTxHash: safeTxHash(84532, tx), nonce: '0', to: tx.to, value: '0', data, operation: 0, isExecuted: false, confirmations: [] });
  const channels = fakeChannels(() => Math.floor(Date.now() / 1000));
  globalThis.testChannels = channels;
  globalThis.WebSocket = relay.Socket;
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  globalThis.fetch = jest.fn(async (input, init = {}) => {
    const request = input?.url ? input : null;
    const url = new URL(String(request ? request.url : input));
    const body = init.body ?? (request ? await request.text() : undefined);
    if (url.origin === DEFAULTS.rpc) return json(await chain.rpc.http(JSON.parse(body)));
    if (url.hostname === 'api.safe.global') return safes.fetch(String(url), { method: init.method, body });
    if (url.origin === DEFAULTS.central) {
      const answer = service.answer(init.method ?? 'GET', url, body);
      return answer == null ? json({ detail: 'Not found' }, 404) : json(answer);
    }
    return offline();
  });
  const seeded = await before?.({ now, channels });
  return { now, chain, service, relay, channels, seeded };
}

/** The app opened in that world and its first reads done. */
async function opened(options) {
  const w = await world(options);
  await open();
  await until(() => {
    expect(state.screen).toBe('home');
    expect(state.central.lastSubmit?.successful).toBe(2);
    expect(state.base.wallet.satori).toBe('25');
    expect(state.nostr.relays[0]?.state).toBe('open');
  });
  await settle();
  return w;
}

// ── with nothing answering ──

test('a fresh install with the network down draws every page', async () => {
  await open();
  await settle();
  expect(state.screen).toBe('home');
  for (const tab of ['home', 'game', 'service', 'contract', 'streams', 'models', 'market', 'wallet', 'settings']) {
    await go(tab);
    expect(id(`page-${tab}`)).toBeTruthy();
    expect(screen.queryByText('This page could not be shown')).toBeNull();
  }
  expect(errors).toEqual([]);
});

test('a fresh install, Satori on for no account, says nobody invited', async () => {
  on = [];
  await open();
  await settle();
  expect(id('first-account')).toBeTruthy();
  expect(screen.queryByTestId('setup-invited')).toBeNull();
  expect(errors).toEqual([]);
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

// ── each page's cards show what the logic wrote ──

test('Home', async () => {
  await opened();
  await says('health-title', state.health.title);
  await says('home-satori', '25');
  await says('home-wallet', '0.1 ETH');
  await says('claimable-amount', '5');
  await says('claimable-parts', '3 rewards');
  expect(screen.getAllByTestId(/^day-\d{4}-\d\d-\d\d$/)).toHaveLength(14);
  await says('chip-text-network', state.health.channels.network.text);
  await says('chip-text-contract', state.health.channels.contract.text);
  await says('chip-text-relays', state.health.channels.relays.text);
  await press(id('chip-network'));
  await says('network-card', 'Sent today');
  await press(id('chip-contract'));
  await says('contract-card', 'Automatic');
  await press(id('chip-relays'));
  await says('relays-card', 'Connected');
  await press(screen.getByTestId(`day-${new Date().toLocaleDateString('en-CA')}`));
  await says('day-network', 'Sent 2 predictions');
  await press(screen.getByText('Activity'));
  expect(screen.getAllByTestId('feed-item').length).toBeGreaterThan(0);
  await says('app-wallet', 'Savings');
  await press(id('share'));
  expect(platform.share).toHaveBeenCalledWith(expect.objectContaining({ url: expect.stringContaining(ONE) }));
});

test('Satori Service: its cards, and Save of a reward address and of a pool', async () => {
  const w = await opened();
  await go('service');
  await says('service-status', 'Satori Service');
  await says('service-setting', 'sends the predictions back');
  await press(screen.getByText('Service Streams · 2'));
  await says('network-line', 'Sent 2 predictions');
  await press(screen.getByText('Details'));
  await says('registered', 'peer-77');
  await says('last-poll', '2 streams');
  await says('last-submit', '2 of 2 accepted');
  await says('history', 'rows');
  await press(screen.getByText('Bitcoin'));
  await says('t1', /\d/);
  expect(screen.getAllByTestId('stream-prediction').length).toBeGreaterThan(0);
  await says('service-alias', ALIAS);
  await says('central-url', DEFAULTS.central);
  await says('reward-none', 'rewards go to your wallet');
  await says('pool-now', 'No pool');
  await says('pool-open', 'Reef');
  await says('worker-pool-now', 'Anchor');

  await type(screen.getByLabelText('New reward address'), lc(REWARD_TO));
  await press(id('reward-save'));
  await says('reward-line', `Saved: the Satori Service sends this app's rewards to ${REWARD_TO}`);
  expect(w.service.kept.reward).toBe(REWARD_TO);
  await says('reward-address', REWARD_TO.slice(0, 6));
  expect(screen.getByLabelText('New reward address').props.value).toBe('');

  await press(id('pool-pick'));
  expect(screen.getByLabelText('Pool address').props.value).toBe(POOL_REEF);
  await press(id('pool-stake'));
  await says('pool-done', `Staked with Reef (${POOL_REEF})`);
  expect(w.service.kept.pool).toBe(POOL_REEF);
  await says('pool-now', 'Reef');
  await says('pool-now', '5% fee');

  await press(id('worker-pool-leave'));
  await says('worker-pool-now', 'None');
  expect(w.service.kept.worker).toBeNull();
});

test('Satori Contract and Wallet', async () => {
  await opened();
  await go('contract');
  await says('contract-status', 'Satori contract');
  await says('play-setting', 'Automatic: the app sends');
  await says('base-alias-words', '0.01 ETH');
  await says('base-check', /\d/);
  await says('alias', ALIAS);
  await says('base-referral', `0xEe`.slice(0, 2));
  await says('base-invite', ONE);
  await press(screen.getByTestId('play-setting-manual'));
  await says('play-setting', 'By hand: you play');

  await go('wallet');
  await press(screen.getByText('Show address and QR code'));
  await says('base-receive-address', ONE);
  await says('base-wallet-satori', '25');
  await says('base-wallet-eth', '0.1');
  await says('base-preloaded', '0.01');
  await says('preload-address', ALIAS);
  await says('base-staking', 'Not staked');
  await says('base-claimable', '3 SATORI rewards');
  await press(screen.getByText('Details'));
  await says('base-chain', `round ${state.base.round}`);
  await says('base-rpc', 'rpc.test');
  expect(screen.getAllByTestId('wallet-row')).toHaveLength(1);
  await says('wallets', 'Savings');
  await press(id('base-stake'));
  await says('base-action-error', 'Unlock the wallet first');
});

test('Streams and Market: a stream followed, predicted and sold, a buyer and what was bought', async () => {
  const w = await opened({ before: ({ now, channels }) => seedBought(now, channels) });
  const walk = nostrPubkey(PROVIDER);
  const mine = nostrPubkey(hex('3b'));
  const sent = (kind, d) => w.relay.sent.filter((e) => e.kind === kind && e.tags.some((t) => t[0] === 'd' && t[1] === d));
  await go('streams');

  await press(screen.getByText(/^Contract Streams ·/));
  await until(() => expect(screen.getAllByTestId('vote-stream').length).toBeGreaterThan(0));
  await says('votes-status', 'voted in all');
  await shows('gold');
  await press(id('vote-open'));
  await says('vote-balance', 'Balance: 25 SATORI');

  await press(screen.getByText(/^Network Streams ·/));
  await until(() => expect(screen.getAllByTestId('catalog-row')).toHaveLength(2));
  await says('catalog-summary', 'announced');
  await says('catalog-price', 'SATORI each');
  await press(screen.getByText('Predict'));
  await until(() => expect(sent(34600, 'walk_pred')).toHaveLength(1));
  expect(sent(34602, `walk:${walk}`)).toHaveLength(1);

  await press(screen.getByText('Published Network Streams · 1'));
  await says('sub', 'Walk');
  await says('sub', '5.5');
  await press(screen.getByTestId('sub-predict')); // Stop predicting
  await until(() => expect(sent(34600, 'walk_pred').at(-1).tags).toContainEqual(['status', 'deleted']));
  await says('sub-predict', 'Predict');
  await press(id('sub-predict'));
  await until(() => expect(sent(34600, 'walk_pred').at(-1).tags).not.toContainEqual(['status', 'deleted']));
  await says('sub-predict', 'Stop predicting');

  await press(screen.getByText(/^Prediction Streams ·/));
  await until(() => expect(screen.getAllByTestId('record').length).toBeGreaterThan(0));
  await says('records-status', 'Watching');
  await press(within(screen.getAllByTestId('record')[0]).getByRole('button'));
  await says('record-detail', 'Walk');

  await go('market');
  await says('sell-state', 'Free');
  await type(screen.getByLabelText(/^Price per value of walk_pred/), '0.00002');
  await press(screen.getByText('Sell'));
  await says('sell-state', '0.00002');
  expect(sent(34600, 'walk_pred').at(-1).content).toContain('"price_per_obs":2000');
  await says('market-totals', '1 selling');
  await says('market-totals', '1 buying');
  await buyFrom(w, 'walk_pred');
  await until(() => expect(screen.getAllByTestId('buyer')).toHaveLength(1));
  await says('buyer-text', '0 SATORI paid · into the wallet');
  expect(screen.getAllByTestId('bought-row')).toHaveLength(2);
  await shows('Surf');
  await says('market-bought', '0.00001 SATORI each');

  // what only the wallet signs: the buyer's payout, a grace period and what is left taken back
  const [details] = screen.getAllByText('Channel details');
  await press(details);
  await type(screen.getByLabelText('Address its payments go to'), TWO);
  await press(screen.getByText('Set'));
  await says('market-error', 'Unlock the wallet first');
  expect(screen.getByLabelText('Address its payments go to').props.value).toBe(TWO);
  await press(screen.getByText('Set days'));
  await says('market-error', 'Unlock the wallet first');
  await press(screen.getByText('Take back'));
  await says('market-error', 'Unlock the wallet first');

  // Stop is the alias's to sign: the channel is asked to close
  await press(screen.getByText('Stop'));
  await until(() => expect(w.channels.calls).toContain('requestClose'));
  expect(w.channels.map.get(w.seeded.open).closeRequestedAt).not.toBeNull();
  await until(() => expect(screen.queryByText('Stop')).toBeNull());

  await press(screen.getByText('Make free'));
  await says('sell-state', 'Free');

  await go('streams');
  await press(screen.getByTestId('unsubscribe'));
  await says('relay-streams', 'Published Network Streams · none yet');
  expect(sent(34602, `walk:${walk}`).at(-1).tags).toContainEqual(['action', 'unsubscribe']);
  expect(sent(34600, 'walk_pred').at(-1).tags).toContainEqual(['status', 'deleted']);
  expect(sent(34600, 'walk_pred').at(-1).pubkey).toBe(mine);
});

test('Models: the list and one model', async () => {
  await opened();
  await go('models');
  await until(() => expect(screen.getAllByTestId('model-row')).toHaveLength(2));
  await says('engine-kinds', '2');
  await shows('Bitcoin');
  await press(screen.getByText('Bitcoin'));
  await says('model-title', 'Bitcoin');
  await says('model-out', '101.5');
  expect(screen.getAllByTestId('model-destination')[0]).toHaveTextContent('Service', { exact: false });
  expect(screen.getAllByTestId('model-input').length).toBeGreaterThan(0);
  expect(screen.getAllByTestId('model-line').length).toBeGreaterThan(0);
  expect(screen.getAllByTestId('model-destination').length).toBeGreaterThan(0);
});

test('Game, played by hand', async () => {
  await opened();
  await act(async () => { await app.actions.setPlay('manual'); });
  await go('game');
  await until(() => expect(state.game.loaded).toBeGreaterThan(0));
  await settle();
  await says('game-name', 'gold');
  await says('game-balance', '25');
  await says('game-streak', '4');
  await says('game-latest', '5');
  await says('game-claimable', '5');
});

test('Settings', async () => {
  kv.set('daily', { on: true, minute: 600 }); // the run keeps a time of day, and writes what it did
  await opened({ before: async () => {
    const db = await databases.open(`opfs://${ONE_FILE}`);
    await db.set('nostr_relays', ['wss://mine.test']);
    await db.set('base_rpc_url', `${DEFAULTS.rpc}/mine`);
    await db.set('base_max_fee_gwei', 3);
    await db.close();
  } });
  await go('settings');
  await says('version', 'android-1+abc');
  await says('daily-text', 'about');
  await says('daily-when', 'Last run');
  await says('daily-wallets', 'Satori Service: sent 2 predictions');
  await says('keys-note', 'derived from your wallet');
  await says('wallet', ONE);
  await says('nostr-pubkey', nostrPubkey(hex('3b')));
  await press(screen.getByText(/^Advanced/));
  expect(screen.getAllByTestId('relay')).toHaveLength(2);
  await shows(RELAY);
  expect(screen.getByLabelText('Your relays (Nostr; one per line, ws:// or wss://)').props.value).toBe('wss://mine.test');
  expect(screen.getByLabelText('Base RPC').props.value).toBe(`${DEFAULTS.rpc}/mine`);
  expect(screen.getByLabelText('Max fee (gwei)').props.value).toBe('3');
});

test('the pages of the special keys', async () => {
  await opened();
  await until(() => {
    expect(state.devFee.shown).toBe(true);
    expect(state.admin.shown).toBe(true);
    expect(state.roles.of?.wiring.held).toBe(true);
    expect(state.safe.safes?.length).toBe(1);
  });
  await go('devfee');
  await says('devfee-splitter', 'Splitter');
  await says('devfee-share', '50% of this splitter');
  await says('devfee-claimable', '4 SATORI');
  expect(screen.getAllByTestId('devfee-tree-box').length).toBeGreaterThan(0);
  expect(screen.getAllByTestId('devfee-tree-member').length).toBeGreaterThan(0);
  await press(screen.getByText(/^Redirect Splitter/));
  await says('devfee-redirect', 'of this splitter');
  await says('devfee-authority', 'Redirect it alone');

  await go('admin');
  expect(screen.getAllByTestId('admin-cap').length).toBeGreaterThan(0);
  await says('admin-games', 'gold');
  await says('admin-relayer-now', 'None');
  await says('admin-fee-now', '0.001 SATORI');
  await says('admin-reporter-now', 'Off');

  for (const [role, fact] of [['split', '50%'], ['schedule', '846'], ['publisher', '0x1212'], ['appoint', ONE.slice(0, 6)], ['wiring', '0xc7']]) {
    await go(role);
    await until(() => expect(screen.getByTestId(`tab-page-${role}`)).toHaveTextContent(fact, { exact: false }));
  }

  await go('safe');
  await says('safe-address', SAFE.slice(0, 4));
  await says('safe-threshold', '3 of 5 owners');
  await says('safe-tx', 'Transaction 0 · 0 of 3 signed');
  expect(screen.getAllByTestId('safe-fact').length).toBeGreaterThan(0);
});
