/**
 * @vitest-environment jsdom
 *
 * THE ANDROID APP: a wallet with no password is OFFERED an app password, and with "Not now" it opens
 * by the phone's own lock (services/phoneLock.ts). The person's keys are the stakes, so every case
 * here holds one of two things: the wallet can always be opened, and it is never read before the
 * phone's lock was passed on a phone that has one.
 *
 * Every other build keeps the password required: liveStore.forcedAppPassword.test.ts.
 *
 * The wallet service and the phone are doubles: `opened` lists each wallet whose secret was read.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PhoneLockAnswer } from '../platform/types';

const hoisted = vi.hoisted(() => ({
  /** What the phone's lock answers, one an ask; 'failed' when none is left. */
  phone: [] as PhoneLockAnswer[],
  asked: 0,
  appPassword: null as string | null,
  masterKeyHeld: false,
  wallets: [] as Array<{ id: string; name: string; passwordless: boolean; appProtected: boolean }>,
  activeId: '',
  opened: [] as string[],
  /** The backup file waiting to be restored. */
  file: { wallets: [] as Array<{ id: string; name: string; passwordless: boolean; appProtected: boolean }>, appPassword: null as string | null },
}));

vi.mock('#platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#platform-native')>()),
  nativePhoneLock: async () => {
    hoisted.asked++;
    return hoisted.phone.shift() ?? 'failed';
  },
}));

vi.mock('../services/chain/liveWallet', () => {
  const ADDRESS = 'EXfUwzGUCJp3AjmxqRVKV8DnpJhTGiuGqU';
  class BroadcastGatedError extends Error {}
  class LiveWalletService {
    private locks = 0;
    lockCount() {
      return this.locks;
    }
    private unlocked = false;
    async needsWiderScan() {
      return false;
    }
    activeWalletFamily() {
      return 'utxo';
    }
    evmChainKey() {
      return null;
    }
    async exists() {
      return hoisted.wallets.length > 0;
    }
    async listWallets() {
      return hoisted.wallets.map((w) => ({
        id: w.id,
        name: w.name,
        network: 'mainnet',
        createdAt: 1,
        active: w.id === hoisted.activeId,
        kind: 'seed' as const,
        address: ADDRESS,
        passwordless: w.passwordless,
        family: 'utxo' as const,
        ...(w.appProtected ? { appProtected: true } : {}),
      }));
    }
    activeWalletId() {
      return hoisted.activeId || null;
    }
    network() {
      return 'mainnet';
    }
    isUnlocked() {
      return this.unlocked;
    }
    getAddress() {
      return ADDRESS;
    }
    getProvider() {
      return {};
    }
    async listAddresses() {
      return [{ index: 0, address: ADDRESS }];
    }
    lock() {
      this.unlocked = false;
    }
    lockApp() {
      this.locks++;
      hoisted.masterKeyHeld = false;
      this.lock();
    }
    async hasAppPassword() {
      return hoisted.appPassword !== null;
    }
    async hasRecoveryCode() {
      return false;
    }
    appUnlocked() {
      return hoisted.masterKeyHeld;
    }
    async appPasswordRequired() {
      return hoisted.appPassword === null && hoisted.wallets.some((w) => w.passwordless);
    }
    async setAppPassword(password: string) {
      if (hoisted.appPassword !== null) return false;
      hoisted.appPassword = password;
      hoisted.masterKeyHeld = true;
      return true;
    }
    async unlockApp(password: string) {
      if (password !== hoisted.appPassword) return false;
      hoisted.masterKeyHeld = true;
      return true;
    }
    async migratePasswordlessWallets() {
      const migrated: string[] = [];
      for (const w of hoisted.wallets) {
        if (!w.passwordless) continue;
        hoisted.opened.push(w.id);
        w.appProtected = true;
        w.passwordless = false;
        migrated.push(w.id);
      }
      return { migrated, kept: [] as string[] };
    }
    async revealNoPasswordBackup(walletId: string) {
      const w = hoisted.wallets.find((x) => x.id === walletId);
      if (!w || !w.passwordless) return null;
      hoisted.opened.push(w.id);
      return { kind: 'seed' as const, secret: `phrase of ${w.name}` };
    }
    async unlock(password: string) {
      const entry = hoisted.wallets.find((w) => w.id === hoisted.activeId);
      if (!entry) return false;
      if (entry.appProtected ? !hoisted.masterKeyHeld : !entry.passwordless && password !== 'wallet-pw') return false;
      hoisted.opened.push(entry.id);
      this.unlocked = true;
      return true;
    }
    pendingRestorePreview() {
      return null;
    }
    async applyRestore() {
      hoisted.wallets = hoisted.file.wallets.map((w) => ({ ...w }));
      hoisted.activeId = hoisted.wallets[0].id;
      hoisted.appPassword = hoisted.file.appPassword;
      this.lockApp();
      return { ok: true as const, wallets: hoisted.wallets.length };
    }
    async switchWallet(id: string) {
      hoisted.activeId = id;
      this.lock();
    }
    /** The file holds every wallet's vault: with no password, one that opens with nothing. */
    async exportBackup() {
      hoisted.opened.push(...hoisted.wallets.filter((w) => w.passwordless).map((w) => `${w.id} into a file`));
      return { text: '{}', fileName: 'backup.json' };
    }
  }
  return { LiveWalletService, BroadcastGatedError, EVM_NETWORK: 'evm' };
});

