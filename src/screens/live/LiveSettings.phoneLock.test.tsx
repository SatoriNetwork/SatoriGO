/**
 * @vitest-environment jsdom
 *
 * THE ANDROID APP: with no app password, the way to the backup file is not worded as a way back
 * from a forgotten password. Every other build: the words stand (LiveSettings.appPassword.test.tsx
 * runs as those do, and so does the last case of liveStore.forcedAppPassword.test.ts for the store).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('#platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#platform-native')>()),
  nativePhoneLock: async () => 'passed',
}));
vi.mock('../../services/prices', () => ({ fetchPrices: async () => ({}) }));

import { LiveSettings } from './LiveSettings';
import { NavProvider } from './LiveNav';
import { useLiveStore } from '../../store/liveStore';

const NAV = { tab: 'assets' as const, section: 'settings' as const, openTab: () => {}, openSettings: () => {} };

afterEach(cleanup);

function open(appPasswordSet: boolean) {
  useLiveStore.setState({ appPasswordSet, recoveryCodeSet: false });
  render(
    <NavProvider value={NAV}>
      <LiveSettings onBack={() => {}} onOpenAddressBook={() => {}} />
    </NavProvider>,
  );
}

describe('Settings with no app password', () => {
  it('names the backup file, in the list and in Security', () => {
    open(false);
    expect(screen.getByTestId('live-settings-row-recovery').textContent).toContain('Save a backup file');
    fireEvent.click(screen.getByTestId('live-settings-row-security'));
    expect(screen.getByTestId('live-security-to-recovery').textContent).toBe('Backup fileSave your wallets to a file.');
  });

  it('with an app password, speaks of a forgotten one as before', () => {
    open(true);
    expect(screen.getByTestId('live-settings-row-recovery').textContent).toContain('If you forget your password');
    fireEvent.click(screen.getByTestId('live-settings-row-security'));
    expect(screen.getByTestId('live-security-to-recovery').textContent).toContain('Forgot your password?');
  });
});
