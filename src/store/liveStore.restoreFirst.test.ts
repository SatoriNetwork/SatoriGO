// A backup file restored where there is no wallet yet (the first screen).
//
// With nothing here to lose, the restore asks for what the file's wallets open
// with, the app password they were saved under or its recovery code, BEFORE it
// writes, and then opens the wallet. Whatever goes wrong leaves no wallet.
// src/test/release190.json is a store and its backup file as release 1.9.0
// wrote them (published test phrases).

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../services/chain/electrumClient', async (original) => ({
  ...(await original<typeof import('../services/chain/electrumClient')>()),
  createElectrumClient: () => ({
    connect: async () => {},
    isConnected: () => true,
    endpoint: () => 'wss://fake',
    close: () => {},
    request: async (method: string) => (method.endsWith('get_balance') ? { confirmed: 0, unconfirmed: 0 } : []),
  }),
}));
vi.mock('../services/prices', () => ({ fetchPrices: async () => ({}) }));

import fixture from '../test/release190.json';
import { LiveWalletService } from '../services/chain/liveWallet';
import { getStorage, MemoryStorageAdapter, setStorageForTests } from '../services/storage';
import { useLiveStore } from './liveStore';

const WORDS =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const { passwords, seen } = fixture;
const written = fixture.store.wallets as unknown as { id: string; name: string }[];
const stored = () => getStorage().get<{ wallets: { id: string; name: string }[]; appKey?: unknown }>('liveWallets');
/** The fixture's wallets as a restore writes them: those of words on a chain with
 *  a look for coins owe it again (restoreScan.ts); the EVM ones and the single key
 *  are as they were. */
const OWING = ['Main', 'Main (Zcash)', 'Main (Litecoin)', 'No password'];

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
  vi.stubGlobal('fetch', async () => {
    throw new Error('offline');
  });
});

describe('restoring a backup where there is no wallet: the service', () => {
  it('says what the file opens with, and has written nothing by then', async () => {
    const svc = new LiveWalletService();

    const read = await svc.readBackupFile(fixture.backup, passwords.file);

    expect(read).toMatchObject({ ok: true, preview: { deviceEmpty: true, hasAppPassword: true, hasRecoveryCode: false } });
    expect(await stored()).toBeUndefined();
    expect(await svc.exists()).toBe(false);
  });

  it('writes nothing for a wrong app password, and the right one then opens every wallet as it was', async () => {
    const svc = new LiveWalletService();
    await svc.readBackupFile(fixture.backup, passwords.file);

    expect(await svc.applyRestore('replace', { password: 'not-the-password' })).toEqual({
      ok: false,
      reason: 'wrong-password',
    });
    expect(await stored()).toBeUndefined();
    expect(svc.appUnlocked()).toBe(false);

    // The opened file is still held: the person types again, no second pick.
    expect(await svc.applyRestore('replace', { password: passwords.app })).toEqual({ ok: true, wallets: written.length });
    expect((await stored())!.wallets).toEqual(written.map((w) => (OWING.includes(w.name) ? { ...w, widerScanned: false } : w)));
    expect((await stored())!.appKey).toEqual(fixture.store.appKey);
    // Open: the wallets that had moved to the app password ask for nothing.
    expect(svc.appUnlocked()).toBe(true);
    expect(await svc.unlock('')).toBe(true);
    expect(svc.getAddress()).toBe(seen[0].address);
  });

  it('is protected afterwards by what the backup was protected by', async () => {
    const svc = new LiveWalletService();
    await svc.readBackupFile(fixture.backup, passwords.file);
    await svc.applyRestore('replace', { password: passwords.app });

    // The app, opened again.
    const again = new LiveWalletService();
    expect(again.appUnlocked()).toBe(false);
    expect(await again.unlockApp(passwords.file)).toBe(false);
    expect(await again.unlockApp(passwords.app)).toBe(true);
  });

  it('leaves no wallet when the app is closed between opening the file and restoring it', async () => {
    const svc = new LiveWalletService();
    await svc.readBackupFile(fixture.backup, passwords.file);

    // The app, opened again: nothing of the file was kept anywhere.
    const again = new LiveWalletService();
    expect(await again.exists()).toBe(false);
    expect(await again.applyRestore('replace', { password: passwords.app })).toEqual({ ok: false, reason: 'no-pending' });
    expect(await stored()).toBeUndefined();
  });

  it('leaves no wallet when the write does not happen', async () => {
    const svc = new LiveWalletService();
    await svc.readBackupFile(fixture.backup, passwords.file);
    const storage = getStorage();
    vi.spyOn(storage, 'set').mockRejectedValue(new Error('disk full'));

    expect(await svc.applyRestore('replace', { password: passwords.app })).toEqual({ ok: false, reason: 'write-failed' });

    vi.restoreAllMocks();
    expect(await stored()).toBeUndefined();
    // No key is held to a store that was never written.
    expect(svc.appUnlocked()).toBe(false);
  });

  it('opens with the recovery code and a new password, and writes nothing for a wrong code', async () => {
    // A backup of an install that has a recovery code, made here.
    const old = new LiveWalletService();
    expect(await old.setAppPassword('old-app-password')).toBe(true);
    await old.import(WORDS, '', 'mainnet', 'Savings');
    const made = await old.createRecoveryCode('old-app-password');
    if (!made.ok) throw new Error(made.reason);
    const { text } = await old.exportBackup('file-password-1');
    const savedWallets = (await stored())!.wallets;

    // The new phone.
    setStorageForTests(new MemoryStorageAdapter());
    const svc = new LiveWalletService();
    expect(await svc.readBackupFile(text, 'file-password-1')).toMatchObject({
      ok: true,
      preview: { deviceEmpty: true, hasAppPassword: true, hasRecoveryCode: true },
    });

    const wrong = made.code.replace(/[A-Z0-9]/, (c) => (c === 'A' ? 'B' : 'A'));
    expect(await svc.applyRestore('replace', { code: wrong, newPassword: 'new-app-password' })).toEqual({
      ok: false,
      reason: 'wrong-code',
    });
    expect(await stored()).toBeUndefined();

    expect(await svc.applyRestore('replace', { code: made.code, newPassword: 'new-app-password' })).toMatchObject({ ok: true });
    // Of words, so it owes its look for coins again.
    expect((await stored())!.wallets).toEqual(savedWallets.map((w) => ({ ...w, widerScanned: false })));
    expect(svc.appUnlocked()).toBe(true);
    expect(await svc.unlock('')).toBe(true);

    // One write: from the first moment the wallets are on the phone, the new
    // password opens them, the forgotten one does not, and the code still does.
    const again = new LiveWalletService();
    expect(await again.unlockApp('old-app-password')).toBe(false);
    expect(await again.unlockApp('new-app-password')).toBe(true);
    expect(await again.hasRecoveryCode()).toBe(true);
  }, 60_000);

  it('restores as before, and locks, when no key is handed over', async () => {
    const svc = new LiveWalletService();
    await svc.readBackupFile(fixture.backup, passwords.file);

    expect(await svc.applyRestore('replace')).toEqual({ ok: true, wallets: written.length });

    expect(svc.appUnlocked()).toBe(false);
  });
});

