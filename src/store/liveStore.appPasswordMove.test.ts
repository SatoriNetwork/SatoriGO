// The first app password puts every wallet with no password under it at once, by one store function for the app's
// offer of one and for Settings (setAppPassword). The real store over the real wallet service and real scrypt.
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../services/prices', () => ({ fetchPrices: async () => ({}) }));
vi.mock('../services/chain/engine', async (original) => ({
  ...(await original<typeof import('../services/chain/engine')>()),
  loadEvmModules: async () => await import('../services/chain/evm'),
}));

import { fresh } from '../test/wordsStore';
import { holdBack, openWallets, ownPasswordWallet, recordOf } from '../test/oldAppWallets';
import { getStorage } from '../services/storage';
import { liveService, useLiveStore } from './liveStore';

vi.setConfig({ testTimeout: 180_000 });

const APP_PW = 'one password for the whole wallet';

afterEach(() => {
  vi.restoreAllMocks();
  useLiveStore.getState().stopAutoRefresh();
});

const at = (s: Awaited<ReturnType<typeof fresh>>, id: string) => s().wallets.find((w) => w.id === id)!;

describe('setAppPassword, from the wallet (Settings)', () => {
  it('moves every wallet with no password at once, and answers what moved and what was kept', async () => {
    const s = await fresh();
    // Made first, so that another wallet is the open one: the open wallet's own record is written by its scan.
    const own = await ownPasswordWallet(s);
    const open = Object.values(await openWallets(s));
    const stuck = open[1];
    const before = await recordOf(own);
    holdBack(stuck);

    const result = await s().setAppPassword(APP_PW);

    expect(result).toEqual({ ok: true, migrated: expect.any(Array), kept: [stuck] });
    expect([...result.migrated].sort()).toEqual(open.filter((id) => id !== stuck).sort());
    for (const id of open.filter((x) => x !== stuck)) {
      expect(at(s, id), id).toMatchObject({ appProtected: true, noSendPassword: true, passwordless: false });
    }
    expect(at(s, stuck)).toMatchObject({ passwordless: true });
    expect(await recordOf(own), 'the wallet with a password of its own, byte for byte').toBe(before);
    expect(s().appPasswordSet).toBe(true);
  });

  it('a move that fails once the password is written: the password is set, and the answer names what stayed', async () => {
    const s = await fresh();
    const ids = Object.values(await openWallets(s));
    // The phone answers no read after the first wallet is under the password, once.
    const storage = getStorage();
    const [get, set] = [storage.get.bind(storage), storage.set.bind(storage)];
    let fail = false;
    let failed = false;
    storage.set = async (key, value) => {
      await set(key, value);
      const wallets = (value as { wallets?: { vault: { version?: number } }[] } | null)?.wallets;
      if (!failed && wallets?.some((w) => w.vault.version === 2)) fail = true;
    };
    storage.get = async <T>(key: string) => {
      if (fail && key === 'liveWallets') {
        fail = false;
        failed = true;
        throw new Error('the phone did not answer');
      }
      return get<T>(key);
    };

    const result = await s().setAppPassword(APP_PW);

    expect(failed, 'the read did fail').toBe(true);
    expect(result).toMatchObject({ ok: false, written: true, error: 'the phone did not answer' });
    expect(s().appPasswordSet).toBe(true);
    const moved = s().wallets.filter((w) => w.appProtected).map((w) => w.id);
    expect(moved.length).toBeGreaterThan(0);
    expect(moved.length).toBeLessThan(ids.length);
    expect([...result.migrated].sort()).toEqual([...moved].sort());
    expect([...result.kept].sort()).toEqual(ids.filter((id) => !moved.includes(id)).sort());
  });

  it('a password that is not written: nothing is moved, and it is not said to be set', async () => {
    const s = await fresh();
    await openWallets(s);
    const moving = vi.spyOn(liveService(), 'migratePasswordlessWallets');
    vi.spyOn(liveService(), 'setAppPassword').mockRejectedValueOnce(new Error('storage is full'));
    expect(await s().setAppPassword(APP_PW)).toEqual({ ok: false, error: 'storage is full', migrated: [], kept: [] });
    expect(moving).not.toHaveBeenCalled();
    expect(s().appPasswordSet).toBe(false);
  });
});
