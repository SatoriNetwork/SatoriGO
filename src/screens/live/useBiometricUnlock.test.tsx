/**
 * @vitest-environment jsdom
 *
 * The lock screens' fingerprint or face unlock: when the passwords saved for it are deleted. Only
 * when the phone says the saved one can never be read ("gone"), or it was refused as the password.
 * An unlock that fails for anything else (the vault's key store silent for a moment) deletes nothing,
 * on each of the three screens that offer it. And which saved password a wallet's lock asks for.
 *
 * The screens and the store are the real ones; the phone's biometric and the wallet service are stubbed.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const phone = vi.hoisted(() => ({
  /** The passwords saved behind the fingerprint, by slot. */
  saved: new Map<string, string>(),
  /** What the fingerprint's read answers in place of the saved password. */
  refusal: null as 'failed' | 'gone' | 'cancelled' | null,
  /** What an unlock does with any password. */
  unlock: (async () => false) as () => Promise<boolean>,
  asked: 0,
  /** The slots the fingerprint was asked for. */
  prompted: [] as string[],
}));

vi.mock('#platform-native', async (original) => ({
  ...(await original<typeof import('#platform-native')>()),
  nativeHaptic: () => undefined,
  nativeBiometric: {
    kind: async () => 'fingerprint',
    save: async (slot: string, password: string) => void phone.saved.set(slot, password),
    has: async (slot: string) => phone.saved.has(slot),
    read: async (slot: string) => {
      phone.prompted.push(slot);
      return phone.refusal ? { value: null, outcome: phone.refusal } : { value: phone.saved.get(slot)! };
    },
    removeAll: async () => phone.saved.clear(),
  },
}));

vi.mock('../../services/chain/liveWallet', () => {
  class BroadcastGatedError extends Error {}
  class LiveWalletService {
    private locks = 0;
    lockCount() {
      return this.locks;
    }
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
      return true;
    }
    appUnlocked() {
      return false;
    }
    lockApp() {
      this.locks++;
    }
    unlock() {
      phone.asked++;
      return phone.unlock();
    }
    unlockApp() {
      phone.asked++;
      return phone.unlock();
    }
  }
  return { LiveWalletService, BroadcastGatedError };
});

vi.mock('../../services/prices', () => ({ fetchPrices: async () => ({}) }));

import { LiveAppLock } from './LiveAppLock';
import { LiveLock } from './LiveLock';
import { LiveMagicImport } from './LiveMagicImport';
import { useLiveStore } from '../../store/liveStore';
import type { LiveWalletService, WalletSummary } from '../../services/chain/liveWallet';
import type { MagicTarget } from '../../services/magicImport';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';

const WORDS = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

/** A vault that cannot be read just now, after a right password too. */
const silent = async (): Promise<boolean> => {
  throw new Error('Could not read the vault entry');
};
const wrongPassword = async () => false;

function magic() {
  const keys = {
    read: async () => ({ status: 'found' as const, values: { mnemonics: JSON.stringify([WORDS]) }, unreadable: [] }),
    kept: async () => ({ status: 'kept' as const }),
    finish: async () => undefined,
  };
  const service = {
    hasAppPassword: async () => true,
    appUnlocked: () => false,
    listWallets: async () => [],
    lockApp: () => undefined,
    unlockApp: () => {
      phone.asked++;
      return phone.unlock();
    },
  };
  return <LiveMagicImport keys={keys} onDone={() => undefined} service={service as unknown as MagicTarget & Pick<LiveWalletService, 'lockApp'>} />;
}

const appLock = () => <LiveAppLock />;
const walletLock = () => {
  const wallet = { id: 'w1', name: 'My Evrmore', network: 'mainnet', createdAt: 1, active: true, kind: 'seed', passwordless: false, appProtected: true };
  useLiveStore.setState({ wallets: [wallet as WalletSummary], activeWalletId: 'w1', appPasswordSet: true });
  return <LiveLock />;
};