describe('restoring a backup where there is no wallet: the app', () => {
  const state = () => useLiveStore.getState();

  it('says each thing that goes wrong in plain words and stays on the first screen, then lands in the open wallet', async () => {
    await state().init();
    expect(state().phase).toBe('onboarding');

    const nothingHere = async () => {
      expect(await stored()).toBeUndefined();
      expect(state().phase).toBe('onboarding');
      expect(state().wallets).toEqual([]);
    };

    // A file that is no backup.
    expect(await state().readBackupFile('{"holiday":"photos"}', passwords.file)).toEqual({
      ok: false,
      error: 'That file is not a Satori GO backup.',
    });
    expect(await state().readBackupFile('', passwords.file)).toEqual({
      ok: false,
      error: 'That file is not a Satori GO backup.',
    });
    // One cut short.
    expect(await state().readBackupFile(fixture.backup.slice(0, fixture.backup.length - 40), passwords.file)).toEqual({
      ok: false,
      error: 'This backup file is cut short or damaged. Use another copy of it.',
    });
    expect(await state().readBackupFile(fixture.backup.slice(0, 60), passwords.file)).toEqual({
      ok: false,
      error: 'This backup file is cut short or damaged. Use another copy of it.',
    });
    // One from a newer version.
    const newer = JSON.stringify({ ...JSON.parse(fixture.backup), version: 2 });
    const fromNewer = await state().readBackupFile(newer, passwords.file);
    expect(fromNewer).toMatchObject({ ok: false, error: expect.stringMatching(/newer version/) });
    // A wrong password for the file.
    expect(await state().readBackupFile(fixture.backup, 'not-the-file-password')).toEqual({
      ok: false,
      error: 'Wrong password for this backup file.',
    });
    await nothingHere();

    // The file opens; a wrong app password restores nothing.
    expect((await state().readBackupFile(fixture.backup, passwords.file)).ok).toBe(true);
    expect(await state().applyRestore('replace', { password: 'not-the-password' })).toEqual({
      ok: false,
      error: 'Wrong app password. Nothing was restored.',
    });
    await nothingHere();
    // So does a recovery code, where the backup has none.
    expect(
      await state().applyRestore('replace', { code: 'K7QM-4T1B-9XYZ-2WVT-5N3P-8HJD-6RSG-QM4A', newPassword: 'new-app-password' }),
    ).toEqual({ ok: false, error: 'That recovery code is not the one for this backup. Nothing was restored.' });
    await nothingHere();

    // The right one: every wallet back under its name, and the person in the open wallet.
    expect(await state().applyRestore('replace', { password: passwords.app })).toEqual({ ok: true });
    expect(state().phase).toBe('ready');
    expect(state().address).toBe(seen[0].address);
    expect(state().wallets.map((w) => w.name)).toEqual(seen.map((w) => w.name));
    expect(state().appPasswordSet).toBe(true);
    expect(state().appUnlocked).toBe(true);
    expect(state().recoveryCodeSet).toBe(false);

    // Its lock is the backup's: the app password, asked at the lock screen.
    state().lock();
    expect(state().phase).toBe('app-locked');
    expect(await state().unlockApp(passwords.file)).toBe(false);
    expect(await state().unlockApp(passwords.app)).toBe(true);
    expect(state().phase).toBe('ready');
  }, 90_000);
});

describe('replacing the wallets that are here', () => {
  it('writes nothing for a wrong app password, and gives the open Monero wallet its worker back', async () => {
    const svc = new LiveWalletService();
    await svc.import(WORDS, 'wallet-password-one', 'mainnet', 'Here');
    const before = await stored();
    const open = vi.fn(async () => {});
    const real = useLiveStore.getState().openMoneroHost;
    useLiveStore.setState({ openMoneroHost: open });
    try {
      expect((await useLiveStore.getState().readBackupFile(fixture.backup, passwords.file)).ok).toBe(true);
      expect((await useLiveStore.getState().applyRestore('replace', { password: 'not-the-password' })).ok).toBe(false);
      expect(await stored()).toEqual(before);
      // The restore closed it first (a replace may drop that wallet).
      expect(open).toHaveBeenCalledTimes(1);
    } finally {
      useLiveStore.setState({ openMoneroHost: real });
    }
  }, 120_000);
});
