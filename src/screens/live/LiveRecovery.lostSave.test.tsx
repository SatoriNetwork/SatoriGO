/**
 * @vitest-environment jsdom
 *
 * A BACKUP SAVE THE APP DID NOT LIVE THROUGH. Android can kill the app while its save dialog is up: the
 * app that starts again deletes the empty file the dialog made and has no save under way, so nothing
 * said that there is no backup. Each "life" here is the app's page started afresh over what the phone
 * keeps: no module remembers the life before.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('../../services/prices', () => ({
  fetchPrices: async () => ({ changes24h: {}, fetchedAt: 0 }),
  parseCoinexTicker: () => undefined,
}));

import { MemoryStorageAdapter } from '../../services/storage';
import type { SavedFile } from '../../platform/types';

const SAID = 'The backup file was not saved. Make it again and choose where to keep it.';
const PASSWORD = 'a good file password';

let phone: MemoryStorageAdapter;

async function life() {
  cleanup();
  vi.resetModules();
  (await import('../../services/storage')).setStorageForTests(phone);
  const saveFile = await import('../../services/saveFile');
  const { useLiveStore } = await import('../../store/liveStore');
  const { RecoverySettings } = await import('./LiveRecovery');
  const { LiveHome } = await import('./LiveHome');
  const { NavProvider } = await import('./LiveNav');
  useLiveStore.setState({
    appPasswordSet: true,
    exportBackup: async () => ({ ok: true as const, text: '{}', fileName: 'backup.json', oldVersionMissed: false }),
  });
  const nav = { tab: 'assets' as const, section: 'home' as const, openTab: () => {}, openSettings: () => {} };
  return {
    saveFile,
    recovery: () => render(<RecoverySettings />),
    home: async () => {
      render(
        <NavProvider value={nav}>
          <LiveHome onReceive={() => {}} onSend={() => {}} onSelectAsset={() => {}} onSelectTx={() => {}} />
        </NavProvider>,
      );
      // What the phone keeps is read once Home is up.
      await act(() => new Promise<void>((r) => setTimeout(r, 0)));
    },
  };
}

/** The app's "Save the file", up to the phone's dialog. What the dialog answers is the caller's. */
async function askToSave(app: Awaited<ReturnType<typeof life>>) {
  let answer!: (file: SavedFile) => void;
  const share = vi
    .spyOn(app.saveFile, 'saveTextFile')
    .mockImplementation(() => new Promise<SavedFile>((r) => (answer = r)));
  vi.stubGlobal('__NATIVE__', true);
  const view = app.recovery();
  fireEvent.click(screen.getByTestId('live-rec-backup-open'));
  fireEvent.change(screen.getByTestId('live-rec-backup-pw'), { target: { value: PASSWORD } });
  fireEvent.change(screen.getByTestId('live-rec-backup-pw2'), { target: { value: PASSWORD } });
  fireEvent.click(screen.getByTestId('live-rec-backup-save'));
  await waitFor(() => expect(share).toHaveBeenCalled());
  return { view, answer: (file: SavedFile) => act(async () => answer(file)) };
}

beforeEach(() => {
  phone = new MemoryStorageAdapter();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('a backup save that did not finish', () => {
  it('is told on Home by the app that starts after it, until closed, and never again', async () => {
    await askToSave(await life());

    await (await life()).home();
    expect(screen.getByTestId('live-backup-unsaved').textContent).toBe(SAID);
    // Not closed: the next start says it still.
    await (await life()).home();
    fireEvent.click(screen.getByTestId('live-backup-unsaved-dismiss'));
    await waitFor(() => expect(screen.queryByText(SAID)).toBeNull());

    await (await life()).home();
    expect(screen.queryByText(SAID)).toBeNull();
  });

  it('keeps nothing of the save but that it was asked for', async () => {
    await askToSave(await life());
    const kept = await Promise.all((await phone.keys()).map(async (k) => [k, await phone.get(k)]));
    expect(kept).toContainEqual(['backupUnsaved', true]);
    expect(JSON.stringify(kept)).not.toContain(PASSWORD);
    expect(JSON.stringify(kept)).not.toContain('backup.json');
  });

  it('is never told of a save that finished', async () => {
    const { answer } = await askToSave(await life());
    await answer({ name: 'backup.json' });
    expect(screen.getByTestId('live-rec-backup-saved')).toBeTruthy();

    await (await life()).home();
    expect(screen.queryByText(SAID)).toBeNull();
  });

  it('is not told a second time where the form has said it', async () => {
    const { answer } = await askToSave(await life());
    await answer(false);
    expect(screen.getByText(SAID)).toBeTruthy();

    await (await life()).home();
    expect(screen.queryByText(SAID)).toBeNull();
  });

  // A lock takes the form down while the dialog is still up: Home waits for the dialog's answer.
  it.each([
    ['not saved', false as const, SAID],
    ['saved', { name: 'backup.json' }, null],
  ])('after a lock, says nothing until the dialog answers, then what it answered: %s', async (_, file, said) => {
    const app = await life();
    const { view, answer } = await askToSave(app);
    view.unmount();
    await app.home();
    expect(screen.queryByText(SAID)).toBeNull();

    await answer(file);
    expect(screen.queryByText(SAID)?.textContent ?? null).toBe(said);
  });

  it('leaves no mark in the extension, whose download gives no answer to wait for', async () => {
    const app = await life();
    vi.spyOn(app.saveFile, 'saveTextFile').mockImplementation(() => new Promise<SavedFile>(() => {}));
    app.recovery();
    fireEvent.click(screen.getByTestId('live-rec-backup-open'));
    fireEvent.change(screen.getByTestId('live-rec-backup-pw'), { target: { value: PASSWORD } });
    fireEvent.change(screen.getByTestId('live-rec-backup-pw2'), { target: { value: PASSWORD } });
    fireEvent.click(screen.getByTestId('live-rec-backup-save'));
    await waitFor(() => expect(app.saveFile.saveTextFile).toHaveBeenCalled());

    expect(await phone.keys()).not.toContain('backupUnsaved');
  });
});
