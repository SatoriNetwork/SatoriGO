/**
 * @vitest-environment jsdom
 *
 * Settings > Phone data: a row in the Android app only (where `nativePhoneData` is there), in Basic
 * mode too. The screen itself is LivePhoneData.test.tsx.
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
