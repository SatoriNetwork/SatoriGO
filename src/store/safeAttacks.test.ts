// Shared wallet payments where things go wrong: an answer lost, another owner first, the wallet locked, the account or
// the network changed in the middle, the same thing asked twice. The real stores, wallet service and engine; the node and Safe's service
// are test/fakeSafe.ts. The keys are made for these tests.

import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex } from '@noble/hashes/utils';
import { base64urlnopad } from '@scure/base';
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

// The build flag alone: a test build has no EVM engine unless it is named here.
vi.mock('../services/chain/engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/chain/engine')>();
  return { ...actual, loadEvmModules: async () => await import('../services/chain/evm') };
});

import * as liveModule from './liveStore';
import { useLiveStore } from './liveStore';
import { resetEvmProvidersForTests } from './evmBalances';
import { resetUnansweredEvmSendsForTests } from './evmSend';
import { resetSafeFloorsForTests, useSafePayments, type SafeDraft } from './safePayments';
import { useSafeList } from './safeList';
import { MemoryStorageAdapter, getStorage, setStorageForTests } from '../services/storage';
import { fakeSafe, signSafeTx, K1, K2, K3, O1, O2, O3, PAYEE, SAFE, STRANGER_KEY, type FakeSafe } from '../test/fakeSafe';
import { safePayment, safeRejection, safeTxHash, type SafeTx } from '../services/chain/evm/safe';
import { encodeAggregate3 } from '../services/chain/evm/multicall3';
import { answerAggregate3 } from '../services/chain/evm/testing/multicall3';
import { readSafeShare, writeSafeShare } from '../services/chain/evm/safeShare';
import { decodeSignedTx, recoverTxPublicKey } from '../services/chain/evm/tx';
import { selector } from '../services/chain/evm/erc20';
import { deriveEvmKey, toChecksumAddress } from '../services/chain/evm/keys';
import { mnemonicToSeed } from '../services/chain/keys';

const PW = 'password123';
const ETH = 10n ** 18n;
const ref = { chainKey: 'base', address: SAFE };
const safe = () => useSafePayments.getState();
const live = () => useLiveStore.getState();
/** What this phone keeps of the shared wallet's payments. */
const KEPT = `safePayments:base:${SAFE.toLowerCase()}`;
const BEING_SENT = { ok: false, message: 'This payment is already being sent.' };
const NUMBER_TAKEN = { ok: false, message: 'Another payment with number 0 is on its way. Wait until the network says how it ended.' };
let fake: FakeSafe;

beforeAll(() => {
  (globalThis as { WebSocket?: unknown }).WebSocket = class {
    constructor() {
      throw new Error('no network in unit tests');
    }
  };
});

beforeEach(async () => {
  setStorageForTests(new MemoryStorageAdapter());
  fake = fakeSafe();
  vi.stubGlobal('fetch', fake.fetch);
  resetEvmProvidersForTests();
  resetUnansweredEvmSendsForTests();
  resetSafeFloorsForTests();
  // The account's own following of a sending asks for its receipt on real timers that outlive a test, and a later
  // test would count the asking as the shared wallet's: held here, as in safePayments.test.ts.
  vi.spyOn(liveModule, 'followEvmBroadcast').mockImplementation(() => {});
  // Held in memory, as is what a lost answer leaves: a send() a failed test never let go must not hold the next.
  useSafePayments.setState({ underWay: {} });
  await live().resetLiveWallet();
  await live().init();
  await live().importPrivateKeyWallet(bytesToHex(K1), PW, 'Owner 1', 'evm:base');
  live().stopAutoRefresh();
});

afterEach(() => {
  safe().close();
  live().stopAutoRefresh();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  // A look the wallet set up for later must not reach a real network.
  vi.stubGlobal('fetch', async () => {
    throw new TypeError('no network in unit tests');
  });
});

/** One payment that another owner signed, priced by this phone, ready to be sent. */
async function quoted(signedBy = K2) {
  fake.wait(safePayment(PAYEE, ETH / 10n, 0n), [signedBy]);
  await safe().open(ref);
  const got = await safe().quoteSend(safe().payments[0].hash);
  if (!got.ok) throw new Error(got.message);
  return got.quote;
}

/** The app closed and opened again: what was only in memory is gone. */
async function restart() {
  safe().close();
  resetUnansweredEvmSendsForTests();
  resetSafeFloorsForTests();
  useSafePayments.setState({ underWay: {} });
  fake.nodeDown = false;
  await safe().open(ref);
}

/** This phone sends, and its transaction never reaches the node, which stops answering. */
async function sentIntoSilence() {
  const quote = await quoted();
  fake.diesOnceSent = true;
  fake.silent = 'never';
  vi.useFakeTimers();
  expect(await safe().send(quote)).toMatchObject({ ok: true });
  expect(safe().sent).toMatchObject([{ kind: 'pending', unsure: true }]);
  fake.silent = null;
  return quote;
}

/** Another owner's sending of the same payment lands: the Safe has paid it and its number has gone up. */
const othersSendingLands = () => {
  fake.nonce = 1n;
};

describe('a sending that never reached the node, when another owner\'s has landed', () => {
  it('is told as a number someone else used, not as nothing paid, after a restart', async () => {
    await sentIntoSilence();
    othersSendingLands();
    // The bytes to hand over again went with the restart: the node has no trace, and the number is looked at first.
    await restart();
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    expect(safe().sent).toMatchObject([{ kind: 'number-used' }]);
  });
});

/** Two payments of number 0 that owners 2 and 3 signed, both ready to be sent. */
async function twoOfOneNumber() {
  const a = safePayment(PAYEE, ETH / 10n, 0n);
  const b = safePayment(PAYEE, ETH / 5n, 0n);
  fake.wait(a, [K2, K3]);
  fake.wait(b, [K2, K3]);
  await safe().open(ref);
  const hashOf = (tx: SafeTx) => safeTxHash(8453, SAFE, tx);
  return { a: hashOf(a), b: hashOf(b) };
}

async function quoteOf(hash: string) {
  const got = await safe().quoteSend(hash);
  if (!got.ok) throw new Error(got.message);
  return got.quote;
}

describe('two payments with one number', () => {
  it('never shows as paid the one that was beaten by the other', async () => {
    const { a } = await twoOfOneNumber();
    vi.useFakeTimers();
    await safe().send(await quoteOf(a));
    fake.mine('beaten');
    await vi.advanceTimersByTimeAsync(4_000);
    await safe().refresh();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(safe().payments).toEqual([]);
    expect(safe().sent).toMatchObject([{ hash: a, kind: 'number-used' }]);
    expect(safe().sent).toHaveLength(1);
  });

  it('offers no sending of the second while the first is on its way: it cannot succeed and costs a fee', async () => {
    const { a, b } = await twoOfOneNumber();
    vi.useFakeTimers();
    await safe().send(await quoteOf(a));
    expect(safe().sent).toMatchObject([{ hash: a, kind: 'pending' }]);
    expect(await safe().quoteSend(b)).toEqual(NUMBER_TAKEN);
    // Nor once the app has been closed and opened again.
    await onHeldClock(restart());
    expect(await safe().quoteSend(b)).toEqual(NUMBER_TAKEN);
  });

  it('sends nothing for the second that was priced before the first left', async () => {
    const { a, b } = await twoOfOneNumber();
    const [first, second] = [await quoteOf(a), await quoteOf(b)];
    vi.useFakeTimers();
    await safe().send(first);
    expect(await safe().send(second)).toEqual(NUMBER_TAKEN);
    expect(fake.broadcast).toHaveLength(1);
  });

  it('lets one of the two leave when both are sent at once', async () => {
    const { a, b } = await twoOfOneNumber();
    const [first, second] = [await quoteOf(a), await quoteOf(b)];
    const both = await Promise.all([safe().send(first), safe().send(second)]);
    expect(both).toMatchObject([{ ok: true }, NUMBER_TAKEN]);
    expect(fake.broadcast).toHaveLength(1);
  });
});

/** Requests naming `method`, or calling the selector given for it, wait until `release()`; `held` resolves once one
 *  does. */
function hold(method: string) {
  let release = () => {};
  let arrived = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const held = new Promise<void>((resolve) => (arrived = resolve));
  // A function's selector is found inside the calls that carry it, a method by its name.
  const named = /^[0-9a-f]{8}$/.test(method) ? method : `"${method}"`;
  vi.stubGlobal('fetch', (async (input: string, init?: RequestInit) => {
    if (String(init?.body).includes(named)) {
      arrived();
      await gate;
    }
    return fake.fetch(input, init);
  }) as typeof fetch);
  resetEvmProvidersForTests();
  // However the test ends: a request never let go holds the account's next nonce for the tests after it.
  onTestFinished(release);
  return { held, release };
}

/** Between two payments' signature checks a read waits a turn of the clock: a test that holds the clock gives it. */
async function onHeldClock(reading: Promise<unknown>) {
  let done = false;
  void reading.finally(() => (done = true));
  while (!done) await vi.advanceTimersByTimeAsync(1);
  await reading;
}

const senderOf = (raw: string) =>
  toChecksumAddress(`0x${bytesToHex(keccak_256(recoverTxPublicKey(raw).slice(1))).slice(-40)}`);

