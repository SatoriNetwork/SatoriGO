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
    lockApp() {}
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
