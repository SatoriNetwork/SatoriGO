// No long freeze from curve work: in the phone's engine a signature is ~70 ms and a check ~50 (a browser's: ~4), so a
// loop of them holds the screen unless it gives turns by the clock. Here each costs that much on a clock of the test's own,
// and what is counted is the most it ran between two turns.
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { memoryDb } from '../../test/memory-db.js';
import { signEvent, nostrPubkey } from '../nostr/event.js';
import { announceEvent, paymentEvent, relayUuid } from '../nostr/satori.js';
import { nip04Encrypt } from '../nostr/nip04.js';
import { publicKey, evmAddress, signDigest } from '../keys/keys.js';
import { toAccount } from '../chain/index.js';
import { signVoucher, verifyVoucher } from '../chain/channels.js';
import { DEFAULTS } from '../chain/config.js';
import { createNostr, MARKET_ID } from './nostr.js';
import { createMarket } from './market.js';

vi.setConfig({ testTimeout: 60_000 });
// the recovery of a voucher's signer is viem's own copy of the curve: its cost is counted at viem's door
const viemCost = vi.hoisted(() => ({ spend: () => {} }));
vi.mock('viem', async (actual) => {
  const viem = await actual();
  return { ...viem, recoverTypedDataAddress: async (a) => { viemCost.spend(50); return viem.recoverTypedDataAddress(a); } };
});

const MOST_MS = 200;
const ME = 'c6620f39a517c238736c840a187558a43f69e0876aa5e968d91e1ddddf480add'; // made for this test
const ME_PUB = nostrPubkey(ME);
const PROV = '3'.repeat(63) + '1';
const PROV_PUB = nostrPubkey(PROV);
const ALIAS = '02' + 'ab'.repeat(32);
const NOW = 1_792_073_160;

let clock = 0; // ms of curve work, the only time that passes
let held = 0; // ... since the last turn
let longest = 0;
let turns = 0;
let nostr;

const spend = (ms) => {
  clock += ms;
  held += ms;
  longest = Math.max(longest, held);
};
viemCost.spend = spend;
const costs = (object, name, ms) => {
  const real = object[name];
  return vi.spyOn(object, name).mockImplementation((...a) => {
    spend(ms);
    return real.apply(object, a);
  });
};
const count = () => { held = 0; longest = 0; turns = 0; };

