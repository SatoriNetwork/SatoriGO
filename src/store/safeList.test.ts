// The list of shared wallets and making one (store/safeList.ts) over the real engine, with a stand-in for the node and
// for Safe's service behind fetch. The keys are made for this test.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const signer = vi.hoisted(() => ({ key: null as Uint8Array | null, family: 'evm' }));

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
    signEvmTransaction(request: Parameters<typeof evm.signTx>[0]) {
      return evm.signTx(request, signer.key!);
    }
    lock() {}
  }
  return { LiveWalletService, BroadcastGatedError };
});

import { useLiveStore } from './liveStore';
import { resetEvmProvidersForTests } from './evmBalances';
import { resetUnansweredEvmSendsForTests } from './evmSend';
import { useSafeList, type NewSafeQuote } from './safeList';
import { MemoryStorageAdapter, getStorage, setStorageForTests } from '../services/storage';
import { fakeSafe, O1, O2, O3, K1, SAFE, STRANGER_KEY, PAYEE, type FakeSafe } from '../test/fakeSafe';
import { privateKeyToEvmKey } from '../services/chain/evm';

const ETH = 10n ** 18n;
const SECOND = '0x90F79bf6EB2c4f870365E785982E1f101E93b906';
const THIRD = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
/** O2 with the capital of one letter changed. */
const TYPO = O2.replace(/[a-fA-F]/, (c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()));
const state = () => useSafeList.getState();
let fake: FakeSafe;

function as(key: Uint8Array) {
  signer.key = key;
  signer.family = 'evm';
  useLiveStore.setState({ address: privateKeyToEvmKey(key).address, activeWalletId: 'w1' });
}

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
  fake = fakeSafe();
  vi.stubGlobal('fetch', fake.fetch);
  resetEvmProvidersForTests();
  resetUnansweredEvmSendsForTests();
  as(K1);
});