vi.mock('../services/prices', () => ({ fetchPrices: async () => ({}) }));

import { useLiveStore } from './liveStore';
import { getStorage, MemoryStorageAdapter, setStorageForTests } from '../services/storage';

const state = () => useLiveStore.getState();

function wallets(...list: Array<{ id: string; passwordless?: boolean; appProtected?: boolean }>) {
  hoisted.wallets = list.map((w) => ({ id: w.id, name: w.id, passwordless: w.passwordless ?? false, appProtected: w.appProtected ?? false }));
  hoisted.activeId = list[0]?.id ?? '';
}

/** A new page: the app was closed and opened again. */
async function openApp() {
  state().lock();
  useLiveStore.setState({ phase: 'boot' });
  hoisted.opened = [];
  hoisted.asked = 0;
  await state().init();
}

beforeEach(async () => {
  setStorageForTests(new MemoryStorageAdapter());
  hoisted.phone = [];
  hoisted.appPassword = null;
  hoisted.masterKeyHeld = false;
  wallets({ id: 'magic-1', passwordless: true }, { id: 'made-here', passwordless: true });
  await openApp();
});

describe('Android: the app password is an offer', () => {
  it('is made at the first open, and the phone is asked nothing until the person answers', () => {
    expect(state().phase).toBe('force-app-password');
    expect(hoisted.asked).toBe(0);
    expect(hoisted.opened).toEqual([]);
  });

  it('"Not now" opens the wallet by the phone\'s lock', async () => {
    hoisted.phone = ['passed'];
    await state().declineAppPassword();
    expect(hoisted.asked).toBe(1);
    expect(state().phase).toBe('ready');
  });

  it('"Not now" is kept: the next open does not offer again, and asks the phone\'s lock by itself', async () => {
    hoisted.phone = ['passed', 'passed'];
    await state().declineAppPassword();
    await openApp();
    expect(state().phase).toBe('ready');
    expect(hoisted.asked).toBe(1);
  });

  it('"Not now" with the prompt closed leaves the wallet shut and unread, and it opens when asked again', async () => {
    hoisted.phone = ['cancelled', 'passed'];
    await state().declineAppPassword();
    expect(state().phase).toBe('locked');
    expect(hoisted.opened).toEqual([]);
    expect(state().error).toMatch(/your phone's lock/i);
    // "Open wallet" on the lock screen.
    expect(await state().unlock('')).toBe(true);
    expect(state().phase).toBe('ready');
    // The answer was kept all the same.
    await openApp();
    expect(state().phase).not.toBe('force-app-password');
  });

  it('showing a phrase from the offer passes the phone\'s lock first, and setting the password then asks nothing more', async () => {
    hoisted.phone = ['cancelled', 'passed'];
    expect(await state().revealPasswordlessBackup('magic-1')).toBeNull();
    expect(hoisted.opened).toEqual([]);
    expect(await state().revealPasswordlessBackup('magic-1')).toEqual({ kind: 'seed', secret: 'phrase of magic-1' });
    expect((await state().setAppPassword('one password for everything')).ok).toBe(true);
    expect(hoisted.asked).toBe(2);
  });

  it('setting the password from the offer passes the phone\'s lock first', async () => {
    hoisted.phone = ['cancelled'];
    const refused = await state().setAppPassword('one password for everything');
    expect(refused.ok).toBe(false);
    expect(refused.error).toMatch(/your phone's lock/i);
    expect(hoisted.appPassword).toBeNull();
    expect(hoisted.opened).toEqual([]);
    expect(state().phase).toBe('force-app-password');
  });
});

describe('Android: a wallet with no password, after "Not now"', () => {
  beforeEach(async () => {
    hoisted.phone = ['passed'];
    await state().declineAppPassword();
    expect(state().phase).toBe('ready');
  });

  it.each(['cancelled', 'failed'] as const)('stays shut and unread at the start when the prompt is %s, and opens when asked again', async (answer) => {
    hoisted.phone = [answer, 'passed'];
    await openApp();
    expect(state().phase).toBe('locked');
    expect(hoisted.opened).toEqual([]);
    expect(state().error).toMatch(/your phone's lock/i);
    expect(await state().unlock('')).toBe(true);
    expect(state().phase).toBe('ready');
    expect(state().error).toBeNull();
  });

  it('opens at once on a phone that has no lock, as it did in Magic', async () => {
    hoisted.phone = ['none'];
    await openApp();
    expect(state().phase).toBe('ready');
  });

  it('is asked for again after every lock, the idle one too', async () => {
    state().lock();
    expect(state().phase).toBe('locked');
    hoisted.asked = 0;
    hoisted.opened = [];
    hoisted.phone = ['cancelled', 'passed'];
    expect(await state().unlock('')).toBe(false);
    expect(hoisted.opened).toEqual([]);
    expect(await state().unlock('')).toBe(true);
    expect(hoisted.asked).toBe(2);
  });

  it('asks one question an open session: the other wallet with no password opens with no second prompt', async () => {
    hoisted.asked = 0;
    await state().switchWallet('made-here');
    expect(state().phase).toBe('ready');
    expect(hoisted.asked).toBe(0);
  });

  it('is asked for on a switch from a wallet that was opened by a password of its own', async () => {
    wallets({ id: 'own-pw' }, { id: 'magic-1', passwordless: true });
    await openApp();
    expect(state().phase).toBe('locked');
    expect(await state().unlock('wallet-pw')).toBe(true);
    expect(hoisted.asked).toBe(0);
    hoisted.phone = ['cancelled'];
    await state().switchWallet('magic-1');
    expect(hoisted.asked).toBe(1);
    expect(state().phase).toBe('locked');
    expect(hoisted.opened).toEqual(['own-pw']);
  });
});

// The person at an open wallet knows that wallet's password at most, and has passed no phone lock.
describe('Android: a wallet with no password while one with a password of its own is open', () => {
  beforeEach(async () => {
    wallets({ id: 'own-pw' }, { id: 'magic-1', passwordless: true });
    await openApp();
    expect(await state().unlock('wallet-pw')).toBe(true);
    hoisted.asked = 0;
    hoisted.opened = [];
  });

  it("does not open under an app password just chosen in Settings without the phone's lock", async () => {
    hoisted.phone = ['cancelled', 'cancelled'];
    const result = await state().setAppPassword('chosen at the open wallet');
    await state().switchWallet('magic-1');
    await state().unlock('');
    expect(hoisted.opened).toEqual([]);
    expect(state().phase).toBe('locked');
    expect(hoisted.appPassword).toBeNull();
    expect(result).toEqual({ ok: false, error: expect.stringContaining("asks your phone's lock first"), migrated: [], kept: [] });
  });

  it("is not saved to a backup file without the phone's lock", async () => {
    hoisted.phone = ['cancelled'];
    const result = await state().exportBackup('a file password');
    expect(hoisted.opened).toEqual([]);
    expect(result).toEqual({ ok: false, error: expect.stringContaining("asks your phone's lock first") });
  });

  it('takes the password and the file once the lock is passed, asked once', async () => {
    hoisted.phone = ['passed'];
    expect((await state().exportBackup('a file password')).ok).toBe(true);
    expect((await state().setAppPassword('a new app password')).ok).toBe(true);
    expect(hoisted.asked).toBe(1);
  });

  it('asks nothing for either where every wallet has a password', async () => {
    wallets({ id: 'own-pw' });
    await state().loadWallets();
    expect((await state().exportBackup('a file password')).ok).toBe(true);
    expect((await state().setAppPassword('a new app password')).ok).toBe(true);
    expect(hoisted.asked).toBe(0);
  });
});

// "No lock" is what the phone said then, not for as long as the app stays in memory.
describe('Android: a phone given a lock after the app saw none', () => {
  it('is asked at the next wallet with no password that is opened', async () => {
    hoisted.phone = ['none'];
    await state().declineAppPassword();
    expect(state().phase).toBe('ready');
    hoisted.opened = [];
    hoisted.phone = ['cancelled'];
    await state().switchWallet('made-here');
    expect(hoisted.opened).toEqual([]);
    expect(state().phase).toBe('locked');
  });
});

describe('Android: where an app password exists', () => {
  beforeEach(() => {
    hoisted.appPassword = 'app-pw';
  });

  it('typing it counts as the question of the session: a wallet still with no password opens with no prompt', async () => {
    await openApp();
    expect(state().phase).toBe('app-locked');
    expect(await state().unlockApp('app-pw')).toBe(true);
    expect(await state().unlock('', { migrate: false })).toBe(true);
    expect(hoisted.asked).toBe(0);
  });

  it('a wallet with no password reached without it still passes the phone\'s lock', async () => {
    await openApp();
    hoisted.phone = ['cancelled', 'passed'];
    expect(await state().unlock('', { migrate: false })).toBe(false);
    expect(hoisted.opened).toEqual([]);
    expect(await state().unlock('', { migrate: false })).toBe(true);
  });
});

describe('a backup file restored', () => {
  /** A new phone: no wallet here yet. */
  async function freshApp() {
    wallets();
    await openApp();
    expect(state().phase).toBe('onboarding');
  }
  /** Restore a file; with no `appPassword` it is one from a phone that said "Not now". */
  async function restore(appPassword: string | null = null) {
    const appProtected = appPassword !== null;
    hoisted.file = { wallets: [{ id: 'saved', name: 'saved', passwordless: !appProtected, appProtected }], appPassword };
    expect((await state().applyRestore('replace')).ok).toBe(true);
  }
  const saidNotNowHere = () => getStorage().set('appPasswordOfferDeclined', true);

  it('ends at the offer, and "Not now" opens the wallet behind the phone\'s lock', async () => {
    await freshApp();
    hoisted.phone = ['passed'];
    await restore();
    expect(state().phase).toBe('force-app-password');
    expect(hoisted.opened).toEqual([]);

    await state().declineAppPassword();
    expect(state().phase).toBe('ready');
    expect(hoisted.asked).toBe(1);
  });

  it('ends in the open wallet, after the phone\'s lock, on a phone that has said "Not now"', async () => {
    await saidNotNowHere();
    await freshApp();
    hoisted.phone = ['passed'];
    await restore();
    expect(state().phase).toBe('ready');
    expect(hoisted.asked).toBe(1);
    expect(hoisted.opened).toEqual(['saved']);
  });

  it('with the phone\'s lock not passed: the lock screen says why, and nothing is read', async () => {
    await saidNotNowHere();
    await freshApp();
    hoisted.phone = ['cancelled'];
    await restore();
    expect(state().phase).toBe('locked');
    expect(state().error).toMatch(/asks your phone's lock first/);
    expect(hoisted.opened).toEqual([]);
  });

  it('a file with an app password still ends where that password is asked', async () => {
    await restore('the file app password');
    expect(state().phase).toBe('app-locked');
    expect(hoisted.asked).toBe(0);
  });
});
