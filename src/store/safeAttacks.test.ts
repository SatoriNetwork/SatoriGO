// Shared wallet payments where things go wrong: an answer lost, another owner first, the wallet locked or the network
// changed in the middle, the same thing asked twice. The real stores, wallet service and engine; the node and Safe's service
// are test/fakeSafe.ts. The keys are made for these tests.

import { bytesToHex } from '@noble/hashes/utils';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The build flag alone: a test build has no EVM engine unless it is named here.
vi.mock('../services/chain/engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/chain/engine')>();
  return { ...actual, loadEvmModules: async () => await import('../services/chain/evm') };
});

import { useLiveStore } from './liveStore';
import { resetEvmProvidersForTests } from './evmBalances';
import { resetUnansweredEvmSendsForTests } from './evmSend';
import { useSafePayments } from './safePayments';
import { MemoryStorageAdapter, getStorage, setStorageForTests } from '../services/storage';
import { fakeSafe, K1, K2, K3, O1, PAYEE, SAFE, type FakeSafe } from '../test/fakeSafe';
import { safePayment, safeTxHash, type SafeTx } from '../services/chain/evm/safe';
import { decodeSignedTx } from '../services/chain/evm/tx';

const PW = 'password123';
const ETH = 10n ** 18n;
const ref = { chainKey: 'base', address: SAFE };
const safe = () => useSafePayments.getState();
const live = () => useLiveStore.getState();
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
async function quoted() {
  fake.wait(safePayment(PAYEE, ETH / 10n, 0n), [K2]);
  await safe().open(ref);
  const got = await safe().quoteSend(safe().payments[0].hash);
  if (!got.ok) throw new Error(got.message);
  return got.quote;
}

/** The app closed and opened again: what was only in memory is gone. */
async function restart() {
  safe().close();
  resetUnansweredEvmSendsForTests();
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
});

/** Requests naming `method` wait until `release()`; `held` resolves once one does. */
function hold(method: string) {
  let release = () => {};
  let arrived = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const held = new Promise<void>((resolve) => (arrived = resolve));
  vi.stubGlobal('fetch', (async (input: string, init?: RequestInit) => {
    if (String(init?.body).includes(`"${method}"`)) {
      arrived();
      await gate;
    }
    return fake.fetch(input, init);
  }) as typeof fetch);
  resetEvmProvidersForTests();
  return { held, release };
}

describe('what changes while send() or sign() waits on the node', () => {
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
});
