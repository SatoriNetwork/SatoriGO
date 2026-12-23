// One shared wallet's payments (store/safePayments.ts) over the real engine, with a stand-in for the node and for Safe's
// service behind fetch. The keys are made for this test.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

import { useLiveStore } from './liveStore';
import { resetEvmProvidersForTests } from './evmBalances';
import { resetUnansweredEvmSendsForTests } from './evmSend';
import { nextSafeNonce, useSafePayments, type SafeDraft } from './safePayments';
import { MemoryStorageAdapter, getStorage, setStorageForTests } from '../services/storage';
import { fakeSafe, O1, O2, O3, K1, K2, K3, SAFE, STRANGER_KEY, USDC, PAYEE, type FakeSafe } from '../test/fakeSafe';
import { safePayment, safeRejection, safeTxHash, signSafeTx, type SafeTx } from '../services/chain/evm/safe';
import { writeSafeShare } from '../services/chain/evm/safeShare';
import { privateKeyToEvmKey } from '../services/chain/evm';

const CHAIN = 8453;
const ETH = 10n ** 18n;
const ref = { chainKey: 'base', address: SAFE };
const state = () => useSafePayments.getState();
let fake: FakeSafe;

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
  resetEvmProvidersForTests();
  resetUnansweredEvmSendsForTests();
  signer.signedTyped = 0;
  signer.signedTx = 0;
  as(K1);
});

afterEach(() => {
  state().close();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** What a confirm step holds for `tx`, drawn now. */
function draft(tx: SafeTx): SafeDraft {
  return state().draft(tx)!;
}

const pay = (nonce = 0n, amount = ETH / 10n) => safePayment(PAYEE, amount, nonce);

/** Requests that `held` picks out wait until the returned function is called. */
function hold(held: (url: string, init?: RequestInit) => boolean) {
  const real = fake.fetch;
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
  const real = fake.fetch;
  vi.stubGlobal('fetch', (async (input: string, init?: RequestInit) => {
    if (!String(input).includes('api.safe.global') && lost(String(init?.body))) throw new TypeError('fetch failed');
    return real(input, init);
  }) as typeof fetch);
  resetEvmProvidersForTests();
}

describe('opening a shared wallet', () => {
  it('reads it from the chain and lists what waits, asking the service once', async () => {
    fake.wait(pay(), [K2]);
    await state().open(ref);
    expect(state().safe).toMatchObject({ threshold: 2, nonce: 0n, owners: [O1, O2, O3] });
    expect(state().holdings[0]).toEqual({ token: null, amount: ETH });
    expect(state().holdings[1]).toMatchObject({ token: { address: USDC, symbol: 'USDC', decimals: 6 }, amount: 5_000_000n });
    expect(state().payments).toHaveLength(1);
    expect(state().payments[0]).toMatchObject({ signed: [O2], unread: 0, onService: true, hashDiffers: false });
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

  it('counts only an owner’s signatures and says how many it could not check', async () => {
    fake.wait(pay(), [K2], { extra: [signSafeTx(CHAIN, SAFE, pay(), STRANGER_KEY)] });
    await state().open(ref);
    expect(state().payments[0]).toMatchObject({ signed: [O2], unread: 1 });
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
    expect(state().serviceNote).toMatch(/no more requests.*text or a QR code/);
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

  it('counts a signature the service lists that cannot be read here, a contract owner\'s, as not checked', async () => {
    const byContract = `0x${'00'.repeat(12)}${O3.slice(2).toLowerCase()}${'00'.repeat(31)}4100`;
    fake.wait(pay(), [K2], { extra: [byContract, signSafeTx(CHAIN, SAFE, pay(), STRANGER_KEY)] });
    await state().open(ref);
    expect(state().payments[0]).toMatchObject({ signed: [O2], unread: 2 });
  });

  it('numbers a new payment after those an owner has signed', async () => {
    fake.wait(pay(0n), [K2]);
    fake.wait(pay(40n), []);
    await state().open(ref);
    expect(nextSafeNonce(state().safe!, state().payments)).toBe(1n);
  });
});

describe('leaving for another shared wallet while one is at work', () => {
  const OTHER = '0x1111111111111111111111111111111111111111';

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

  it('refuses one for another wallet or with a used number', async () => {
    fake.nonce = 2n;
    await state().open(ref);
    const other = writeSafeShare('base', O3, pay(2n), []);
    expect(await state().take(other)).toMatchObject({ ok: false, message: expect.stringMatching(/another shared wallet/) });
    expect(await state().take(writeSafeShare('base', SAFE, pay(1n), []))).toMatchObject({ ok: false, message: expect.stringMatching(/already used/) });
    expect(await state().take('hello')).toMatchObject({ ok: false });
    expect(state().payments).toEqual([]);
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

  const kept = () => getStorage().get<unknown[]>(`safePayments:base:${SAFE.toLowerCase()}`);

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

  it('tries it again at the tap, and sends nothing then either', async () => {
    const hash = await ready();
    const quoted = await state().quoteSend(hash);
    if (!quoted.ok) throw new Error(quoted.message);
    fake.exec = false;
    expect(await state().send(quoted.quote)).toMatchObject({ ok: false });
    expect(signer.signedTx).toBe(0);
  });

  it('says why when too few have signed', async () => {
    as(STRANGER_KEY);
    const hash = await ready();
    expect(await state().quoteSend(hash)).toMatchObject({ ok: false, message: expect.stringMatching(/1 of 2/) });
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
});
