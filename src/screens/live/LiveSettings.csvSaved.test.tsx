/**
 * @vitest-environment jsdom
 *
 * Export history on Android: the system's save dialog closes without a word, so the screen says what
 * the file was saved as, by the name Android answers with.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { share } = vi.hoisted(() => ({ share: vi.fn() }));
vi.mock('#platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#platform-native')>()),
  isAndroid: true,
  nativeShareFile: share,
}));
vi.mock('../../services/prices', () => ({ fetchPrices: async () => ({}) }));

import { LiveSettings } from './LiveSettings';
import { NavProvider } from './LiveNav';
import { useLiveStore } from '../../store/liveStore';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';

const NAV = { tab: 'assets' as const, section: 'settings' as const, openTab: () => {}, openSettings: () => {} };

afterEach(() => {
  cleanup();
  share.mockReset();
  vi.unstubAllGlobals();
});

function openExport() {
  vi.stubGlobal('__NATIVE__', true);
  setStorageForTests(new MemoryStorageAdapter());
  useLiveStore.setState({ settingsMode: 'expert', txs: [] });
  render(
    <NavProvider value={NAV}>
      <LiveSettings onBack={() => {}} onOpenAddressBook={() => {}} />
    </NavProvider>,
  );
  fireEvent.click(screen.getByTestId('live-settings-row-transactions'));
}

const exportCsv = () => fireEvent.click(screen.getByTestId('live-export-csv'));

describe('an exported history on Android', () => {
  it('is said to be saved, by the name Android gave it, until the screen is left', async () => {
    share.mockResolvedValue({ name: 'evrmore-transactions (1).csv' });
    openExport();
    expect(screen.queryByTestId('live-export-saved')).toBeNull();
    exportCsv();
    expect((await screen.findByTestId('live-export-saved')).textContent).toBe(
      'Saved as evrmore-transactions (1).csv.',
    );

    fireEvent.click(screen.getByLabelText('Back'));
    fireEvent.click(screen.getByTestId('live-settings-row-transactions'));
    expect(screen.queryByTestId('live-export-saved')).toBeNull();
  });

  it('says nothing where the dialog was closed without saving', async () => {
    share.mockResolvedValue(false);
    openExport();
    exportCsv();
    await waitFor(() => expect(share).toHaveBeenCalled());
    await Promise.resolve();
    expect(screen.queryByTestId('live-export-saved')).toBeNull();
  });
});