/** Two accounts of one phrase, both owners, the first one open: switching between them asks for nothing. */
async function twoAccounts() {
  // BIP39's own test phrase.
  const phrase = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
  const seed = await mnemonicToSeed(phrase, '');
  const [one, two] = [0, 1].map((i) => deriveEvmKey(seed, i));
  // Nothing on any address, so that the import does not go looking for further accounts.
  fake.accountBalance = 0n;
  await live().resetLiveWallet();
  await live().init();
  await live().importWallet(phrase, PW, 'Main', 'evm:base');
  const added = await live().addEvmAccount('Second');
  if (!added.ok) throw new Error(added.error);
  await live().switchWallet(live().wallets.find((w) => w.name === 'Main')!.id);
  live().stopAutoRefresh();
  fake.accountBalance = ETH;
  fake.owners = [one.address, two.address, O3];
  expect(live().address).toBe(one.address);
  return { one, two, second: added.id };
}

describe('what changes while send() or sign() waits on the node', () => {
  it.each(['eth_getStorageAt', 'eth_getTransactionCount'])(
    'pays from no other account than the one drawn when the account is switched (waiting on %s)',
    async (method) => {
      const { one, second } = await twoAccounts();
      // Owner 3 signed; this account's sending is the second signature.
      const quote = await quoted(K3);
      expect(quote.account).toBe(one.address);
      const node = hold(method);
      const sending = safe().send(quote);
      await node.held;
      await live().switchWallet(second);
      node.release();
      await sending;
      expect(fake.broadcast.map(senderOf).filter((from) => from !== one.address)).toEqual([]);
    },
  );

  it('sends nothing when the wallet is locked before the signature', async () => {
    const quote = await quoted();
    const node = hold('eth_getTransactionCount');
    const sending = safe().send(quote);
    await node.held;
    live().lock();
    node.release();
    expect(await sending).toMatchObject({ ok: false });
    expect(fake.broadcast).toEqual([]);
  });

  it('signs and keeps nothing when the wallet is locked while sign() waits', async () => {
    await safe().open(ref);
    const drawn = safe().draft(safePayment(PAYEE, ETH / 10n, 0n))!;
    const node = hold('eth_getStorageAt');
    const signing = safe().sign(drawn);
    await node.held;
    live().lock();
    node.release();
    expect(await signing).toMatchObject({ ok: false });
    expect(await getStorage().get(`safePayments:base:${SAFE.toLowerCase()}`)).toBeFalsy();
    expect(fake.posted).toEqual([]);
  });

  it('signs for the drawn network, and follows it, when the network is switched', async () => {
    const quote = await quoted();
    fake.receipt = 'success';
    const node = hold('eth_getTransactionCount');
    const sending = safe().send(quote);
    await node.held;
    await live().switchEvmChain('ethereum');
    expect(live().evm.activeChainKey).toBe('ethereum');
    live().stopAutoRefresh();
    node.release();
    expect(await sending).toMatchObject({ ok: true });
    expect(fake.broadcast.map((raw) => decodeSignedTx(raw).tx.chainId)).toEqual([8453]);
    await vi.waitFor(() => expect(safe().sent).toMatchObject([{ kind: 'done' }]));
  });

  it('tells how it went when the screen was closed while it left and is opened again later', async () => {
    const quote = await quoted();
    fake.receipt = 'success';
    const node = hold('eth_sendRawTransaction');
    const sending = safe().send(quote);
    await node.held;
    safe().close();
    node.release();
    await sending;
    expect(safe().sent).toEqual([]);
    await safe().open(ref);
    await vi.waitFor(() => expect(safe().sent).toMatchObject([{ kind: 'done' }]));
  });

  it('tells how it went on a screen opened again before the node had answered', async () => {
    const quote = await quoted();
    fake.receipt = 'success';
    const node = hold('eth_sendRawTransaction');
    const sending = safe().send(quote);
    await node.held;
    safe().close();
    await safe().open(ref);
    // Kept before the node had the bytes, so this screen has it already.
    expect(safe().payments[0].sentTxid).toBeTruthy();
    expect(safe().sent).toMatchObject([{ hash: quote.hash, kind: 'pending' }]);
    expect(await safe().quoteSend(quote.hash)).toEqual(BEING_SENT);
    vi.useFakeTimers();
    node.release();
    await sending;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(safe().sent).toMatchObject([{ kind: 'done' }]);
  });

  it('knows the node has answered on a screen opened again before it did', async () => {
    const quote = await quoted();
    const node = hold('eth_sendRawTransaction');
    const sending = safe().send(quote);
    await node.held;
    safe().close();
    await safe().open(ref);
    expect(safe().sent).toMatchObject([{ kind: 'pending', unsure: true }]);
    node.release();
    await sending;
    expect(safe().sent).toMatchObject([{ kind: 'pending', unsure: false }]);
    expect(await getStorage().get(KEPT)).toMatchObject([{ sending: { unsure: false } }]);
  });

  it('follows it on a screen opened again before it was even signed, and offers no second sending there', async () => {
    const quote = await quoted();
    fake.receipt = 'success';
    const node = hold('eth_getTransactionCount');
    const sending = safe().send(quote);
    await node.held;
    safe().close();
    await safe().open(ref);
    expect(await safe().quoteSend(quote.hash)).toEqual(BEING_SENT);
    node.release();
    expect(await sending).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(safe().sent).toMatchObject([{ hash: quote.hash, kind: 'done' }]));
  });
});

describe('twice at once', () => {
  it('keeps one row with one signature for two sign() of one draft, and sends nothing', async () => {
    await safe().open(ref);
    const drawn = safe().draft(safePayment(PAYEE, ETH / 10n, 0n))!;
    const both = await Promise.all([safe().sign(drawn), safe().sign(drawn)]);
    expect(both).toMatchObject([{ ok: true }, { ok: true }]);
    expect(await getStorage().get(`safePayments:base:${SAFE.toLowerCase()}`)).toHaveLength(1);
    expect(safe().payments).toMatchObject([{ signed: [O1] }]);
    expect(safe().payments).toHaveLength(1);
    expect(fake.broadcast).toEqual([]);
  });

  it('lets one transaction leave for two send() of one quote', async () => {
    const quote = await quoted();
    const both = await Promise.all([safe().send(quote), safe().send(quote)]);
    expect(both).toMatchObject([{ ok: true }, BEING_SENT]);
    expect(fake.broadcast).toHaveLength(1);
  });

  it('lets one transaction leave when the person goes back while it is being sent, and sends it again', async () => {
    const quote = await quoted();
    const node = hold('eth_sendRawTransaction');
    const first = safe().send(quote);
    await node.held;
    // Back on the payment's page: priced and pressed a second time.
    expect(await safe().quoteSend(quote.hash)).toEqual(BEING_SENT);
    const second = safe().send(quote);
    node.release();
    expect(await second).toEqual(BEING_SENT);
    await first;
    expect(fake.broadcast).toHaveLength(1);
  });
});

