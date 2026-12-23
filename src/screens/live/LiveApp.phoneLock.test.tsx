/**
 * @vitest-environment jsdom
 *
 * THE IDLE LOCK IN THE ANDROID APP, for a wallet with no password. Elsewhere such a wallet is not
 * locked for idling: it would open again with nothing asked (LiveApp.test.tsx). Here the phone's own
 * lock is asked to open it again, so the timer runs, but on a phone that has no lock.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, act, waitFor, cleanup } from '@testing-library/react';
import type { PhoneLockAnswer } from '../../platform/types';

const phone = vi.hoisted(() => ({ answer: 'passed' as PhoneLockAnswer }));

vi.mock('#platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#platform-native')>()),
  nativePhoneLock: async () => phone.answer,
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
    async exists() {
      return true;
    }
    async listWallets() {
      return [];
    }
    activeWalletId() {
      return null;
    }
    isUnlocked() {
      return false;
    }
    getProvider() {
      return {};
    }
    lock() {}
    async hasAppPassword() {
      return false;
    }
    async hasRecoveryCode() {
      return false;
    }
    async appPasswordRequired() {
      return false;
    }
    appUnlocked() {
      return false;
    }
    lockApp() {}
  }
  return { LiveWalletService, BroadcastGatedError };
});

vi.mock('../../services/prices', () => ({ fetchPrices: async () => ({}) }));
vi.mock('./LiveHome', () => ({ LiveHome: () => null }));
vi.mock('./LiveLock', () => ({ LiveLock: () => null }));

import { LiveApp } from './LiveApp';
import { useLiveStore } from '../../store/liveStore';
import { forgetPhoneLock, passPhoneLock } from '../../services/phoneLock';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';

const IDLE_MS = 5 * 60_000;

/** The wallet with no password, open, after the phone's lock answered `answer`. */
async function openAfter(answer: PhoneLockAnswer) {
  phone.answer = answer;
  forgetPhoneLock();
  expect(await passPhoneLock()).toBe(true);
  render(<LiveApp />);
  await waitFor(() => expect(useLiveStore.getState().phase).toBe('locked'));
  vi.useFakeTimers();
  act(() => {
    useLiveStore.setState({
      phase: 'ready',
      syncing: 'idle',
      autoLockMinutes: 5,
      appPasswordSet: false,
      appUnlocked: false,
      wallets: [{ id: 'w-1', name: 'Open', passwordless: true } as never],
      activeWalletId: 'w-1',
      address: '',
    });
  });
}

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
});

afterEach(() => {
  useLiveStore.getState().stopAutoRefresh();
  vi.useRealTimers();
  cleanup();
});

describe('LiveApp auto-lock in the Android app: a wallet with no password', () => {
  it('is locked after the idle time, to be opened again by the phone\'s lock', async () => {
    await openAfter('passed');
    act(() => {
      vi.advanceTimersByTime(IDLE_MS - 20_000);
    });
    expect(useLiveStore.getState().phase).toBe('ready');
    act(() => {
      vi.advanceTimersByTime(40_000);
    });
    expect(useLiveStore.getState().phase).toBe('locked');
  });

  it('is left open on a phone with no lock: a lock that opens at a tap only costs the tap', async () => {
    await openAfter('none');
    act(() => {
      vi.advanceTimersByTime(IDLE_MS + 20_000);
    });
    expect(useLiveStore.getState().phase).toBe('ready');
  });
});