beforeEach(async () => {
  vi.stubGlobal('__NATIVE__', true);
  const storage = new MemoryStorageAdapter();
  await storage.set('biometricUnlock', true);
  setStorageForTests(storage);
  phone.saved = new Map([
    ['app', 'the app password'],
    ['wallet:w2', 'another'],
  ]);
  phone.refusal = null;
  phone.asked = 0;
  phone.prompted = [];
  useLiveStore.setState({ error: null });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const button = () => screen.queryByTestId('live-biometric-unlock');
const note = () => screen.queryByTestId('live-biometric-note');
/** The screen asks for the fingerprint by itself when it appears; this waits until what that led to is over. */
const settled = () => new Promise((done) => setTimeout(done, 50));

describe.each([
  ['the app lock', appLock],
  ['the wallet lock', walletLock],
])('%s, after the fingerprint gave the saved password', (_name, shown) => {
  it('keeps the saved passwords and the button when the unlock fails for anything but the password, and says what the password form says', async () => {
    phone.unlock = silent;
    render(shown());
    await waitFor(() => expect(phone.asked).toBe(1));
    await settled();
    expect(phone.saved.size).toBe(2);
    expect(button()).toBeTruthy();
    expect(note()).toBeNull();
    expect(screen.getByText('Could not open this wallet. Try again.')).toBeTruthy();
    expect(screen.queryByText('Incorrect password. Try again.')).toBeNull();
    // The next try can work.
    fireEvent.click(button()!);
    await waitFor(() => expect(phone.asked).toBe(2));
    expect(phone.saved.size).toBe(2);
  });

  it('deletes them when the password is wrong, and says why the button went', async () => {
    phone.unlock = wrongPassword;
    render(shown());
    await waitFor(() => expect(note()).toBeTruthy());
    expect(phone.saved.size).toBe(0);
    expect(button()).toBeNull();
    expect(screen.getByText('Incorrect password. Try again.')).toBeTruthy();
  });
});

describe("the old version's screen, after the fingerprint gave the saved password", () => {
  it('keeps the saved passwords when the unlock fails for anything but the password, and has the button at the next try', async () => {
    phone.unlock = silent;
    render(magic());
    await screen.findByTestId('live-magic-import-failed');
    await settled();
    expect(phone.saved.size).toBe(2);
    fireEvent.click(screen.getByText('Try again'));
    await screen.findByTestId('live-magic-import-password');
    await waitFor(() => expect(button()).toBeTruthy());
    expect(note()).toBeNull();
    expect(phone.saved.size).toBe(2);
  });

  it('deletes them when the password is wrong, and says why the button went', async () => {
    phone.unlock = wrongPassword;
    render(magic());
    await waitFor(() => expect(note()).toBeTruthy());
    expect(phone.saved.size).toBe(0);
    expect(button()).toBeNull();
    expect(screen.getByText('Incorrect password. Try again.')).toBeTruthy();
  });
});

describe('the lock of a wallet with no password, once an app password is set', () => {
  it("offers no fingerprint and asks for none: opening it moves it under the app's password, which the person may decline", async () => {
    const wallet = { id: 'w1', name: 'My Evrmore', network: 'mainnet', createdAt: 1, active: true, kind: 'seed', passwordless: true };
    useLiveStore.setState({ wallets: [wallet as WalletSummary], activeWalletId: 'w1', appPasswordSet: true });
    render(<LiveLock />);
    await settled();
    expect(phone.prompted).toEqual([]);
    expect(button()).toBeNull();
  });
});

describe('what the read itself says', () => {
  it('"gone" deletes the saved passwords, "failed" nothing', async () => {
    phone.refusal = 'failed';
    render(appLock());
    await waitFor(() => expect(button()).toBeTruthy());
    await settled();
    expect(phone.saved.size).toBe(2);
    expect(note()).toBeNull();
    phone.refusal = 'gone';
    fireEvent.click(button()!);
    await waitFor(() => expect(note()).toBeTruthy());
    expect(phone.saved.size).toBe(0);
    expect(phone.asked).toBe(0);
  });
});

describe('a tap the phone cannot answer', () => {
  const WORDS_TO_THEM =
    'Fingerprint did not work. Unlock with your password. If this keeps happening, turn Fingerprint off and on again in Settings, Security.';

  it.each([
    ['the app lock', appLock],
    ['the wallet lock', walletLock],
  ])('%s says so and what to do, and deletes nothing; the ask it makes by itself says nothing', async (_name, shown) => {
    phone.refusal = 'failed';
    render(shown());
    await waitFor(() => expect(button()).toBeTruthy());
    await settled();
    expect(note()).toBeNull();
    fireEvent.click(button()!);
    await waitFor(() => expect(note()?.textContent).toBe(WORDS_TO_THEM));
    expect(button()).toBeTruthy();
    expect(phone.saved.size).toBe(2);
  });

  it('is not said of a prompt the person closed', async () => {
    phone.refusal = 'cancelled';
    render(appLock());
    await waitFor(() => expect(button()).toBeTruthy());
    await settled();
    fireEvent.click(button()!);
    await settled();
    expect(note()).toBeNull();
    expect(phone.saved.size).toBe(2);
  });

  it('is taken back by a tap that the phone answers', async () => {
    phone.unlock = silent;
    phone.refusal = 'failed';
    render(appLock());
    await waitFor(() => expect(button()).toBeTruthy());
    await settled();
    fireEvent.click(button()!);
    await waitFor(() => expect(note()).toBeTruthy());
    phone.refusal = null;
    fireEvent.click(button()!);
    await waitFor(() => expect(phone.asked).toBe(1));
    await settled();
    expect(note()).toBeNull();
  });
});
