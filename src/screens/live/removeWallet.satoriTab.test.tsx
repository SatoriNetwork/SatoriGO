/**
 * @vitest-environment jsdom
 *
 * Removing a wallet in the Android app: where the Satori tab is connected to that very wallet, the
 * question says what the tab keeps of it. Both places that remove one: Settings' list of wallets and
 * Home's.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

// The shell's view of the site, where there is one: the Android app's.
const shell = vi.hoisted(() => ({ tab: null as object | null }));
vi.mock('../satoriPage/SatoriSite', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  get satoriSiteTab() {
    return shell.tab;
  },
}));
vi.mock('../../services/prices', () => ({ fetchPrices: async () => ({}) }));
vi.mock('../../store/evmBalances', () => ({ evmProviderFor: async () => null, refreshEvmWallet: async () => null }));
vi.mock('../../services/chain/engine', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  loadEvmModules: async () => import('../../services/chain/evm'),
}));

import { MemoryStorageAdapter, getStorage, setStorageForTests } from '../../services/storage';
import type { WalletSummary } from '../../services/chain/liveWallet';
import { NavProvider } from './LiveNav';

const KEEPS =
  "The Satori tab goes on listing this wallet and keeps the keys Satori made from it, which can spend ETH you sent to Satori's own address but none of this wallet's money.";
const NOT_THE_LAST =
  'This removes the wallet and its encrypted vault from this device. You will need its recovery phrase to restore access. This cannot be undone.';
const ONE_OF_A_SEED = 'This deletes the wallet from this device. Without its recovery phrase/private key you will lose access.';

const NAV = { tab: 'assets' as const, section: 'settings' as const, openTab: () => {}, openSettings: () => {} };
let LiveSettings: (typeof import('./LiveSettings'))['LiveSettings'];
let LiveHome: (typeof import('./LiveHome'))['LiveHome'];
let store: typeof import('../../store/liveStore').useLiveStore;

const wallet = (id: string, active: boolean) =>
  ({
    id,
    name: `Wallet ${id}`,
    network: 'evm',
    createdAt: 1,
    active,
    kind: 'seed',
    address: `0x${id.slice(1).repeat(40)}`,
    passwordless: false,
    family: 'evm',
  }) as WalletSummary;

/** The list the screens show: the store's, which they read anew as they open (here it stays). */
const listed = () => ({
  wallets: [wallet('w1', true), wallet('w2', false), wallet('w3', false)],
  activeWalletId: 'w1',
  loadWallets: async () => {},
});

/** The question's words, once what is read from storage for it has come. */
async function asked(): Promise<string | null | undefined> {
  const dialog = await screen.findByRole('dialog', { name: /^Remove / });
  await act(async () => new Promise((r) => setTimeout(r, 10)));
  const words = dialog.querySelector('.modal-body')?.textContent;
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  return words;
}

function inSettings() {
  store.getState().setSettingsMode('basic');
  render(
    <NavProvider value={NAV}>
      <LiveSettings onBack={() => {}} onOpenAddressBook={() => {}} />
    </NavProvider>,
  );
  fireEvent.click(screen.getByTestId('live-settings-row-wallets'));
  return (id: string) => {
    fireEvent.click(screen.getByTestId(`live-wallet-remove-${id}`));
    return asked();
  };
}

/** Home's list offers Remove on the wallets that are not open: the second and the third here. It
 *  shows the open chain's wallets, so a Base wallet is opened first (the published BIP39 phrase). */
async function onHome() {
  store.setState({ discoverEvmAccounts: async () => ({ ok: true, added: 0 }) });
  await store.getState().importWallet(`${'abandon '.repeat(11)}about`, 'password123', 'My EVM', 'evm:base');
  store.getState().stopAutoRefresh();
  store.setState(listed());
  render(
    <NavProvider value={{ ...NAV, section: 'home' as never }}>
      <LiveHome onReceive={() => {}} onSend={() => {}} onSelectAsset={() => {}} onSelectTx={() => {}} />
    </NavProvider>,
  );
  return (row: number) => {
    fireEvent.click(screen.getByTestId('live-wallet-switcher'));
    fireEvent.click(screen.getByTestId(`live-wallet-more-${row}`));
    fireEvent.click(screen.getByTestId(`live-wallet-delete-${row}`));
    return asked();
  };
}

beforeAll(async () => {
  vi.stubGlobal(
    'WebSocket',
    class {
      constructor() {
        throw new Error('no network in unit tests');
      }
    },
  );
  setStorageForTests(new MemoryStorageAdapter());
  store = (await import('../../store/liveStore')).useLiveStore;
  LiveSettings = (await import('./LiveSettings')).LiveSettings;
  LiveHome = (await import('./LiveHome')).LiveHome;
});

beforeEach(async () => {
  shell.tab = {};
  setStorageForTests(new MemoryStorageAdapter());
  // The tab is connected to the second wallet; the third is connected to another site.
  await getStorage().set('dappEvmApprovedOrigins', [
    { origin: 'https://app.satorinet.io', walletId: 'w2', chainKey: 'base' },
    { origin: 'https://dapp.example', walletId: 'w3', chainKey: 'base' },
  ]);
  store.setState(listed());
});

afterEach(() => {
  store.getState().stopAutoRefresh();
  cleanup();
});

describe('removing a wallet, with the Satori tab', () => {
  it('in Settings the question says what the tab keeps, for the wallet it is connected to alone', async () => {
    const remove = inSettings();
    expect(await remove('w2')).toBe(`${NOT_THE_LAST} ${KEEPS}`);
    expect(await remove('w1')).toBe(NOT_THE_LAST);
    expect(await remove('w3')).toBe(NOT_THE_LAST);
    // The connection as it is when asked: moved to the first wallet, the second is not said of it.
    await getStorage().set('dappEvmApprovedOrigins', [{ origin: 'https://app.satorinet.io', walletId: 'w1', chainKey: 'base' }]);
    expect(await remove('w2')).toBe(NOT_THE_LAST);
    expect(await remove('w1')).toBe(`${NOT_THE_LAST} ${KEEPS}`);
  });

  it('on Home the same', { timeout: 120_000 }, async () => {
    const remove = await onHome();
    expect(await remove(1)).toBe(`${ONE_OF_A_SEED} ${KEEPS}`);
    expect(await remove(2)).toBe(ONE_OF_A_SEED);
  });

  it('where the shell shows no Satori tab (the extension, the iPhone) nothing of it is said', { timeout: 120_000 }, async () => {
    shell.tab = null;
    expect(await inSettings()('w2')).toBe(NOT_THE_LAST);
    cleanup();
    expect(await (await onHome())(1)).toBe(ONE_OF_A_SEED);
  });
});
