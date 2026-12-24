// One shared wallet's payments (store/safePayments.ts) over the real engine, with a stand-in for the node and for Safe's
// service behind fetch. The keys are made for this test.

import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

const signer = vi.hoisted(() => ({ key: null as Uint8Array | null, family: 'evm', signedTyped: 0, signedTx: 0 }));

vi.mock('../services/chain/engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/chain/engine')>();
  return { ...actual, loadEvmModules: async () => await import('../services/chain/evm') };
});

vi.mock('../services/chain/liveWallet', async () => {
  const evm = await import('../services/chain/evm');
  class BroadcastGatedError extends Error {}
  class LiveWalletService {
    allowBroadcast = false;
    network() {
      return 'mainnet';
    }
    isUnlocked() {
      return true;
    }
    activeWalletFamily() {
      return signer.family;
    }
    signTypedDataEvm(data: Parameters<typeof evm.signTypedData>[0]) {
      signer.signedTyped++;
      return { address: evm.privateKeyToEvmKey(signer.key!).address, signature: evm.signTypedData(data, signer.key!) };
    }
    signEvmTransaction(request: Parameters<typeof evm.signTx>[0]) {
      signer.signedTx++;
      return evm.signTx(request, signer.key!);
    }
    lock() {}
  }
  return { LiveWalletService, BroadcastGatedError };
});

import * as live from './liveStore';
import { useLiveStore } from './liveStore';
import { resetEvmProvidersForTests } from './evmBalances';
import { resetUnansweredEvmSendsForTests } from './evmSend';
import { nextSafeNonce, resetSafeFloorsForTests, useSafePayments, type SafeDraft } from './safePayments';
import { MemoryStorageAdapter, getStorage, setStorageForTests } from '../services/storage';
import { fakeSafe, signSafeTx, O1, O2, O3, K1, K2, K3, SAFE, STRANGER_KEY, USDC, PAYEE, type FakeSafe } from '../test/fakeSafe';
import { SAFE_NEW, safePayment, safeRejection, safeTokenPayment, safeTxHash, type SafeTx } from '../services/chain/evm/safe';
import { readSafeShare, writeSafeShare } from '../services/chain/evm/safeShare';
import { privateKeyToEvmKey } from '../services/chain/evm';
import { decodeSignedTx } from '../services/chain/evm/tx';
import { encodeApprove, selector } from '../services/chain/evm/erc20';
import { bytesToHex } from '@noble/hashes/utils';
import { Signature } from '@noble/secp256k1';

const CHAIN = 8453;
const ETH = 10n ** 18n;
const ref = { chainKey: 'base', address: SAFE };
const state = () => useSafePayments.getState();
let fake: FakeSafe;
/** The account's own following of a transaction it sent (liveStore.ts): held here, so that no request of its own is
 *  taken for the shared wallet's. */
let followed: MockInstance<typeof live.followEvmBroadcast>;

// A store that goes round and round (a sending followed, ended, read and followed again) fails its test here, where
// it would otherwise never end.
let changes = 0;
useSafePayments.subscribe(() => {
  if (++changes > 1_000) throw new Error('the shared wallet changed without end');
});

function as(key: Uint8Array) {
  signer.key = key;
  signer.family = 'evm';
  useLiveStore.setState({ address: privateKeyToEvmKey(key).address, activeWalletId: 'w1' });
}

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
  fake = fakeSafe();
  vi.stubGlobal('fetch', fake.fetch);
  changes = 0;
  followed = vi.spyOn(live, 'followEvmBroadcast').mockImplementation(() => {});
  resetEvmProvidersForTests();
  resetUnansweredEvmSendsForTests();
  resetSafeFloorsForTests();
  signer.signedTyped = 0;
  signer.signedTx = 0;
  as(K1);
});

