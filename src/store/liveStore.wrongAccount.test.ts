/**
 * An EVM review answered after another account was opened. The signature is checked against the
 * account reviewed (broadcastEvmPlan); this is the review itself, which must stay the open account's.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/** The next EVM review waits on this: a node that is slow for one of them. */
const node = vi.hoisted(() => ({ hold: null as Promise<void> | null }));

async function slowNode(): Promise<void> {
  const held = node.hold;
  node.hold = null;
  if (held) await held;
}

vi.mock('../services/chain/engine', async (original) => ({
  ...(await original<typeof import('../services/chain/engine')>()),
  loadEvmModules: async () => await import('../services/chain/evm'),
}));
// What a review holds that matters here is whose it is and who is paid.
vi.mock('./evmSend', async (original) => ({
  ...(await original<typeof import('./evmSend')>()),
  buildEvmSendPlan: async (a: { chain: { key: string }; from: string; input: { to: string } }) => {
    await slowNode();
    return { chainKey: a.chain.key, from: a.from, to: a.input.to };
  },
}));
vi.mock('./evmStaking', async (original) => ({
  ...(await original<typeof import('./evmStaking')>()),
  buildEvmStakePlan: async (a: { chain: { key: string }; from: string }) => {
    await slowNode();
    return { chainKey: a.chain.key, from: a.from };
  },
}));
vi.mock('./nebSend', async (original) => ({
  ...(await original<typeof import('./nebSend')>()),
  buildNebSendPlan: async (_: unknown, input: { to: string }) => {
    await slowNode();
    return { to: input.to };
  },
}));
vi.mock('./nebBalances', async (original) => ({
  ...(await original<typeof import('./nebBalances')>()),
  nebRpcClient: () => ({}),
}));

import { MemoryStorageAdapter, setStorageForTests } from '../services/storage';
import { resetEvmProvidersForTests } from './evmBalances';

class NoNetWebSocket {
  static readonly OPEN = 1;
  constructor() {
    throw new Error('no network in unit tests');
  }
}

// Words published by BIP39 itself.
const PHRASE_A = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const PHRASE_B = 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above';
const PW = 'password123';

let mod: typeof import('./liveStore');
const state = () => mod.useLiveStore.getState();

beforeAll(async () => {
  (globalThis as { WebSocket?: unknown }).WebSocket = NoNetWebSocket;
  mod = await import('./liveStore');
});

