/**
 * @vitest-environment jsdom
 *
 * THE LOCK SCREEN IN THE ANDROID APP, for a wallet with no password: "Open wallet" asks the phone's
 * own lock (services/phoneLock.ts). Not passed, the wallet stays shut, the screen says what happened
 * in plain words, and the button asks again.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import type { PhoneLockAnswer } from '../../platform/types';

const hoisted = vi.hoisted(() => ({ answers: [] as PhoneLockAnswer[], opened: 0 }));

vi.mock('#platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#platform-native')>()),
  nativePhoneLock: async () => hoisted.answers.shift() ?? 'failed',
  nativeHaptic: () => undefined,
}));

vi.mock('../../services/chain/liveWallet', () => {
  const ADDRESS = 'EXfUwzGUCJp3AjmxqRVKV8DnpJhTGiuGqU';
  class BroadcastGatedError extends Error {}
  class LiveWalletService {
    private locks = 0;
    lockCount() {
      return this.locks;
    }
    async needsWiderScan() {
      return false;
    }
    activeWalletFamily() {
      return 'utxo';
    }
    evmChainKey() {
      return null;
    }
    async listWallets() {
      return [];
    }
    activeWalletId() {
      return 'w-1';
    }
    network() {
      return 'mainnet';
    }
    getProvider() {
      return {};
    }
    getAddress() {
      return ADDRESS;
    }
    async listAddresses() {
      return [{ index: 0, address: ADDRESS }];
    }
    appUnlocked() {
      return false;
    }
    lock() {}
    lockApp() {
      this.locks++;
    }
    async unlock() {
      hoisted.opened++;
      return true;
    }
  }
  return { LiveWalletService, BroadcastGatedError, EVM_NETWORK: 'evm' };
});

vi.mock('../../services/prices', () => ({ fetchPrices: async () => ({}) }));

import { LiveLock } from './LiveLock';
import { useLiveStore } from '../../store/liveStore';
import type { WalletSummary } from '../../services/chain/liveWallet';
import { forgetPhoneLock } from '../../services/phoneLock';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';

const realLoadWallets = useLiveStore.getState().loadWallets;

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
  document.documentElement.dataset.native = 'true';
  forgetPhoneLock();
  hoisted.answers = [];
  hoisted.opened = 0;
  const wallet = { id: 'w-1', name: 'Wallet 1', network: 'mainnet', createdAt: 1, active: true, kind: 'seed', address: 'EXfUwzGUCJp3AjmxqRVKV8DnpJhTGiuGqU', passwordless: true, family: 'utxo' } as WalletSummary;
  useLiveStore.setState({ wallets: [wallet], activeWalletId: 'w-1', phase: 'locked', appPasswordSet: false, appUnlocked: false, error: null, loadWallets: async () => {} });
});

afterEach(() => {
  delete document.documentElement.dataset.native;
  useLiveStore.getState().stopAutoRefresh();
  useLiveStore.setState({ loadWallets: realLoadWallets, wallets: [], activeWalletId: null, error: null, phase: 'boot' });
  cleanup();
});

describe('the lock screen in the Android app: a wallet with no password', () => {
  it.each([
    ['cancelled', /the check was closed\. Try again\./],
    ['failed', /your phone could not check it just now\. Wait a moment and try again\./],
  ] as const)('stays shut when the prompt is %s, says so, and "Open wallet" asks again', async (answer, words) => {
    hoisted.answers = [answer, 'passed'];
    render(<LiveLock />);
    fireEvent.click(screen.getByRole('button', { name: 'Open wallet' }));
    await waitFor(() => expect(screen.getByTestId('live-unlock-error')).toHaveTextContent(words));
    expect(screen.getByTestId('live-unlock-error')).toHaveTextContent(/^Satori asks your phone's lock first/);
    expect(hoisted.opened).toBe(0);
    expect(useLiveStore.getState().phase).toBe('locked');

    fireEvent.click(screen.getByRole('button', { name: 'Open wallet' }));
    await waitFor(() => expect(useLiveStore.getState().phase).toBe('ready'));
    expect(hoisted.opened).toBe(1);
  });

  it('shows what the start of the app was told, when the prompt there was closed', () => {
    useLiveStore.setState({ error: "Satori asks your phone's lock first, and the check was closed. Try again." });
    render(<LiveLock />);
    expect(screen.getByTestId('live-unlock-error')).toHaveTextContent(/the check was closed/);
    expect(screen.getByRole('button', { name: 'Open wallet' })).toBeTruthy();
  });
});

/** A wallet with no password is what the app offered with "Not now": the phone's lock opens it, so
 *  its tags say neither that it has no password, in red, nor that it has one of its own. */
describe('the lock screen in the Android app: the password tags', () => {
  const seedGroup = '0x9858effd232b4033e47d90003d41ec34ecaeda94';
  const entry = (id: string, over: Partial<WalletSummary>): WalletSummary =>
    ({ id, name: id, network: 'mainnet', createdAt: 1, active: false, kind: 'seed', address: 'EXfUwzGUCJp3AjmxqRVKV8DnpJhTGiuGqU', passwordless: false, family: 'utxo', ...over }) as WalletSummary;
  const account = (id: string, hdIndex: number) =>
    entry(id, { network: 'evm', family: 'evm', passwordless: true, hdIndex, seedGroup });
  const WALLETS = [
    entry('Phone', { passwordless: true }),
    entry('Own', {}),
    entry('App', { appProtected: true }),
    entry('Sends', { appProtected: true, noSendPassword: true }),
    account('First', 0),
    account('Second', 1),
  ];
  const tags = (testId: string) => screen.getByTestId(testId).textContent ?? '';

  it.each([false, true])('on the card, each row and a seed with its accounts (app password set: %s)', (appPasswordSet) => {
    useLiveStore.setState({ wallets: WALLETS, activeWalletId: 'Phone', appPasswordSet });
    render(<LiveLock />);
    expect(tags('live-lock-selected')).not.toMatch(/No pw|Own pw|App pw/);

    fireEvent.click(screen.getByTestId('live-lock-change'));
    fireEvent.click(screen.getByTestId('live-lock-group-toggle-4'));
    for (const id of ['live-lock-wallet-0', 'live-lock-group-4', 'live-lock-wallet-4', 'live-lock-wallet-5']) {
      expect(tags(id), id).not.toMatch(/No pw|Own pw|App pw/);
    }
    // A wallet that has a password says which, and one that sends with none still says so.
    expect(tags('live-lock-wallet-1').includes('Own pw')).toBe(appPasswordSet);
    expect(tags('live-lock-wallet-2').includes('App pw')).toBe(appPasswordSet);
    expect(tags('live-lock-wallet-3')).toContain('Sends without pw');
  });
});
