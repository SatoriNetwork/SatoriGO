/**
 * @vitest-environment jsdom
 *
 * Settings > Notifications: the browser's own everywhere but in the Android app, where it holds the
 * alerts' switch (LiveAlerts.test.tsx is the switch itself), under LiveAlerts.tsx's one line that
 * says whether Settings shows it.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

/** `shown` null: the line as the build ships it. */
const native = vi.hoisted(() => ({ alerts: null as unknown, shown: null as boolean | null }));
vi.mock('#platform-native', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  get nativeAlerts() {
    return native.alerts;
  },
}));
vi.mock('./LiveAlerts', async (original) => {
  const real = await original<typeof import('./LiveAlerts')>();
  return {
    ...real,
    get ALERTS_IN_SETTINGS() {
      return native.shown ?? real.ALERTS_IN_SETTINGS;
    },
  };
});
vi.mock('../../services/alerts/app', () => ({ writeWatch: async () => undefined }));
vi.mock('../../services/prices', () => ({ fetchPrices: async () => ({}) }));

import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import { NavProvider } from './LiveNav';

const NAV = { tab: 'assets' as const, section: 'settings' as const, openTab: () => {}, openSettings: () => {} };
const SWITCH = 'Notify me when money arrives';
let LiveSettings: (typeof import('./LiveSettings'))['LiveSettings'];
let store: typeof import('../../store/liveStore').useLiveStore;

const phone = { status: async () => ({ on: false, allowed: false, lastRun: null, answered: false, watched: null }) };

const wallet = (id: string, family: 'utxo' | 'monero') => ({
  id,
  name: `Wallet ${id}`,
  network: 'mainnet',
  createdAt: 1,
  active: id === 'a',
  kind: 'seed' as const,
  address: `E${id}`,
  passwordless: false,
  family,
});

function show(mode: 'basic' | 'expert', families: ('utxo' | 'monero')[] = ['utxo']) {
  // Settings reads the wallets as it opens, and this storage holds none: it would empty the list.
  store.setState({
    wallets: families.map((family, i) => wallet('ab'[i]!, family)),
    activeWalletId: 'a',
    loadWallets: async () => {},
  });
  store.getState().setSettingsMode(mode);
  render(
    <NavProvider value={NAV}>
      <LiveSettings onBack={() => {}} onOpenAddressBook={() => {}} />
    </NavProvider>,
  );
}

const row = () => screen.queryByTestId('live-settings-row-notifications');

beforeAll(async () => {
  setStorageForTests(new MemoryStorageAdapter());
  store = (await import('../../store/liveStore')).useLiveStore;
  LiveSettings = (await import('./LiveSettings')).LiveSettings;
});

afterEach(() => {
  cleanup();
  native.alerts = null;
  native.shown = null;
});

describe('Settings > Notifications', () => {
  it.each([false, true])('is the browser\'s own outside the Android app (the line %s)', (shown) => {
    native.shown = shown;
    show('basic');
    fireEvent.click(row()!);
    expect(screen.getByTestId('live-set-notify-deposits')).toBeTruthy();
    expect(screen.queryByTestId('live-alerts')).toBeNull();
  });

  it('is there in the Android app as the build ships', () => {
    native.alerts = phone;
    show('basic');
    expect(row()).not.toBeNull();
  });

  it('is not there in the Android app while the line is off', () => {
    native.alerts = phone;
    native.shown = false;
    show('expert');
    expect(row()).toBeNull();
  });

  it('holds the alerts\' switch in the Android app once the line is on, in Basic mode too, and not the browser\'s', async () => {
    native.alerts = phone;
    native.shown = true;
    show('basic');
    fireEvent.click(row()!);
    expect(await screen.findByRole('switch', { name: SWITCH })).toBeTruthy();
    expect(screen.queryByTestId('live-set-notify-deposits')).toBeNull();
  });

  it.each([
    ['says nothing of Monero to a person without a Monero wallet', ['utxo', 'utxo'] as const, false],
    ['says Monero is not watched to a person with a Monero wallet, whichever is open', ['utxo', 'monero'] as const, true],
  ])('%s', async (_, families, said) => {
    native.alerts = phone;
    native.shown = true;
    show('basic', [...families]);
    fireEvent.click(row()!);
    await screen.findByRole('switch', { name: SWITCH });
    expect((screen.getByTestId('live-alerts').textContent ?? '').includes('Monero is not watched')).toBe(said);
  });

  // The phone's own count decides, not the kinds of the wallets.
  it.each([
    ['says nothing is watched where the phone keeps no account, to a person with a wallet of another kind too', ['utxo', 'monero'] as const, 0, true],
    ['does not say so before the phone is told what to watch, to a person whose wallets are all Monero either', ['monero', 'monero'] as const, null, false],
    ['does not say so where the phone watches an account', ['utxo', 'monero'] as const, 1, false],
  ])('%s', async (_, families, watched, said) => {
    native.alerts = { status: async () => ({ on: true, allowed: true, lastRun: null, answered: false, watched }) };
    native.shown = true;
    show('basic', [...families]);
    fireEvent.click(row()!);
    await screen.findByRole('switch', { name: SWITCH });
    expect((screen.getByTestId('live-alerts').textContent ?? '').includes('Nothing is watched')).toBe(said);
  });
});