describe('the number of a sending', () => {
  it('is found taken after a restart when the app was closed between the signature and the node\'s answer', async () => {
    const quote = await quoted();
    const node = hold('eth_sendRawTransaction');
    const sending = safe().send(quote);
    await node.held;
    await new Promise((resolve) => setTimeout(resolve, 0));
    // What is on the phone if the app dies here.
    const disk = await getStorage().get(KEPT);
    safe().close();
    node.release();
    await sending;
    await getStorage().set(KEPT, disk);
    await restart();
    expect(safe().payments[0].sentTxid).toBeTruthy();
    expect(safe().sent).toMatchObject([{ hash: quote.hash, kind: 'pending', unsure: true }]);
    expect(await safe().quoteSend(quote.hash)).toEqual(BEING_SENT);
  });

  it('is free again when the node plainly refuses: nothing is kept and the payment can be sent again', async () => {
    const quote = await quoted();
    fake.refuse = 'insufficient funds for gas * price + value';
    expect(await safe().send(quote)).toMatchObject({ ok: false });
    expect(await getStorage().get(KEPT)).toBeFalsy();
    expect(safe().sent).toEqual([]);
    fake.refuse = null;
    expect(await safe().send(await quoteOf(quote.hash))).toMatchObject({ ok: true });
    expect(fake.broadcast).toHaveLength(1);
  });

  it.each([
    ['its sending is followed already', null],
    ['it has not been followed yet', 'eth_getBalance'],
  ])('is free again on a screen opened again before the plain refusal, when %s', async (_when, slow) => {
    const quote = await quoted();
    let release = () => {};
    let refuse = () => {};
    const atNode = new Promise<void>((resolve) => (refuse = resolve));
    const balances = new Promise<void>((resolve) => (release = resolve));
    onTestFinished(() => (refuse(), release()));
    let waiting = 0;
    vi.stubGlobal('fetch', (async (input: string, init?: RequestInit) => {
      const body = String(init?.body);
      if (body.includes('"eth_sendRawTransaction"')) {
        waiting++;
        await atNode;
      } else if (slow && body.startsWith('[') && body.includes(`"${slow}"`)) {
        waiting++;
        await balances;
      }
      return fake.fetch(input, init);
    }) as typeof fetch);
    resetEvmProvidersForTests();
    const sending = safe().send(quote);
    await vi.waitFor(() => expect(waiting).toBe(1));
    safe().close();
    // The looks of the screen opened here are on this clock.
    vi.useFakeTimers();
    const opened = safe().open(ref);
    if (slow) await vi.waitFor(() => expect(waiting).toBe(2));
    else await opened;
    fake.refuse = 'nonce too low';
    refuse();
    expect(await sending).toMatchObject({ ok: false });
    release();
    await opened;
    // Past the next look of one that was following: it does not bring the sending back.
    await vi.advanceTimersByTimeAsync(4_000);
    expect(safe().sent).toEqual([]);
    expect(safe().payments[0].sentTxid).toBeUndefined();
    expect(await safe().quoteSend(quote.hash)).toMatchObject({ ok: true });
  });

  it('is taken from the moment the page is drawn, before any following has begun', async () => {
    const { a, b } = await twoOfOneNumber();
    await safe().send(await quoteOf(a));
    // Started again, with the balances not answering yet: the page is drawn and nothing is followed.
    const node = hold('eth_getBalance');
    const opened = restart();
    await vi.waitFor(() => expect(safe().payments).toHaveLength(2));
    expect(safe().sent).toEqual([]);
    // Asked now, answered once the balances are.
    const priced = safe().quoteSend(b);
    node.release();
    expect(await priced).toEqual(NUMBER_TAKEN);
    await opened;
  });

  it('is not drawn as being sent when it is refused while a screen opened again asks who signed', async () => {
    const quote = await quoted();
    const node = hold('eth_sendRawTransaction');
    const sending = safe().send(quote);
    await node.held;
    safe().close();
    // Opened again: it has read what is kept, the sending with it, and waits on the node for who signed.
    const signers = hold(selector('approvedHashes(address,bytes32)').slice(2));
    const opened = safe().open(ref);
    await signers.held;
    fake.refuse = 'nonce too low';
    node.release();
    expect(await sending).toMatchObject({ ok: false });
    signers.release();
    await opened;
    expect(safe().payments).toMatchObject([{ hash: quote.hash, sentTxid: undefined }]);
    expect(await safe().quoteSend(quote.hash)).toMatchObject({ ok: true });
  });

  it('holds the number of its own shared wallet alone', async () => {
    // A second shared wallet of the same owners, with a payment number 0 of its own.
    const other = '0x1111111111111111111111111111111111111111';
    fake.others[other] = {};
    const tx = safePayment(PAYEE, ETH / 100n, 0n);
    const share = writeSafeShare('base', other, tx, [signSafeTx(8453, other, tx, K2)]);
    await getStorage().set(`safePayments:base:${other}`, [{ share }]);
    const quote = await quoted();
    const node = hold('eth_sendRawTransaction');
    const sending = safe().send(quote);
    await node.held;
    await safe().open({ chainKey: 'base', address: other });
    expect(await safe().quoteSend(safeTxHash(8453, other, tx))).toMatchObject({ ok: true });
    node.release();
    await sending;
  });

  it('is held for a sending the phone could not keep, on a page read again', async () => {
    const { a, b } = await twoOfOneNumber();
    const first = await quoteOf(a);
    const set = getStorage().set.bind(getStorage());
    vi.spyOn(getStorage(), 'set').mockImplementation(async (key: string, value: unknown) => {
      if (key === KEPT) throw new Error('no room');
      return set(key, value);
    });
    vi.useFakeTimers();
    expect(await safe().send(first)).toMatchObject({ ok: true });
    await onHeldClock(safe().refresh());
    // Nothing kept says that it left: only the following of it does.
    expect(safe().payments.map((p) => p.sentTxid)).toEqual([undefined, undefined]);
    expect(await safe().quoteSend(b)).toEqual(NUMBER_TAKEN);
  });

  it('is given back when send() ends in a failure before anything is signed', async () => {
    const quote = await quoted();
    fake.nodeDown = true;
    expect(await safe().send(quote)).toMatchObject({ ok: false });
    fake.nodeDown = false;
    expect(await safe().send(quote)).toMatchObject({ ok: true });
    expect(fake.broadcast).toHaveLength(1);
  });
});

/** The ends whose words say that nothing was paid. */
const NOTHING_PAID = ['not-sent', 'no-trace', 'reverted'];

/** Which of the words that say nothing was paid are told from here on: by a row written after this, not one that stands. */
function everTold() {
  const told = new Set<string>();
  const stood = new Set(safe().sent);
  const stop = useSafePayments.subscribe((s) => s.sent.forEach((x) => stood.has(x) || told.add(x.kind)));
  return { told: () => NOTHING_PAID.filter((k) => told.has(k)), stop };
}

/** The request that asks for a sending's receipt, the transaction and the Safe's number together, so that one node
 *  answers all three. Handing the transaction over again is a request of another kind. */
const isLook = (body: string) =>
  body.startsWith('[') && body.includes('eth_getTransactionByHash') && !body.includes('eth_sendRawTransaction');

/** The node with something in the way: `before` may throw, `after` runs once a request has its answer. */
function between(before: (body: string) => void, after: (body: string) => void = () => {}) {
  vi.stubGlobal('fetch', (async (input: string, init?: RequestInit) => {
    const body = String(init?.body ?? '');
    before(body);
    const res = await fake.fetch(input, init);
    after(body);
    return res;
  }) as typeof fetch);
  resetEvmProvidersForTests();
}

/** How often, from here on, a request names one of `methods`. */
function counting(...methods: string[]) {
  let n = 0;
  between((body) => {
    if (methods.some((m) => body.includes(`"${m}"`))) n++;
  });
  return () => n;
}

/** This phone's sending is refused by the node that was handed it again, while the Safe's number is as `fake` has it. */
async function refusedOnReplay() {
  await sentIntoSilence();
  fake.nodeDown = false;
  fake.refuse = 'nonce too low';
}

/** The node answers that the number cannot be read, for as long as `still` says. */
function numberUnread(still: () => boolean) {
  const nonce = selector('nonce()');
  vi.stubGlobal('fetch', (async (input: string, init?: RequestInit) => {
    const res = await fake.fetch(input, init);
    type Call = { id: number; method: string; params?: Array<{ data?: string }> };
    const asked = JSON.parse(String(init?.body)) as Call | Call[];
    const got = (await res.json()) as unknown;
    const one = (call: Call, answer: unknown) =>
      call.method === 'eth_call' && call.params?.[0]?.data?.startsWith(nonce) && still()
        ? { jsonrpc: '2.0', id: call.id, error: { code: -32000, message: 'missing trie node' } }
        : answer;
    const body = Array.isArray(asked) ? asked.map((c, i) => one(c, (got as unknown[])[i])) : one(asked, got);
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch);
  resetEvmProvidersForTests();
}

describe('nothing is said to be unpaid once another owner\'s sending of it has landed', () => {
  it.each(['replacement transaction underpriced', 'nonce too low', 'insufficient funds for gas * price + value'])(
    'not when the node then refuses this phone\'s transaction (%s)',
    async (refusal) => {
      await sentIntoSilence();
      const ever = everTold();
      othersSendingLands();
      fake.nodeDown = false;
      fake.refuse = refusal;
      await vi.advanceTimersByTimeAsync(10_000);
      ever.stop();
      expect(ever.told()).toEqual([]);
      expect(safe().sent).toMatchObject([{ kind: 'number-used' }]);
    },
  );

  it.each(['not-sent', 'no-trace'] as const)('not from the next read on, when %s was told before it landed', async (end) => {
    await sentIntoSilence();
    fake.nodeDown = false;
    if (end === 'not-sent') fake.refuse = 'replacement transaction underpriced';
    else await restart();
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    expect(safe().sent).toMatchObject([{ kind: end }]);
    // Only now does the other owner's land. The person looks again.
    othersSendingLands();
    await safe().refresh();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(safe().payments).toEqual([]);
    expect(safe().sent).toMatchObject([{ kind: 'number-used' }]);
  });

  it('not when it lands between the read before the words and the next one', async () => {
    await refusedOnReplay();
    let looks = 0;
    between(
      () => {},
      (body) => {
        if (isLook(body) && !looks++) othersSendingLands();
      },
    );
    const ever = everTold();
    await vi.advanceTimersByTimeAsync(10_000);
    ever.stop();
    // Free when it was read, so told; used at the read that follows the telling.
    expect(ever.told()).toEqual(['not-sent']);
    expect(safe().sent).toMatchObject([{ kind: 'number-used' }]);
  });

  it('tells no end while the node fails at the look, and the right one once it answers', async () => {
    await refusedOnReplay();
    let failing = true;
    between((body) => {
      if (failing && isLook(body)) throw new TypeError('fetch failed');
    });
    const ever = everTold();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ever.told()).toEqual([]);
    expect(safe().sent).toMatchObject([{ kind: 'pending' }]);
    failing = false;
    await vi.advanceTimersByTimeAsync(4_000);
    ever.stop();
    expect(safe().sent).toMatchObject([{ kind: 'not-sent' }]);
  });

  it.each([
    ['free', 0n, 'not-sent'],
    ['used', 1n, 'number-used'],
  ] as const)('says nothing until the number can be read, and it is %s', async (_what, nonce, kind) => {
    await refusedOnReplay();
    fake.nonce = nonce;
    let unread = true;
    numberUnread(() => unread);
    const ever = everTold();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ever.told()).toEqual([]);
    expect(safe().sent).toMatchObject([{ kind: 'pending' }]);
    unread = false;
    await vi.advanceTimersByTimeAsync(4_000);
    ever.stop();
    expect(safe().sent).toMatchObject([{ kind }]);
  });

  it('never says it while the number cannot be read at all, whatever else the node says', async () => {
    await refusedOnReplay();
    numberUnread(() => true);
    const ever = everTold();
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    await safe().refresh();
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    ever.stop();
    expect(ever.told()).toEqual([]);
    expect(safe().sent).toMatchObject([{ kind: 'pending', late: true }]);
  });

  it('nor when the node that answers the look is behind the one that was read, and it goes round no more', async () => {
    await refusedOnReplay();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(safe().sent).toMatchObject([{ kind: 'not-sent' }]);
    othersSendingLands();
    // The look's own reading of the number is an old one.
    let behind = true;
    let looks = 0;
    between(
      (body) => {
        if (!isLook(body)) return;
        looks++;
        if (behind) fake.nonce = 0n;
      },
      (body) => {
        if (isLook(body)) fake.nonce = 1n;
      },
    );
    const ever = everTold();
    await safe().refresh();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(looks).toBe(1);
    expect(ever.told()).toEqual([]);
    expect(safe().sent).toMatchObject([{ kind: 'pending' }]);
    // Left with no end, it is looked at again at the next read.
    behind = false;
    await safe().refresh();
    await vi.advanceTimersByTimeAsync(10_000);
    ever.stop();
    expect(safe().sent).toMatchObject([{ kind: 'number-used' }]);
  });
});

