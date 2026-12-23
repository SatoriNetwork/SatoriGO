/**
 * @vitest-environment jsdom
 *
 * Home never says an amount nobody has read.
 *
 * A wallet or a chain is opened with an empty list, and the balances are asked
 * for only after its addresses are loaded. Until a saved balance or the first
 * answer is there, that list is no balance: Home shows its grey placeholder, not
 * 0, and so does what else draws from the same list. A read that answered says
 * what it answered, 0 too, and one that could not says what offline always said.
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

import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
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

/** A wallet brought in and locked again, then unlocked with the read of its
 *  addresses still on its way: the time before the first refresh. */
async function unlockedAndUnread(before: () => void = () => {}) {
  storeMod.useLiveStore.setState({ loadAddresses: never });
  await state().importWallet(WORDS, PW, 'Words');
  state().lock();
  before();
  expect(await state().unlock(PW)).toBe(true);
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

  it('says what offline always said where nothing is saved', async () => {
    await unlockedAndUnread();
    storeMod.useLiveStore.setState({ assets: [], network: null, offline: true });
    renderHome();
    expect(screen.getByTestId('live-balance-hero')).toHaveTextContent('0');
    expect(screen.getByText('Network unreachable. Data may be stale.')).toBeInTheDocument();
  });

  it('keeps the placeholder while a refresh asked for by hand is on its way and nothing is shown', async () => {
    await unlockedAndUnread();
    storeMod.useLiveStore.setState({ assets: [], network: null, offline: true, loadingRefresh: true });
    renderHome();
    expectPlaceholder();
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
        await state().openAddedMoneroWallet();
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
    expect(screen.getByTestId('live-send-available')).toHaveTextContent('Available: Loading… EVR');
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
    expect(screen.getByTestId('live-send-available')).toHaveTextContent('Available: Loading… ETH');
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