beforeEach(() => {
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  vi.stubGlobal('scheduler', { yield: () => { turns++; held = 0; return new Promise((r) => setImmediate(r)); } });
  costs(schnorr, 'sign', 70);
  costs(schnorr, 'verify', 50);
  costs(secp256k1, 'getSharedSecret', 50);
});
afterEach(() => {
  nostr?.stop();
  nostr = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Relays that take everything and answer a fetch with `stored`. */
function fakeRelays() {
  const all = [];
  const make = (url, hooks) => {
    const r = { url, hooks, state: 'closed', published: [], stored: [],
      connect() { r.state = 'connecting'; }, close() { r.state = 'closed'; }, sub() {}, unsub() {},
      open() { r.state = 'open'; hooks.onOpen?.(r); },
      async publish(e) { r.published.push(e); return { ok: true, message: '' }; },
      async fetch() { return r.stored; } };
    all.push(r);
    return r;
  };
  return { all, make };
}
async function boot({ user = ['wss://one.test'], sendOnly = false, subscribed = 0 } = {}) {
  const db = await memoryDb();
  for (let i = 0; i < subscribed; i++) {
    await db.subscribeRelay({ uuid: relayUuid(PROV_PUB, `s${i}`), stream_name: `s${i}`, provider_pubkey: PROV_PUB, name: '',
      cadence_seconds: 86_400, now: NOW, predict: true });
  }
  const relays = fakeRelays();
  nostr = createNostr({ db, key: { secret: ME, pubkey: ME_PUB }, aliasPubkey: ALIAS, makeRelay: relays.make, now: () => NOW,
    central: () => ({ relays: async () => [], relayConfig: async () => ({}) }), defaults: { relays: user, centralWrite: false },
    setInterval: () => 0, clearInterval: () => {}, openWaitMs: 0 });
  await nostr.start({ sendOnly });
  return { db, relays: relays.all };
}
const announced = (i) => signEvent(announceEvent({ stream_name: `s${i}`, nostr_pubkey: PROV_PUB, name: `s${i}`, description: '',
  created_at: NOW - 1000 + i, cadence_seconds: 86_400, tags: [], metadata: {} }, NOW - 1000 + i), PROV);

test("a later day's 100 streams: no long freeze, not a turn after every signature, the public key not worked out again", async () => {
  const { relays: [r] } = await boot({ sendOnly: true });
  r.open();
  const list = Array.from({ length: 100 }, (_, i) => ({ stream: `own${i}_pred`, name: `Own ${i}`, value: i, at: NOW, source: `own${i}` }));
  await nostr.publishOwn(list); // the first day: each announcement written down
  await nostr.idle();
  r.published.length = 0;
  const pubkeys = vi.spyOn(schnorr, 'getPublicKey');
  count();
  expect(await nostr.publishOwn(list)).toBe(100);
  await nostr.idle();
  expect(r.published).toHaveLength(200);
  expect(longest).toBeLessThanOrEqual(MOST_MS);
  expect(turns).toBeLessThanOrEqual(120); // 200 signatures
  expect(pubkeys).not.toHaveBeenCalled();
});

test('two relays opening at once, each told every `_pred`: the two loops together make no long freeze', async () => {
  const { relays } = await boot({ user: ['wss://one.test', 'wss://two.test'], subscribed: 20 });
  count();
  for (const r of relays) r.open();
  await nostr.idle();
  for (const r of relays) expect(r.published.filter((e) => e.kind === 34600)).toHaveLength(20);
  expect(longest).toBeLessThanOrEqual(MOST_MS);
});

for (const [what, ask] of [['the whole catalog', () => nostr.discover()], ['what it shows', () => nostr.discover({ limit: 45 })]]) {
  test(`discover, checking ${what}: no long freeze`, async () => {
    const { relays: [r] } = await boot();
    r.open();
    await nostr.idle();
    r.stored = Array.from({ length: 45 }, (_, i) => announced(i));
    count();
    expect(await ask()).toHaveLength(45);
    expect(longest).toBeLessThanOrEqual(MOST_MS);
    await nostr.idle();
  });
}

test('one stream sent by eight relays is followed with no long freeze', async () => {
  const { relays } = await boot({ user: Array.from({ length: 8 }, (_, i) => `wss://r${i}.test`) });
  for (const r of relays) r.open();
  await nostr.idle();
  const one = announced(0);
  for (const r of relays) r.stored = [one];
  count();
  await nostr.subscribe(PROV_PUB, 's0');
  await nostr.idle();
  expect(longest).toBeLessThanOrEqual(MOST_MS);
});

test('a burst of payments to us from a relay: checked and read with no long freeze', async () => {
  const { relays: [r] } = await boot();
  r.open();
  await nostr.idle();
  const events = await Promise.all(Array.from({ length: 20 }, async (_, i) => signEvent(paymentEvent({ stream: 's_pred', provider: ME_PUB,
    seq: i + 1, content: await nip04Encrypt(PROV, ME_PUB, '{}'), now: NOW }), PROV)));
  count();
  for (const e of events) r.hooks.onEvent(MARKET_ID, e);
  await nostr.idle();
  await new Promise((done) => setTimeout(done, 50)); // the market's line, beside the intake
  expect(longest).toBeLessThanOrEqual(MOST_MS);
});

test("a seller's delivery to 10 buyers: no long freeze, each still sent its own", async () => {
  const db = await memoryDb();
  const sales = Object.fromEntries(Array.from({ length: 10 }, (_, i) => {
    const channel = `0x${String(i).padStart(64, '0')}`;
    return [channel, { stream: 's_pred', buyer: nostrPubkey(String(i + 2).padStart(64, '0')), channel, price: '10000000000', base: '0',
      deposit: '1000000000000', settled: '0', cumulative: '0', signature: null, delivered: 0, closing: false }];
  }));
  await db.set('market', { prices: { s_pred: '10000000000' }, sales, buys: {} });
  const sent = [];
  const market = createMarket({ db, key: { secret: ME, pubkey: ME_PUB }, now: () => NOW, publish: async (e) => sent.push(e), chain: null });
  await market.load();
  count();
  await market.deliver('s_pred', { seq: 1, timestamp: NOW, value: '1' });
  expect(sent).toHaveLength(10);
  expect(longest).toBeLessThanOrEqual(MOST_MS);
});

test("a seller's settle of 10 vouchers checks them with no long freeze", async () => {
  const secret = new Uint8Array(32).fill(7);
  const alias = { evmAddress: evmAddress(publicKey(secret)), signDigest: (h) => signDigest(secret, h) };
  const vouchers = await Promise.all(Array.from({ length: 10 }, async (_, i) => {
    const v = { chainId: DEFAULTS.chainId, contract: DEFAULTS.channels, channelId: `0x${String(i).padStart(64, '0')}`, cumulative: 5n };
    return { ...v, signature: await signVoucher(alias, v), signer: toAccount(alias).address };
  }));
  count();
  const ok = await Promise.all(vouchers.map(verifyVoucher));
  expect(ok).toEqual(Array(10).fill(true));
  expect(longest).toBeLessThanOrEqual(MOST_MS);
});
