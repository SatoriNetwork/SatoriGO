/**
 * @vitest-environment jsdom
 *
 * Settings > Connected sites: not in an app, where no site reaches the wallet, and in the extension.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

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
  vi.unstubAllGlobals();
});

describe('Settings > Connected sites', () => {
  it('is not in an app', () => {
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
