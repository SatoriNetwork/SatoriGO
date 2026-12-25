/**
 * @vitest-environment jsdom
 *
 * Home never says an amount nobody has read.
 *
 * A wallet or a chain is opened with an empty list, and the balances are asked
 * for only after its addresses are loaded. Until a saved balance or the first
 * answer is there, that list is no balance: Home shows its grey placeholder, not
 * 0, and so does what else draws from the same list. A read that answered says
 * what it answered, 0 too. Where it could not be made and nothing is saved, a
 * still "-" stands for the amount, beside what offline always said.
 *
 * The real store and wallet service, with the reads held where each test wants
 * the screen. No network.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';

vi.mock('../../services/prices', () => ({
  fetchPrices: async () => ({ changes24h: {}, fetchedAt: 0 }),
  parseCoinexTicker: () => undefined,
}));

// The EVM engine, which a test's build otherwise leaves out.
vi.mock('../../services/chain/engine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/chain/engine')>()),
  loadEvmModules: async () => import('../../services/chain/evm'),
}));

import { getStorage, MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import { LiveWalletService } from '../../services/chain/liveWallet';
import { loadBalanceCache, saveBalanceCache } from '../../store/balanceCache';
import type { LiveAssetBalance } from '../../services/chain/electrumProvider';
import type { NetworkStatus } from '../../types/domain';
import { NavProvider } from './LiveNav';

class NoNetWebSocket {
  static readonly OPEN = 1;
  constructor() {
    throw new Error('no network in unit tests');
  }
}

type LiveStoreModule = typeof import('../../store/liveStore');
let storeMod: LiveStoreModule;
let LiveHome: typeof import('./LiveHome')['LiveHome'];
let LiveSend: typeof import('./LiveSend')['LiveSend'];
let LiveAssetDetail: typeof import('./LiveAssetDetail')['LiveAssetDetail'];
let LiveSendEvm: typeof import('./LiveSendEvm')['LiveSendEvm'];
let LiveStaking: typeof import('./LiveStaking')['LiveStaking'];
let real: Pick<ReturnType<LiveStoreModule['useLiveStore']['getState']>, 'loadAddresses' | 'refresh' | 'refreshStaking'>;
const state = () => storeMod.useLiveStore.getState();

// BIP39's own vector, and the private key 1.
const WORDS = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const KEY = '0'.repeat(63) + '1';
const PW = 'password123';

const NAV_VALUE = { tab: 'assets' as const, section: 'home' as const, openTab: () => {}, openSettings: () => {} };
const shown = (node: React.ReactNode) => render(<NavProvider value={NAV_VALUE}>{node}</NavProvider>);
const renderHome = () =>
  shown(<LiveHome onReceive={() => {}} onSend={() => {}} onSelectAsset={() => {}} onSelectTx={() => {}} />);

/** A read that has not come back. */
const never = () => new Promise<void>(() => {});

function expectPlaceholder() {
  expect(screen.queryByTestId('live-balance-hero')).toBeNull();
  expect(screen.queryByTestId('live-total-usd')).toBeNull();
  expect(screen.queryAllByTestId(/^live-asset-row-/)).toHaveLength(0);
  expect(document.querySelector('.hero .skeleton')).not.toBeNull();
}

const connected: NetworkStatus = {
  networkId: 'mainnet',
  state: 'connected',
  latencyMs: 40,
  blockHeight: 1_000_000,
  serverVersion: 'electrumx',
  updatedAt: 1_700_000_000_000,
  tipTime: null,
};
const evr = (amountBase: bigint): LiveAssetBalance => ({ name: 'EVR', amountBase, scale: 8, decimals: 8, isNative: true });

beforeAll(async () => {
  (globalThis as { WebSocket?: unknown }).WebSocket = NoNetWebSocket;
  vi.stubGlobal('fetch', async () => Promise.reject(new Error('no network in unit tests')));
  storeMod = await import('../../store/liveStore');
  ({ LiveHome } = await import('./LiveHome'));
  ({ LiveSend } = await import('./LiveSend'));
  ({ LiveAssetDetail } = await import('./LiveAssetDetail'));
  ({ LiveSendEvm } = await import('./LiveSendEvm'));
  ({ LiveStaking } = await import('./LiveStaking'));
  const { loadAddresses, refresh, refreshStaking } = state();
  real = { loadAddresses, refresh, refreshStaking };
}, 30_000);

