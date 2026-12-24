/**
 * @vitest-environment jsdom
 *
 * "Bring in the old version's wallets again", pressed: the move's screen and back into the wallet. The real
 * app, store, wallet service and move; the phone's plugin and the servers are stand-ins.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { MagicKeysAnswer } from './platform/types';

const hoisted = vi.hoisted(() => ({
  /** The move is marked over, as after the first open. */
  read: vi.fn<(again?: boolean) => Promise<MagicKeysAnswer>>(),
}));

vi.mock('#platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#platform-native')>()),
  nativeMagicKeys: { read: hoisted.read, kept: async () => ({ status: 'kept' }), finish: async () => {} },
}));

vi.mock('./services/chain/electrumClient', async (original) => ({
  ...(await original<typeof import('./services/chain/electrumClient')>()),
  createElectrumClient: () => ({
    connect: async () => {},
    isConnected: () => true,
    endpoint: () => 'wss://fake',
    close: () => {},
    setPoolChain: () => {},
    request: async (method: string) => {
      if (method === 'blockchain.scripthash.get_history' || method === 'blockchain.scripthash.listunspent') return [];
      if (method === 'blockchain.scripthash.get_balance') return { confirmed: 0, unconfirmed: 0 };
      throw new Error(`unexpected ${method}`);
    },
  }),
}));

vi.mock('./services/prices', async (original) => ({
  ...(await original<typeof import('./services/prices')>()),
  fetchPrices: async () => ({ changes24h: {}, fetchedAt: 0 }),
}));

import { App } from './App';
import { evrmoreAddressOfWords, planMagicImport, runMagicImport } from './services/magicImport';
import { MemoryStorageAdapter, setStorageForTests } from './services/storage';
import { liveService, useLiveStore } from './store/liveStore';

// Phrases BIP39 publishes among its test vectors.
const LETTER = 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above';
const LEGAL = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const APP_PASSWORD = 'the app password';
const VALUES = { mnemonics: JSON.stringify([LETTER, LEGAL]) };

const state = () => useLiveStore.getState();
const wallet = async (name: string) => (await liveService().listWallets()).find((w) => w.name === name)!;
const names = async () => (await liveService().listWallets()).map((w) => w.name);
const until = (check: () => unknown) => vi.waitFor(check, { timeout: 60_000, interval: 50 });

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
  hoisted.read.mockReset();
  hoisted.read.mockImplementation(async (again) => (again ? { status: 'found', values: VALUES, unreadable: [] } : { status: 'done' }));
});

afterEach(async () => {
  cleanup();
  state().stopAutoRefresh();
  await act(async () => state().lock());
  useLiveStore.setState(useLiveStore.getInitialState(), true);
});

/** Both of the old version's wallets moved, an app password set, the app open on the first. */
async function installed(): Promise<void> {
  await runMagicImport(liveService(), planMagicImport(VALUES).items);
  render(<App />);
  await until(() => expect(state().phase).toBe('force-app-password'));
  await act(async () => {
    expect((await state().completeForcedAppPassword(APP_PASSWORD)).ok).toBe(true);
    await state().finishForcedAppPassword();
  });
  await until(() => expect(state().phase).toBe('ready'));
}

async function remove(...which: string[]): Promise<void> {
  for (const name of which) {
    const { id } = await wallet(name);
    await act(async () => state().removeWallet(id));
  }
}

/** The button, the move's screen, and Continue. `lands`: where the app is then. */
async function bringIn(lands: 'ready' | 'force-app-password' = 'ready'): Promise<void> {
  await act(async () => {
    fireEvent.click(await screen.findByRole('button', { name: "Bring in the old version's wallets again" }));
  });
  await until(() => expect(screen.getByTestId('live-magic-import-summary')).toBeInTheDocument());
  fireEvent.click(screen.getByText('Continue'));
  await until(() => expect(screen.queryByTestId('live-magic-import-found')).toBeNull());
  await until(() => expect(state().phase).toBe(lands));
  if (lands === 'ready') await until(() => expect(screen.getByTestId('live-address')).toBeInTheDocument());
}

describe('bringing in the old version\'s wallets again', () => {
  it('stands the person on the wallet brought back, unlocked as they were, and the app locks as ever', async () => {
    await installed();
    await remove('Wallet 2', 'Wallet 2 (Ravencoin)');
    await act(async () => state().addWalletStart());
    await bringIn();
    expect(state()).toMatchObject({ address: evrmoreAddressOfWords(LEGAL), addingWallet: false, appUnlocked: true, appPasswordSet: true });
    expect(state().wallets.map((w) => w.name).sort()).toEqual(['Wallet 1', 'Wallet 1 (Ravencoin)', 'Wallet 2', 'Wallet 2 (Ravencoin)']);
    await act(async () => state().lock());
    expect(state().phase).toBe('app-locked');
    await act(async () => {
      expect(await state().unlockApp(APP_PASSWORD)).toBe(true);
    });
    await until(() => expect(state().phase).toBe('ready'));
    expect(state().address).toBe(evrmoreAddressOfWords(LEGAL));
  }, 180_000);

  it('hands back the wallet the person was on where nothing new came in', async () => {
    await installed();
    const { id, address } = await wallet('Wallet 2');
    await act(async () => state().switchWallet(id));
    await act(async () => state().addWalletStart());
    await bringIn();
    expect(state()).toMatchObject({ address, addingWallet: false, activeWalletId: id });
  }, 180_000);

  it('works from the first screen, for one who has no wallet left', async () => {
    await installed();
    await remove('Wallet 1', 'Wallet 1 (Ravencoin)', 'Wallet 2', 'Wallet 2 (Ravencoin)');
    expect(state().phase).toBe('onboarding');
    expect(await names()).toEqual([]);
    // The app password went with the last wallet: asked for one, as after the first move.
    await bringIn('force-app-password');
    await act(async () => {
      expect((await state().completeForcedAppPassword(APP_PASSWORD)).ok).toBe(true);
      await state().finishForcedAppPassword();
    });
    await until(() => expect(state().phase).toBe('ready'));
    expect(state()).toMatchObject({ address: evrmoreAddressOfWords(LETTER), addingWallet: false });
  }, 180_000);

  it('is asked for by the button alone: an ordinary start never reads again', async () => {
    await installed();
    await remove('Wallet 2');
    cleanup();
    render(<App />);
    await until(() => expect(state().phase).toBe('ready'));
    expect(hoisted.read.mock.calls.filter(([again]) => again)).toEqual([]);
    expect(await names()).not.toContain('Wallet 2');
  }, 180_000);
});
