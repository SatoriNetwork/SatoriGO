/**
 * @vitest-environment jsdom
 *
 * SENTENCES THAT HAVE TO BE READ WHOLE. `.row-desc` cuts a row's description at two lines, and on a
 * phone 411 px wide these lost their end: what the fingerprint keeps, which wallet sends with nothing
 * typed, which password opens a wallet. jsdom lays nothing out, so what is held is that none of them is
 * a `.row-desc` (Settings > Notifications' own is held in LiveAlerts.test.tsx).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('#platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#platform-native')>()),
  nativeBiometric: { kind: async () => 'biometrics', has: async () => false },
}));
vi.mock('../../services/prices', () => ({ fetchPrices: async () => ({}) }));

import { LiveSettings } from './LiveSettings';
import { NavProvider } from './LiveNav';
import { useLiveStore } from '../../store/liveStore';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';

const NAV = { tab: 'assets' as const, section: 'settings' as const, openTab: () => {}, openSettings: () => {} };

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const wallet = (id: string, name: string, over: object) =>
  ({ id, name, kind: 'seed', network: 'mainnet', passwordless: false, ...over }) as never;

/** Settings, on one of its screens: two wallets under an app password, the active one sending with nothing typed. */
function open(row: 'security' | 'wallets') {
  vi.stubGlobal('__NATIVE__', true);
  setStorageForTests(new MemoryStorageAdapter());
  useLiveStore.setState({
    appPasswordSet: true,
    requirePasswordToSend: true,
    wallets: [
      wallet('a', 'My savings', { appProtected: true, noSendPassword: true }),
      wallet('b', 'Second wallet', { appProtected: false }),
    ],
    activeWalletId: 'a',
  });
  render(
    <NavProvider value={NAV}>
      <LiveSettings onBack={() => {}} onOpenAddressBook={() => {}} />
    </NavProvider>,
  );
  fireEvent.click(screen.getByTestId(`live-settings-row-${row}`));
}

const isWhole = (el: HTMLElement) => expect(el.closest('.row-desc')).toBeNull();

describe('a sentence that has to be read whole is not cut at two lines', () => {
  it('what unlocking with biometrics keeps', async () => {
    open('security');
    await screen.findByTestId('live-biometric-row');
    isWhole(screen.getByText(/The password stays on this phone and cannot be read without your fingerprint or face\./));
  });

  it('which wallet sends with nothing typed', () => {
    open('security');
    isWhole(screen.getByText(/^On for your other wallets\. My savings is set to send with nothing typed/));
  });

  it('which password opens each wallet', () => {
    open('wallets');
    isWhole(screen.getByTestId('live-settings-wallet-pw-a'));
    isWhole(screen.getByTestId('live-settings-wallet-pw-b'));
  });
});