beforeEach(async () => {
  setStorageForTests(new MemoryStorageAdapter());
  storeMod.useLiveStore.setState(real);
  await state().resetLiveWallet();
  await state().init();
});

afterEach(() => {
  state().stopAutoRefresh();
  cleanup();
});

/** A wallet made here, so owed no look for more addresses, and locked again, then
 *  unlocked with the read of its addresses still on its way: the time before the
 *  first refresh. */
async function unlockedAndUnread(before: () => void = () => {}) {
  storeMod.useLiveStore.setState({ loadAddresses: never });
  await state().createWallet(PW, 'Words');
  state().clearPendingMnemonic();
  state().lock();
  before();
  expect(await state().unlock(PW)).toBe(true);
  // Until the wallet has said it is owed no scan, what is read of it may be a part.
  await waitFor(() => expect(state().addressScan.owed).toBeUndefined());
}

describe('Home between an unlock and the first read', () => {
  it('shows the placeholder, no 0 and no rows', async () => {
    await unlockedAndUnread();
    renderHome();
    expectPlaceholder();
  });

  it('shows the saved balance as soon as it is there, with no answer yet', async () => {
    await unlockedAndUnread();
    storeMod.useLiveStore.setState({ assets: [evr(32_102_000_000n)] });
    renderHome();
    expect(screen.getByTestId('live-balance-hero')).toHaveTextContent('321.02');
  });
});

describe('Home after a read', () => {
  it('says 0 for a wallet read and found empty', async () => {
    await unlockedAndUnread();
    storeMod.useLiveStore.setState({ assets: [], network: connected });
    renderHome();
    expect(screen.getByTestId('live-balance-hero')).toHaveTextContent('0');
  });

  it('keeps the placeholder while a refresh asked for by hand is on its way and nothing is shown', async () => {
    await unlockedAndUnread();
    storeMod.useLiveStore.setState({ assets: [], network: null, offline: true, loadingRefresh: true });
    renderHome();
    expectPlaceholder();
  });
});

/** Unlocked, and the first read made: here it cannot be, the server answering nothing. A wallet made here, so
 *  owed no look for more addresses: while one is owed it reads "-" whether or not the server answers. */
async function unlockedOffline(saved?: LiveAssetBalance[]) {
  const refuses = async () => Promise.reject(new Error('the server did not answer'));
  vi.spyOn(LiveWalletService.prototype, 'getProvider').mockReturnValue({
    // The real one never refuses this: of a server out of reach it answers a status that says so.
    getNetworkStatus: async () => ({ ...connected, state: 'offline' as const, blockHeight: 0 }),
    getAllAssetBalances: refuses,
    getAddressHistory: refuses,
    classifyTxHash: refuses,
  } as never);
  await state().createWallet(PW, 'Words');
  state().clearPendingMnemonic();
  await waitFor(() => expect(state().offline).toBe(true));
  const address = state().address;
  state().lock();
  if (saved) await saveBalanceCache('mainnet', address, saved);
  expect(await state().unlock(PW)).toBe(true);
  await waitFor(() => expect(state().offline).toBe(true));
  await waitFor(() => expect(state().addressScan.owed).toBeUndefined());
  if (saved) await waitFor(() => expect(state().assets).toHaveLength(saved.length));
}