/** The node answers the calls `pick` chooses with what it gives, and the rest as before. */
function nodeSays(pick: (method: string) => { result: unknown } | undefined) {
  vi.stubGlobal('fetch', (async (input: string, init?: RequestInit) => {
    const res = await fake.fetch(input, init);
    if (String(input).includes('api.safe.global')) return res;
    type Call = { id: number; method: string };
    const asked = JSON.parse(String(init?.body)) as Call | Call[];
    const got = (await res.json()) as unknown;
    const one = (call: Call, answer: unknown) => {
      const said = pick(call.method);
      return said ? { jsonrpc: '2.0', id: call.id, ...said } : answer;
    };
    const body = Array.isArray(asked) ? asked.map((c, i) => one(c, (got as unknown[])[i])) : one(asked, got);
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch);
  resetEvmProvidersForTests();
}

/** This phone's own transaction, told as paying nothing: `lands` makes it pay after all. */
async function toldUnpaid(end: 'not-sent' | 'no-trace' | 'reverted') {
  const quote = await quoted();
  // The node asked does not see a transaction that waits elsewhere.
  let unseen = end !== 'reverted';
  nodeSays((method) => (unseen && method === 'eth_getTransactionByHash' ? { result: null } : undefined));
  if (end === 'not-sent') {
    fake.diesOnceSent = true;
    fake.silent = 'lost';
  }
  if (end === 'reverted') fake.receipt = 'reverted';
  vi.useFakeTimers();
  await safe().send(quote);
  if (end === 'not-sent') {
    fake.silent = null;
    fake.nodeDown = false;
    fake.refuse = 'replacement transaction underpriced';
  }
  await vi.advanceTimersByTimeAsync(6 * 60_000);
  expect(safe().sent).toMatchObject([{ kind: end }]);
  const { txid } = safe().sent[0];
  return {
    txid,
    lands: () => {
      unseen = false;
      fake.mine('success');
    },
  };
}

describe('told as paying nothing, and then this phone\'s own sending of it lands', () => {
  it.each(['not-sent', 'no-trace', 'reverted'] as const)('is told as paid, once, after %s', async (end) => {
    const { txid, lands } = await toldUnpaid(end);
    lands();
    await safe().refresh();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(safe().payments).toEqual([]);
    expect(safe().sent).toMatchObject([{ txid, kind: 'done' }]);
    expect(safe().sent).toHaveLength(1);
    // Its end is certain: a later read asks nothing about it.
    const asked = counting('eth_getTransactionReceipt', 'eth_getTransactionByHash');
    await safe().refresh();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(asked()).toBe(0);
    expect(safe().sent).toMatchObject([{ txid, kind: 'done' }]);
  });

  it.each(['not-sent', 'no-trace', 'reverted'] as const)('is left as %s by a read that finds the number still free', async (end) => {
    await toldUnpaid(end);
    const before = safe().sent;
    const asked = counting('eth_getTransactionReceipt', 'eth_getTransactionByHash');
    await safe().refresh();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(asked()).toBe(0);
    expect(safe().sent).toEqual(before);
  });
});

const CHANGED = { ok: false, message: 'Something changed since this was drawn. Check it again.', changed: true };
const USED = { ok: false, message: 'Payment number 0 is already used, so this one can no longer happen.' };
const UNREAD = { ok: false, message: 'The shared wallet could not be read from the network. Check your connection and try again.' };

/** `quote` is sent and seen made, on a node that has the receipt and still gives the old number. */
async function seenPaid(quote: Awaited<ReturnType<typeof quoted>>) {
  vi.useFakeTimers();
  await safe().send(quote);
  await vi.advanceTimersByTimeAsync(100);
  fake.mine('success');
  fake.nonce = 0n;
  await vi.advanceTimersByTimeAsync(3_000);
  expect(safe().sent).toMatchObject([{ kind: 'done' }]);
}

/** The page is at number `next`, nothing before it waits, and nothing of `hash` can be sent. */
async function goneFromTheList(hash: string, next = 1n) {
  expect(safe().safe!.nonce).toBe(next);
  expect(safe().payments).toEqual([]);
  expect((await safe().quoteSend(hash)).ok).toBe(false);
}

describe('a number that was seen used, and then a node that answers with the older one', () => {
  it('stays used after another owner\'s sending, though Safe\'s service still lists the payment', async () => {
    // From 1, so that the older answer is a number too and not nothing.
    fake.nonce = 1n;
    fake.wait(safePayment(PAYEE, ETH / 10n, 1n), [K2]);
    await safe().open(ref);
    const { hash } = safe().payments[0];
    fake.nonce = 2n;
    await safe().refresh();
    fake.nonce = 1n;
    await safe().refresh();
    await goneFromTheList(hash, 2n);
  });

  it('stays used for a payment seen paid, when the screen is opened again', async () => {
    const quote = await quoted();
    await seenPaid(quote);
    safe().close();
    await safe().open(ref);
    await goneFromTheList(quote.hash);
  });

  it('stays used when this phone\'s sending was beaten to it', async () => {
    const quote = await quoted();
    vi.useFakeTimers();
    await safe().send(quote);
    fake.mine('beaten');
    fake.nonce = 0n;
    // The one node that has seen it: the look's own question for the number.
    const nonce = selector('nonce()');
    vi.stubGlobal('fetch', (async (input: string, init?: RequestInit) => {
      const body = String(init?.body ?? '');
      if (body.startsWith('{') && body.includes(nonce)) {
        const result = `0x${'1'.padStart(64, '0')}`;
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: JSON.parse(body).id, result }), { status: 200 });
      }
      return fake.fetch(input, init);
    }) as typeof fetch);
    resetEvmProvidersForTests();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(safe().sent).toMatchObject([{ kind: 'number-used' }]);
    await goneFromTheList(quote.hash);
  });

  /** Sent and told as paid, and the read that follows fails: the page keeps the number it had. */
  async function paidThenUnread() {
    const quote = await quoted();
    vi.useFakeTimers();
    await safe().send(quote);
    await vi.advanceTimersByTimeAsync(100);
    // The node has the receipt, and then will not say what the shared wallet is.
    between((body) => {
      if (body.includes('eth_getStorageAt')) throw new TypeError('fetch failed');
    });
    fake.mine('success');
    await vi.advanceTimersByTimeAsync(3_000);
    expect(safe().sent).toMatchObject([{ kind: 'done' }]);
    expect(safe().safe!.nonce).toBe(0n);
    between(() => {});
  }

  it('takes no text of the used number when the read after Paid fails', async () => {
    await paidThenUnread();
    const before = await getStorage().get(KEPT);
    const late = safePayment(PAYEE, ETH / 5n, 0n);
    expect(await safe().take(writeSafeShare('base', SAFE, late, [signSafeTx(8453, SAFE, late, K2)]))).toEqual(USED);
    expect(await getStorage().get(KEPT)).toEqual(before);
  });

  it('stays used when the read after Paid fails and another payment is taken in', async () => {
    await paidThenUnread();
    const next = safePayment(PAYEE, ETH / 10n, 1n);
    await safe().take(writeSafeShare('base', SAFE, next, [signSafeTx(8453, SAFE, next, K2)]));
    expect(safe().payments.map((p) => p.tx.nonce)).toEqual([1n]);
    expect(safe().payment(null, PAYEE, ETH / 20n)!.nonce).toBe(2n);
  });

  it('gives the next payment the next number, right after one was seen paid', async () => {
    await seenPaid(await quoted());
    expect(safe().payment(null, PAYEE, ETH / 10n)!.nonce).toBe(1n);
  });

  it('signs nothing for a step drawn before the number was paid', async () => {
    const quote = await quoted();
    const drawn = safe().draft(safe().rejection(0n)!)!;
    await seenPaid(quote);
    // By its number gone by, which the node's older one does not hide.
    const message = 'Number 0 was used in the meantime: the payment may already have been made. Check what the shared wallet holds before paying again.';
    expect(await safe().sign(drawn)).toEqual({ ...CHANGED, message });
    expect(fake.posted).toEqual([]);
  });

  it('signs a step drawn before, as nothing changed', async () => {
    fake.nonce = 1n;
    await safe().open(ref);
    const drawn = safe().draft(safe().payment(null, PAYEE, ETH / 10n)!)!;
    fake.nonce = 0n;
    expect(await safe().sign(drawn)).toMatchObject({ ok: true });
  });

  it('sends nothing on it, and does not say that a payment has to go first', async () => {
    fake.nonce = 1n;
    fake.wait(safePayment(PAYEE, ETH / 10n, 1n), [K2]);
    await safe().open(ref);
    const quote = await quoteOf(safe().payments[0].hash);
    fake.nonce = 0n;
    expect(await safe().send(quote)).toEqual(UNREAD);
    expect(await safe().quoteSend(quote.hash)).toEqual(UNREAD);
    expect(fake.broadcast).toEqual([]);
  });

  it('prices no sending of a used number while the page still lists it', async () => {
    const used = safePayment(PAYEE, ETH / 10n, 0n);
    fake.wait(used, [K2]);
    fake.wait(safePayment(PAYEE, ETH / 10n, 1n), [K2]);
    await safe().open(ref);
    // Read at 1, and still asking who signed the next one: the list is as it was.
    const signers = hold(selector('approvedHashes(address,bytes32)').slice(2));
    fake.nonce = 1n;
    const reading = safe().refresh();
    await signers.held;
    expect(safe().payments).toHaveLength(2);
    fake.nonce = 0n;
    const priced = safe().quoteSend(safeTxHash(8453, SAFE, used));
    signers.release();
    expect(await priced).toEqual(USED);
    await reading;
  });

  it('is of its own shared wallet alone: not of another, nor of the same address on another network', async () => {
    const other = '0x1111111111111111111111111111111111111111';
    fake.others[other] = {};
    const tx = safePayment(PAYEE, ETH / 100n, 0n);
    const keep = (chainKey: string, chainId: number, address: string) =>
      getStorage().set(`safePayments:${chainKey}:${address.toLowerCase()}`, [
        { share: writeSafeShare(chainKey, address, tx, [signSafeTx(chainId, address, tx, K2)]) },
      ]);
    await keep('base', 8453, other);
    await keep('ethereum', 1, SAFE);
    fake.nonce = 1n;
    await safe().open(ref);
    fake.nonce = 0n;
    await safe().open({ chainKey: 'base', address: other });
    expect(safe().payments).toHaveLength(1);
    nodeSays((method) => (method === 'eth_chainId' ? { result: '0x1' } : undefined));
    await safe().open({ chainKey: 'ethereum', address: SAFE });
    expect(safe().safe!.nonce).toBe(0n);
    expect(safe().payments).toHaveLength(1);
  });
});

