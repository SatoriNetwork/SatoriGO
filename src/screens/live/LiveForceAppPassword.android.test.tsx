/**
 * @vitest-environment jsdom
 *
 * THE SAME SCREEN IN THE ANDROID APP, where the password is an offer (services/phoneLock.ts): it has
 * a "Not now", says what that means, and names the phone's lock as what stands between a stranger and
 * the wallet. Every other build: LiveForceAppPassword.test.tsx, where the screen has no way past.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import type { PhoneLockAnswer } from '../../platform/types';

const phone = vi.hoisted(() => ({ answers: [] as PhoneLockAnswer[] }));

vi.mock('#platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#platform-native')>()),
  nativePhoneLock: async () => phone.answers.shift() ?? 'failed',
}));

vi.mock('../../services/chain/liveWallet', () => {
  class BroadcastGatedError extends Error {}
  class LiveWalletService {
    activeWalletFamily() {
      return 'utxo';
    }
    evmChainKey() {
      return null;
    }
    getProvider() {
      return {};
    }
    appUnlocked() {
      return false;
    }
    async revealNoPasswordBackup() {
      return { kind: 'seed' as const, secret: 'the words of this wallet' };
    }
  }
  return { LiveWalletService, BroadcastGatedError };
});

vi.mock('../../services/prices', () => ({ fetchPrices: async () => ({}) }));

import { LiveForceAppPassword } from './LiveForceAppPassword';
import { useLiveStore } from '../../store/liveStore';
import type { WalletSummary } from '../../services/chain/liveWallet';
import { forgetPhoneLock } from '../../services/phoneLock';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';

const realDecline = useLiveStore.getState().declineAppPassword;
const text = () => screen.getByTestId('live-force-app-password').textContent ?? '';
const EM_DASH = String.fromCharCode(0x2014);

/** First addresses of different words: wallets of different words never share one. */
const ADDRESSES = ['EXfUwzGUCJp3AjmxqRVKV8DnpJhTGiuGqU', 'EL5C8gr3BSLizPgcinprrGYaNAsA5smB7b'];

function show(names: string[]) {
  const wallets = names.map(
    (name, i) =>
      ({ id: `w-${i}`, name, network: 'mainnet', createdAt: 1, active: i === 0, kind: 'seed', address: ADDRESSES[i], passwordless: true, family: 'utxo' }) as WalletSummary,
  );
  useLiveStore.setState({ wallets, activeWalletId: 'w-0', phase: 'force-app-password', appPasswordSet: false, appUnlocked: false, error: null });
  render(<LiveForceAppPassword />);
}

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
  document.documentElement.dataset.native = 'true';
  forgetPhoneLock();
  phone.answers = [];
});

afterEach(() => {
  delete document.documentElement.dataset.native;
  useLiveStore.setState({ declineAppPassword: realDecline, wallets: [], activeWalletId: null, error: null });
  cleanup();
});

describe('the offer of an app password, in the Android app', () => {
  it('has a "Not now", and tapping it is the store\'s "Not now"', async () => {
    const decline = vi.fn(async () => {});
    useLiveStore.setState({ declineAppPassword: decline });
    show(['Wallet 1', 'Wallet 2']);
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(decline).toHaveBeenCalledTimes(1));
  });

  it('says plainly what "Not now" means, and where the password can be set later', () => {
    show(['Wallet 1', 'Wallet 2']);
    const means = screen.getByTestId('live-force-app-pw-not-now-means').textContent ?? '';
    expect(means).toMatch(/anyone who can unlock this phone can open Satori\./);
    // By the row's own name: Security also has "Set password", which is another thing.
    expect(means).toMatch(/You can set an app password later in Settings, Security\./);
    expect(means).toMatch(/leaves your wallets as they are/);
  });

  it('names the phone\'s lock, not "this device", as what a stranger must get past', () => {
    show(['Wallet 1', 'Wallet 2']);
    expect(text()).toMatch(/Both of your wallets open with no password at all\. Anyone who can unlock this phone can open Satori and spend from them\./);
    expect(text()).not.toMatch(/use this device|this computer/);
    expect(text()).not.toMatch(/All two|not supported|this release/i);
    expect(text()).not.toContain(EM_DASH);
  });

  it('speaks of one wallet as one', () => {
    show(['Only']);
    expect(screen.getByTestId('live-force-app-pw-not-now-means')).toHaveTextContent(/leaves your wallet as it is/);
  });

  it('a phrase asked for and the phone\'s lock not passed: no phrase, and the screen says why', async () => {
    phone.answers = ['cancelled', 'passed'];
    show(['Wallet 1', 'Wallet 2']);
    fireEvent.click(screen.getByTestId('live-force-app-password-reveal-0'));
    await waitFor(() => expect(screen.getByTestId('live-force-app-pw-error')).toHaveTextContent(/your phone's lock/i));
    expect(screen.queryByText('the words of this wallet')).toBeNull();
    // Asked again and passed: the phrase.
    fireEvent.click(screen.getByTestId('live-force-app-password-reveal-0'));
    await waitFor(() => expect(screen.getByText('the words of this wallet')).toBeTruthy());
  });
});
