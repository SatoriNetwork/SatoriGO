/**
 * @vitest-environment jsdom
 *
 * Settings > Security: a wallet's own password. Setting it, changing it and taking it off each say what happened.
 *
 * Real store, real LiveWalletService and real scrypt. A WebSocket that refuses to connect keeps every read off the
 * network.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../../services/prices', () => ({ fetchPrices: async () => ({}) }));

import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import { NavProvider } from './LiveNav';

class NoNetWebSocket {
  static readonly OPEN = 1;
  constructor() {
    throw new Error('no network in unit tests');
  }
}

/** A real scrypt per step: waitFor's 1 s default is far too short. */
const SCRYPT_WAIT = 25_000;

const VECTOR_MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

let storeMod: typeof import('../../store/liveStore');
let LiveSettings: (typeof import('./LiveSettings'))['LiveSettings'];
const state = () => storeMod.useLiveStore.getState();

const NAV_VALUE = {
  tab: 'assets' as const,
  section: 'settings' as const,
  openTab: () => {},
  openSettings: () => {},
};

const type = (testId: string, value: string) => fireEvent.change(screen.getByTestId(testId), { target: { value } });

async function submitAndRead(): Promise<string | null> {
  fireEvent.click(screen.getByTestId('live-change-pw-submit'));
  return (await screen.findByTestId('live-change-pw-success', {}, { timeout: SCRYPT_WAIT })).textContent;
}

beforeAll(async () => {
  (globalThis as { WebSocket?: unknown }).WebSocket = NoNetWebSocket;
  storeMod = await import('../../store/liveStore');
  LiveSettings = (await import('./LiveSettings')).LiveSettings;
  setStorageForTests(new MemoryStorageAdapter());
  await state().resetLiveWallet();
  await state().init();
});

afterEach(() => {
  state().stopAutoRefresh();
  cleanup();
});

describe("Settings > Security: a wallet's own password", () => {
  it('says whether the password was set, changed or removed', async () => {
    await state().importWallet(VECTOR_MNEMONIC, 'wallet-password-one', 'EVR', 'mainnet');
    await state().loadWallets();
    render(
      <NavProvider value={NAV_VALUE}>
        <LiveSettings onBack={() => {}} onOpenAddressBook={() => {}} />
      </NavProvider>,
    );
    fireEvent.click(screen.getByTestId('live-settings-row-security'));

    type('live-change-pw-old', 'wallet-password-one');
    type('live-change-pw-new', 'wallet-password-two');
    type('live-change-pw-confirm', 'wallet-password-two');
    expect(await submitAndRead()).toBe('Password changed.');

    type('live-change-pw-old', 'wallet-password-two');
    fireEvent.click(screen.getByTestId('live-change-pw-make-passwordless'));
    fireEvent.click(screen.getByTestId('passwordless-ack'));
    await waitFor(() => expect(screen.queryByTestId('live-change-pw-success')).toBeNull());
    expect(await submitAndRead()).toBe('Password removed.');

    // The line of the removal goes as soon as the new password is typed.
    type('live-change-pw-new', 'wallet-password-three');
    type('live-change-pw-confirm', 'wallet-password-three');
    expect(screen.queryByTestId('live-change-pw-success')).toBeNull();
    expect(await submitAndRead()).toBe('Password set.');
  }, 120_000);
});