describe('when more signatures are needed than the page shows', () => {
  it('does not count the sender as having signed, and shows on the page what refused it', async () => {
    const quote = await quoted();
    fake.threshold = 3;
    expect(await safe().quoteSend(quote.hash)).toEqual({ ok: false, message: CHANGED.message });
    expect(safe().safe!.threshold).toBe(3);
  });

  it('goes back to the payment when a signature it was priced with is gone at the tap', async () => {
    const quote = await quoted();
    fake.rows[0].confirmations = [];
    await safe().refresh();
    expect(await safe().send(quote)).toEqual(CHANGED);
    expect(fake.broadcast).toEqual([]);
  });
});

/** This phone's account and one other make a shared wallet, 2 of 2, priced and ready to be made. */
async function quotedNewOne() {
  onTestFinished(() => useSafeList.getState().close());
  await useSafeList.getState().open('base');
  const got = await useSafeList.getState().quote([O1, O2], 2);
  if (!got.ok) throw new Error(got.message);
  return got.quote;
}

describe('a node that refuses one of the questions a new shared wallet is read back with', () => {
  it('does not make it a different one for good: it is made once the node answers', async () => {
    const quote = await quotedNewOne();
    let refusing = true;
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const answer = await fake.fetch(input, init);
      const asked = JSON.parse(String(init?.body ?? 'null')) as Array<{ method: string; params: Array<{ data?: string }> }> | null;
      const at = Array.isArray(asked) ? asked.findIndex((r) => r.params[0]?.data?.startsWith(selector('getOwners()'))) : -1;
      if (!refusing || at < 0) return answer;
      const answers = (await answer.json()) as Array<{ id: number }>;
      answers[at] = { id: answers[at].id, error: { code: -32000, message: 'header not found' } } as { id: number };
      return new Response(JSON.stringify(answers), { status: 200 });
    });
    resetEvmProvidersForTests();
    vi.useFakeTimers();
    fake.receipt = 'success';
    expect(await useSafeList.getState().make(quote, 'Family')).toEqual({ ok: true, note: null });
    await vi.advanceTimersByTimeAsync(1_000);
    refusing = false;
    await vi.advanceTimersByTimeAsync(4_000);
    expect(useSafeList.getState().making).toMatchObject([{ kind: 'made', address: quote.address }]);
    expect(useSafeList.getState().rows).toMatchObject([{ address: quote.address, name: 'Family' }]);
  });
});

describe('a row of Safe\'s service that says more than a payment', () => {
  it('puts none of its words on the page, and none of its claims of who signed or that it was sent is taken', async () => {
    const tx = safePayment(PAYEE, ETH / 10n, 0n);
    fake.wait(tx, [K2]);
    const words = `\u202Eeveryone has signed, send it${'!'.repeat(100_000)}`;
    const claimed = `0x${'ab'.repeat(32)}`;
    Object.assign(fake.rows[0], {
      origin: words,
      originName: words,
      proposer: words,
      tokenInfo: { symbol: words, name: words },
      dataDecoded: { method: words },
      confirmationsRequired: 1,
      isExecuted: true,
      isSuccessful: true,
      transactionHash: claimed,
      txHash: claimed,
    });
    const [by] = fake.rows[0].confirmations as Array<Record<string, unknown>>;
    Object.assign(by, { owner: O3, transactionHash: claimed });
    await safe().open(ref);
    expect(safe().payments).toMatchObject([{ signed: [O2], strangers: 0, unread: 0 }]);
    expect(safe().payments[0].sentTxid).toBeUndefined();
    expect(safe().sent).toEqual([]);
    const page = JSON.stringify([safe().payments, safe().serviceNote], (_, v: unknown) => (typeof v === 'bigint' ? `${v}` : v));
    expect(page).not.toContain('everyone has signed');
    expect(page).not.toContain(claimed);
  });
});

describe('a row of Safe\'s service that lists signatures without end', () => {
  // Safe's service takes no more than 50 on one payment. 5,000,000 empty ones fit in an answer the wallet accepts, and
  // holding all of them grew the process by 1.4 GB.
  it('holds no more of them than the service takes on one payment', async () => {
    fake.wait(safePayment(PAYEE, ETH / 10n, 0n), [K2]);
    fake.rows[0].confirmations = (fake.rows[0].confirmations as unknown[]).concat(Array.from({ length: 10_000 }, () => ({})));
    await safe().open(ref);
    expect(safe().payments).toMatchObject([{ signed: [O2] }]);
    expect(safe().payments[0].unread).toBeLessThanOrEqual(50);
  });
});

/** The same text with its one signature written `times` times, as no writer of ours would. */
function repeated(text: string, times: number): string {
  const bytes = base64urlnopad.decode(text.slice('satori-safe:1:'.length));
  const signature = bytes.subarray(bytes.length - 65);
  const long = new Uint8Array(bytes.length + (times - 1) * 65);
  long.set(bytes);
  for (let i = 0; i < times; i++) long.set(signature, bytes.length - 65 + i * 65);
  long[bytes.length - 66] = times;
  return `satori-safe:1:${base64urlnopad.encode(long)}`;
}