afterEach(() => {
  state().close();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const addresses = () => state().rows.map((r) => r.address);
const owners = () => fake.service.filter((r) => r.url.includes('/owners/'));

/** Read an address and put it on the list, as the add screen does. */
async function add(address: string, name = '') {
  const found = await state().check(address);
  if (!found.ok) throw new Error(found.message);
  await state().add(found.found, name);
}

async function reopen() {
  state().close();
  await state().open('base');
}

describe('the list', () => {
  it('shows what the service names and the chain says is mine, asking the service once', async () => {
    fake.others[SECOND.toLowerCase()] = { owners: [O2, O3] };
    // Named by the service: one the chain says is not mine, and one with nothing there.
    fake.owned = [SAFE, SECOND, THIRD];
    await state().open('base');
    expect(state().rows).toEqual([
      { address: SAFE, name: null, added: false, owner: true, threshold: 2, owners: 3, checked: true, warnings: [] },
    ]);
    expect(state()).toMatchObject({ loading: false, note: null, unchecked: 0, problem: null });
    expect(owners()).toHaveLength(1);
    expect(owners()[0].url).toContain(`/tx-service/base/api/v2/owners/${O1}/safes/`);
  });

  it('never asks the service again by itself, and once more on a refresh', async () => {
    vi.useFakeTimers();
    fake.owned = [SAFE];
    await state().open('base');
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(owners()).toHaveLength(1);
    await state().refresh();
    expect(owners()).toHaveLength(2);
    expect(addresses()).toEqual([SAFE]);
  });

  it.each([
    [429, /no more requests/],
    [503, /did not answer/],
  ])('shows what this phone knows when the service answers %i, and says why', async (status, words) => {
    fake.owned = [SAFE];
    await state().open('base');
    fake.down = status;
    await reopen();
    expect(addresses()).toEqual([SAFE]);
    expect(state().note).toMatch(words);
  });

  it('keeps what it knew when the network cannot be read, as unchecked, and counts what it cannot check', async () => {
    fake.owned = [SAFE];
    await state().open('base');
    fake.owned = [SAFE, SECOND];
    fake.nodeDown = true;
    await reopen();
    expect(state().rows).toEqual([
      { address: SAFE, name: null, added: false, owner: true, threshold: 2, owners: 3, checked: false, warnings: [] },
    ]);
    expect(state().unchecked).toBe(1);
  });

  it('drops one it found once the chain says this account is no owner of it', async () => {
    fake.owned = [SAFE];
    await state().open('base');
    fake.owners = [O2, O3];
    await reopen();
    expect(state().rows).toEqual([]);
    fake.nodeDown = true;
    await reopen();
    expect(state().rows).toEqual([]);
  });

  it('takes out of storage, not only off the screen, one it only found that is no longer this account’s', async () => {
    fake.owned = [SAFE];
    await state().open('base');
    expect(await getStorage().get('safeList:base')).toHaveLength(1);
    fake.owners = [O2, O3];
    await state().refresh();
    expect(await getStorage().get('safeList:base')).toBeFalsy();
  });

  it('shows another account only what it owns, and what was added by hand as watched', async () => {
    fake.others[SECOND.toLowerCase()] = { owners: [O1], threshold: 1 };
    fake.owned = [SAFE];
    await state().open('base');
    await add(SECOND, 'Family');
    expect(addresses()).toEqual([SAFE, SECOND]);
    as(STRANGER_KEY);
    fake.owned = [];
    await reopen();
    expect(state().rows).toEqual([
      { address: SECOND, name: 'Family', added: true, owner: false, threshold: 1, owners: 1, checked: true, warnings: [] },
    ]);
  });

  it('keeps one for the account that owns it when the service names it to another', async () => {
    fake.owned = [SAFE];
    await state().open('base');
    as(STRANGER_KEY);
    await reopen();
    expect(state().rows).toEqual([]);
    as(K1);
    fake.down = 503;
    await reopen();
    expect(addresses()).toEqual([SAFE]);
  });

  it('does not call one its own that only the service names, until the person keeps it', async () => {
    // Anyone can make one that names this account: the chain says owner, and the service lists it.
    fake.others[SECOND.toLowerCase()] = { owners: [O1, PAYEE], threshold: 1 };
    fake.owned = [SECOND];
    await state().open('base');
    expect(state().rows).toMatchObject([{ address: SECOND, added: false, owner: true, threshold: 1, owners: 2 }]);
    expect(await state().check(SECOND)).toMatchObject({ found: { listed: false } });
    await state().keep(SECOND);
    expect(state().rows).toMatchObject([{ address: SECOND, added: true }]);
    expect(await state().check(SECOND)).toMatchObject({ found: { listed: true } });
    // Kept on this phone: it stands when the service is down, and for another account.
    fake.down = 503;
    as(STRANGER_KEY);
    await reopen();
    expect(state().rows).toMatchObject([{ address: SECOND, added: true, owner: false }]);
  });

  it('calls one its own once it is added by its address, though the service found it first', async () => {
    fake.owned = [SAFE];
    await state().open('base');
    expect(state().rows).toMatchObject([{ address: SAFE, added: false }]);
    await add(SAFE, 'Family');
    expect(state().rows).toMatchObject([{ address: SAFE, name: 'Family', added: true }]);
  });

  it('keeps nothing that is not on the list', async () => {
    await state().open('base');
    await state().keep(SECOND);
    expect(state().rows).toEqual([]);
    expect(await getStorage().get('safeList:base')).toBeFalsy();
  });

  it('says what can spend without the owners, what can refuse them, and what it cannot sign for', async () => {
    fake.owned = [SAFE];
    fake.modules = [PAYEE];
    fake.guard = PAYEE;
    fake.handler = PAYEE;
    fake.singleton = PAYEE;
    await state().open('base');
    expect(state().rows[0].warnings).toEqual(['too-old', 'module', 'guard', 'handler']);
  });

  it('stops loading and says so when this phone cannot keep what it read, and can be asked again', async () => {
    class Full extends MemoryStorageAdapter {
      async set(): Promise<void> {
        throw new Error('quota');
      }
    }
    setStorageForTests(new Full());
    fake.owned = [SAFE];
    await state().open('base');
    expect(state()).toMatchObject({ loading: false, problem: expect.stringMatching(/could not keep/) });
    setStorageForTests(new MemoryStorageAdapter());
    await state().refresh();
    expect(state()).toMatchObject({ loading: false, problem: null });
    expect(addresses()).toEqual([SAFE]);
  });

  it('does not call one checked that the network did not answer for on a refresh', async () => {
    fake.owned = [SAFE];
    fake.modules = [PAYEE];
    await state().open('base');
    expect(state().rows).toMatchObject([{ address: SAFE, checked: true, warnings: ['module'] }]);
    fake.nodeDown = true;
    await state().refresh();
    expect(state().rows).toMatchObject([{ address: SAFE, checked: false, warnings: [] }]);
    fake.nodeDown = false;
    await state().refresh();
    expect(state().rows).toMatchObject([{ address: SAFE, checked: true, warnings: ['module'] }]);
  });

  it('says the list is not whole when the service holds more than it gave', async () => {
    const real = fetch;
    vi.stubGlobal('fetch', (async (input: string, init?: RequestInit) =>
      String(input).includes('/owners/')
        ? new Response(JSON.stringify({ count: 2, next: null, results: [{ address: SAFE }] }))
        : real(input, init)) as typeof fetch);
    await state().open('base');
    expect(addresses()).toEqual([SAFE]);
    expect(state().partial).toBe(true);
  });

  it('says the list is not whole when a row the service gave cannot be read', async () => {
    fake.owned = [SAFE, 'not an address'];
    await state().open('base');
    expect(addresses()).toEqual([SAFE]);
    expect(state().partial).toBe(true);
  });

  it('sets no note from an answer that comes for a list that was left', async () => {
    const real = fetch;
    let answer!: () => void;
    const held = new Promise<void>((resolve) => (answer = resolve));
    let asked = false;
    vi.stubGlobal('fetch', (async (input: string, init?: RequestInit) => {
      if (!String(input).includes('/tx-service/base/')) return real(input, init);
      asked = true;
      await held;
      return new Response('{}', { status: 503 });
    }) as typeof fetch);
    const left = state().open('base');
    await vi.waitFor(() => expect(asked).toBe(true));
    // Over to another network before Base's answer.
    await state().open('ethereum');
    answer();
    await left;
    expect(state()).toMatchObject({ chainKey: 'ethereum', note: null });
  });

  it('does nothing on a refresh while it is still loading', async () => {
    fake.owned = [SAFE];
    const opening = state().open('base');
    await state().refresh();
    await opening;
    expect(owners()).toHaveLength(1);
  });

  it('says when there are no shared wallets on the network', async () => {
    await state().open('epix');
    expect(state().problem).toMatch(/not on this network/);
    expect(fake.service).toEqual([]);
  });
});

describe('adding by address', () => {
  beforeEach(async () => {
    await state().open('base');
  });

  it.each([
    ['not an address', '0x12', /not an address/],
    ['a typo in its capitals, as that', SAFE.replace('e', 'E'), /^That address has a typo: its capital letters do not add up/],
    ['a typo in its capitals after Safe’s prefix, as that', `base:${SAFE.replace('e', 'E')}`, /^That address has a typo/],
    ['nothing there', THIRD, /^There is no shared wallet at this address on Base\. If it is on another network, switch to that network first\.$/],
    ['another network’s prefix', `eth:${SAFE}`, /another network/],
  ])('refuses %s', async (_what, text, words) => {
    expect(await state().check(text)).toEqual({ ok: false, message: expect.stringMatching(words) });
  });

  it('refuses a contract that is not a shared wallet', async () => {
    fake.others[SECOND.toLowerCase()] = { code: '0x6001600101' };
    expect(await state().check(SECOND)).toEqual({ ok: false, message: expect.stringMatching(/not a shared wallet/) });
  });

  it('says so when the network cannot be read', async () => {
    fake.nodeDown = true;
    expect(await state().check(SAFE)).toEqual({ ok: false, message: expect.stringMatching(/could not be read/) });
  });

  it('takes the address as Safe’s own app copies it, and says what is there before it is added', async () => {
    fake.modules = [PAYEE];
    expect(await state().check(` base:${SAFE.toLowerCase()} `)).toEqual({
      ok: true,
      found: { chainKey: 'base', address: SAFE, owner: true, ownerList: [O1, O2, O3], threshold: 2, warnings: ['module'], listed: false },
    });
    expect(state().rows).toEqual([]);
  });

  it('keeps the name on the phone, and lets it be changed', async () => {
    await add(SAFE, '  Family  ');
    await reopen();
    expect(state().rows[0].name).toBe('Family');
    await state().rename(SAFE, 'Home');
    await reopen();
    expect(state().rows[0].name).toBe('Home');
    expect((await state().check(SAFE))).toMatchObject({ found: { listed: true } });
  });

  it('cuts a name longer than 40 to its first 40', async () => {
    await add(SAFE, `  ${'a'.repeat(40)}bcd`);
    expect(state().rows[0].name).toBe('a'.repeat(40));
  });

  it('keeps one just added when a refresh writes the list at the same moment', async () => {
    fake.others[SECOND.toLowerCase()] = { owners: [O1], threshold: 1 };
    await add(SECOND);
    const found = await state().check(SAFE);
    if (!found.ok) throw new Error(found.message);
    // The refresh's write of the list is held, so the add's starts while it is under way.
    const storage = getStorage();
    const write = storage.set.bind(storage);
    let letGo!: () => void;
    const held = new Promise<void>((done) => (letGo = done));
    let writing = false;
    vi.spyOn(storage, 'set').mockImplementation(async (key, value) => {
      if (key === 'safeList:base' && !writing) {
        writing = true;
        await held;
      }
      await write(key, value);
    });
    const refreshing = state().refresh();
    await vi.waitFor(() => expect(writing).toBe(true));
    const adding = state().add(found.found, 'Family');
    // As far as it can get with the other not done.
    await new Promise((done) => setTimeout(done));
    letGo();
    await Promise.all([refreshing, adding]);
    expect(await getStorage().get('safeList:base')).toMatchObject([{ address: SECOND }, { address: SAFE, name: 'Family' }]);
    expect(addresses()).toEqual([SECOND, SAFE]);
  });

  it('keeps the old name when one is added again with none', async () => {
    await add(SAFE, 'Family');
    await add(SAFE, '  ');
    expect(state().rows[0].name).toBe('Family');
  });

  it('remembers that one was taken off when this account is dropped as owner and put back', async () => {
    fake.owned = [SAFE];
    await reopen();
    await state().remove(SAFE);
    fake.owners = [O2, O3];
    await reopen();
    fake.owners = [O1, O2, O3];
    await reopen();
    expect(state().rows).toEqual([]);
  });

  it('takes one off the list for good, though the service still names it, until it is added again', async () => {
    fake.owned = [SAFE];
    await reopen();
    await state().remove(SAFE);
    expect(state().rows).toEqual([]);
    await reopen();
    expect(state().rows).toEqual([]);
    await add(SAFE);
    expect(addresses()).toEqual([SAFE]);
  });

  it('says how many must sign, and whether this account is an owner, as the chain last said, not as it was kept', async () => {
    await add(SAFE);
    fake.owners = [O2, O3];
    fake.threshold = 1;
    // Looked up again, which keeps nothing; the row is drawn again when its name is changed.
    await state().check(SAFE);
    await state().rename(SAFE, 'Home');
    expect(await getStorage().get('safeList:base')).toMatchObject([{ owners: [O1, O2, O3], threshold: 2 }]);
    expect(state().rows).toMatchObject([{ name: 'Home', threshold: 1, owners: 2, owner: false }]);
  });

  it('keeps the owners and the threshold the chain says now, in place of those it had', async () => {
    await add(SAFE, 'Home');
    fake.owners = [O1, O2];
    fake.threshold = 1;
    await state().refresh();
    expect(await getStorage().get('safeList:base')).toEqual([{ address: SAFE, name: 'Home', added: true, owners: [O1, O2], threshold: 1 }]);
  });
});

describe('making one', () => {
  beforeEach(async () => {
    await state().open('base');
  });

  async function quoted(list = [O1, O2], threshold = 2) {
    const got = await state().quote(list, threshold);
    if (!got.ok) throw new Error(got.message);
    return got.quote;
  }
  const kept = () => getStorage().get<Array<{ txid: string; at?: number }>>('safeNew');

  it('prices it from the chain before anything is sent', async () => {
    const quote = await quoted();
    expect(quote).toMatchObject({ chainKey: 'base', account: O1, owners: [O1, O2], threshold: 2 });
    expect(quote.plan.quote.maxTotal).toBeGreaterThan(0n);
    expect(quote.plan.shortfall).toBeNull();
    expect(fake.broadcast).toEqual([]);
  });

  it.each([
    ['no owner', [], 1, /Add at least one owner/],
    ['a wrong address', ['0x12'], 1, /not an address/],
    ['an owner with a typo in its capitals, which it names', [O1, TYPO], 2, new RegExp(`${TYPO}\\. Take it off`)],
    ['one owner twice', [O1, O1.toLowerCase()], 1, /twice/],
    ['more signatures than owners', [O1], 2, /must sign/],
  ])('prices nothing for %s', async (_what, list, threshold, words) => {
    expect(await state().quote(list, threshold)).toEqual({ ok: false, message: expect.stringMatching(words) });
  });

  it('prices nothing with no Ethereum-type account, and says so', async () => {
    signer.family = 'utxo';
    expect(await state().quote([O1, O2], 2)).toEqual({ ok: false, message: 'Switch to an Ethereum-type account of yours first.' });
  });

  it.each<[string, (plan: NewSafeQuote['plan']) => NewSafeQuote['plan'], RegExp]>([
    [
      'a price per gas above the ceiling',
      (plan) => ({ ...plan, unsigned: { ...plan.unsigned, fee: { type: 'eip1559', maxFeePerGas: 51_000_000_000n, maxPriorityFeePerGas: 1n } } }),
      /^Refusing to sign: .* ceiling of/,
    ],
    [
      'a total above the cap',
      (plan) => ({ ...plan, quote: { ...plan.quote, maxTotal: 5_000_000_000_000_001n } }),
      /^Refusing to sign: .* cap of/,
    ],
  ])('sends nothing for a plan with %s, though the plan does not say so itself', async (_what, over, words) => {
    const quote = await quoted();
    const got = await state().make({ ...quote, plan: { ...over(quote.plan), capRefusal: null } }, '');
    expect(got).toEqual({ ok: false, message: expect.stringMatching(words) });
    expect(fake.broadcast).toEqual([]);
    expect((await kept()) ?? []).toEqual([]);
  });

  it('says in plain words that the network could not be reached when pricing, with no server\'s address', async () => {
    fake.nodeDown = true;
    expect(await state().quote([O1, O2], 2)).toEqual({ ok: false, message: 'Base could not be reached. Check your connection and try again.' });
  });

  it('keeps the node\'s own words when it answers the pricing with an error', async () => {
    const real = fake.fetch;
    vi.stubGlobal('fetch', (async (input: string, init?: RequestInit) => {
      const body = String(init?.body);
      if (!body.includes('"eth_getBalance"')) return real(input, init);
      const { id } = JSON.parse(body) as { id: number };
      return new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: 'the node is busy' } }), { status: 200 });
    }) as typeof fetch);
    resetEvmProvidersForTests();
    expect(await state().quote([O1, O2], 2)).toEqual({ ok: false, message: expect.stringContaining('the node is busy') });
  });

  it('says in plain words that the network was not there when making, and keeps nothing as sent', async () => {
    const quote = await quoted();
    fake.nodeDown = true;
    const got = await state().make(quote, 'Family');
    expect(got).toEqual({ ok: false, message: expect.stringMatching(/unreachable|could not be reached/) });
    expect(JSON.stringify(got)).not.toContain('http');
    expect(fake.broadcast).toEqual([]);
    expect((await kept()) ?? []).toEqual([]);
    expect(state().making).toEqual([]);
  });

  it('says when the fee cannot be paid, and does not send', async () => {
    fake.balance = ETH;
    const quote = await quoted();
    const got = await state().make({ ...quote, plan: { ...quote.plan, shortfall: 'Not enough ETH.' } }, '');
    expect(got).toEqual({ ok: false, message: 'Not enough ETH.' });
    expect(fake.broadcast).toEqual([]);
    expect((await kept()) ?? []).toEqual([]);
  });

  it('refuses to send once the account is another', async () => {
    const quote = await quoted();
    as(STRANGER_KEY);
    expect(await state().make(quote, '')).toMatchObject({ ok: false });
    expect(fake.broadcast).toEqual([]);
  });

  it('sends nothing, and leaves no making on the list, when the account changes while the node is asked for the nonce', async () => {
    const quote = await quoted();
    const real = fake.fetch;
    vi.stubGlobal('fetch', (async (input: string, init?: RequestInit) => {
      if (String(init?.body).includes('"eth_getTransactionCount"')) signer.key = STRANGER_KEY;
      return real(input, init);
    }) as typeof fetch);
    resetEvmProvidersForTests();
    expect(await state().make(quote, 'Family')).toEqual({ ok: false, message: 'The account changed since this was reviewed. Nothing was sent.' });
    expect(fake.broadcast).toEqual([]);
    expect((await kept()) ?? []).toEqual([]);
  });

  it('keeps what was asked and the transaction before the node answers, and finds it after the app was closed', async () => {
    fake.silent = 'hang';
    const quote = await quoted();
    void state().make(quote, 'Family');
    await vi.waitFor(async () => expect(await kept()).toHaveLength(1));
    expect(await kept()).toMatchObject([{ chainKey: 'base', address: quote.address, owners: [O1, O2], threshold: 2, name: 'Family' }]);
    expect((await kept())![0].txid).toMatch(/^0x[0-9a-f]{64}$/);
    // Closed, and opened again once it is mined.
    fake.silent = null;
    fake.receipt = 'success';
    await reopen();
    await vi.waitFor(() => expect(state().making[0]?.kind).toBe('made'));
    expect(state().making[0]).toMatchObject({ address: quote.address, name: 'Family', network: 'Base' });
    await vi.waitFor(() => expect(state().rows).toMatchObject([{ address: quote.address, name: 'Family', added: true, owner: true, threshold: 2 }]));
  });

  it('keeps the name and keeps it on the list when the service names it too', async () => {
    fake.silent = 'hang';
    const quote = await quoted([O2, O3], 2);
    void state().make(quote, 'Family');
    await vi.waitFor(async () => expect(await kept()).toHaveLength(1));
    fake.silent = null;
    fake.receipt = 'success';
    fake.owned = [quote.address];
    await reopen();
    await vi.waitFor(() => expect(state().making[0]?.kind).toBe('made'));
    await vi.waitFor(() => expect(state().rows).toMatchObject([{ address: quote.address, name: 'Family', added: true, owner: false }]));
    expect(state().rows).toHaveLength(1);
  });

  it('is pending until the chain has made it, and made only when read back as asked', async () => {
    const got = await state().make(await quoted(), '');
    expect(got).toEqual({ ok: true, note: null });
    // No address to pay into before it is there.
    await vi.waitFor(() => expect(state().making).toMatchObject([{ kind: 'pending', late: false, address: null }]));
    expect(state().rows).toEqual([]);
    fake.receipt = 'success';
    await vi.waitFor(() => expect(state().making[0].kind).toBe('made'), { timeout: 8_000 });
    await vi.waitFor(() => expect(state().rows).toHaveLength(1));
  });

  it('says the address the chain made it at and read back, never the one worked out beforehand', async () => {
    fake.receipt = 'success';
    const quote = await quoted();
    // The factory's answer beforehand was wrong.
    await state().make({ ...quote, address: THIRD }, 'Family');
    await vi.waitFor(() => expect(state().making[0]?.kind).toBe('made'), { timeout: 8_000 });
    expect(state().making[0].address).toBe(quote.address);
    expect(addresses()).toEqual([quote.address]);
    await reopen();
    await vi.waitFor(() => expect(state().making[0]?.kind).toBe('made'));
    expect(state().making[0].address).toBe(quote.address);
  });

  it('says a different one was made, and does not list it', async () => {
    fake.receipt = 'success';
    fake.madeAs = { threshold: 1 };
    await state().make(await quoted(), '');
    await vi.waitFor(() => expect(state().making[0]?.kind).toBe('wrong'));
    expect(state().making[0].address).toBeNull();
    expect(state().rows).toEqual([]);
  });

  it('says it was not made when the transaction failed', async () => {
    fake.receipt = 'reverted';
    await state().make(await quoted(), '');
    await vi.waitFor(() => expect(state().making[0]?.kind).toBe('failed'));
    expect(state().making[0].address).toBeNull();
    await reopen();
    await vi.waitFor(() => expect(state().making[0]?.kind).toBe('failed'));
    await state().dismiss(state().making[0].txid);
    expect(state().making).toEqual([]);
    await reopen();
    expect(state().making).toEqual([]);
  });

  it('goes on saying one was made after its owners change', async () => {
    fake.receipt = 'success';
    const quote = await quoted();
    await state().make(quote, '');
    await vi.waitFor(() => expect(state().making[0]?.kind).toBe('made'));
    fake.others[quote.address.toLowerCase()].threshold = 1;
    await reopen();
    await vi.waitFor(() => expect(state().making[0]?.kind).toBe('made'));
  });

  it('does not put back one that was taken off the list after it was made', async () => {
    fake.receipt = 'success';
    await state().make(await quoted(), '');
    await vi.waitFor(() => expect(state().rows).toHaveLength(1));
    await state().remove(state().rows[0].address);
    await reopen();
    await vi.waitFor(() => expect(state().making[0]?.kind).toBe('made'));
    expect(state().rows).toEqual([]);
  });

  it('does not read one made on another network into this network’s list, though the address is the same', async () => {
    vi.useFakeTimers();
    // BNB Chain has a node of its own, which says which chain it is.
    const bnb = fakeSafe();
    const base = fetch;
    vi.stubGlobal('fetch', (async (input: string, init?: RequestInit) => {
      if (!String(input).includes('bsc')) return base(input, init);
      const { id, method } = JSON.parse(String(init?.body)) as { id?: number; method?: string };
      if (method === 'eth_chainId') return new Response(JSON.stringify({ jsonrpc: '2.0', id, result: '0x38' }));
      return bnb.fetch(input, init);
    }) as typeof fetch);
    resetEvmProvidersForTests();
    await state().open('bsc');
    const quote = await quoted([O1, O2, O3], 2);
    await state().make(quote, '');
    // Over to Base before it is made. What Base has at the very same address is another wallet, 1 of 2.
    fake.others[quote.address.toLowerCase()] = { owners: [O1, O2], threshold: 1 };
    await state().open('base');
    await add(quote.address, 'Family');
    bnb.receipt = 'success';
    await vi.advanceTimersByTimeAsync(4_000);
    expect(state().making).toMatchObject([{ kind: 'made', network: 'BNB Chain' }]);
    expect(await getStorage().get('safeList:bsc')).toMatchObject([{ address: quote.address, owners: [O1, O2, O3], threshold: 2 }]);
    expect(state().rows).toMatchObject([{ address: quote.address, name: 'Family', threshold: 1, owners: 2 }]);
  });

  it('forgets one the node refused, and says why', async () => {
    fake.refuse = 'insufficient funds for gas';
    const got = await state().make(await quoted(), '');
    expect(got).toEqual({ ok: false, message: expect.stringMatching(/rejected.*insufficient funds/) });
    expect((await kept()) ?? []).toEqual([]);
    expect(state().making).toEqual([]);
  });

  it('follows one whose sending got no answer, and says in its own words that it may be on its way', async () => {
    fake.silent = 'lost';
    const got = await state().make(await quoted(), '');
    expect(got).toEqual({ ok: true, note: expect.stringMatching(/not known yet whether it went.*looked for here/) });
    // The send path's words for this are for a screen with its button still there.
    expect(got).not.toMatchObject({ note: expect.stringMatching(/Press again/) });
    expect(await kept()).toHaveLength(1);
  });

  it('follows the one transaction when the same one is asked for again after its answer was lost', async () => {
    fake.silent = 'lost';
    const quote = await quoted();
    await state().make(quote, 'Family');
    fake.silent = null;
    // Nothing is signed this time: the node is handed the same bytes, and has them.
    expect(await state().make(quote, 'Family')).toEqual({ ok: true, note: null });
    expect(new Set(fake.broadcast).size).toBe(1);
    expect(await kept()).toHaveLength(1);
    const { txid } = (await kept())![0];
    expect(txid).toMatch(/^0x[0-9a-f]{64}$/);
    // Once it is made, it is the only one that was ever followed.
    fake.receipt = 'success';
    await vi.waitFor(() => expect(state().rows).toHaveLength(1), { timeout: 8_000 });
    await vi.waitFor(() => expect(state().making).toMatchObject([{ kind: 'made', txid }]));
    expect(state().making).toHaveLength(1);
  });

  it('is late at once when the list is opened again more than five minutes after it was sent, and stays late on a refresh', async () => {
    vi.useFakeTimers();
    const sent = Date.now();
    await state().make(await quoted(), '');
    expect(await kept()).toMatchObject([{ at: sent }]);
    // The wallet locked itself, or the app was closed: the list went, and comes back six minutes after the sending.
    state().close();
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    await state().open('base');
    await vi.advanceTimersByTimeAsync(0);
    expect(state().making).toMatchObject([{ kind: 'pending', late: true }]);
    await state().refresh();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(state().making).toMatchObject([{ kind: 'pending', late: true }]);
    expect(await kept()).toMatchObject([{ at: sent }]);
    // Looked at again, it is found once it is there.
    fake.receipt = 'success';
    await state().refresh();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(state().making[0].kind).toBe('made');
  });

  it('says one is late before the node has answered, when the list is opened again', async () => {
    vi.useFakeTimers();
    await state().make(await quoted(), '');
    state().close();
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    // The node never answers: the provider made while it did is dropped, or it would still be answered.
    vi.stubGlobal('fetch', () => new Promise<Response>(() => {}));
    resetEvmProvidersForTests();
    void state().open('base');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(state().making).toMatchObject([{ kind: 'pending', late: true }]);
  });

  /** One that was sent and kept, so that only the list follows it. */
  async function keepOne() {
    const txid = `0x${'1'.repeat(64)}`;
    await getStorage().set('safeNew', [{ chainKey: 'base', txid, address: THIRD, owners: [O1, O2], threshold: 2, at: Date.now() }]);
    return txid;
  }

  it('follows a pending one once, however often the list is refreshed', async () => {
    vi.useFakeTimers();
    await keepOne();
    const real = fetch;
    let looks = 0;
    vi.stubGlobal('fetch', (async (input: string, init?: RequestInit) => {
      if (String(init?.body).includes('eth_getTransactionReceipt')) looks++;
      return real(input, init);
    }) as typeof fetch);
    resetEvmProvidersForTests();
    await state().open('base');
    await state().refresh();
    await state().refresh();
    await vi.advanceTimersByTimeAsync(100);
    looks = 0;
    await vi.advanceTimersByTimeAsync(9_000);
    // One look every three seconds.
    expect(looks).toBe(3);
  });

  it('asks the node nothing more about a new one once the list is closed', async () => {
    vi.useFakeTimers();
    await keepOne();
    await state().open('base');
    await vi.advanceTimersByTimeAsync(100);
    expect(state().making).toMatchObject([{ kind: 'pending', late: false }]);
    state().close();
    // Every request from here on, by a provider made after the stub.
    const real = fetch;
    const asked: string[] = [];
    vi.stubGlobal('fetch', (async (input: string, init?: RequestInit) => {
      asked.push(String(input));
      return real(input, init);
    }) as typeof fetch);
    resetEvmProvidersForTests();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(asked).toEqual([]);
  });

  it('does not bring back one that was dismissed before the next look', async () => {
    vi.useFakeTimers();
    const txid = await keepOne();
    await state().open('base');
    await vi.advanceTimersByTimeAsync(100);
    expect(state().making).toMatchObject([{ kind: 'pending', late: false }]);
    await state().dismiss(txid);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(state().making).toEqual([]);
  });

  it('does not bring back one that was dismissed while the node was still answering', async () => {
    vi.useFakeTimers();
    const txid = await keepOne();
    const real = fetch;
    let answer!: () => void;
    const held = new Promise<void>((resolve) => (answer = resolve));
    vi.stubGlobal('fetch', (async (input: string, init?: RequestInit) => {
      await held;
      return real(input, init);
    }) as typeof fetch);
    resetEvmProvidersForTests();
    void state().open('base');
    await vi.advanceTimersByTimeAsync(100);
    expect(state().making).toMatchObject([{ kind: 'pending', late: false }]);
    await state().dismiss(txid);
    answer();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(state().making).toEqual([]);
  });

  it('times the one transaction from its first sending when the same one is asked for again', async () => {
    vi.useFakeTimers();
    fake.silent = 'lost';
    const quote = await quoted();
    await state().make(quote, '');
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    expect(state().making).toMatchObject([{ kind: 'pending', late: true }]);
    fake.silent = null;
    expect(await state().make(quote, '')).toEqual({ ok: true, note: null });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(state().making).toMatchObject([{ kind: 'pending', late: true }]);
  });

  it('takes one that was kept without the time of its sending as late', async () => {
    await getStorage().set('safeNew', [{ chainKey: 'base', txid: `0x${'1'.repeat(64)}`, address: THIRD, owners: [O1, O2], threshold: 2 }]);
    await reopen();
    await vi.waitFor(() => expect(state().making).toMatchObject([{ kind: 'pending', late: true }]));
  });

  it('stops looking after five minutes, says so, and looks again on a refresh', async () => {
    vi.useFakeTimers();
    await state().make(await quoted(), '');
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    expect(state().making).toMatchObject([{ kind: 'pending', late: true }]);
    fake.receipt = 'success';
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    expect(state().making[0].kind).toBe('pending');
    await state().refresh();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(state().making[0].kind).toBe('made');
  });
});
