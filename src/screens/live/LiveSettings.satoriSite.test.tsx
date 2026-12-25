/**
 * @vitest-environment jsdom
 *
 * Settings > Connected sites in the Android app, where the Satori tab's site is connected to the wallet;
 * not in the app where the shell has no such tab, and as before in the extension. A disconnect's way to
 * the page is screens/satoriPage/SatoriPage.disconnect.test.tsx.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const native = vi.hoisted(() => ({ page: null as unknown }));
vi.mock('#platform-native', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  get nativeSatoriPage() {
    return native.page;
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
const row = () => screen.queryByTestId('live-settings-row-sites');
const open = () => fireEvent.click(screen.getByTestId('live-settings-row-sites'));

beforeAll(async () => {
  setStorageForTests(new MemoryStorageAdapter());
  store = (await import('../../store/liveStore')).useLiveStore;
  LiveSettings = (await import('./LiveSettings')).LiveSettings;
});
afterEach(() => {
  cleanup();
  native.page = null;
  vi.unstubAllGlobals();
});

describe('Settings > Connected sites', () => {
  it('is in the Android app, under Expert as in the extension, without the browser’s own switch', () => {
    vi.stubGlobal('__NATIVE__', true);
    native.page = {};
    show('basic');
    expect(row()).toBeNull();
    cleanup();

    show('expert');
    expect(row()).toBeTruthy();
    open();
    expect(screen.getByTestId('live-connected-sites')).toBeTruthy();
    expect(screen.queryByTestId('live-set-evm-default-wallet')).toBeNull();
    expect(screen.getByTestId('live-sites-empty').textContent).toContain('Open the wallet you want, then the Satori tab: it asks to connect.');
  });

  it('is named in Basic mode’s line about Expert, in the Android app', () => {
    vi.stubGlobal('__NATIVE__', true);
    native.page = {};
    show('basic');
    expect(screen.getByText(/Expert adds servers, addresses, connected sites, export/)).toBeTruthy();
  });

  it('is not in an app whose shell has no such tab', () => {
    vi.stubGlobal('__NATIVE__', true);
    show('expert');
    expect(row()).toBeNull();
    cleanup();
    show('basic');
    expect(screen.getByText(/Expert adds servers, addresses, export/)).toBeTruthy();
  });

  it('is in the extension as before', () => {
    show('expert');
    open();
    expect(screen.getByTestId('live-set-evm-default-wallet')).toBeTruthy();
    expect(screen.getByTestId('live-sites-empty').textContent).toContain('will appear here');
  });
});