describe('Home where the first read could not be made', () => {
  afterEach(() => vi.restoreAllMocks());
  const offlineLine = () => expect(screen.getByText('Network unreachable. Data may be stale.')).toBeInTheDocument();

  it('says "-" for a figure nobody has read, still, beside the offline line', async () => {
    await unlockedOffline();
    storeMod.useLiveStore.setState({ prices: { EVR: 2 } });
    renderHome();
    const hero = screen.getByTestId('live-balance-hero');
    expect(hero).toHaveTextContent('-EVR');
    expect(hero).not.toHaveTextContent('0');
    expect(hero).not.toHaveAttribute('title');
    expect(screen.queryByTestId('total-balance')).toBeNull();
    expect(document.querySelector('.skeleton')).toBeNull();
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled();
    offlineLine();
  });

  it('says "-" in the rows too, hides none as zero and calls none unpriced', async () => {
    await unlockedOffline();
    storeMod.useLiveStore.setState({ prices: { EVR: 2 }, pinnedAssets: ['SATORIEVR'], hideZeroBalances: true });
    renderHome();
    for (const name of ['EVR', 'SATORIEVR']) {
      expect(screen.getByTestId(`live-balance-${name}`).textContent).toBe('-');
      expect(screen.getByTestId(`live-balance-${name}`)).not.toHaveAttribute('title');
      expect(screen.queryByTestId(`live-asset-usd-${name}`)).toBeNull();
      expect(screen.queryByTestId(`live-asset-noprice-${name}`)).toBeNull();
    }
    expect(screen.queryByTestId('live-hidden-zero-note')).toBeNull();
  });

  it('says 0 for a wallet saved as empty', async () => {
    await unlockedOffline([evr(0n)]);
    renderHome();
    expect(screen.getByTestId('live-balance-hero')).toHaveTextContent('0EVR');
    expect(screen.getByTestId('live-balance-EVR').textContent).toBe('0');
    offlineLine();
  });

  it("an asset's page, the coin's, says \"-\"", async () => {
    await unlockedOffline();
    const nothing = () => {};
    const coin = storeMod.computeDisplayedAssets(state().assets, [], [])[0];
    shown(<LiveAssetDetail asset={coin} onBack={nothing} onReceive={nothing} onSend={nothing} onSelectTx={nothing} />);
    expect(screen.getByTestId('live-asset-detail-balance-EVR').textContent).toBe('-EVR');
  });

  it('Send says "-" is available, and nothing of a missing fee', async () => {
    await unlockedOffline();
    shown(<LiveSend asset="SATORI" onBack={() => {}} />);
    expect(screen.getByTestId('live-send-available')).toHaveTextContent('Available: - SATORI');
    expect(screen.queryByTestId('no-evr-gas-banner')).toBeNull();
  });
});

describe('a read of the first address alone that comes back after the addresses are in', () => {
  afterEach(() => vi.restoreAllMocks());

  it('is not saved, so the next open does not draw that part as the total', async () => {
    // 1.01 EVR on the first address, 320 on the second.
    let answered = Promise.resolve();
    let asked = 0;
    vi.spyOn(LiveWalletService.prototype, 'getProvider').mockReturnValue({
      getNetworkStatus: async () => connected,
      getAllAssetBalances: async (address: string) => {
        asked++;
        await answered;
        return [evr(address === state().address ? 101_000_000n : 32_000_000_000n)];
      },
      getAddressHistory: async () => [],
    } as never);
    // A wallet made here, so owed no look for more addresses.
    await state().createWallet(PW, 'Words');
    state().clearPendingMnemonic();
    expect(await state().addReceiveAddress()).toMatchObject({ ok: true });
    const first = state().address;
    const saved = async () => (await loadBalanceCache('mainnet', first))?.rows[0].amountBase;
    await waitFor(async () => expect(await saved()).toBe(32_101_000_000n));
    state().lock();

    // Unlocked again, a read goes out before the addresses are loaded, and comes back after.
    storeMod.useLiveStore.setState({ loadAddresses: never });
    expect(await state().unlock(PW)).toBe(true);
    await waitFor(() => expect(state().addressScan.owed).toBeUndefined());
    expect(state().addresses).toHaveLength(1);
    let answer = () => {};
    answered = new Promise<void>((done) => (answer = done));
    const before = asked;
    const read = state().refresh({ silent: true });
    await waitFor(() => expect(asked).toBe(before + 1));
    await real.loadAddresses();
    answer();
    await read;
    // A save is not waited for.
    await new Promise((r) => setTimeout(r, 5));
    expect(await saved()).toBe(32_101_000_000n);
  });
});

