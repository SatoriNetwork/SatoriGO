// A backup file takes so many wallets at most, against a file someone else made.
// Saving never makes one the same app will not take: past the limit it says so
// at the save, while the wallets are still there, not at the restore.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createBackup } from '../services/chain/backup';
import { getStorage, MemoryStorageAdapter, setStorageForTests } from '../services/storage';
import { liveService, useLiveStore } from './liveStore';

// Real scrypt, several times a test: see recovery.test.ts.
vi.setConfig({ testTimeout: 180_000 });

// BIP39's own test vector.
const WORDS = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const FILE_PW = 'the backup file password';
/** The limit of one file (MAX_RESTORED_WALLETS). */
const LIMIT = 2000;

const state = () => useLiveStore.getState();
const stored = () => getStorage().get<{ wallets: { id: string; name: string }[]; activeId: string }>('liveWallets');

/** This phone holds `count` wallets: the one it has, under as many ids. */
async function holds(count: number) {
  await liveService().import(WORDS, 'wallet-password-one', 'mainnet', 'Wallet 1');
  const store = (await stored())!;
  const one = store.wallets[0];
  store.wallets = Array.from({ length: count }, (_, i) =>
    i === 0 ? one : { ...one, id: `${one.id}-${i}`, name: `Wallet ${i + 1}` },
  );
  await getStorage().set('liveWallets', store);
  return store;
}

async function newPhone() {
  state().lock();
  setStorageForTests(new MemoryStorageAdapter());
  await state().resetLiveWallet();
}

beforeEach(newPhone);

describe('what can be saved can be restored', () => {
  // 202: a hundred and one keys moved from the old app.
  it.each([202, LIMIT])('%i wallets go out and come back in', async (count) => {
    const { wallets } = await holds(count);
    const saved = await state().exportBackup(FILE_PW);
    if (!saved.ok) throw new Error(saved.error);
    await newPhone();

    expect((await state().readBackupFile(saved.text, FILE_PW)).ok).toBe(true);
    expect(await state().applyRestore('replace')).toEqual({ ok: true });

    expect((await stored())!.wallets.map((w) => w.id)).toEqual(wallets.map((w) => w.id));
  });

  it('one past the limit is refused at the save, in words', async () => {
    await holds(LIMIT + 1);

    expect(await state().exportBackup(FILE_PW)).toEqual({
      ok: false,
      error: `There are ${LIMIT + 1} wallets here. A backup file holds ${LIMIT} at most, so no file was saved.`,
    });
  });

  it('a file someone made with more is not taken', async () => {
    const store = await holds(LIMIT + 1);
    const file = await createBackup(store, FILE_PW, new Date());
    await newPhone();

    expect(await state().readBackupFile(file, FILE_PW)).toMatchObject({ ok: false });
    expect(await stored()).toBeUndefined();
  });
});
