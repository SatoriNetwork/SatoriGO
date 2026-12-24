/**
 * @vitest-environment jsdom
 *
 * Settings > Security, the row that unlocks with a fingerprint or face. It is there only where the phone
 * has one enrolled, which the person changes in the phone's own Settings, with this screen left standing.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const phone = vi.hoisted(() => ({ enrolled: null as 'fingerprint' | null }));
vi.mock('#platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#platform-native')>()),
  nativeBiometric: { kind: async () => phone.enrolled, has: async () => false },
}));
vi.mock('../../services/prices', () => ({ fetchPrices: async () => ({}) }));

import { LiveSettings } from './LiveSettings';
import { NavProvider } from './LiveNav';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';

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