// What a Monero scan found is never written in the clear (PRIVACY.md), so no
// saved balance stands in for a scan here.
describe('a Monero wallet whose scan could not be made', () => {
  afterEach(() => vi.restoreAllMocks());
  const empty = { total: 0n, unlocked: 0n, height: 3_000_000, daemonHeight: 3_000_000 };
  const fails = async () => Promise.reject(new Error('the node did not answer'));

  /** The open wallet read as a Monero one, its host answering as each test says. */
  async function refreshedBy(host: { sync: () => Promise<unknown>; balance: () => Promise<unknown> }) {
    vi.spyOn(LiveWalletService.prototype, 'activeWalletFamily').mockReturnValue('monero');
    const walletId = (await import('../../store/liveStore')).useLiveStore.getState().wallets.find((w) => w.active)!.id;
    storeMod.useLiveStore.setState((s) => ({
      openMoneroHost: async () => {},
      assets: [],
      network: null,
      offline: false,
      monero: { ...s.monero, balance: null, host: { walletId, ...host } as unknown as typeof s.monero.host },
    }));
    await state().refresh();
  }

  beforeEach(async () => {
    storeMod.useLiveStore.setState({ loadAddresses: never });
    await state().importWallet(WORDS, PW, 'Words');
    await state().loadWallets();
  });

  it.each([
    ['nothing answers', fails],
    ['a wallet never scanned answers 0', async () => ({ ...empty, height: 0 })],
  ])('says "-" where %s', async (_what, balance) => {
    await refreshedBy({ sync: fails, balance });
    expect(state()).toMatchObject({ offline: true, assets: [], monero: { balance: null } });
    renderHome();
    const hero = screen.getByTestId('live-balance-hero');
    expect(hero).toHaveTextContent('-XMR');
    expect(hero).not.toHaveTextContent('0');
  });

  const five = { ...empty, total: 5_000_000_000_000n, unlocked: 5_000_000_000_000n };

  it.each([
    ['0XMR', empty],
    ['5XMR', five],
  ])('goes on saying %s where a scan read it and a later one fails', async (shownText, found) => {
    await refreshedBy({ sync: async () => found, balance: async () => found });
    storeMod.useLiveStore.setState((s) => ({
      monero: { ...s.monero, host: { ...s.monero.host!, sync: fails, balance: fails } },
    }));
    await state().refresh();
    expect(state().offline).toBe(true);
    renderHome();
    expect(screen.getByTestId('live-balance-hero')).toHaveTextContent(shownText);
  });

  it('writes nothing of what a scan found to the saved balances', async () => {
    await refreshedBy({ sync: async () => five, balance: async () => five });
    // A save is not waited for.
    await new Promise((r) => setTimeout(r, 5));
    expect((await getStorage().keys()).filter((key) => key.startsWith('balances:'))).toEqual([]);
  });
});

// "Offline" is said of the wallet and chain it was read on. Left standing, it
// would take the next one's empty list for an answer.
describe('every way into Home starts unread, after a wallet that was offline', () => {
  const wentOffline = () => storeMod.useLiveStore.setState({ offline: true });

  beforeEach(async () => {
    await state().importWallet(WORDS, PW, 'First');
    storeMod.useLiveStore.setState({ loadAddresses: never, refresh: never });
  });

  it.each([
    [
      'an unlock',
      async () => {
        state().lock();
        wentOffline();
        await state().unlock(PW);
      },
    ],
    [
      'a phrase just brought in',
      async () => {
        wentOffline();
        await state().importWallet(WORDS, PW, 'Again', 'ravencoin-mainnet');
      },
    ],
    [
      'a key just brought in',
      async () => {
        wentOffline();
        await state().importPrivateKeyWallet(KEY, PW, 'Key', 'mainnet');
      },
    ],
    [
      'a wallet just made',
      async () => {
        wentOffline();
        await state().createWallet(PW, 'Fresh');
        state().clearPendingMnemonic();
      },
    ],
    [
      'a Monero wallet just added',
      async () => {
        wentOffline();
        await state().openAddedMoneroWallet(state().activeWalletId!);
      },
    ],
  ])('%s', async (_way, enter) => {
    await enter();
    expect(state()).toMatchObject({ phase: 'ready', error: null, offline: false });
    renderHome();
    expectPlaceholder();
  });

  it('a switch to another account of one phrase, which asks for no password', async () => {
    storeMod.useLiveStore.setState(real);
    await state().importWallet(WORDS, PW, 'EVM', 'evm:base');
    await state().loadWallets();
    const first = state().activeWalletId!;
    expect(await state().addEvmAccount()).toMatchObject({ ok: true });
    storeMod.useLiveStore.setState({ loadAddresses: never, refresh: never });
    wentOffline();
    void state().switchWallet(first);
    await waitFor(() => expect(state().activeWalletId).toBe(first));
    await waitFor(() => expect(state().wallets.find((w) => w.id === first)?.active).toBe(true));
    expect(state()).toMatchObject({ phase: 'ready', offline: false });
    renderHome();
    expectPlaceholder();
  });

  it('a switch of chain on an EVM account', async () => {
    await state().importWallet(WORDS, PW, 'EVM', 'evm:base');
    const chain = (key: string) => ({ key, displayName: key, nativeTicker: 'ETH', nativeDecimals: 18, defaultTokens: [] });
    storeMod.useLiveStore.setState((s) => ({
      evm: { ...s.evm, chains: [chain('base'), chain('ethereum')] as unknown as typeof s.evm.chains, activeChainKey: 'base' },
    }));
    wentOffline();
    void state().switchEvmChain('ethereum');
    await waitFor(() => expect(state().evm.activeChainKey).toBe('ethereum'));
    expect(state()).toMatchObject({ phase: 'ready', offline: false });
    renderHome();
    expectPlaceholder();
  });
});