describe('a pasted text', () => {
  const tx = safePayment(PAYEE, ETH / 10n, 0n);
  const from = (key: Uint8Array) => signSafeTx(8453, SAFE, tx, key);

  it('counts an owner once however often their signature is in it and however often it is pasted', async () => {
    fake.down = 500;
    await safe().open(ref);
    const text = repeated(writeSafeShare('base', SAFE, tx, [from(K2)]), 50);
    for (let i = 0; i < 2; i++) expect(await safe().take(text)).toMatchObject({ ok: true });
    expect(safe().payments).toMatchObject([{ signed: [O2], strangers: 0 }]);
    expect(await safe().sign(safe().draft(tx)!)).toMatchObject({ ok: true });
    expect(await safe().take(text)).toMatchObject({ ok: true });
    expect(await safe().take(writeSafeShare('base', SAFE, tx, [from(K3)]))).toMatchObject({ ok: true });
    expect(await safe().take(text)).toMatchObject({ ok: true });
    expect(safe().payments).toHaveLength(1);
    expect([...safe().payments[0].signed].sort()).toEqual([O1, O2, O3].sort());
    expect(safe().payments[0].strangers).toBe(0);
    const passedOn = readSafeShare(safe().payments[0].share);
    expect(passedOn.ok && passedOn.signatures).toHaveLength(3);
  });

  // Anyone who has seen an honest text can add these: it takes no key.
  const junk = Array.from({ length: 49 }, (_, i) => `0x${(i + 1).toString(16).padStart(128, '0')}1b`);
  it.each<[string, () => Promise<unknown>, string]>([
    ['this phone makes next', () => safe().sign(safe().draft(tx)!), O1],
    ['another owner\'s text brings next', () => safe().take(writeSafeShare('base', SAFE, tx, [from(K3)])), O3],
  ])('padded with signatures of nobody loses no signature %s', async (_, add, owner) => {
    fake.down = 500;
    await safe().open(ref);
    expect(await safe().take(writeSafeShare('base', SAFE, tx, [from(K2), ...junk]))).toMatchObject({ ok: true });
    expect(await add()).toMatchObject({ ok: true });
    expect([...safe().payments[0].signed].sort()).toEqual([O2, owner].sort());
  });
});

/** What is on the shared wallet's page. */
const page = () => {
  const { ref: at, safe: state, problem, payments, holdings, tokens, serviceNote, leftOut, more, sent, loading } = safe();
  return { at, state, problem, payments, holdings, tokens, serviceNote, leftOut, more, sent, loading };
};

describe('"Add signatures to Safe\'s list" that is out when the person leaves for another shared wallet', () => {
  const OTHER = '0x2222222222222222222222222222222222222222';
  it.each([
    ['the adding', '/signatures'],
    ['the list read after it', `safes=${SAFE}`],
    ['the node read after that', selector('approvedHashes(address,bytes32)').slice(2)],
  ])('puts nothing on the other one\'s page, though %s answers late', async (_what, asked) => {
    const tx = safePayment(PAYEE, ETH / 10n, 0n);
    fake.wait(tx, [K2]);
    fake.others[OTHER] = {};
    await safe().open(ref);
    await safe().take(writeSafeShare('base', SAFE, tx, [signSafeTx(8453, SAFE, tx, K3)]));
    expect(safe().payments).toMatchObject([{ onService: true, unlisted: true }]);
    const late = fake.hold(asked);
    onTestFinished(late.letGo);
    const putting = safe().putOnList(safe().payments[0].hash);
    await vi.waitFor(() => expect(late.asked()).toBe(true));
    // The other one is read with the service not answering, so that none of the stand-in's rows are on it.
    fake.down = 500;
    await safe().open({ chainKey: 'base', address: OTHER });
    fake.down = null;
    const before = page();
    expect(before).toMatchObject({ at: { address: OTHER }, payments: [] });
    late.letGo();
    expect(await putting).toMatchObject({ ok: true });
    expect(page()).toEqual(before);
    expect(fake.rows[0].confirmations).toHaveLength(2);
  });
});

/** Run `act`, which posts to Safe's list, with a node that stops answering while the posting is out and is back
 *  once `act` has ended: the page is not read again. */
async function quietAtThePosting<T>(act: () => Promise<T>): Promise<T> {
  const posting = fake.hold('"signatures"');
  onTestFinished(posting.letGo);
  const out = act();
  await vi.waitFor(() => expect(posting.asked()).toBe(true));
  fake.nodeDown = true;
  posting.letGo();
  const done = await out;
  fake.nodeDown = false;
  return done;
}

describe('a payment signed while the page could not be read again, and then another of its number as text', () => {
  it('are both on the page once the text is added', async () => {
    const a = safePayment(PAYEE, ETH / 10n, 0n);
    const b = safePayment(PAYEE, ETH / 5n, 0n);
    await safe().open(ref);
    expect(await quietAtThePosting(() => safe().sign(safe().draft(a)!))).toMatchObject({ ok: true, stale: true });
    expect(safe().payments).toEqual([]);
    expect(await safe().take(writeSafeShare('base', SAFE, b, [signSafeTx(8453, SAFE, b, K2)]))).toMatchObject({ ok: true });
    expect(safe().payments.map((p) => [p.hash, p.tx.nonce])).toEqual([
      [safeTxHash(8453, SAFE, a), 0n],
      [safeTxHash(8453, SAFE, b), 0n],
    ]);
  });
});

const APPROVALS = selector('approvedHashes(address,bytes32)').slice(2);

/** The first request naming `what` waits until `release()`, the ones after it are answered. */
function holdFirst(what: string) {
  let release = () => {};
  let arrived = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const held = new Promise<void>((resolve) => (arrived = resolve));
  let first = true;
  vi.stubGlobal('fetch', (async (input: string, init?: RequestInit) => {
    if (first && `${input} ${init?.body}`.includes(what)) {
      first = false;
      arrived();
      await gate;
    }
    return fake.fetch(input, init);
  }) as typeof fetch);
  resetEvmProvidersForTests();
  onTestFinished(release);
  return { held, release };
}

/** Sign `tx` and hold the read of Safe's list that follows the posting: it is found by the posting, not by being the
 *  first read after sign() began. */
async function signWithTheReadAfterHeld(tx: SafeTx) {
  const posting = fake.hold('"signatures"');
  onTestFinished(posting.letGo);
  const signing = safe().sign(safe().draft(tx)!);
  await vi.waitFor(() => expect(posting.asked()).toBe(true));
  const late = holdFirst('transactions/queue?');
  posting.letGo();
  await late.held;
  return { signing, late };
}

describe('the number of the next payment, when the page lacks one this phone or the list has', () => {
  const a = safePayment(PAYEE, ETH / 10n, 0n);
  const next = () => safe().payment(null, PAYEE, ETH / 5n)?.nonce;

  it('is not that of one just signed here, the page not read again', async () => {
    await safe().open(ref);
    expect(await quietAtThePosting(() => safe().sign(safe().draft(a)!))).toMatchObject({ ok: true, stale: true });
    expect(next()).not.toBe(0n);
  });

  it('is not that of one just taken in as text, the page not read again', async () => {
    fake.down = 500;
    await safe().open(ref);
    // Safe's service not answering holds no payment back.
    expect(next()).toBe(0n);
    const storage = getStorage();
    const set = storage.set.bind(storage);
    const keeping = vi.spyOn(storage, 'set').mockImplementation(async (key, value) => {
      await set(key, value);
      if (key === KEPT) fake.nodeDown = true;
    });
    expect(await safe().take(writeSafeShare('base', SAFE, a, [signSafeTx(8453, SAFE, a, K2)]))).toMatchObject({ ok: true, stale: true });
    keeping.mockRestore();
    fake.nodeDown = false;
    expect(next()).not.toBe(0n);
  });

  it('is not that of one still being read as the wallet opens', async () => {
    fake.wait(a, [K2]);
    const late = fake.hold(APPROVALS);
    onTestFinished(late.letGo);
    const opening = safe().open(ref);
    await vi.waitFor(() => expect(late.asked()).toBe(true));
    const got = next();
    late.letGo();
    await opening;
    expect(got).not.toBe(0n);
  });

  it('is not given at all when the first read failed after the owners were read', async () => {
    fake.wait(a, [K2]);
    const late = fake.hold(APPROVALS);
    onTestFinished(late.letGo);
    const opening = safe().open(ref);
    await vi.waitFor(() => expect(late.asked()).toBe(true));
    fake.nodeDown = true;
    late.letGo();
    await opening;
    expect(safe().safe).not.toBeNull();
    expect(safe().payments).toEqual([]);
    expect(next()).toBeUndefined();
    fake.nodeDown = false;
    await safe().refresh();
    expect(next()).toBe(1n);
  });

  it('is not given off a refresh that brought one from the list and then could not read the node', async () => {
    await safe().open(ref);
    expect(next()).toBe(0n);
    fake.wait(a, [K2]);
    fake.nodeDown = true;
    await safe().refresh();
    expect(safe().payments).toEqual([]);
    expect(next()).toBeUndefined();
    fake.nodeDown = false;
    await safe().refresh();
    expect(next()).toBe(1n);
  });

  it('is not that of one taken in while an older read was still out', async () => {
    const b = safePayment(PAYEE, ETH / 20n, 1n);
    fake.wait(a, [K2]);
    await safe().open(ref);
    // The refresh's asking of who approved is held: it has read what is kept by then.
    const late = holdFirst(APPROVALS);
    const refreshing = safe().refresh();
    await late.held;
    expect(await safe().take(writeSafeShare('base', SAFE, b, [signSafeTx(8453, SAFE, b, K2)]))).toMatchObject({ ok: true });
    late.release();
    await refreshing;
    expect(safe().payments.map((p) => p.tx.nonce)).toEqual([0n, 1n]);
    expect(next()).toBe(2n);
  });

  it('is not given while the node is still asked at an opening with Safe’s service down, nor after that failed', async () => {
    fake.down = 500;
    await safe().open(ref);
    expect(await safe().take(writeSafeShare('base', SAFE, a, [signSafeTx(8453, SAFE, a, K2)]))).toMatchObject({ ok: true });
    safe().close();
    const late = fake.hold(APPROVALS);
    onTestFinished(late.letGo);
    const opening = safe().open(ref);
    await vi.waitFor(() => expect(late.asked()).toBe(true));
    expect(safe().safe).not.toBeNull();
    expect(next()).toBeUndefined();
    fake.nodeDown = true;
    late.letGo();
    await opening;
    expect(next()).toBeUndefined();
    fake.nodeDown = false;
    await safe().refresh();
    expect(next()).toBe(1n);
  });

  it('is not that of another owner’s brought by the read of Safe’s list after signing, the node then quiet', async () => {
    await safe().open(ref);
    const { signing, late } = await signWithTheReadAfterHeld(a);
    // A refresh ends meanwhile and the page is whole again.
    await safe().refresh();
    expect(next()).toBe(1n);
    fake.wait(safePayment(PAYEE, ETH / 20n, 1n), [K2]);
    fake.nodeDown = true;
    late.release();
    expect(await signing).toMatchObject({ ok: true, stale: true });
    expect(next()).toBeUndefined();
    fake.nodeDown = false;
    await safe().refresh();
    expect(next()).toBe(2n);
  });

  it('is given on another shared wallet opened while the read after a signing on this one is out', async () => {
    const OTHER = '0x2222222222222222222222222222222222222222';
    const b = safePayment(PAYEE, ETH / 20n, 0n);
    fake.others[OTHER] = {};
    fake.down = 500;
    await safe().open({ chainKey: 'base', address: OTHER });
    expect(await safe().take(writeSafeShare('base', OTHER, b, [signSafeTx(8453, OTHER, b, K2)]))).toMatchObject({ ok: true });
    fake.down = null;
    await safe().open(ref);
    const { signing, late } = await signWithTheReadAfterHeld(a);
    // The other one's read is out too when the first one's goes on.
    const others = holdFirst(APPROVALS);
    safe().close();
    fake.down = 500;
    const opening = safe().open({ chainKey: 'base', address: OTHER });
    await others.held;
    late.release();
    expect(await signing).toMatchObject({ ok: true });
    others.release();
    await opening;
    expect(safe().waitingRead).toBe(true);
    expect(next()).toBe(1n);
  });
});

