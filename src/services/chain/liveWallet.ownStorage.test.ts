// A wallet service given a storage of its own: all it reads and writes about wallets is there, and the
// app's own storage is neither read nor written. Given none, it asks for the app's at each use.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveWalletService } from './liveWallet';
import { createVault } from './vault';
import { readBackup } from './backup';
import type { ElectrumClient } from './electrumTypes';
import { taoHistoryKey } from './substrate/historyClient';
import { nebSendsKey } from './neb/sendLog';
import { zcashHistoryKey } from './zcash/historyCache';
import { MemoryStorageAdapter, setStorageForTests } from '../storage';
import { WatchedStorage } from '../../test/watchedStorage';

// BIP39's own vectors.
const ABANDON = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const LETTER = 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above';

const offline = () =>
  ({
    connect: async () => {},
    isConnected: () => false,
    endpoint: () => 'wss://fake',
    close: () => {},
    setPoolChain: () => {},
    request: async () => {
      throw new Error('no network in unit tests');
    },
  }) as unknown as ElectrumClient;

/** A list a backup carries: one shared wallet. */
const GROUPS = `groupList:evrmore-mainnet:03${'cd'.repeat(32)}`;
const groups = [{ record: { p2shAddress: 'eHNUGzw8ZG9PGC8gKtnneyMaQXQTtAUm98', threshold: 2, participantPubkeys: ['a', 'b'] }, from: 'here', name: 'Family' }];

/** What the service removes with a wallet of these chains. */
const logKeys = (ids: { zcash: string; tao: string; neb: string }) => [
  `zec:sends:${ids.zcash}`,
  zcashHistoryKey(ids.zcash),
  taoHistoryKey(ids.tao),
  nebSendsKey(ids.neb),
];

let app: WatchedStorage;
let own: MemoryStorageAdapter;
let svc: LiveWalletService;

beforeEach(() => {
  app = new WatchedStorage();
  setStorageForTests(app);
  own = new MemoryStorageAdapter();
  svc = new LiveWalletService(offline(), { storage: own });
});

const ids = async (service = svc) => (await service.listWallets()).map((w) => w.id);
const names = async (service = svc) => (await service.listWallets()).map((w) => w.name);

/** One wallet of each chain that keeps a log of its own, and the logs, in [own] and in the app's storage
 *  alike: the ids are the same, as a copy's would be. */
async function withLogs() {
  await svc.import(LETTER, '', 'mainnet', 'Words');
  const [source] = await ids();
  /** A sibling is made from the words wallet, open. */
  const sibling = async (add: () => Promise<{ id: string }>) => {
    await svc.switchWallet(source);
    expect(await svc.unlock('')).toBe(true);
    return (await add()).id;
  };
  const zcash = await sibling(() => svc.addZcashAccount(source));
  const tao = await sibling(() => svc.addSubstrateAccount(source, ''));
  const neb = await sibling(() => svc.addNebAccount(source));
  const keys = logKeys({ zcash, tao, neb });
  for (const key of keys) {
    await own.set(key, ['mine']);
    await app.set(key, ['the app’s']);
  }
  app.calls = [];
  return { zcash, tao, neb, keys };
}

const stillThere = async (store: MemoryStorageAdapter, keys: string[]) => (await store.keys()).filter((k) => keys.includes(k));

describe('a service given a storage of its own', () => {
  it('makes, renames, locks, opens, switches and removes wallets there alone', async () => {
    await svc.import(LETTER, '', 'mainnet', 'One');
    await svc.import(ABANDON, '', 'mainnet', 'Two');
    const [one, two] = await ids();
    await svc.renameWallet(one, 'First');
    expect(await svc.setAppPassword('an app password')).toBe(true);
    await svc.migratePasswordlessWallets();
    svc.lockApp();
    expect(await svc.hasAppPassword()).toBe(true);
    expect(await svc.unlockApp('an app password')).toBe(true);
    await svc.switchWallet(one);
    expect(await svc.unlock('')).toBe(true);
    await svc.removeWallet(two);

    expect(await names()).toEqual(['First']);
    expect((await own.get<{ wallets: unknown[] }>('liveWallets'))!.wallets).toHaveLength(1);
    expect(app.calls).toEqual([]);
  }, 120_000);

  it('brings an old single-wallet record it holds into the list there', async () => {
    await own.set('liveWallet', { network: 'mainnet', vault: await createVault(LETTER, 'pw'), createdAt: 1 });
    expect(await names()).toEqual(['Wallet 1']);
    expect((await own.get<{ wallets: unknown[] }>('liveWallets'))!.wallets).toHaveLength(1);
    expect(app.calls).toEqual([]);
  }, 120_000);

  it('removes what is kept beside a Zcash, a Bittensor and a Nebulai wallet there', async () => {
    const { zcash, tao, neb, keys } = await withLogs();
    for (const id of [zcash, tao, neb]) await svc.removeWallet(id);

    expect(await stillThere(own, keys)).toEqual([]);
    expect(app.calls).toEqual([]);
    expect(await stillThere(app, keys)).toEqual(keys);
  }, 120_000);

  it('backs up what it holds there, and a restore puts it back there and clears there', async () => {
    await own.set(GROUPS, groups);
    await svc.import(ABANDON, '', 'mainnet', 'In the file');
    const { text } = await svc.exportBackup('file password');
    expect((await readBackup(text, 'file password')).records).toEqual({ [GROUPS]: groups });
    expect(app.calls).toEqual([]);

    // Onto a store with other wallets, in place of them.
    own = new MemoryStorageAdapter();
    svc = new LiveWalletService(offline(), { storage: own });
    const { keys } = await withLogs();
    expect((await svc.readBackupFile(text, 'file password')).ok).toBe(true);
    expect((await svc.applyRestore('replace')).ok).toBe(true);

    expect(await names()).toEqual(['In the file']);
    expect(await own.get(GROUPS)).toEqual(groups);
    expect(await stillThere(own, keys)).toEqual([]);
    expect(app.calls).toEqual([]);
    expect(await stillThere(app, keys)).toEqual(keys);
  }, 120_000);

  it('reads there for the addresses the alerts watch', async () => {
    await svc.import(LETTER, '', 'mainnet', 'Watched');
    const connect = vi.fn(() => offline());
    await svc.watchedAddresses((await ids())[0], connect);

    expect(connect).toHaveBeenCalledWith('mainnet');
    expect(app.calls).toEqual([]);
  }, 120_000);

  it('is reset there', async () => {
    await own.set('liveWallet', { network: 'mainnet', vault: await createVault(LETTER, 'pw'), createdAt: 1 });
    await svc.listWallets();
    await svc.reset();

    expect(await own.keys()).toEqual([]);
    expect(app.calls).toEqual([]);
  }, 120_000);
});

describe('a service given none', () => {
  it('asks for the app’s storage at each use, not once when it is made', async () => {
    const service = new LiveWalletService(offline());
    const first = new MemoryStorageAdapter();
    setStorageForTests(first);
    expect(service.storage).toBe(first);
    await service.import(LETTER, '', 'mainnet', 'There');
    expect(await first.keys()).toContain('liveWallets');

    setStorageForTests(new MemoryStorageAdapter());
    expect(await names(service)).toEqual([]);
    expect(app.calls).toEqual([]);
  }, 120_000);
});