describe('the other screens that draw from the same list, before a read', () => {
  it('Send does not say 0 is available', async () => {
    await unlockedAndUnread();
    shown(<LiveSend onBack={() => {}} />);
    expect(screen.getByTestId('live-send-available').textContent).toBe('Available: Loading…'); // EVR
  });

  // The app keeps the screen it was locked on, so an asset's page and its Send are reached with nothing read.
  it("an asset's page, the coin's, does not say 0", async () => {
    await unlockedAndUnread();
    storeMod.useLiveStore.setState({ prices: { EVR: 2 } });
    // What the app hands the page: the coin's row, made up as 0 where the list is empty.
    const coin = () => storeMod.computeDisplayedAssets(state().assets, [], [])[0];
    const nothing = () => {};
    shown(<LiveAssetDetail asset={coin()} onBack={nothing} onReceive={nothing} onSend={nothing} onSelectTx={nothing} />);
    expect(screen.queryByTestId('live-asset-detail-balance-EVR')).toBeNull();
    expect(screen.queryByTestId('live-asset-detail-fiat')).toBeNull();
    expect(document.querySelector('.skeleton')).not.toBeNull();
  });
  it('Send of an asset does not say EVR is missing for the fee', async () => {
    await unlockedAndUnread();
    shown(<LiveSend asset="SATORI" onBack={() => {}} />);
    expect(screen.queryByTestId('no-evr-gas-banner')).toBeNull();
    expect(screen.getByRole('button', { name: 'Review transaction' })).toBeEnabled();
    // Read and found without any: said as before.
    storeMod.useLiveStore.setState({ assets: [evr(0n)], network: connected });
    await waitFor(() => expect(screen.getByTestId('no-evr-gas-banner')).toBeInTheDocument());
  });

  it('Send on an EVM account does not either', async () => {
    storeMod.useLiveStore.setState({ loadAddresses: never });
    await state().importWallet(WORDS, PW, 'EVM', 'evm:base');
    const chain = { key: 'base', displayName: 'Base', nativeTicker: 'ETH', nativeDecimals: 18, defaultTokens: [] };
    storeMod.useLiveStore.setState((s) => ({
      evm: { ...s.evm, chains: [chain] as unknown as typeof s.evm.chains, activeChainKey: 'base' },
    }));
    shown(<LiveSendEvm onBack={() => {}} onDone={() => {}} />);
    expect(screen.getByTestId('live-send-available').textContent).toBe('Available: Loading…'); // ETH
  });

  it('Staking does not say SATORI is needed', async () => {
    await unlockedAndUnread();
    storeMod.useLiveStore.setState((s) => ({
      refreshStaking: async () => {},
      staking: {
        ...s.staking,
        loaded: true,
        pools: [{ address: 'EPool000000000000000000000000000000', alias: 'A pool', commission: 0.1 }] as unknown as typeof s.staking.pools,
      },
    }));
    shown(<LiveStaking onBack={() => {}} />);
    expect(screen.queryByTestId('staking-zero-balance-note')).toBeNull();
    // Read and found without any: said as before.
    storeMod.useLiveStore.setState({ assets: [evr(0n)], network: connected });
    await waitFor(() => expect(screen.getByTestId('staking-zero-balance-note')).toBeInTheDocument());
  });
});