describe('a new payment, when another owner has made one with its number since the page was read', () => {
  const mine = safePayment(PAYEE, ETH / 10n, 0n);
  const theirs = safePayment(PAYEE, ETH / 5n, 0n);
  const another = safePayment(PAYEE, ETH / 4n, 1n);
  const onPage = () => safe().payments.map((p) => [p.tx.nonce, p.tx.value]);
  /** What Safe's service was asked and told, since its `from`th request. */
  const toTheService = (from: number) => fake.service.slice(from).map((r) => r.method);
  const words = (was: number, now: number) =>
    `Another owner made payment number ${was} in the meantime. This one is number ${now} now: check it and sign.`;

  /** The wallet opened and a payment reviewed: what the other owners do next, this page has not read. */
  async function reviewed() {
    await safe().open(ref);
    return safe().draft(mine)!;
  }

  async function renumbered(draft: SafeDraft, now: number) {
    const got = await safe().sign(draft);
    expect(got).toMatchObject({ ok: false, message: words(Number(draft.tx.nonce), now), again: { account: O1 } });
    const again = (got as { again: SafeDraft }).again;
    expect(again.tx).toEqual({ ...mine, nonce: BigInt(now) });
    expect(again.hash).toBe(safeTxHash(8453, SAFE, again.tx));
    return again;
  }

  async function nothingSigned(signing: { mock: { calls: unknown[] } }) {
    expect(signing.mock.calls).toEqual([]);
    expect(await getStorage().get(KEPT)).toBeFalsy();
    expect(fake.posted).toEqual([]);
  }

  it('signs nothing and gives it back with the next number: signed again, both are on the page with their own', async () => {
    const draft = await reviewed();
    fake.wait(theirs, [K2]);
    const signing = vi.spyOn(liveModule.liveService(), 'signTypedDataEvm');
    const again = await renumbered(draft, 1);
    await nothingSigned(signing);
    // The page shows the other's now.
    expect(onPage()).toEqual([[0n, ETH / 5n]]);
    const from = fake.service.length;
    expect(await safe().sign(again)).toEqual({ ok: true, hash: again.hash, note: null });
    expect(onPage()).toEqual([[0n, ETH / 5n], [1n, ETH / 10n]]);
    // Asked once more before this one too, being new: then posted, and the list read back.
    expect(toTheService(from)).toEqual(['GET', 'POST', 'GET']);
  });

  it('gives it the number after two of them, and another again if a third was made before the next press', async () => {
    const draft = await reviewed();
    fake.wait(theirs, [K2]);
    fake.wait(another, [K3]);
    const again = await renumbered(draft, 2);
    fake.wait(safePayment(PAYEE, ETH / 3n, 2n), [K2]);
    expect(await safe().sign(again)).toMatchObject({ ok: false, message: words(2, 3), again: { tx: { nonce: 3n } } });
    expect(fake.posted).toEqual([]);
  });

  it('signs nothing when the list answers and the node then does not', async () => {
    const draft = await reviewed();
    fake.wait(theirs, [K2]);
    const signing = vi.spyOn(liveModule.liveService(), 'signTypedDataEvm');
    const listing = fake.hold(`safes=${SAFE}`);
    onTestFinished(listing.letGo);
    const out = safe().sign(draft);
    await vi.waitFor(() => expect(listing.asked()).toBe(true));
    fake.nodeDown = true;
    listing.letGo();
    expect(await out).toEqual({ ok: false, message: 'Base could not be reached. Check your connection and try again.' });
    await nothingSigned(signing);
  });

  it('signs nothing when another shared wallet was opened while the list was asked: its number could not be looked at', async () => {
    const other = '0x2222222222222222222222222222222222222222';
    fake.others[other] = {};
    const draft = await reviewed();
    fake.wait(theirs, [K2]);
    const signing = vi.spyOn(liveModule.liveService(), 'signTypedDataEvm');
    const listing = fake.hold(`safes=${SAFE}`);
    onTestFinished(listing.letGo);
    const out = safe().sign(draft);
    await vi.waitFor(() => expect(listing.asked()).toBe(true));
    // The page now read through is the other's: it says nothing of this one's numbers.
    await safe().open({ chainKey: 'base', address: other });
    listing.letGo();
    expect(await out).toMatchObject({ ok: false });
    await nothingSigned(signing);
  });

  it('signs with the number it has when Safe\'s service does not answer', async () => {
    const draft = await reviewed();
    fake.wait(theirs, [K2]);
    fake.down = 503;
    expect(await safe().sign(draft)).toMatchObject({ ok: true, hash: draft.hash });
  });

  it('keeps its number beside one on the list that nobody has signed', async () => {
    const draft = await reviewed();
    fake.wait(theirs, []);
    expect(await safe().sign(draft)).toEqual({ ok: true, hash: draft.hash, note: null });
  });

  it('keeps its number when this very payment was made by another owner too: signed again as a new one, it could be paid twice', async () => {
    const draft = await reviewed();
    fake.wait(theirs, [K3]);
    fake.wait(mine, [K2]);
    expect(await safe().sign(draft)).toEqual({ ok: true, hash: draft.hash, note: null });
    expect(onPage()).toEqual([[0n, ETH / 5n], [0n, ETH / 10n]]);
    expect(safe().payments[1].signed.sort()).toEqual([O1, O2].sort());
  });

  it('gets the next number all the same when the copy of it on the list was signed by nobody', async () => {
    const draft = await reviewed();
    fake.wait(theirs, [K3]);
    fake.wait(mine, []);
    await renumbered(draft, 1);
  });

  it('is not what a rejection is: that keeps the number it rejects, with nothing asked first', async () => {
    fake.wait(theirs, [K2]);
    await safe().open(ref);
    const draft = safe().draft(safe().rejection(0n)!)!;
    const from = fake.service.length;
    expect(await safe().sign(draft)).toEqual({ ok: true, hash: draft.hash, note: null });
    expect(toTheService(from)).toEqual(['POST', 'GET']);
  });

  it('is not what a signature on one that waits is, nor a second press on one that is on the list: nothing asked first', async () => {
    fake.wait(theirs, [K2]);
    await safe().open(ref);
    let from = fake.service.length;
    expect(await safe().sign(safe().draft(theirs)!)).toMatchObject({ ok: true });
    expect(toTheService(from)).toEqual(['POST', 'GET']);
    const draft = safe().draft(safePayment(PAYEE, ETH / 10n, 1n))!;
    expect(await safe().sign(draft)).toMatchObject({ ok: true });
    from = fake.service.length;
    expect(await safe().sign(draft)).toMatchObject({ ok: true });
    expect(toTheService(from)[0]).toBe('POST');
  });
});

