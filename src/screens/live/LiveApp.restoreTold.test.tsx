/**
 * @vitest-environment jsdom
 *
 * A RESTORE IS SAID ONCE, where it ends. A Replace locks the app on its way, which takes the
 * Recovery screen and all it held off the screen: the person is told on Settings' list instead.
 * The Android app, the whole of it, with the real store and wallet service: the lock really happens.
 * The phone's lock and the servers are stand-ins.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('#platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#platform-native')>()),
  nativePhoneLock: async () => 'passed',
}));

// Servers that hold nothing.
vi.mock('../../services/chain/electrumClient', async (original) => {
  const { scriptedClient, served } = await import('../../test/scriptedServer');
  return {
    ...(await original<typeof import('../../services/chain/electrumClient')>()),
    createElectrumClient: () => scriptedClient(async (method, params = []) => served(method, params)),
  };
});

vi.mock('../../services/prices', async (original) => (await import('../../test/scriptedServer')).withNoPrices(await original<object>()));

import { LiveApp } from './LiveApp';
import { add, fresh, WORDS_A, WORDS_B } from '../../test/wordsStore';
import { declineOffer } from '../../services/phoneLock';
import { useLiveStore } from '../../store/liveStore';
import { laidOut, pressPhoneBack } from '../../test/pressBack';

// Real scrypt, several times a test: see recovery.test.ts.
vi.setConfig({ testTimeout: 180_000 });

afterEach(() => {
  useLiveStore.getState().stopAutoRefresh();
  cleanup();
});

const FILE_PW = 'the backup file password';
const SAID = 'Restored: 1 wallet from the file is now on this device.';
const said = () => screen.queryByTestId('live-rec-restored')?.textContent;
const shown = (id: string) => screen.findByTestId(id, undefined, { timeout: 60_000 });
const press = async (id: string) => fireEvent.click(await shown(id));
const type = async (id: string, value: string) => fireEvent.change(await shown(id), { target: { value } });

/** A backup of one wallet, under `password` ('' for none), saved on a phone with "Not now" said to an
 *  app password; a wallet made since, which a Replace removes, is on it too. */
async function backupThenOneMore(password = '') {
  const s = await fresh();
  await declineOffer();
  await s().importWallet(WORDS_A, password, 'Savings', 'mainnet');
  await s().loadWallets();
  const file = await s().exportBackup(FILE_PW);
  if (!file.ok) throw new Error(file.error);
  await add(s, WORDS_B, 'Since');
  return file.text;
}

/** Settings > Recovery > Restore, the file read, "Replace everything". */
async function replaceFromSettings(file: string) {
  render(<LiveApp />);
  await press('live-settings-btn');
  await press('live-settings-row-recovery');
  await press('live-rec-restore-open');
  const picked = new File([file], 'backup.json', { type: 'application/json' });
  Object.defineProperty(picked, 'text', { value: async () => file });
  fireEvent.change(await shown('live-rec-restore-file'), { target: { files: [picked] } });
  await type('live-rec-restore-pw', FILE_PW);
  await press('live-rec-restore-read');
  await press('live-rec-restore-replace');
}

/** Gone from Settings' list to Recovery and back, the line is not said again. */
async function notAgainOnASecondVisit() {
  await press('live-settings-row-recovery');
  await shown('live-rec-backup-card');
  expect(said()).toBeUndefined();
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  await shown('live-settings-row-recovery');
  expect(said()).toBeUndefined();
}

describe('a Replace of everything is told once, where it ends', () => {
  it('with no password anywhere: on Settings\' list, and not again on a second visit or after a lock', async () => {
    await replaceFromSettings(await backupThenOneMore());
    await shown('live-rec-restored');
    expect(said()).toBe(SAID);
    expect(screen.getByTestId('live-settings').contains(screen.getByTestId('live-rec-restored'))).toBe(true);
    expect(screen.getByTestId('live-settings-row-recovery')).toBeTruthy();

    await notAgainOnASecondVisit();

    act(() => useLiveStore.getState().lock());
    await act(async () => {
      expect(await useLiveStore.getState().unlock('')).toBe(true);
    });
    await shown('live-settings-row-recovery');
    expect(said()).toBeUndefined();
  });

  it('ending on the lock screen, the wallet having a password of its own: right after the unlock', async () => {
    await replaceFromSettings(await backupThenOneMore('the wallet password'));
    await type('live-unlock', 'the wallet password');
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    await shown('live-rec-restored');
    expect(said()).toBe(SAID);
    expect(screen.getByTestId('live-settings-row-recovery')).toBeTruthy();

    await notAgainOnASecondVisit();
  });

  it('is not left while it is written: not by Back, a tab, Cancel or another button of the card', async () => {
    const file = await backupThenOneMore();
    const real = useLiveStore.getState().applyRestore;
    let write = () => {};
    const held = new Promise<void>((go) => (write = go));
    useLiveStore.setState({ applyRestore: async (...args) => held.then(() => real(...args)) });
    const click = (element: () => HTMLElement) => () => laidOut(() => fireEvent.click(element()));
    const byId = (id: string) => click(() => screen.getByTestId(id));
    try {
      await replaceFromSettings(file);
      const ways = {
        "the header's arrow": click(() => screen.getByRole('button', { name: 'Back' })),
        "the phone's Back": pressPhoneBack,
        'the Wallet tab': byId('live-tab-assets'),
        'the Activity tab': byId('live-tab-activity'),
        'the Settings tab': byId('live-settings-btn'),
        'the Satori tab': byId('live-tab-network'),
        'Restore, pressed again': byId('live-rec-restore-open'),
        'Save a backup': byId('live-rec-backup-open'),
        "the form's Cancel": byId('live-rec-restore-cancel'),
      };
      for (const [way, press] of Object.entries(ways)) {
        press();
        expect(screen.queryByTestId('live-rec-restore-preview'), `the form after ${way}`).not.toBeNull();
      }
      await act(async () => write());
      await shown('live-rec-restored');
      expect(said()).toBe(SAID);
      // Written: the tabs and Back work again.
      byId('live-tab-assets')();
      expect(screen.queryByTestId('live-settings')).toBeNull();
      byId('live-settings-btn')();
      await press('live-settings-row-recovery');
      click(() => screen.getByRole('button', { name: 'Back' }))();
      await shown('live-settings-row-recovery');
    } finally {
      useLiveStore.setState({ applyRestore: real });
    }
  });

  it('says nothing of a restore that failed', async () => {
    const file = await backupThenOneMore();
    const real = useLiveStore.getState().applyRestore;
    useLiveStore.setState({ applyRestore: async () => ({ ok: false, error: 'Could not write the restore, so nothing was changed.' }) });
    try {
      await replaceFromSettings(file);
      await screen.findByText('Could not write the restore, so nothing was changed.');
      expect(said()).toBeUndefined();
      // Left by the header's Back, the form still open: nothing waits to be said on Settings' list.
      fireEvent.click(screen.getByRole('button', { name: 'Back' }));
      await shown('live-settings-row-recovery');
      expect(said()).toBeUndefined();
    } finally {
      useLiveStore.setState({ applyRestore: real });
    }
  });
});