afterEach(() => {
  state().close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** What a confirm step holds for `tx`, drawn now. */
function draft(tx: SafeTx): SafeDraft {
  return state().draft(tx)!;
}

const pay = (nonce = 0n, amount = ETH / 10n) => safePayment(PAYEE, amount, nonce);

/** Requests that `held` picks out wait until the returned function is called. */
function hold(held: (url: string, init?: RequestInit) => boolean) {
  const real = fetch;
  let go = () => {};
  const gate = new Promise<void>((resolve) => (go = resolve));
  vi.stubGlobal('fetch', (async (input: string, init?: RequestInit) => {
    if (held(String(input), init)) await gate;
    return real(input, init);
  }) as typeof fetch);
  resetEvmProvidersForTests();
  return go;
}
const soon = () => new Promise((resolve) => setTimeout(resolve, 20));

/** The node gives no answer to the requests whose body `lost` picks out, and answers the rest. */
function deafTo(lost: (body: string) => boolean) {
  const real = fetch;
  vi.stubGlobal('fetch', (async (input: string, init?: RequestInit) => {
    if (!String(input).includes('api.safe.global') && lost(String(init?.body))) throw new TypeError('fetch failed');
    return real(input, init);
  }) as typeof fetch);
  resetEvmProvidersForTests();
}

/** Every request made from here on. */
function watch() {
  const real = fetch;
  const made: Array<{ url: string; body: string }> = [];
  vi.stubGlobal('fetch', (async (input: string, init?: RequestInit) => {
    made.push({ url: String(input), body: String(init?.body ?? '') });
    return real(input, init);
  }) as typeof fetch);
  resetEvmProvidersForTests();
  return made;
}

type NodeCall = { id: number; method: string; params?: unknown[] };

/** The node answers the calls `pick` chooses with what it gives, an error in the node's words or a result, alone or
 *  in a batch, and the rest as before. */
function nodeSays(pick: (method: string, params: unknown[]) => { error: string } | { result: unknown } | undefined) {
  const real = fetch;
  vi.stubGlobal('fetch', (async (input: string, init?: RequestInit) => {
    const res = await real(input, init);
    if (String(input).includes('api.safe.global')) return res;
    const asked = JSON.parse(String(init?.body)) as NodeCall | NodeCall[];
    const got = (await res.json()) as unknown;
    const one = (call: NodeCall, answer: unknown) => {
      const said = pick(call.method, call.params ?? []);
      if (!said) return answer;
      return { jsonrpc: '2.0', id: call.id, ...('error' in said ? { error: { code: 3, message: said.error } } : said) };
    };
    const body = Array.isArray(asked) ? asked.map((call, i) => one(call, (got as unknown[])[i])) : one(asked, got);
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch);
  resetEvmProvidersForTests();
}

/** What this phone keeps of the shared wallet, as it is stored. */
const kept = () => getStorage().get<unknown[]>(`safePayments:base:${SAFE.toLowerCase()}`);

/** The signatures the service was given, in the order it got them. */
const postedSignatures = () =>
  fake.posted.flatMap((p) => (JSON.parse(p.body.replace(/:(\d+)(?=[,}])/g, ':"$1"')) as { signatures: string[] }).signatures);

const OTHER = '0x1111111111111111111111111111111111111111';
const CHANGED = 'Something changed since this was drawn. Check it again.';
const UNREAD = 'The shared wallet could not be read from the network. Check your connection and try again.';
const APPROVED_HASHES = selector('approvedHashes(address,bytes32)').slice(2);
const NO_ACCOUNT = 'Switch to an Ethereum-type account of yours to sign or send.';

/** A contract owner's signature, as Safe's service lists it: none this phone can read. */
const byContract = (owner: string) => `0x${'00'.repeat(12)}${owner.slice(2).toLowerCase()}${'00'.repeat(31)}4100`;

describe('opening a shared wallet', () => {
  it('reads it from the chain and lists what waits, asking the service once', async () => {
    fake.wait(pay(), [K2]);
    await state().open(ref);
    expect(state().safe).toMatchObject({ threshold: 2, nonce: 0n, owners: [O1, O2, O3] });
    expect(state().holdings[0]).toEqual({ token: null, amount: ETH });
    expect(state().holdings[1]).toMatchObject({ token: { address: USDC, symbol: 'USDC', decimals: 6 }, amount: 5_000_000n });
    expect(state().payments).toHaveLength(1);
    expect(state().payments[0]).toMatchObject({ signed: [O2], unread: 0, strangers: 0, onService: true, hashDiffers: false });
    expect(state().serviceNote).toBeNull();
    expect(fake.service.filter((r) => r.method === 'GET')).toHaveLength(1);
  });

  it('never asks the service again by itself', async () => {
    vi.useFakeTimers();
    await state().open(ref);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(fake.service).toHaveLength(1);
    await state().refresh();
    expect(fake.service).toHaveLength(2);
  });

  it('says when there is no shared wallet there', async () => {
    fake.code = '0x';
    await state().open(ref);
    expect(state().safe).toBeNull();
    expect(state().problem).toMatch(/no shared wallet/);
  });

  it('counts only an owner’s signatures and says how many are no owner’s', async () => {
    fake.wait(pay(), [K2], { extra: [signSafeTx(CHAIN, SAFE, pay(), STRANGER_KEY)] });
    await state().open(ref);
    expect(state().payments[0]).toMatchObject({ signed: [O2], unread: 0, strangers: 1 });
  });

  it('counts an approval made on the chain', async () => {
    fake.wait(pay(), [K2]);
    fake.approved.push(O3);
    await state().open(ref);
    expect(state().payments[0].signed.sort()).toEqual([O2, O3].sort());
  });

  it('flags a hash the service got wrong and leaves out a spent number', async () => {
    fake.nonce = 1n;
    fake.wait(pay(0n), [K2]);
    fake.wait(pay(1n), [K2], { safeTxHash: `0x${'ab'.repeat(32)}` });
    fake.rows.push({ nonce: 'x' });
    await state().open(ref);
    expect(state().payments.map((p) => [p.tx.nonce, p.hashDiffers])).toEqual([[1n, true]]);
    expect(state().leftOut).toBe(1);
  });

  it('keeps reading the chain when the service does not answer, and says so', async () => {
    fake.down = 429;
    await state().open(ref);
    expect(state().safe).not.toBeNull();
    expect(state().serviceNote).toMatch(/no more requests.*may be missing here.*text or QR code/);
  });
});

describe('who approved what waits, on the chain', () => {
  const hashOf = (tx: SafeTx) => safeTxHash(CHAIN, SAFE, tx);

  it('counts an approval for its own payment and its own owner only', async () => {
    fake.wait(pay(0n), [K2]);
    fake.wait(pay(1n), []);
    fake.approved.push({ owner: O3, hash: hashOf(pay(0n)) }, { owner: O1, hash: hashOf(pay(1n)) });
    await state().open(ref);
    expect(state().payments.map((p) => [...p.signed].sort())).toEqual([[O2, O3].sort(), [O1]]);
  });

  it.each<[string, () => void]>([
    ['one answer among them fails', () => (fake.approvalFails = O1)],
    ['the node gives no answer', () => deafTo((body) => body.includes(APPROVED_HASHES))],
  ])('reads nothing of what waits when %s, and never takes it that nobody approved', async (_, fails) => {
    fake.wait(pay(0n), [K2]);
    fake.wait(pay(1n), [K2]);
    fake.approved.push(O3);
    fails();
    await state().open(ref);
    expect(state().problem).toBe(UNREAD);
    expect(state().waitingRead).toBe(false);
    expect(state().payments).toEqual([]);
  });

  /** A node that turns away a request of more than 750 of these reads, as a public one did of a large one. */
  function refusingLarge() {
    const real = fetch;
    vi.stubGlobal('fetch', (async (input: string, init?: RequestInit) =>
      String(init?.body).split(APPROVED_HASHES).length - 1 > 750
        ? new Response('', { status: 503 })
        : real(input, init)) as typeof fetch);
    resetEvmProvidersForTests();
  }

  it('asks for more than one node takes in parts, and counts each for its own payment and owner', async () => {
    // Fifty payments, each with sixteen owners to ask of: 800 reads.
    fake.owners = [O1, O2, O3, ...Array.from({ length: 14 }, (_, i) => `0x${String(100 + i).padStart(40, '0')}`)];
    for (let n = 0; n < 50; n++) fake.wait(pay(BigInt(n)), [K2]);
    fake.approved.push({ owner: O1, hash: hashOf(pay(0n)) }, { owner: O3, hash: hashOf(pay(40n)) });
    refusingLarge();
    await state().open(ref);
    expect(state().problem).toBeNull();
    expect(state().payments.map((p) => [...p.signed].sort())).toEqual(
      Array.from({ length: 50 }, (_, n) => (n === 0 ? [O1, O2].sort() : n === 40 ? [O2, O3].sort() : [O2])),
    );
  });

  it('asks the node no more often for thirty payments than for one', async () => {
    fake.wait(pay(0n), [K2]);
    await state().open(ref);
    const made = watch();
    // The first read through a provider made anew asks the node which chain it is, once.
    await state().refresh();
    made.length = 0;
    await state().refresh();
    const forOne = made.length;
    made.length = 0;
    for (let n = 1; n < 30; n++) fake.wait(pay(BigInt(n)), [K2]);
    await state().refresh();
    expect(state().payments).toHaveLength(30);
    expect(made).toHaveLength(forOne);
  });
});

describe('between two payments’ signatures', () => {
  /** The next read stops where it gives way to the screen, till `resume`. */
  function stopWhereItGivesWay() {
    const real = globalThis.setTimeout;
    let held: (() => void) | undefined;
    // Not vi.waitFor for this: it sets a timer of its own, which would be the one held.
    let stop = () => {};
    const stopped = new Promise<void>((resolve) => (stop = resolve));
    vi.stubGlobal('setTimeout', (run: () => void, ms?: number) => {
      if (ms !== 0 || held) return real(run, ms);
      held = run;
      stop();
      return 0;
    });
    return { stopped, reached: () => !!held, resume: () => held!() };
  }

  beforeEach(() => {
    fake.wait(pay(0n), [K2]);
    fake.wait(pay(1n), [K2]);
    fake.wait(pay(2n), [K2]);
  });

  it('lets the screen draw while they are checked', async () => {
    const proto = (Signature as unknown as { prototype: { recoverPublicKey(hash: unknown): unknown } }).prototype;
    const real = proto.recoverPublicKey;
    let drawn = true;
    const drawnBefore: boolean[] = [];
    vi.spyOn(proto, 'recoverPublicKey').mockImplementation(function (this: unknown, hash: unknown) {
      drawnBefore.push(drawn);
      drawn = false;
      setTimeout(() => (drawn = true), 0);
      return real.call(this, hash);
    });
    await state().open(ref);
    expect(drawnBefore).toEqual([true, true, true]);
  });

  it('draws nothing old over a newer read made meanwhile', async () => {
    await state().open(ref);
    const read = stopWhereItGivesWay();
    const older = state().refresh();
    await Promise.race([read.stopped, older]);
    expect(read.reached()).toBe(true);
    await state().take(writeSafeShare('base', SAFE, pay(3n), [signSafeTx(CHAIN, SAFE, pay(3n), K2)]));
    expect(state().payments).toHaveLength(4);
    read.resume();
    await older;
    expect(state().payments).toHaveLength(4);
  });

  it('draws nothing into a shared wallet left meanwhile', async () => {
    const read = stopWhereItGivesWay();
    const opening = state().open(ref);
    await Promise.race([read.stopped, opening]);
    expect(read.reached()).toBe(true);
    state().close();
    read.resume();
    await opening;
    expect(state().payments).toEqual([]);
  });
});

describe('a balance that does not answer', () => {
  it('leaves what the shared wallet holds said to be incomplete, when it is the coin\'s', async () => {
    nodeSays((method, params) =>
      method === 'eth_getBalance' && String(params[0]).toLowerCase() === SAFE.toLowerCase() ? { error: 'the node is busy' } : undefined,
    );
    await state().open(ref);
    expect(state().holdings.map((h) => h.token?.address)).toEqual([USDC]);
    expect(state().holdingsComplete).toBe(false);
  });

  it('leaves it said to be incomplete when it is a token\'s', async () => {
    fake.balanceFails = true;
    await state().open(ref);
    expect(state().holdings).toEqual([{ token: null, amount: ETH }]);
    expect(state().holdingsComplete).toBe(false);
  });
});

describe('what waits', () => {
  it('passes on only the signatures owners made of a payment', async () => {
    const by = (key: Uint8Array) => signSafeTx(CHAIN, SAFE, pay(), key);
    fake.wait(pay(), [K2], { extra: [by(STRANGER_KEY)] });
    await state().open(ref);
    expect(readSafeShare(state().payments[0].share)).toMatchObject({ ok: true, signatures: [by(K2)] });
  });

  it('still says how many signatures it cannot read once this phone has signed that payment too', async () => {
    fake.wait(pay(), [K2], { extra: [byContract(O3)] });
    await state().open(ref);
    await state().sign(draft(pay()));
    expect(state().payments).toMatchObject([{ unread: 1, onService: true }]);
    expect(state().payments[0].signed.sort()).toEqual([O1, O2].sort());
  });

  it('stands by number, a rejection after the payment of its number, however they are listed', async () => {
    fake.wait(pay(1n), [K2]);
    fake.wait(safeRejection(SAFE, 0n), [K2]);
    fake.wait(pay(0n), [K2]);
    await state().open(ref);
    expect(state().payments.map((p) => [p.tx.nonce, p.meaning.kind])).toEqual([
      [0n, 'coin'],
      [0n, 'cancel'],
      [1n, 'coin'],
    ]);
  });
});

describe('what it holds', () => {
  it('does not list a token it holds nothing of', async () => {
    await state().open(ref);
    // The network's own list has two tokens, and the wallet holds one of them.
    expect(Object.keys(state().tokens)).toHaveLength(2);
    expect(state().holdings.map((h) => h.token?.symbol ?? null)).toEqual([null, 'USDC']);
  });

  it.each<[string, SafeTx]>([
    ['payment', safeTokenPayment(OTHER, PAYEE, 1n, 0n)],
    ['approval', { ...pay(), to: OTHER, value: 0n, data: `0x${bytesToHex(encodeApprove(PAYEE, 5n))}` }],
  ])('reads the decimals of the token a waiting %s names, though the wallet does not list it, and gives it no name', async (_, tx) => {
    fake.wait(tx, [K2]);
    await state().open(ref);
    expect(state().tokens[OTHER]).toEqual({ address: OTHER, symbol: null, decimals: 6 });
  });

  it('lists the wallet\'s own tokens too, and keeps what the network\'s list says of one named again', async () => {
    const mine = '0x3333333333333333333333333333333333333333';
    await getStorage().set('evmTokens:w1:base', [
      { address: USDC.toLowerCase(), symbol: 'NOTUSDC', decimals: 18 },
      { address: mine, symbol: 'MINE', decimals: 2 },
    ]);
    fake.wait(safeTokenPayment(USDC, PAYEE, 1n, 0n), [K2]);
    await state().open(ref);
    expect(state().tokens[USDC.toLowerCase()]).toEqual({ address: USDC, symbol: 'USDC', decimals: 6 });
    expect(state().tokens[mine]).toEqual({ address: mine, symbol: 'MINE', decimals: 2 });
    // Each once: the two of the network's list and the wallet's own.
    expect(Object.keys(state().tokens)).toHaveLength(3);
  });

  it('asks the node for no more than ten at a time, and gives each token its own balance and decimals', async () => {
    const unknown = Array.from({ length: 12 }, (_, i) => `0x${String(10 + i).repeat(20)}`);
    unknown.forEach((token, i) => fake.wait(safeTokenPayment(token, PAYEE, 1n, BigInt(i)), [K2]));
    const word = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;
    nodeSays((method, params) => {
      if (method !== 'eth_call') return undefined;
      const { to, data } = params[0] as { to: string; data: string };
      const i = unknown.indexOf(to);
      if (i < 0) return undefined;
      if (data.startsWith(selector('balanceOf(address)'))) return { result: word(100 + i) };
      return data.startsWith(selector('decimals()')) ? { result: word(1 + i) } : undefined;
    });
    const made = watch();
    await state().open(ref);
    const sizes = made.filter((r) => !r.url.includes('api.safe.global')).map((r) => [JSON.parse(r.body)].flat().length);
    expect(sizes.filter((size) => size > 10)).toEqual([]);
    expect(unknown.map((token) => state().tokens[token].decimals)).toEqual(unknown.map((_, i) => 1 + i));
    expect(state().holdings.flatMap((h) => (unknown.includes(h.token?.address ?? '') ? [h.amount] : []))).toEqual(
      unknown.map((_, i) => BigInt(100 + i)),
    );
  });
});

describe('drawing a new payment', () => {
  it('draws nothing before the shared wallet is read', async () => {
    // Opened once before, so that the engine is there: only the unread shared wallet holds these back.
    await state().open(ref);
    fake.nodeDown = true;
    await state().open(ref);
    expect(state().safe).toBeNull();
    expect(state().payment(null, PAYEE, 1n)).toBeNull();
    expect(state().rejection(0n)).toBeNull();
    expect(state().draft(pay())).toBeNull();
  });

  it('draws no payment to what is not an address, and a token\'s as a call to the token', async () => {
    await state().open(ref);
    expect(state().payment(null, 'hello', 1n)).toBeNull();
    // One capital wrong: a typo, not to be written over.
    expect(state().payment(null, USDC.replace('fCD', 'FCD'), 1n)).toBeNull();
    expect(state().payment(USDC, PAYEE, 5n)).toEqual(safeTokenPayment(USDC, PAYEE, 5n, 0n));
  });
});

describe('signing', () => {
  it('signs what was drawn, keeps it, and puts it on the service’s list', async () => {
    await state().open(ref);
    const tx = pay();
    const done = await state().sign(draft(tx));
    expect(done).toEqual({ ok: true, hash: safeTxHash(CHAIN, SAFE, tx), note: null });
    expect(fake.posted).toHaveLength(1);
    expect(fake.posted[0]).toMatchObject({ path: '/queue/api/v1/multisig-transactions' });
    expect(fake.posted[0].body).toContain(`"signatures":["${signSafeTx(CHAIN, SAFE, tx, K1)}"]`);
    expect(state().payments[0]).toMatchObject({ signed: [O1], onService: true });
  });

  it('adds a signature to a payment already on the list', async () => {
    const tx = pay();
    fake.wait(tx, [K2]);
    await state().open(ref);
    await state().sign(draft(tx));
    expect(fake.posted.map((p) => p.path)).toEqual([`/queue/api/v1/multisig-transactions/${safeTxHash(CHAIN, SAFE, tx)}/signatures`]);
    expect(state().payments[0].signed.sort()).toEqual([O1, O2].sort());
  });

  it('keeps a payment signed while the service was down until its number is used', async () => {
    fake.down = 500;
    await state().open(ref);
    const done = await state().sign(draft(pay()));
    expect(done).toMatchObject({ ok: true, note: expect.stringMatching(/did not answer/) });
    state().close();

    await state().open(ref);
    expect(state().payments).toMatchObject([{ signed: [O1], onService: false }]);

    fake.down = null;
    await state().refresh();
    expect(state().payments).toMatchObject([{ signed: [O1], onService: false }]);
    expect(await state().putOnList(state().payments[0].hash)).toMatchObject({ ok: true });
    expect(state().payments).toMatchObject([{ signed: [O1], onService: true }]);

    fake.nonce = 1n;
    await state().refresh();
    expect(state().payments).toEqual([]);
    fake.rows.length = 0;
    fake.nonce = 0n;
    await state().refresh();
    expect(state().payments).toEqual([]);
  });

  it('still has a payment as on the list, and its hash as wrong, once this phone has signed it', async () => {
    fake.wait(pay(), [K2], { safeTxHash: `0x${'ab'.repeat(32)}` });
    await state().open(ref);
    // The service takes nothing now, so the list stays as it was read.
    fake.down = 503;
    await state().sign(draft(pay()));
    expect(state().payments).toMatchObject([{ onService: true, hashDiffers: true }]);
    expect(state().payments[0].signed.sort()).toEqual([O1, O2].sort());
  });

  it('signs nothing when the Safe changed since it was drawn', async () => {
    await state().open(ref);
    const drawn = draft(pay());
    fake.owners = [O1, O2];
    expect(await state().sign(drawn)).toMatchObject({ ok: false, changed: true });
    expect(signer.signedTyped).toBe(0);
    expect(state().safe!.owners).toEqual([O1, O2]);
    expect(fake.posted).toEqual([]);
  });

  it('signs nothing when another account is open than the one drawn', async () => {
    await state().open(ref);
    const drawn = draft(pay());
    as(K2);
    expect(await state().sign(drawn)).toMatchObject({ ok: false, changed: true });
    expect(signer.signedTyped).toBe(0);
  });

  it('signs nothing whose fields are not the ones drawn', async () => {
    await state().open(ref);
    const drawn = draft(pay());
    expect(await state().sign({ ...drawn, tx: pay(0n, ETH) })).toMatchObject({ ok: false, changed: true });
    expect(signer.signedTyped).toBe(0);
  });

  it('signs nothing for an account that is not an owner, or a call it cannot show', async () => {
    await state().open(ref);
    as(STRANGER_KEY);
    expect(await state().sign(draft(pay()))).toMatchObject({ ok: false, message: 'This account is not an owner.' });
    as(K1);
    const settings: SafeTx = { ...pay(), to: SAFE, value: 0n, data: '0x694e80c30000000000000000000000000000000000000000000000000000000000000001' };
    expect(await state().sign(draft(settings))).toMatchObject({ ok: false, message: 'This cannot be signed here.' });
    expect(signer.signedTyped).toBe(0);
  });

  it('gives a new payment the lowest number no signed payment has, so a gap is filled first', async () => {
    fake.nonce = 3n;
    fake.wait(pay(3n), [K2]);
    fake.wait(pay(5n), [K2]);
    await state().open(ref);
    expect(nextSafeNonce(state().safe!, state().payments)).toBe(4n);
    expect(state().payment(null, PAYEE, 1n)).toMatchObject({ nonce: 4n });
  });

  it('counts a signature the service lists that cannot be read here, a contract owner\'s, apart from one that is no owner\'s', async () => {
    fake.wait(pay(), [K2], { extra: [byContract(O3), byContract(O1), signSafeTx(CHAIN, SAFE, pay(), STRANGER_KEY)] });
    await state().open(ref);
    expect(state().payments[0]).toMatchObject({ signed: [O2], unread: 2, strangers: 1 });
  });

  it('numbers a new payment after those an owner has signed', async () => {
    fake.wait(pay(0n), [K2]);
    fake.wait(pay(40n), []);
    await state().open(ref);
    expect(nextSafeNonce(state().safe!, state().payments)).toBe(1n);
  });

  it('does not let a payment nobody has signed hold its number', async () => {
    fake.wait(pay(0n), []);
    await state().open(ref);
    expect(state().payments).toHaveLength(1);
    expect(nextSafeNonce(state().safe!, state().payments)).toBe(0n);
  });

  it('neither signs nor sends for a kind of shared wallet it does not know', async () => {
    fake.singleton = USDC;
    fake.wait(pay(), [K2]);
    await state().open(ref);
    expect(state().safe).toMatchObject({ version: null });
    expect(await state().sign(draft(pay()))).toEqual({ ok: false, message: 'This app does not sign for this kind of shared wallet.' });
    expect(await state().quoteSend(state().payments[0].hash)).toEqual({ ok: false, message: 'This app does not send for this kind of shared wallet.' });
    expect(signer.signedTyped).toBe(0);
  });

  it.each([
    ['who its owners are', (): void => void (fake.owners = [O1, O2])],
    ['how many must sign', (): void => void (fake.threshold = 3)],
    ['the number of its next payment', (): void => void (fake.nonce = 1n)],
    ['its modules', (): void => void fake.modules.push(PAYEE)],
    ['its guard', (): void => void (fake.guard = PAYEE)],
    ['what answers its other calls', (): void => void (fake.handler = PAYEE)],
    ['the code it runs', (): void => void (fake.singleton = SAFE_NEW.singletonL1)],
  ] as const)('signs nothing when %s changed since it was drawn', async (_what, change) => {
    await state().open(ref);
    const drawn = draft(pay(5n));
    change();
    expect(await state().sign(drawn)).toEqual({ ok: false, message: CHANGED, changed: true });
    expect(signer.signedTyped).toBe(0);
  });

  /** Said where the number of what was drawn has gone by: it may have been used by this very payment. */
  const USED = 'Number 7 was used in the meantime: the payment may already have been made. Check what the shared wallet holds before paying again.';

  it.each([
    ['a payment', pay(7n)],
    ['a rejection', safeRejection(SAFE, 7n)],
  ])('says that its number was used, when it was used before %s was signed', async (_what, tx) => {
    fake.nonce = 7n;
    await state().open(ref);
    const drawn = draft(tx);
    fake.nonce = 8n;
    expect(await state().sign(drawn)).toEqual({ ok: false, message: USED, changed: true });
    expect(signer.signedTyped).toBe(0);
    expect(fake.posted).toEqual([]);
  });

  it('says that its number was used, when it was used before it was sent', async () => {
    fake.nonce = 7n;
    fake.wait(pay(7n), [K2]);
    await state().open(ref);
    const got = await state().quoteSend(state().payments[0].hash);
    if (!got.ok) throw new Error(got.message);
    fake.nonce = 8n;
    expect(await state().send(got.quote)).toEqual({ ok: false, message: USED, changed: true });
    expect(signer.signedTx).toBe(0);
    expect(fake.posted).toEqual([]);
  });

  // A payment can be drawn for a number ahead of the wallet's: reaching it leaves it unused.
  it('does not say a number was used that the shared wallet has only come to', async () => {
    fake.nonce = 7n;
    await state().open(ref);
    const drawn = draft(pay(8n));
    fake.nonce = 8n;
    expect(await state().sign(drawn)).toEqual({ ok: false, message: CHANGED, changed: true });
    expect(signer.signedTyped).toBe(0);
  });

  it('keeps and posts nothing when the signature that comes back is not the drawn account\'s', async () => {
    await state().open(ref);
    const drawn = draft(pay());
    signer.key = K2;
    expect(await state().sign(drawn)).toEqual({ ok: false, message: CHANGED, changed: true });
    expect(await kept()).toBeUndefined();
    expect(fake.posted).toEqual([]);
    expect(state().payments).toEqual([]);
  });

  it('signs nothing once the shared wallet is closed', async () => {
    await state().open(ref);
    const drawn = draft(pay());
    state().close();
    expect(await state().sign(drawn)).toEqual({ ok: false, message: CHANGED });
    expect(signer.signedTyped).toBe(0);
  });

  it('draws nothing to sign, and prices no sending, for an account that is not an Ethereum-type one', async () => {
    fake.wait(pay(), [K2]);
    await state().open(ref);
    const drawn = draft(pay());
    signer.family = 'evr';
    expect(state().draft(pay())).toBeNull();
    expect(await state().sign(drawn)).toEqual({ ok: false, message: NO_ACCOUNT });
    expect(await state().quoteSend(state().payments[0].hash)).toEqual({ ok: false, message: NO_ACCOUNT });
    expect(signer.signedTyped).toBe(0);
  });

  it('signs nothing when the shared wallet is no longer there', async () => {
    await state().open(ref);
    const drawn = draft(pay());
    fake.code = '0x';
    expect(await state().sign(drawn)).toEqual({ ok: false, message: 'There is no shared wallet at this address on this network.' });
    expect(signer.signedTyped).toBe(0);
  });

  it('puts only owners\' signatures on the service\'s list, the one just made first', async () => {
    fake.down = 500;
    await state().open(ref);
    const tx = pay();
    const by = (key: Uint8Array) => signSafeTx(CHAIN, SAFE, tx, key);
    await state().take(writeSafeShare('base', SAFE, tx, [by(STRANGER_KEY), by(K2)]));
    fake.down = null;
    expect(await state().sign(draft(tx))).toMatchObject({ ok: true, note: null });
    expect(postedSignatures()).toEqual([by(K1), by(K2)]);
  });
});

describe('putting on Safe\'s list', () => {
  const tx = pay();
  const by = (key: Uint8Array) => signSafeTx(CHAIN, SAFE, tx, key);
  /** The signatures the service's list holds for each payment on it. */
  const onList = () => fake.rows.map((r) => (r.confirmations as Array<{ signature: string }>).map((c) => c.signature).sort());

  /** Signatures taken in as text while the service is down: this phone does not know what the list holds. */
  async function takenWhileDown(...keys: Uint8Array[]) {
    fake.down = 500;
    await state().open(ref);
    for (const key of keys) await state().take(writeSafeShare('base', SAFE, tx, [by(key)]));
    fake.down = null;
  }

  it('adds its signature to a payment the list turns out to have, and says nothing of the one it had already', async () => {
    fake.wait(tx, [K2]);
    await takenWhileDown(K2);
    expect(await state().sign(draft(tx))).toEqual({ ok: true, hash: safeTxHash(CHAIN, SAFE, tx), note: null });
    expect(onList()).toEqual([[by(K1), by(K2)].sort()]);
    expect(state().payments).toMatchObject([{ onService: true }]);
  });

  it('proposes a payment the list does not have, and adds the other owners\' signatures to it', async () => {
    await takenWhileDown(K2, K3);
    expect(await state().putOnList(safeTxHash(CHAIN, SAFE, tx))).toMatchObject({ ok: true });
    expect(onList()).toEqual([[by(K2), by(K3)].sort()]);
  });

  it('proposes again a payment the list no longer has', async () => {
    fake.wait(tx, [K2]);
    await state().open(ref);
    fake.rows.length = 0;
    expect(await state().sign(draft(tx))).toMatchObject({ ok: true, note: null });
    expect(onList()).toEqual([[by(K1)]]);
  });

  it('says signed and posted when the list cannot be read back, and still shows what was on it', async () => {
    fake.wait(tx, [K2]);
    fake.wait(pay(1n), [K2]);
    await state().open(ref);
    const real = fetch;
    vi.stubGlobal('fetch', (async (input: string, init?: RequestInit) =>
      String(input).includes('api.safe.global') && !init?.body ? new Response('{}', { status: 500 }) : real(input, init)) as typeof fetch);
    expect(await state().sign(draft(tx))).toMatchObject({ ok: true, note: null });
    expect(onList()[0]).toEqual([by(K1), by(K2)].sort());
    expect(state().payments).toHaveLength(2);
    expect(state().payments[0].signed.sort()).toEqual([O1, O2].sort());
    expect(state().serviceNote).toBeNull();
  });

  it('sends only the signature just made for a payment that is on the list already', async () => {
    fake.wait(tx, [K2]);
    await state().open(ref);
    await state().take(writeSafeShare('base', SAFE, tx, [by(K3)]));
    await state().sign(draft(tx));
    expect(postedSignatures()).toEqual([by(K1)]);
  });

  it('puts nothing on the list with no shared wallet open, or for a payment that is not on the screen', async () => {
    const changed = { ok: false, message: CHANGED };
    expect(await state().putOnList(safeTxHash(CHAIN, SAFE, tx))).toEqual(changed);
    await state().open(ref);
    expect(await state().putOnList(safeTxHash(CHAIN, SAFE, tx))).toEqual(changed);
    expect(fake.posted).toEqual([]);
  });

  it('puts nothing on the list that no owner has signed', async () => {
    fake.wait(tx, [STRANGER_KEY]);
    await state().open(ref);
    expect(await state().putOnList(safeTxHash(CHAIN, SAFE, tx))).toEqual({ ok: false, message: CHANGED });
    expect(fake.posted).toEqual([]);
  });

  it('says the service did not answer when putting on the list, keeps the payment, and puts it there later', async () => {
    await takenWhileDown(K2);
    fake.down = 500;
    const hash = safeTxHash(CHAIN, SAFE, tx);
    expect(await state().putOnList(hash)).toEqual({
      ok: false,
      message: "Safe's service did not answer. You can still pass the payment on as text or a QR code.",
    });
    expect(state().payments).toMatchObject([{ signed: [O2], onService: false }]);
    expect(await kept()).toHaveLength(1);
    fake.down = null;
    expect(await state().putOnList(hash)).toEqual({ ok: true, hash, note: null });
    expect(state().payments).toMatchObject([{ signed: [O2], onService: true }]);
    expect(onList()).toEqual([[by(K2)]]);
  });
});

describe('a node that does not answer', () => {
  const UNREACHED = 'Base could not be reached. Check your connection and try again.';

  it('is said in plain words when signing, with no server\'s address', async () => {
    await state().open(ref);
    const drawn = draft(pay());
    fake.nodeDown = true;
    expect(await state().sign(drawn)).toEqual({ ok: false, message: UNREACHED });
  });

  it('is said in plain words when pricing a sending', async () => {
    fake.wait(pay(), [K2]);
    await state().open(ref);
    fake.nodeDown = true;
    expect(await state().quoteSend(state().payments[0].hash)).toEqual({ ok: false, message: UNREACHED });
  });

  it('is not said of a node that answers, with an error: that reads in its own words', async () => {
    fake.wait(pay(), [K2]);
    await state().open(ref);
    nodeSays((method, params) => (method === 'eth_getBalance' && params[0] === O1 ? { error: 'the node is busy' } : undefined));
    expect(await state().quoteSend(state().payments[0].hash)).toMatchObject({ ok: false, message: expect.stringContaining('the node is busy') });
  });
});

describe('leaving for another shared wallet while one is at work', () => {
  it('puts nothing of the first on the second one\'s screen when Safe\'s service answers late', async () => {
    fake.down = 500;
    await state().open(ref);
    await state().sign(draft(pay()));
    fake.down = null;
    const go = hold((url, init) => init?.method === 'POST' && url.includes('api.safe.global'));
    const putting = state().putOnList(state().payments[0].hash);
    await soon();
    await state().open({ chainKey: 'base', address: OTHER });
    go();
    await putting;
    expect(state().ref!.address).toBe(OTHER);
    expect(state().payments).toEqual([]);
  });

  it('nor when a payment taken in as text is still being read', async () => {
    fake.down = 500;
    await state().open(ref);
    const text = writeSafeShare('base', SAFE, pay(), [signSafeTx(CHAIN, SAFE, pay(), K2)]);
    const go = hold((url, init) => !url.includes('api.safe.global') && String(init?.body).toLowerCase().includes(SAFE.slice(2).toLowerCase()));
    const taking = state().take(text);
    await soon();
    await state().open({ chainKey: 'base', address: OTHER });
    go();
    await taking;
    expect(state().ref!.address).toBe(OTHER);
    expect(state().payments).toEqual([]);
    expect(state().holdings).toEqual([]);
  });
});

describe('taking a payment in as text', () => {
  it('lists it with its signatures, and passes it on the same way', async () => {
    fake.down = 500;
    await state().open(ref);
    const tx = pay();
    const text = writeSafeShare('base', SAFE, tx, [signSafeTx(CHAIN, SAFE, tx, K2)]);
    expect(await state().take(`  ${text}\n`)).toMatchObject({ ok: true });
    expect(state().payments).toMatchObject([{ signed: [O2], onService: false, share: text }]);
    await state().sign(draft(tx));
    expect(state().payments[0].signed.sort()).toEqual([O1, O2].sort());
    expect(state().payments[0].share).not.toBe(text);
  });

  it('counts its signatures together with those on the service\'s list', async () => {
    fake.wait(pay(), [K2]);
    await state().open(ref);
    await state().take(writeSafeShare('base', SAFE, pay(), [signSafeTx(CHAIN, SAFE, pay(), K1)]));
    expect(state().payments).toHaveLength(1);
    expect(state().payments[0].signed.sort()).toEqual([O1, O2].sort());
  });

  it('counts a signature that it and the service\'s list both have once', async () => {
    const stranger = signSafeTx(CHAIN, SAFE, pay(), STRANGER_KEY);
    fake.wait(pay(), [K2], { extra: [stranger] });
    await state().open(ref);
    await state().take(writeSafeShare('base', SAFE, pay(), [signSafeTx(CHAIN, SAFE, pay(), K2), stranger]));
    expect(state().payments[0]).toMatchObject({ signed: [O2], strangers: 1 });
  });

  it('refuses one for another wallet or with a used number', async () => {
    fake.nonce = 2n;
    await state().open(ref);
    const other = writeSafeShare('base', O3, pay(2n), []);
    expect(await state().take(other)).toMatchObject({ ok: false, message: expect.stringMatching(/another shared wallet/) });
    expect(await state().take(writeSafeShare('base', SAFE, pay(1n), []))).toMatchObject({ ok: false, message: expect.stringMatching(/already used/) });
    expect(await state().take('hello')).toMatchObject({ ok: false });
    expect(state().payments).toEqual([]);
  });

  const NOT_SIGNED =
    'No owner of this shared wallet has signed this payment, so it was not added. It may have been changed on the way: ask for it again.';
  const fromO2 = signSafeTx(CHAIN, SAFE, pay(), K2);
  it.each<[string, SafeTx, string[]]>([
    ['whose amount was changed under a signature', pay(0n, (ETH * 95n) / 100n), [fromO2]],
    ['whose payee was changed under a signature', safePayment(OTHER, ETH / 10n, 0n), [fromO2]],
    ['with no signature', pay(), []],
    ['signed only by a stranger', pay(), [signSafeTx(CHAIN, SAFE, pay(), STRANGER_KEY)]],
  ])('keeps nothing of one %s', async (_, tx, signatures) => {
    fake.down = 500;
    await state().open(ref);
    expect(await state().take(writeSafeShare('base', SAFE, tx, signatures))).toEqual({ ok: false, message: NOT_SIGNED });
    expect(await kept()).toBeUndefined();
    expect(state().payments).toEqual([]);
  });

  it('takes one an owner approved on the chain, though its text carries no signature', async () => {
    fake.down = 500;
    await state().open(ref);
    fake.approved.push(O2);
    expect(await state().take(writeSafeShare('base', SAFE, pay(), []))).toMatchObject({ ok: true });
    expect(state().payments).toMatchObject([{ signed: [O2] }]);
    expect(await kept()).toHaveLength(1);
  });

  it.each<[string, () => void]>([
    ['the node does not say who approved it', () => deafTo((body) => body.includes(APPROVED_HASHES))],
    ['one owner’s answer fails among the others', () => (fake.approvalFails = O3)],
  ])('keeps nothing, and says so, when %s', async (_, fails) => {
    fake.down = 500;
    await state().open(ref);
    fails();
    const text = writeSafeShare('base', SAFE, pay(), [fromO2]);
    expect(await state().take(text)).toEqual({ ok: false, message: UNREAD });
    expect(await kept()).toBeUndefined();
    expect(state().payments).toEqual([]);
  });
});

describe('what the phone keeps of them', () => {
  const key = `safePayments:base:${SAFE.toLowerCase()}`;
  const textOf = (tx: SafeTx) => writeSafeShare('base', SAFE, tx, [signSafeTx(CHAIN, SAFE, tx, K2)]);

  /** The shared wallet open with Safe's service down: what is listed is what the phone keeps. */
  async function openAlone(address = SAFE) {
    fake.down = 500;
    await state().open({ chainKey: 'base', address });
  }

  it.each<[string, unknown]>([
    ['text', 'rows'],
    ['one row and no list', { share: textOf(pay()) }],
  ])('reads nothing where it finds %s, and keeps what is taken in next', async (_, stored) => {
    await getStorage().set(key, stored);
    await openAlone();
    expect(state().problem).toBeNull();
    expect(state().payments).toEqual([]);
    expect(await state().take(textOf(pay()))).toMatchObject({ ok: true });
    expect(await kept()).toHaveLength(1);
  });

  it('passes over a row that is no share of this shared wallet, and lists the one that is', async () => {
    const good = textOf(pay());
    await getStorage().set(key, [
      null,
      {},
      { share: 7 },
      { share: 'cut off' },
      // Another shared wallet's, and this address on another network.
      { share: writeSafeShare('base', OTHER, pay(1n), []) },
      { share: writeSafeShare('ethereum', SAFE, pay(2n), []) },
      { share: good },
    ]);
    await openAlone();
    expect(state().problem).toBeNull();
    expect(state().payments).toMatchObject([{ hash: safeTxHash(CHAIN, SAFE, pay()), signed: [O2] }]);
    expect(await kept()).toMatchObject([{ share: good }]);
  });

  it('keeps them under the address in small letters, however the shared wallet was opened', async () => {
    await openAlone();
    await state().take(textOf(pay()));
    expect(await getStorage().get(key)).toHaveLength(1);
    expect(await getStorage().get(`safePayments:base:${SAFE}`)).toBeUndefined();
    state().close();
    await openAlone(SAFE.toLowerCase());
    expect(state().payments).toMatchObject([{ signed: [O2] }]);
  });

  it('keeps both of two taken in at once', async () => {
    await openAlone();
    // A phone's storage answers in its own time: a write must still start from what the one before it wrote.
    const storage = getStorage();
    const read = storage.get.bind(storage);
    vi.spyOn(storage, 'get').mockImplementation((async (name: string) => {
      const got = await read(name);
      await soon();
      return got;
    }) as typeof storage.get);
    const done = await Promise.all([state().take(textOf(pay())), state().take(textOf(pay(1n)))]);
    expect(done).toMatchObject([{ ok: true }, { ok: true }]);
    expect(await kept()).toHaveLength(2);
  });

  it('keeps the next one after a write that failed', async () => {
    await openAlone();
    vi.spyOn(getStorage(), 'set').mockRejectedValueOnce(new Error('The phone is full.'));
    expect(await state().take(textOf(pay()))).toEqual({ ok: false, message: 'The phone is full.' });
    expect(await state().take(textOf(pay(1n)))).toMatchObject({ ok: true });
    expect(await kept()).toHaveLength(1);
    expect(state().payments).toMatchObject([{ tx: { nonce: 1n } }]);
  });

  it('holds no row and no key once nothing is left to keep', async () => {
    await openAlone();
    await state().take(textOf(pay()));
    expect(await kept()).toHaveLength(1);
    fake.nonce = 1n;
    await state().refresh();
    expect(await kept()).toBeUndefined();
  });

  it('takes nothing in before the shared wallet is read', async () => {
    const wait = { ok: false, message: 'Wait for the shared wallet to be read first.' };
    expect(await state().take(textOf(pay()))).toEqual(wait);
    const go = hold((url) => !url.includes('api.safe.global'));
    const opening = state().open(ref);
    await soon();
    expect(await state().take(textOf(pay()))).toEqual(wait);
    go();
    await opening;
    expect(await kept()).toBeUndefined();
  });

  it('takes in nothing of a used number, signed as it may be', async () => {
    fake.nonce = 1n;
    await openAlone();
    expect(await state().take(textOf(pay()))).toEqual({
      ok: false,
      message: 'Payment number 0 is already used, so this one can no longer happen.',
    });
    expect(await kept()).toBeUndefined();
  });

  it('shows what was taken in, and the token it pays among what is held', async () => {
    const token = '0x2222222222222222222222222222222222222222';
    fake.bareToken = token;
    await openAlone();
    const held = () => state().holdings.map((h) => h.token?.address);
    expect(held()).not.toContain(token);
    const tx = safeTokenPayment(token, PAYEE, 1n, 0n);
    expect(await state().take(textOf(tx))).toEqual({ ok: true, hash: safeTxHash(CHAIN, SAFE, tx), note: null });
    expect(state().payments).toMatchObject([{ signed: [O2], meaning: { kind: 'token', token } }]);
    expect(held()).toContain(token);
  });
});

describe('sending', () => {
  async function ready() {
    fake.wait(pay(), [K2]);
    await state().open(ref);
    return state().payments[0].hash;
  }

  /** A payment two owners can send, priced and tried. */
  async function quoted() {
    const got = await state().quoteSend(await ready());
    if (!got.ok) throw new Error(got.message);
    return got.quote;
  }

  /** The app closed and opened again: what was only in memory is gone. */
  async function restart() {
    state().close();
    resetUnansweredEvmSendsForTests();
    fake.nodeDown = false;
    await state().open(ref);
  }

  it('says sent, never failed, when the node stops answering right after it left, and follows it', async () => {
    fake.diesOnceSent = true;
    fake.receipt = 'success';
    const quote = await quoted();
    vi.useFakeTimers();
    expect(await state().send(quote)).toMatchObject({ ok: true });
    expect(fake.broadcast).toHaveLength(1);
    expect(state().payments[0].sentTxid).toBeTruthy();
    expect(state().sent).toMatchObject([{ kind: 'pending', unsure: false }]);
    fake.nodeDown = false;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(state().sent).toMatchObject([{ kind: 'done' }]);
    expect(state().payments).toEqual([]);
  });

  it('keeps a sending the node never answered as maybe sent, and follows it, across a restart too', async () => {
    fake.diesOnceSent = true;
    const quote = await quoted();
    fake.silent = 'lost';
    vi.useFakeTimers();
    expect(await state().send(quote)).toMatchObject({ ok: true });
    expect(state().payments[0].sentTxid).toBeTruthy();
    expect(state().sent).toMatchObject([{ kind: 'pending', unsure: true }]);
    await restart();
    expect(state().payments[0].sentTxid).toBeTruthy();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(state().sent).toMatchObject([{ kind: 'pending', unsure: true }]);
  });

  it('goes on looking when the node fails on one look', async () => {
    const quote = await quoted();
    fake.receipt = 'success';
    let looks = 0;
    nodeSays((method) => (method === 'eth_getTransactionReceipt' && looks++ === 0 ? { error: 'the node is busy' } : undefined));
    vi.useFakeTimers();
    await state().send(quote);
    await vi.advanceTimersByTimeAsync(100);
    expect(looks).toBe(1);
    expect(state().sent).toMatchObject([{ kind: 'pending', unsure: false, late: false }]);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(state().sent).toMatchObject([{ kind: 'done' }]);
  });

  it('stops looking after five minutes, says it is late, and looks again on a refresh', async () => {
    const quote = await quoted();
    vi.useFakeTimers();
    await state().send(quote);
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    expect(state().sent).toMatchObject([{ kind: 'pending', late: true }]);
    expect(state().payments[0].sentTxid).toBeTruthy();
    fake.mine('success');
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    expect(state().sent).toMatchObject([{ kind: 'pending', late: true }]);
    await state().refresh();
    await vi.advanceTimersByTimeAsync(100);
    expect(state().sent).toMatchObject([{ kind: 'done' }]);
    expect(state().payments).toEqual([]);
  });

  it('asks the node what became of a sending it never answered, and is sure once the node has it, for good', async () => {
    fake.diesOnceSent = true;
    const quote = await quoted();
    fake.silent = 'lost';
    vi.useFakeTimers();
    await state().send(quote);
    expect(state().sent).toMatchObject([{ kind: 'pending', unsure: true }]);
    fake.nodeDown = false;
    await vi.advanceTimersByTimeAsync(4_000);
    expect(state().sent).toMatchObject([{ kind: 'pending', unsure: false }]);
    expect(fake.broadcast).toHaveLength(1);
    await restart();
    await vi.advanceTimersByTimeAsync(100);
    expect(state().sent).toMatchObject([{ kind: 'pending', unsure: false }]);
  });

  it('hands the node the same transaction again when it never got it, signing nothing new', async () => {
    fake.diesOnceSent = true;
    const quote = await quoted();
    fake.silent = 'never';
    fake.receipt = 'success';
    vi.useFakeTimers();
    expect(await state().send(quote)).toMatchObject({ ok: true });
    expect(fake.broadcast).toEqual([]);
    expect(state().sent).toMatchObject([{ kind: 'pending', unsure: true }]);
    fake.nodeDown = false;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fake.broadcast).toHaveLength(1);
    expect(signer.signedTx).toBe(1);
    expect(state().sent).toMatchObject([{ kind: 'done' }]);
    expect(state().payments).toEqual([]);
  });

  it('says not sent when the node refuses it and has no trace of it, and sent again it is the same transaction, under the same account nonce', async () => {
    fake.diesOnceSent = true;
    const quote = await quoted();
    fake.silent = 'never';
    vi.useFakeTimers();
    await state().send(quote);
    fake.nodeDown = false;
    fake.refuse = 'replacement transaction underpriced';
    await vi.advanceTimersByTimeAsync(4_000);
    expect(state().sent).toMatchObject([{ kind: 'not-sent' }]);
    expect(state().payments).toMatchObject([{ hash: quote.hash, sentTxid: undefined }]);
    expect(fake.broadcast).toEqual([]);
    const first = state().sent[0].txid;

    fake.refuse = null;
    fake.silent = null;
    fake.receipt = 'success';
    const again = await state().quoteSend(quote.hash);
    if (!again.ok) throw new Error(again.message);
    expect(await state().send(again.quote)).toMatchObject({ ok: true });
    await vi.advanceTimersByTimeAsync(4_000);
    // What the first sending said of it is gone: one payment, one word on how it went.
    expect(state().sent).toMatchObject([{ kind: 'done', txid: first }]);
    expect(fake.broadcast).toHaveLength(1);
  });

  it('after a restart, ends a sending the node has no trace of five minutes after it was sent, and offers it again', async () => {
    fake.diesOnceSent = true;
    const quote = await quoted();
    fake.silent = 'never';
    vi.useFakeTimers();
    await state().send(quote);
    fake.silent = null;
    await restart();
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(state().sent).toMatchObject([{ kind: 'pending', unsure: true, late: false }]);
    expect(state().payments[0].sentTxid).toBeTruthy();
    // Counted from when it was sent, not from when this screen began to look.
    state().close();
    vi.setSystemTime(Date.now() + 2 * 60_000);
    await restart();
    await vi.advanceTimersByTimeAsync(100);
    expect(state().sent).toMatchObject([{ kind: 'no-trace' }]);
    expect(state().payments).toMatchObject([{ hash: quote.hash, sentTxid: undefined }]);
    expect(await state().quoteSend(quote.hash)).toMatchObject({ ok: true });
    expect(fake.broadcast).toEqual([]);
  });

  it('goes on waiting, and never calls it lost, while the wallet cannot learn what became of a sending it got no answer for', async () => {
    fake.diesOnceSent = true;
    const quote = await quoted();
    fake.silent = 'never';
    vi.useFakeTimers();
    await state().send(quote);
    // The node is back and reads as before, but gives no answer when handed the transaction again.
    fake.nodeDown = false;
    fake.silent = null;
    deafTo((body) => body.startsWith('[') && body.includes('eth_sendRawTransaction'));
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    expect(state().sent).toMatchObject([{ kind: 'pending', unsure: true, late: true }]);
    expect(state().payments).toMatchObject([{ hash: quote.hash, sentTxid: state().sent[0].txid }]);
    await state().refresh();
    await vi.advanceTimersByTimeAsync(100);
    expect(state().sent).toMatchObject([{ kind: 'pending', unsure: true, late: true }]);
    expect(await kept()).toMatchObject([{ sending: { txid: state().sent[0].txid, unsure: true } }]);
    expect(fake.broadcast).toEqual([]);
  });

  it('tells a sending that is already late as late from the first, before the node has said anything', async () => {
    const quote = await quoted();
    vi.useFakeTimers();
    await state().send(quote);
    state().close();
    vi.setSystemTime(Date.now() + 6 * 60_000);
    const go = hold((_url, init) => String(init?.body).includes('eth_getTransactionReceipt'));
    await state().open(ref);
    expect(state().sent).toMatchObject([{ hash: quote.hash, kind: 'pending', late: true }]);
    go();
  });

  it('tells one end for a payment sent a second time, the second sending\'s', async () => {
    const hash = await ready();
    const first = await state().quoteSend(hash);
    if (!first.ok) throw new Error(first.message);
    fake.receipt = 'reverted';
    await state().send(first.quote);
    await vi.waitFor(() => expect(state().sent).toMatchObject([{ kind: 'reverted' }]));
    // The sending is over and the number still free: it may be sent again.
    await vi.waitFor(() => expect(state().payments).toMatchObject([{ hash, sentTxid: undefined }]));
    const before = state().sent[0].txid;

    fake.receipt = 'success';
    const again = await state().quoteSend(hash);
    if (!again.ok) throw new Error(again.message);
    await state().send(again.quote);
    await vi.waitFor(() => expect(state().sent.at(-1)).toMatchObject({ kind: 'done' }));
    expect(state().sent).toHaveLength(1);
    expect(state().sent[0].txid).not.toBe(before);
  });

  it('asks what became of an unanswered sending for the account that sent it, whichever is open now', async () => {
    fake.diesOnceSent = true;
    const quote = await quoted();
    fake.silent = 'lost';
    vi.useFakeTimers();
    await state().send(quote);
    expect(state().sent).toMatchObject([{ kind: 'pending', unsure: true }]);
    as(K2);
    fake.nodeDown = false;
    await vi.advanceTimersByTimeAsync(4_000);
    expect(state().sent).toMatchObject([{ kind: 'pending', unsure: false }]);
  });

  it.each(['txid', 'unsure', 'from', 'at'] as const)('takes a kept sending with no %s for none: the payment waits as before', async (gone) => {
    const hash = await ready();
    const { share } = state().payments[0];
    const sending: Record<string, unknown> = { txid: `0x${'cd'.repeat(32)}`, unsure: false, from: O1, at: Date.now() };
    delete sending[gone];
    state().close();
    await getStorage().set(`safePayments:base:${SAFE.toLowerCase()}`, [{ share, sending }]);
    vi.useFakeTimers();
    await state().open(ref);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(state().payments).toMatchObject([{ hash, sentTxid: undefined }]);
    expect(state().sent).toEqual([]);
  });

  it('follows a sending to its end across restarts though its number was used meanwhile, then keeps it no longer', async () => {
    const quote = await quoted();
    vi.useFakeTimers();
    await state().send(quote);
    fake.nonce = 1n;
    await restart();
    expect(state().payments).toEqual([]);
    await restart();
    await vi.advanceTimersByTimeAsync(100);
    expect(state().sent).toMatchObject([{ hash: quote.hash, kind: 'pending' }]);
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    expect(state().sent).toMatchObject([{ hash: quote.hash, kind: 'number-used' }]);
    expect((await kept()) ?? []).toEqual([]);
  });

  it('counts the sending owner as a signature, tries the payment, and says paid only when the wallet says so', async () => {
    const hash = await ready();
    const quoted = await state().quoteSend(hash);
    expect(quoted).toMatchObject({ ok: true, quote: { signsToo: true, account: O1 } });
    if (!quoted.ok) return;
    fake.receipt = 'success';
    expect(await state().send(quoted.quote)).toMatchObject({ ok: true });
    expect(signer.signedTx).toBe(1);
    await vi.waitFor(() => expect(state().sent).toMatchObject([{ hash, kind: 'done', meaning: { kind: 'coin', amount: ETH / 10n } }]));
    // Carried out: its number is used, so it no longer waits.
    await vi.waitFor(() => expect(state().payments).toEqual([]));
    // A node behind its own receipt does not bring it back.
    fake.nonce = 0n;
    await state().refresh();
    expect(state().payments).toEqual([]);
  });

  it.each([
    ['failure', 'payment-failed'],
    ['beaten', 'number-used'],
    ['reverted', 'reverted'],
    ['silent', 'unclear'],
  ] as const)('a receipt that says %s reads as %s', async (receipt, kind) => {
    const hash = await ready();
    const quoted = await state().quoteSend(hash);
    if (!quoted.ok) throw new Error(quoted.message);
    fake.receipt = receipt;
    await state().send(quoted.quote);
    await vi.waitFor(() => expect(state().sent).toMatchObject([{ kind }]));
  });

  it('does not show as waiting again a payment that failed inside the shared wallet, though the node still gives its number as free', async () => {
    const quote = await quoted();
    vi.useFakeTimers();
    await state().send(quote);
    await vi.advanceTimersByTimeAsync(100);
    fake.mine('failure');
    // A node that lags: it has the receipt, and the shared wallet's number as it was.
    fake.nonce = 0n;
    await vi.advanceTimersByTimeAsync(3_000);
    expect(state().sent).toMatchObject([{ kind: 'payment-failed' }]);
    // The older number counts as the one after the payment that used it.
    expect(state().safe!.nonce).toBe(1n);
    expect(state().payments).toEqual([]);
  });

  it('does not show as waiting a payment kept here once its number is used, though how it ended is not told yet', async () => {
    const quote = await quoted();
    vi.useFakeTimers();
    await state().send(quote);
    // Off the service's list, the number used, and no receipt yet: only this phone still has it.
    fake.rows.length = 0;
    fake.nonce = 1n;
    await state().refresh();
    expect(state().sent).toMatchObject([{ kind: 'pending' }]);
    expect(await kept()).toHaveLength(1);
    expect(state().payments).toEqual([]);
  });

  it('keeps a sent payment from being sent again while the chain has not answered, across a restart', async () => {
    const hash = await ready();
    const quoted = await state().quoteSend(hash);
    if (!quoted.ok) throw new Error(quoted.message);
    await state().send(quoted.quote);
    expect(state().payments[0].sentTxid).toBeTruthy();
    state().close();
    await state().open(ref);
    expect(state().payments[0].sentTxid).toBeTruthy();
    await vi.waitFor(() => expect(state().sent).toMatchObject([{ kind: 'pending' }]));
  });

  it('sends nothing that would not pay', async () => {
    const hash = await ready();
    fake.exec = false;
    expect(await state().quoteSend(hash)).toEqual({ ok: false, message: 'The payment itself would fail, so nothing was sent.' });
  });

  /** The node refuses the estimate, which is asked before the dry run. */
  const estimateSays = (error: string) => nodeSays((method) => (method === 'eth_estimateGas' ? { error } : undefined));

  it.each([
    ['execution reverted: GS013', 'The payment itself would fail, so nothing was sent.'],
    // A new shared wallet is 1.5.0: it passes on the payment's own refusal, with words or none.
    ['execution reverted', 'The payment itself would fail, so nothing was sent.'],
    ['execution reverted: transfers are paused', 'The payment itself would fail, so nothing was sent.'],
    ['execution reverted: GS026', 'The shared wallet would not accept this, so nothing was sent (GS026).'],
  ])('says in the same words what the estimate refuses first (%s)', async (error, message) => {
    const hash = await ready();
    estimateSays(error);
    expect(await state().quoteSend(hash)).toEqual({ ok: false, message });
  });

  it('keeps the node\'s words for an estimate it refuses with no revert', async () => {
    const hash = await ready();
    estimateSays('the node is busy');
    expect(await state().quoteSend(hash)).toEqual({ ok: false, message: expect.stringMatching(/^Base refused to simulate .*the node is busy\.$/) });
  });

  it('keeps its words for a fee oracle that refuses with a revert of its own', async () => {
    const hash = await ready();
    // The estimate goes through: it is Base's L1 fee oracle that refuses.
    nodeSays((method, params) =>
      method === 'eth_call' && (params[0] as { to?: string }).to === '0x420000000000000000000000000000000000000F'
        ? { error: 'execution reverted' }
        : undefined,
    );
    expect(await state().quoteSend(hash)).toEqual({ ok: false, message: expect.stringMatching(/^Base returned unusable fee data .*l1 fee oracle refused/) });
  });

  it('reads the estimate\'s refusal by the wallet it is of: with a guard, a bare revert may be its no', async () => {
    fake.guard = OTHER;
    const hash = await ready();
    estimateSays('execution reverted');
    expect(await state().quoteSend(hash)).toEqual({ ok: false, message: 'The shared wallet would not accept this, so nothing was sent.' });
  });

  it('keeps its words for an estimate nobody answers', async () => {
    const hash = await ready();
    deafTo((body) => body.includes('eth_estimateGas'));
    expect(await state().quoteSend(hash)).toEqual({ ok: false, message: 'Base is unreachable right now; the fee cannot be quoted.' });
  });

  it('tries it with the gas it is sent with, when pricing it and again at the tap', async () => {
    const hash = await ready();
    const made = watch();
    /** The gas of each trial of the payment since the last look. */
    const tried = () =>
      made
        .splice(0)
        .filter((r) => !r.url.includes('api.safe.global'))
        .flatMap((r) => [JSON.parse(r.body) as NodeCall | NodeCall[]].flat())
        .filter((c) => c.method === 'eth_call')
        .map((c) => c.params![0] as { to: string; gas?: string })
        .filter((c) => c.to.toLowerCase() === SAFE.toLowerCase() && c.gas)
        .map((c) => BigInt(c.gas!));
    const quoted = await state().quoteSend(hash);
    if (!quoted.ok) throw new Error(quoted.message);
    const atQuote = tried();
    fake.receipt = 'success';
    await state().send(quoted.quote);
    const atTap = tried();
    const { gasLimit } = decodeSignedTx(fake.broadcast[0]).tx;
    expect(atQuote).toEqual([gasLimit]);
    expect(atTap).toEqual([gasLimit]);
  });

  it('tries it again at the tap, and sends nothing then either', async () => {
    const hash = await ready();
    const quoted = await state().quoteSend(hash);
    if (!quoted.ok) throw new Error(quoted.message);
    fake.exec = false;
    expect(await state().send(quoted.quote)).toMatchObject({ ok: false });
    expect(signer.signedTx).toBe(0);
  });

  it('a rejection is a payment of the same number that does nothing', async () => {
    const tx = pay();
    fake.wait(tx, [K2]);
    await state().open(ref);
    await state().sign(draft(safeRejection(SAFE, 0n)));
    expect(state().payments.map((p) => [p.meaning.kind, p.tx.nonce])).toEqual([
      ['coin', 0n],
      ['cancel', 0n],
    ]);
  });

  it('signs with the third owner too', async () => {
    as(K3);
    await state().open(ref);
    expect(await state().sign(draft(pay()))).toMatchObject({ ok: true });
    expect(state().payments[0].signed).toEqual([O3]);
  });

  it('sends nothing when the signatures that would go changed since the fee was quoted', async () => {
    const quote = await quoted();
    fake.approved.push(O3);
    expect(await state().send(quote)).toEqual({ ok: false, message: CHANGED, changed: true });
    expect(signer.signedTx).toBe(0);
  });

  it('sends nothing but the payment that was priced', async () => {
    fake.wait(pay(), [K2]);
    fake.wait(pay(0n, ETH / 5n), [K2]);
    await state().open(ref);
    const [first, second] = state().payments;
    const got = await state().quoteSend(first.hash);
    if (!got.ok) throw new Error(got.message);
    const other = { ...got.quote, tx: second.tx, hash: second.hash, meaning: second.meaning };
    expect(await state().send(other)).toEqual({ ok: false, message: CHANGED, changed: true });
    expect(signer.signedTx).toBe(0);
  });

  it('sends nothing when another account is open than the one priced, or the shared wallet changed since', async () => {
    const quote = await quoted();
    as(K2);
    expect(await state().send(quote)).toEqual({ ok: false, message: CHANGED, changed: true });
    as(K1);
    fake.guard = PAYEE;
    expect(await state().send(quote)).toEqual({ ok: false, message: CHANGED, changed: true });
    expect(signer.signedTx).toBe(0);
    expect(state().safe!.guard).toBe(PAYEE);
  });

  it('sends nothing once the shared wallet is closed', async () => {
    const quote = await quoted();
    state().close();
    expect(await state().send(quote)).toEqual({ ok: false, message: CHANGED, changed: true });
    expect(signer.signedTx).toBe(0);
  });

  it('signs nothing for a fee above the wallet\'s caps, whatever the quote says of itself', async () => {
    const quote = await quoted();
    const plan = { ...quote.plan, capRefusal: null, quote: { ...quote.plan.quote, maxTotal: 10n ** 30n } };
    expect(await state().send({ ...quote, plan })).toMatchObject({ ok: false });
    expect(signer.signedTx).toBe(0);
  });

  it('sends nothing when the shared wallet no longer holds enough, and says so', async () => {
    const quote = await quoted();
    fake.balance = 0n;
    expect(await state().send(quote)).toEqual({ ok: false, message: 'The shared wallet does not hold enough for this payment.' });
    expect(signer.signedTx).toBe(0);
  });

  it('marks nothing as sent when the node refuses it outright', async () => {
    const quote = await quoted();
    fake.refuse = 'insufficient funds for gas * price + value';
    expect(await state().send(quote)).toMatchObject({ ok: false });
    expect(state().payments[0].sentTxid).toBeUndefined();
    expect(state().sent).toEqual([]);
    expect(await kept()).toBeUndefined();
  });

  it('says sent, and follows it, though the phone could not keep that it was', async () => {
    const quote = await quoted();
    const set = getStorage().set.bind(getStorage());
    vi.spyOn(getStorage(), 'set').mockImplementation(async (key: string, value: unknown) => {
      if (key.startsWith('safePayments:')) throw new Error('no room');
      return set(key, value);
    });
    expect(await state().send(quote)).toEqual({ ok: true, hash: quote.hash, note: null });
    expect(fake.broadcast).toHaveLength(1);
    expect(state().sent).toMatchObject([{ kind: 'pending' }]);
    expect(state().payments[0].sentTxid).toBe(state().sent[0].txid);
  });

  it('has the account\'s own activity follow the transaction that carried it', async () => {
    const quote = await quoted();
    await state().send(quote);
    expect(followed).toHaveBeenCalledWith('base', state().sent[0].txid);
    expect(state().sent[0].explorerUrl).toContain(state().sent[0].txid);
  });

  it.each([
    ['a number that is used', (): void => void (fake.nonce = 1n), 0n, 'Payment number 0 is already used, so this one can no longer happen.'],
    ['a number that is not next', (): void => {}, 1n, 'The payment before number 1 has to be sent or rejected first.'],
    ['more than the shared wallet holds', (): void => void (fake.balance = 0n), 0n, 'The shared wallet does not hold enough for this payment.'],
  ] as const)('prices no sending of %s, and says why', async (_what, change, nonce, message) => {
    fake.wait(pay(nonce), [K2]);
    await state().open(ref);
    change();
    expect(await state().quoteSend(state().payments[0].hash)).toEqual({ ok: false, message });
  });

  it('prices no sending of a call it cannot show, nor of a payment that is not on the screen', async () => {
    const settings: SafeTx = { ...pay(), to: SAFE, value: 0n, data: '0x694e80c30000000000000000000000000000000000000000000000000000000000000001' };
    fake.wait(settings, [K2]);
    await state().open(ref);
    expect(await state().quoteSend(state().payments[0].hash)).toEqual({ ok: false, message: 'This cannot be sent from here.' });
    expect(await state().quoteSend(safeTxHash(CHAIN, SAFE, pay()))).toEqual({ ok: false, message: CHANGED });
  });

  it.each([
    ['execution reverted: GS026', 'The shared wallet would not accept this, so nothing was sent (GS026).'],
    ['execution reverted', 'The shared wallet would not accept this, so nothing was sent.'],
  ])('says the shared wallet\'s own word when it would not accept the sending (%s)', async (error, message) => {
    // With a guard, a revert with no code may be its no.
    fake.guard = OTHER;
    const hash = await ready();
    nodeSays((method, params) => (method === 'eth_call' && (params[0] as { gas?: string }).gas ? { error } : undefined));
    expect(await state().quoteSend(hash)).toEqual({ ok: false, message });
  });

  it.each([
    ['an owner who has signed', K1],
    ['an account that is no owner', STRANGER_KEY],
  ] as const)('sending is no signature of %s', async (_who, key) => {
    fake.wait(pay(), [K1, K2]);
    as(key);
    await state().open(ref);
    expect(await state().quoteSend(state().payments[0].hash)).toMatchObject({ ok: true, quote: { signsToo: false } });
  });

  it('tells nothing of a sending on the screen of another shared wallet, and follows it when its own is opened again', async () => {
    const quote = await quoted();
    fake.others[OTHER.toLowerCase()] = {};
    const go = hold((_url, init) => String(init?.body).includes('eth_sendRawTransaction'));
    const sending = state().send(quote);
    await soon();
    await state().open({ chainKey: 'base', address: OTHER });
    go();
    expect(await sending).toMatchObject({ ok: true });
    expect(state().sent).toEqual([]);
    await state().open(ref);
    expect(state().payments[0].sentTxid).toBeTruthy();
    expect(state().sent).toMatchObject([{ hash: quote.hash, kind: 'pending' }]);
  });

  it('tells nothing of how a sending ended on the screen of another shared wallet', async () => {
    const quote = await quoted();
    fake.others[OTHER.toLowerCase()] = {};
    const go = hold((_url, init) => String(init?.body).includes('eth_getTransactionReceipt'));
    await state().send(quote);
    fake.mine('success');
    await state().open({ chainKey: 'base', address: OTHER });
    go();
    await soon();
    expect(state().ref!.address).toBe(OTHER);
    expect(state().sent).toEqual([]);
  });

  it('asks the node nothing more about a sending once its shared wallet is closed', async () => {
    const quote = await quoted();
    vi.useFakeTimers();
    await state().send(quote);
    await vi.advanceTimersByTimeAsync(100);
    state().close();
    const made = watch();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(made).toEqual([]);
  });

  it('follows a sending once, however often the screen is read again', async () => {
    const quote = await quoted();
    vi.useFakeTimers();
    await state().send(quote);
    await state().refresh();
    await state().refresh();
    await vi.advanceTimersByTimeAsync(100);
    const made = watch();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(made.filter((r) => r.body.includes('eth_getTransactionReceipt'))).toHaveLength(1);
  });
});