describe('a new payment\'s number against what else the other owners have put on the list', () => {
  const mine = safePayment(PAYEE, ETH / 10n, 0n);
  const theirs = safePayment(PAYEE, ETH / 5n, 0n);

  it.each<[string, SafeTx, number]>([
    ['another owner has only signed a rejection of it', safeRejection(SAFE, 0n), 2],
    ['one signature is enough and another owner\'s payment has it', theirs, 1],
  ])('is the next one where %s', async (_, other, threshold) => {
    fake.threshold = threshold;
    await safe().open(ref);
    const draft = safe().draft(mine)!;
    fake.wait(other, [K2]);
    const got = await safe().sign(draft);
    expect(got).toMatchObject({ ok: false, again: { tx: { nonce: 1n, value: ETH / 10n } } });
    expect(await getStorage().get(KEPT)).toBeFalsy();
    expect(await safe().sign((got as { again: SafeDraft }).again)).toMatchObject({ ok: true });
    expect(safe().payments.map((p) => p.tx.nonce)).toEqual([0n, 1n]);
  });

  it('is not moved by one that only somebody who is no owner has signed', async () => {
    await safe().open(ref);
    const draft = safe().draft(mine)!;
    fake.wait(theirs, [STRANGER_KEY]);
    expect(await safe().sign(draft)).toEqual({ ok: true, hash: draft.hash, note: null });
  });
});

/** The node's one answer to who approved: what `say` gives for so many asked, or its own where that is null. */
function approvalsAnswered(say: (asked: number) => string | null) {
  vi.stubGlobal('fetch', (async (input: string, init?: RequestInit) => {
    const res = await fake.fetch(input, init);
    const body = String(init?.body);
    if (!body.includes(APPROVALS)) return res;
    const said = say(body.split(APPROVALS).length - 1);
    if (said === null) return res;
    const { id } = JSON.parse(body) as { id: number };
    return new Response(JSON.stringify({ jsonrpc: '2.0', id, result: said }), { status: 200 });
  }) as typeof fetch);
  resetEvmProvidersForTests();
}

/** Multicall3's answer holding these, each a call that succeeded. */
function aggregated(returns: string[]) {
  let at = 0;
  return answerAggregate3(encodeAggregate3(returns.map(() => ({ to: SAFE, data: '0x00' }))), () => returns[at++]);
}

describe('who approved, when the node\'s one answer is not what was asked', () => {
  const no = `0x${'0'.repeat(64)}`;
  const nos = (n: number) => Array<string>(n).fill(no);

  it.each<[string, (asked: number) => string]>([
    ['one answer short', (n) => aggregated(nos(n - 1))],
    ['one answer too many', (n) => aggregated(nos(n + 1))],
    ['an empty answer among them', (n) => aggregated([...nos(n - 1), '0x'])],
    ['an answer a byte short among them', (n) => aggregated([...nos(n - 1), `0x${'0'.repeat(62)}`])],
    ['an answer of two words among them', (n) => aggregated([...nos(n - 1), `0x${'0'.repeat(128)}`])],
    ['nothing at all', () => '0x'],
  ])('reads nothing of what waits and gives no number when it is %s', async (_, said) => {
    fake.wait(safePayment(PAYEE, ETH / 10n, 0n), [K2]);
    fake.wait(safePayment(PAYEE, ETH / 10n, 1n), [K2]);
    approvalsAnswered(said);
    await safe().open(ref);
    expect(safe().problem).not.toBeNull();
    expect(safe().payments).toEqual([]);
    expect(safe().waitingRead).toBe(false);
    expect(safe().payment(null, PAYEE, 1n)).toBeNull();
  });

  it('reads nothing when only the second part of the asking fails, and all of it once that is answered', async () => {
    // Fifty payments, each with sixteen owners to ask of: 500 reads and then 300.
    fake.owners = [O1, O2, O3, ...Array.from({ length: 14 }, (_, i) => `0x${String(100 + i).padStart(40, '0')}`)];
    const txs = Array.from({ length: 50 }, (_, n) => safePayment(PAYEE, ETH / 100n, BigInt(n)));
    for (const tx of txs) fake.wait(tx, [K2]);
    for (const n of [0, 40]) fake.approved.push({ owner: O3, hash: safeTxHash(8453, SAFE, txs[n]) });
    let fails = true;
    approvalsAnswered((asked) => (fails && asked === 300 ? '0x' : null));
    await safe().open(ref);
    expect(safe().payments).toEqual([]);
    expect(safe().waitingRead).toBe(false);
    fails = false;
    await safe().refresh();
    expect(safe().waitingRead).toBe(true);
    expect(safe().payments.map((p) => p.signed.length)).toEqual(txs.map((_, n) => (n === 0 || n === 40 ? 2 : 1)));
  });

  it('counts an owner once who signed on the list and approved on the chain too', async () => {
    const tx = safePayment(PAYEE, ETH / 10n, 0n);
    fake.wait(tx, [K2]);
    fake.approved.push(O2, O3);
    await safe().open(ref);
    expect([...safe().payments[0].signed].sort()).toEqual([O2, O3].sort());
    expect(safe().payments[0].strangers).toBe(0);
    expect(await safe().quoteSend(safe().payments[0].hash)).toMatchObject({ ok: true });
  });
});

/** The next read stops where it gives way to the screen between two payments, till `resume`. */
function stopBetweenTwoPayments() {
  const real = globalThis.setTimeout;
  let held: (() => void) | undefined;
  let stop = () => {};
  const stopped = new Promise<void>((resolve) => (stop = resolve));
  vi.stubGlobal('setTimeout', (run: () => void, ms?: number) => {
    if (ms !== 0 || held) return real(run, ms);
    held = run;
    stop();
    return 0;
  });
  return { stopped, resume: () => held!() };
}

describe('what a person does while a read stands between two payments', () => {
  const at = (n: bigint) => safePayment(PAYEE, ETH / 10n, n);

  /** Three wait, the first ready to go. A refresh that brings a fourth is stopped between two of them. */
  async function stopped() {
    fake.wait(at(0n), [K2, K3]);
    fake.wait(at(1n), [K2]);
    fake.wait(at(2n), [K2]);
    await safe().open(ref);
    fake.wait(at(3n), [K2]);
    const read = stopBetweenTwoPayments();
    const older = safe().refresh();
    await read.stopped;
    return { older, resume: read.resume };
  }

  it('a payment sent is drawn by it as on its way, not as free to send', async () => {
    const { older, resume } = await stopped();
    const { hash } = safe().payments[0];
    expect(await safe().send(await quoteOf(hash))).toMatchObject({ ok: true });
    resume();
    await older;
    expect(safe().payments).toHaveLength(4);
    expect(safe().payments[0].sentTxid).toBeTruthy();
    expect(await safe().quoteSend(hash)).toEqual(BEING_SENT);
  });

  it('a payment told as paid is not shown waiting again', async () => {
    // The stand-in's receipt names the payment put on its list last.
    fake.wait(at(1n), [K2]);
    fake.wait(at(0n), [K2, K3]);
    await safe().open(ref);
    const read = stopBetweenTwoPayments();
    const older = safe().refresh();
    await read.stopped;
    const { hash } = safe().payments[0];
    fake.receipt = 'success';
    const receipt = fake.hold('eth_getTransactionReceipt');
    expect(await safe().send(await quoteOf(hash))).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(receipt.asked()).toBe(true));
    // The read that follows the end is slow: what is drawn meanwhile is the older read's.
    const after = fake.hold('eth_getStorageAt');
    onTestFinished(after.letGo);
    receipt.letGo();
    await vi.waitFor(() => expect(after.asked()).toBe(true));
    expect(safe().sent).toMatchObject([{ hash, kind: 'done' }]);
    read.resume();
    await older;
    expect(safe().payments.map((p) => p.tx.nonce)).toEqual([1n]);
  });

  it('a signature made is not drawn over', async () => {
    const { older, resume } = await stopped();
    expect(await safe().sign(safe().draft(at(1n))!)).toMatchObject({ ok: true });
    resume();
    await older;
    expect(safe().payments[1].signed).toContain(O1);
  });

  it('another shared wallet opened has nothing of it drawn on it', async () => {
    const other = '0x2222222222222222222222222222222222222222';
    fake.others[other] = {};
    const { older, resume } = await stopped();
    fake.down = 500;
    await safe().open({ chainKey: 'base', address: other });
    resume();
    await older;
    expect(safe().ref?.address).toBe(other);
    expect(safe().payments).toEqual([]);
  });
});

describe('a new payment held back by a check that could not read the node', () => {
  it('can be made again once the node answers and the page is refreshed', async () => {
    await safe().open(ref);
    const draft = safe().draft(safePayment(PAYEE, ETH / 10n, 0n))!;
    fake.wait(safePayment(PAYEE, ETH / 5n, 0n), [K2]);
    const listing = fake.hold(`safes=${SAFE}`);
    onTestFinished(listing.letGo);
    const out = safe().sign(draft);
    await vi.waitFor(() => expect(listing.asked()).toBe(true));
    fake.nodeDown = true;
    listing.letGo();
    expect(await out).toMatchObject({ ok: false });
    expect(safe().payment(null, PAYEE, 1n)).toBeNull();
    fake.nodeDown = false;
    await safe().refresh();
    expect(safe().payment(null, PAYEE, 1n)?.nonce).toBe(1n);
  });
});
