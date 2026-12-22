/**
 * @vitest-environment jsdom
 *
 * Settings > Phone data: a row in the Android app only (where `nativePhoneData` is there), in Basic
 * mode too. The screen itself is LivePhoneData.test.tsx. And what removing the last wallet says of
 * it: liveStore.removeWallet.test.ts has what it does.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const native = vi.hoisted(() => ({ phone: null as unknown }));
vi.mock('#platform-native', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  get nativePhoneData() {
    return native.phone;
  },
}));
vi.mock('../../services/prices', () => ({ fetchPrices: async () => ({}) }));

import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import { NavProvider } from './LiveNav';

const NAV = { tab: 'assets' as const, section: 'settings' as const, openTab: () => {}, openSettings: () => {} };
let LiveSettings: (typeof import('./LiveSettings'))['LiveSettings'];
let store: typeof import('../../store/liveStore').useLiveStore;

function show(mode: 'basic' | 'expert') {
  store.getState().setSettingsMode(mode);
  render(
    <NavProvider value={NAV}>
      <LiveSettings onBack={() => {}} onOpenAddressBook={() => {}} />
    </NavProvider>,
  );
}

beforeAll(async () => {
  setStorageForTests(new MemoryStorageAdapter());
  store = (await import('../../store/liveStore')).useLiveStore;
  LiveSettings = (await import('./LiveSettings')).LiveSettings;
});

afterEach(() => {
  cleanup();
  native.phone = null;
});

describe('Settings > Phone data', () => {
  it.each(['basic', 'expert'] as const)('is not there outside the Android app (%s)', (mode) => {
    show(mode);
    expect(screen.queryByTestId('live-settings-row-phone')).toBeNull();
  });

  it.each(['basic', 'expert'] as const)('is there in the Android app and opens its screen (%s)', async (mode) => {
    native.phone = {
      status: async () => ({ paired: false, host: null, on: false, lastSent: null, waiting: 0, problem: null, locationService: true }),
      permissions: async () => ({ location: 'prompt', notifications: 'prompt', background: 'prompt' }),
    };
    show(mode);
    fireEvent.click(screen.getByTestId('live-settings-row-phone'));
    expect(await screen.findByRole('switch', { name: 'Send my location to my neuron' })).toBeTruthy();
  });
});

describe('removing a wallet, with Phone data', () => {
  const LAST =
    'This is your LAST wallet. Removing it deletes its encrypted vault and returns you to onboarding. You will need its recovery phrase to restore access. This cannot be undone.';
  const LAST_AND_PHONE =
    "This is your LAST wallet. Removing it deletes its encrypted vault and returns you to onboarding. You will need its recovery phrase to restore access. This phone stops sending your location and deletes your neuron's code and any points still waiting. This cannot be undone.";

  const wallet = (id: string, active: boolean) => ({
    id,
    name: `Wallet ${id}`,
    network: 'mainnet',
    createdAt: 1,
    active,
    kind: 'seed' as const,
    address: `E${id}`,
    passwordless: false,
    family: 'utxo' as const,
  });
  const phoneWith = (status: object) => ({
    status: async () => ({ paired: false, host: null, on: false, lastSent: null, waiting: 0, problem: null, locationService: true, ...status }),
  });

  async function confirmFor(ids: string[]): Promise<string | null | undefined> {
    // Settings reads the wallets as it opens, and this storage holds none: it would empty the list.
    store.setState({ wallets: ids.map((id, i) => wallet(id, i === 0)), activeWalletId: ids[0]!, loadWallets: async () => {} });
    show('basic');
    fireEvent.click(screen.getByTestId('live-settings-row-wallets'));
    fireEvent.click(screen.getByTestId(`live-wallet-remove-${ids[0]}`));
    return (await screen.findByRole('dialog')).querySelector('.modal-body')?.textContent;
  }

  it.each([
    ['paired', { paired: true, on: true }],
    ['paired and switched off', { paired: true }],
    ['holding a code that no longer works', { problem: 'scan-again' }],
  ])('says the last one also ends it on a phone %s', async (_, status) => {
    native.phone = phoneWith(status);
    expect(await confirmFor(['a'])).toBe(LAST_AND_PHONE);
  });

  it('says nothing of it on a phone where it was never set up', async () => {
    native.phone = phoneWith({});
    expect(await confirmFor(['a'])).toBe(LAST);
  });

  it('still asks, without it, when the phone cannot be read', async () => {
    native.phone = { status: async () => Promise.reject(new Error('unreadable')) };
    expect(await confirmFor(['a'])).toBe(LAST);
  });

  it('is as it was outside the Android app', async () => {
    expect(await confirmFor(['a'])).toBe(LAST);
  });

  it('says nothing of it while another wallet stays', async () => {
    native.phone = phoneWith({ paired: true, on: true });
    expect(await confirmFor(['a', 'b'])).toBe(
      'This removes the wallet and its encrypted vault from this device. You will need its recovery phrase to restore access. This cannot be undone.',
    );
  });
});
