/**
 * @vitest-environment jsdom
 *
 * Settings > Security, the row that unlocks with a fingerprint or face. It is there only where the phone
 * has one enrolled, which the person changes in the phone's own Settings, with this screen left standing.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const phone = vi.hoisted(() => ({ enrolled: null as 'fingerprint' | null, saved: new Map<string, string>() }));
vi.mock('#platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#platform-native')>()),
  nativePhoneLock: async () => 'passed' as const, // the Android app's: a wallet with no password opens behind it
  nativeBiometric: {
    kind: async () => phone.enrolled,
    has: async (slot: string) => phone.saved.has(slot),
    save: async (slot: string, password: string) => void phone.saved.set(slot, password),
    removeAll: async () => phone.saved.clear(),
    keepWallets: async () => {},
  },
}));
vi.mock('../../services/prices', () => ({ fetchPrices: async () => ({}) }));

import { LiveSettings } from './LiveSettings';
import { NavProvider } from './LiveNav';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import { biometricUnlockEnabled, setBiometricUnlockEnabled } from '../../services/biometricUnlock';
import { liveService, useLiveStore } from '../../store/liveStore';
import { APP_PW, openAndProtect } from '../../test/protectedWallet';

const NAV = { tab: 'assets' as const, section: 'settings' as const, openTab: () => {}, openSettings: () => {} };

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the row that unlocks with a fingerprint', () => {
  it('comes and goes with the finger, on coming back to the app', async () => {
    vi.stubGlobal('__NATIVE__', true);
    setStorageForTests(new MemoryStorageAdapter());
    render(
      <NavProvider value={NAV}>
        <LiveSettings onBack={() => {}} onOpenAddressBook={() => {}} />
      </NavProvider>,
    );
    await act(async () => fireEvent.click(screen.getByTestId('live-settings-row-security')));
    expect(screen.queryByTestId('live-biometric-row')).toBeNull();

    phone.enrolled = 'fingerprint';
    act(() => void window.dispatchEvent(new Event('satori-resume')));
    expect(await screen.findByTestId('live-biometric-row')).toBeTruthy();

    phone.enrolled = null;
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    await waitFor(() => expect(screen.queryByTestId('live-biometric-row')).toBeNull());
  });
});

// The password that goes behind the finger is checked first, by the real wallet: what is saved is typed for them at
// the next unlock, so a wrong word kept here would be refused there.
describe('turning it on', () => {
  const state = () => useLiveStore.getState();
  const WORDS = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
  const WALLET_PW = 'wallet-password-one';

  beforeEach(async () => {
    vi.stubGlobal('WebSocket', class {
      static readonly OPEN = 1;
      constructor() {
        throw new Error('no network in unit tests');
      }
    });
    setStorageForTests(new MemoryStorageAdapter());
    phone.saved.clear();
    await state().resetLiveWallet();
    await state().init();
  });
  afterEach(() => {
    state().stopAutoRefresh();
    phone.enrolled = null;
  });

  async function row() {
    vi.stubGlobal('__NATIVE__', true);
    phone.enrolled = 'fingerprint';
    render(
      <NavProvider value={NAV}>
        <LiveSettings onBack={() => {}} onOpenAddressBook={() => {}} />
      </NavProvider>,
    );
    await act(async () => fireEvent.click(screen.getByTestId('live-settings-row-security')));
    return screen.findByTestId('live-biometric-row');
  }

  async function typed(password: string) {
    if (!screen.queryByTestId('live-biometric-pw')) {
      await row();
      fireEvent.click(screen.getByTestId('live-biometric-toggle'));
    }
    fireEvent.change(screen.getByTestId('live-biometric-pw'), { target: { value: password } });
    fireEvent.click(screen.getByTestId('live-biometric-submit'));
  }

  async function refusedThenSaved(right: string, slot: string) {
    await typed('not the password');
    await waitFor(
      () => expect(screen.getByRole('alert')).toHaveTextContent('That password did not open this wallet.'),
      { timeout: 25_000 },
    );
    expect([...phone.saved]).toEqual([]);
    expect(await biometricUnlockEnabled()).toBe(false);
    await typed(right);
    await waitFor(() => expect([...phone.saved]).toEqual([[slot, right]]), { timeout: 25_000 });
    expect(await biometricUnlockEnabled()).toBe(true);
  }

  it('a wallet that had no password, after "Open and protect it": the app password, and no other word', async () => {
    await state().importWallet(WORDS, '', 'EVR', 'mainnet');
    await openAndProtect(useLiveStore);
    await refusedThenSaved(APP_PW, 'app');
  }, 120_000);

  // As one moved from Magic is after "Not now".
  const NOTHING = 'This wallet has no password, so your fingerprint has nothing to stand in for. Set an app password first, just below.';

  it('a wallet with no password at all: none is asked, nothing is saved or turned on, and the row says what comes first', async () => {
    await state().importWallet(WORDS, '', 'EVR', 'mainnet');
    await state().loadWallets();
    const shown = await row();
    fireEvent.click(screen.getByTestId('live-biometric-toggle'));
    expect(screen.queryByTestId('live-biometric-pw')).toBeNull();
    expect(shown).toHaveTextContent(NOTHING);
    expect([...phone.saved]).toEqual([]);
    expect(await biometricUnlockEnabled()).toBe(false);
  });

  it('a wallet with no password, the fingerprint already on for another: it can still be turned off here', async () => {
    await state().importWallet(WORDS, '', 'EVR', 'mainnet');
    await state().loadWallets();
    vi.stubGlobal('__NATIVE__', true);
    await setBiometricUnlockEnabled(true);
    expect(await row()).toHaveTextContent(NOTHING);
    await waitFor(() => expect(screen.getByTestId('live-biometric-toggle')).toHaveAttribute('aria-checked', 'true'));
    await act(async () => void fireEvent.click(screen.getByTestId('live-biometric-toggle')));
    expect(await biometricUnlockEnabled()).toBe(false);
  });

  it('a wallet with no password once an app password is set: the app password, and it is kept for the app lock screen', async () => {
    await state().importWallet(WORDS, '', 'EVR', 'mainnet');
    // Who set an app password on an older build, which moved no wallet under it: theirs still has none.
    expect(await liveService().setAppPassword(APP_PW)).toBe(true);
    await state().init();
    expect(state().wallets[0]).toMatchObject({ passwordless: true });
    await refusedThenSaved(APP_PW, 'app');
  }, 120_000);

  it('a wallet under a password of its own: that one, and no other word', async () => {
    await state().importWallet(WORDS, WALLET_PW, 'EVR', 'mainnet');
    await state().loadWallets();
    await refusedThenSaved(WALLET_PW, `wallet:${state().activeWalletId}`);
  }, 120_000);
});