beforeEach(async () => {
  node.hold = null;
  setStorageForTests(new MemoryStorageAdapter());
  resetEvmProvidersForTests();
  vi.stubGlobal('fetch', async () => {
    throw new Error('no network in unit tests');
  });
  await state().resetLiveWallet();
  await state().init();
  for (let i = 0; i < 50 && state().evm.chains.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
});

afterEach(() => {
  state().stopAutoRefresh();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function add(phrase: string, name: string, network = 'mainnet'): Promise<string> {
  await state().importWallet(phrase, PW, name, network as 'mainnet');
  await state().loadWallets();
  return state().activeWalletId!;
}

async function open(id: string): Promise<void> {
  await state().switchWallet(id);
  if (state().phase !== 'ready') expect(await state().unlock(PW)).toBe(true);
}

describe('an EVM review answered after another account was opened', () => {
  async function twoAccounts(network: string) {
    const a = await add(PHRASE_A, 'Alpha', network);
    const b = await add(PHRASE_B, 'Beta', network);
    await open(a);
    let answer!: () => void;
    node.hold = new Promise<void>((resolve) => (answer = resolve));
    return { b, answer: () => answer() };
  }
  const started = () => vi.waitFor(() => expect(node.hold).toBeNull());

  it('does not replace the send under review (confirmEvmSend checks only its chain)', async () => {
    const { b, answer } = await twoAccounts('evm:base');
    const slow = state().quoteEvmSend({ to: '0x1111111111111111111111111111111111111111' } as never);
    await started();
    await open(b);
    await state().quoteEvmSend({ to: '0x2222222222222222222222222222222222222222' } as never);

    answer();
    await slow;

    expect(state().evmSend).toMatchObject({ from: state().address, to: '0x2222222222222222222222222222222222222222' });
  });

  it('does not replace the staking action under review (confirmEvmStake checks only its chain)', async () => {
    const { b, answer } = await twoAccounts('evm:epix');
    const slow = state().planEvmStake({} as never);
    await started();
    await open(b);
    await state().planEvmStake({} as never);

    answer();
    await slow;

    expect(state().evmStaking.plan?.from).toBe(state().address);
  });
});

describe.each([
  {
    what: 'a send',
    network: 'evm:base',
    other: 'epix',
    ask: () => state().quoteEvmSend({ to: '0x1111111111111111111111111111111111111111' } as never),
    shown: () => state().evmSend,
    leave: () => state().clearEvmSend(),
  },
  {
    what: 'a staking action',
    network: 'evm:epix',
    other: 'base',
    ask: () => state().planEvmStake({} as never),
    shown: () => state().evmStaking.plan,
    leave: () => state().clearEvmStake(),
  },
])('the review of $what, answered late', ({ network, other, ask, shown, leave }) => {
  async function asked() {
    let answer!: () => void;
    let fail!: (err: Error) => void;
    node.hold = new Promise<void>((resolve, reject) => {
      answer = resolve;
      fail = reject;
    });
    const slow = ask();
    await vi.waitFor(() => expect(node.hold).toBeNull());
    return { slow, answer, fail };
  }

  it('is dropped once another network is open', async () => {
    await add(PHRASE_A, 'Alpha', network);
    const { slow, answer } = await asked();
    await state().switchEvmChain(other);
    expect(state().evm.activeChainKey).toBe(other);

    answer();

    expect(await slow).toBeNull();
    expect(shown()).toBeNull();
  });

  it('is dropped once another wallet of the same words is open', async () => {
    const a = await add(PHRASE_A, 'Alpha', network);
    const twin = await add(PHRASE_A, 'Alpha again', network);
    await open(a);
    const { slow, answer } = await asked();
    const address = state().address;
    await open(twin);
    expect(state().address).toBe(address);

    answer();

    expect(await slow).toBeNull();
    expect(shown()).toBeNull();
  });

  it('is dropped once the wallet is locked', async () => {
    await add(PHRASE_A, 'Alpha', network);
    const { slow, answer } = await asked();
    state().lock();

    answer();

    expect(await slow).toBeNull();
    expect(shown()).toBeNull();
  });

  it('says nothing on the account opened since, when it failed', async () => {
    const a = await add(PHRASE_A, 'Alpha', network);
    const b = await add(PHRASE_B, 'Beta', network);
    await open(a);
    const { slow, fail } = await asked();
    await open(b);
    const before = state().error;

    fail(new Error('the node refused the first account'));

    expect(await slow).toBeNull();
    expect(state().error).toBe(before);
  });

  it('says nothing once it was left, when it failed', async () => {
    await add(PHRASE_A, 'Alpha', network);
    const { slow, fail } = await asked();
    leave();

    fail(new Error('the node refused it'));

    expect(await slow).toBeNull();
    expect(state().error).toBeNull();
  });
});

describe.each([
  {
    what: 'a send',
    network: 'evm:base',
    first: () => add(PHRASE_A, 'Alpha', 'evm:base'),
    ask: () => state().quoteEvmSend({ to: '0x1111111111111111111111111111111111111111' } as never),
    shown: () => state().evmSend,
    busy: () => state().loadingEvmSend,
    leave: () => state().clearEvmSend(),
  },
  {
    what: 'a staking action',
    network: 'evm:epix',
    first: () => add(PHRASE_A, 'Alpha', 'evm:epix'),
    ask: () => state().planEvmStake({} as never),
    shown: () => state().evmStaking.plan,
    busy: () => state().evmStaking.planning,
    leave: () => state().clearEvmStake(),
  },
  {
    what: 'a Nebulai send',
    network: 'evm:base',
    first: async () => {
      await state().importNebKeyWallet('07'.repeat(32), PW, 'Alpha');
      await state().loadWallets();
      return state().activeWalletId!;
    },
    ask: () => state().buildNebSend({ to: 'neb1' } as never),
    shown: () => state().nebSend,
    busy: () => state().loadingNebSend,
    leave: () => state().clearNebSend(),
  },
])('$what asked for twice, or left', ({ network, first, ask, shown, busy, leave }) => {
  async function asked() {
    let answer!: () => void;
    node.hold = new Promise<void>((resolve) => (answer = resolve));
    const slow = ask();
    await vi.waitFor(() => expect(node.hold).toBeNull());
    return { slow, answer };
  }
  /** Over, whichever way an overtaken ask ends. */
  const over = (slow: Promise<unknown>) => slow.then(() => undefined, () => undefined);

  it('keeps the newer review when the older answer comes after it', async () => {
    const a = await first();
    const b = await add(PHRASE_B, 'Beta', network);
    await open(a);
    const old = await asked();
    await open(b);
    await open(a);
    const newer = await ask();
    expect(newer).not.toBeNull();
    expect(shown()).toBe(newer);

    old.answer();
    await over(old.slow);

    expect(shown()).toBe(newer);
  });

  it('shows nothing for the older answer, and still waits for the newer', async () => {
    await first();
    const old = await asked();
    const newer = await asked();

    old.answer();
    await over(old.slow);
    expect(shown()).toBeNull();
    expect(busy()).toBe(true);

    newer.answer();
    const plan = await newer.slow;
    expect(plan).not.toBeNull();
    expect(shown()).toBe(plan);
    expect(busy()).toBe(false);
  });

  it('left before the answer, does not come back', async () => {
    await first();
    const { slow, answer } = await asked();
    leave();
    expect(busy()).toBe(false);

    answer();
    await over(slow);

    expect(shown()).toBeNull();
    expect(busy()).toBe(false);
    expect(state().error).toBeNull();
  });

  it('left and asked for again, shows the new answer and not the old', async () => {
    await first();
    const old = await asked();
    leave();
    const newer = await asked();

    old.answer();
    await over(old.slow);
    expect(shown()).toBeNull();
    expect(busy()).toBe(true);

    newer.answer();
    const plan = await newer.slow;
    expect(plan).not.toBeNull();
    expect(shown()).toBe(plan);
    expect(busy()).toBe(false);
  });
});
