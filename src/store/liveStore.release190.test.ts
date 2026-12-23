// A wallet carried between versions. src/test/release190.json is a store and a
// backup file as release 1.9.0's own code wrote them (main at b78bcd4, published
// test phrases): the app password set, some wallets moved to it and some not,
// one with no password. `seen` is what 1.9.0 showed for it.

import { beforeEach, describe, expect, it as test, vi } from 'vitest';

/** Zcash coins the fake gateway knows, by address. */
const zcashFunded = vi.hoisted(() => new Set<string>());

vi.mock('../services/chain/engine', async (original) => ({
  ...(await original<typeof import('../services/chain/engine')>()),
  loadEvmModules: async () => await import('../services/chain/evm'),
}));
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
const zcashRpc = vi.hoisted(() => ({
  info: async () => ({ height: 3_000_000 }),
  utxos: async (addresses: string[]) => ({ utxos: addresses.filter((a) => zcashFunded.has(a)).map((address) => ({ address })) }),
  txs: async () => ({ txs: [], truncated: false }),
}));
vi.mock('./zcashBalances', async (original) => ({
  ...(await original<typeof import('./zcashBalances')>()),
  zcashRpcClient: () => zcashRpc,
  refreshZcashWallet: async () => {
    throw new Error('offline');
  },
}));

import fixture from '../test/release190.json';
import { LiveWalletService } from '../services/chain/liveWallet';
import { mnemonicToSeed } from '../services/chain/keys';
import { zcashAddressAt, zcashKeysFromSeed } from '../services/chain/zcash/keys';
import type { ZcashRpc } from '../services/chain/zcash/rpc';
import { getStorage, MemoryStorageAdapter, setStorageForTests } from '../services/storage';
import { useLiveStore } from './liveStore';

const WORDS =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const { passwords, seen } = fixture;
type Entry = Record<string, unknown> & { name: string; family?: string; vault: { version: number } };
const written = fixture.store.wallets as unknown as Entry[];
const stored = async () => (await getStorage().get<{ wallets: Entry[] }>('liveWallets'))!.wallets;
const zcashEntry = async () => (await stored()).find((w) => w.family === 'zcash') as Entry & {
  zcashWatch: string[];
  zcashWatchMore?: string[];
};

/** A test that ran out of time works on, and would write into the store of the
 *  next: the next one begins only once it has ended. */
let last: Promise<unknown> = Promise.resolve();
const it = (name: string, body: () => Promise<void>, ms?: number) => test(name, () => (last = body()), ms);

beforeEach(async () => {
  await last.catch(() => {});
  setStorageForTests(new MemoryStorageAdapter());
  zcashFunded.clear();
  vi.stubGlobal('fetch', async () => {
    throw new Error('offline');
  });
  await getStorage().set('liveWallets', structuredClone(fixture.store));
}, 120_000);

/** Each wallet opened as a person would: a password typed only when asked. */
async function openEach(svc: LiveWalletService) {
  expect(await svc.unlockApp(passwords.app)).toBe(true);
  const out: { name: string; address: string; asked: boolean }[] = [];
  for (const w of await svc.listWallets()) {
    await svc.switchWallet(w.id);
    const asked = !svc.isUnlocked() && !(await svc.unlock(''));
    if (asked) expect(await svc.unlock(passwords.wallet)).toBe(true);
    out.push({ name: w.name, address: svc.getAddress(), asked });
  }
  return out;
}

/** The fixture's wallets as a restore writes them: those of words on a chain with
 *  a look for coins owe it again (restoreScan.ts); the EVM ones and the single key
 *  are as they were. */
const OWING = ['Main', 'Main (Zcash)', 'Main (Litecoin)', 'No password'];

describe('a wallet release 1.9.0 wrote', () => {
  it('keeps every field 1.9.0 stored when written back', async () => {
    await openEach(new LiveWalletService());

    const after = await stored();
    expect(after.map((w) => w.name)).toEqual(written.map((w) => w.name));
    written.forEach((was, i) => {
      // Opening a wallet with the app password set moves it onto that password, as in 1.9.0.
      const moved = was.vault.version === 1 && after[i].vault.version === 2;
      const { vault, passwordless, ...rest } = was;
      expect(after[i]).toMatchObject(moved ? rest : { ...rest, vault, ...(passwordless ? { passwordless } : {}) });
    });
  }, 60_000);

  it('restores from its backup file as the same wallets', async () => {
    setStorageForTests(new MemoryStorageAdapter());
    const svc = new LiveWalletService();

    expect((await svc.readBackupFile(fixture.backup, passwords.file)).ok).toBe(true);
    expect((await svc.applyRestore('replace')).ok).toBe(true);

    expect(await stored()).toEqual(written.map((w) => (OWING.includes(w.name) ? { ...w, widerScanned: false } : w)));
    expect((await openEach(svc)).map((w) => w.address)).toEqual(seen.map((w) => w.address));
  }, 60_000);
  it('has in the store the same wallets, names, order and first addresses, and asks for a password where it did', async () => {
    const state = () => useLiveStore.getState();
    await state().init();
    expect(await state().unlockApp(passwords.app)).toBe(true);
    await state().loadWallets();
    const opened: typeof seen = [];
    for (const w of state().wallets) {
      await state().switchWallet(w.id);
      const asked = state().phase !== 'ready';
      if (asked) expect(await state().unlock(passwords.wallet)).toBe(true);
      opened.push({ name: w.name, address: state().address, asked });
    }

    expect(opened).toEqual(seen);
  }, 60_000);
});

// 1.9.0 asks its gateway about at most twenty Zcash addresses, and holds keys for
// /0/0..9 and /1/0..4 only: on a longer `zcashWatch` it shows no balance at all.
describe('a Zcash wallet written here, read by release 1.9.0', () => {
  const fifteen = written.find((w) => w.family === 'zcash')!.zcashWatch as string[];

  async function openZcash() {
    const svc = new LiveWalletService();
    expect(await svc.unlockApp(passwords.app)).toBe(true);
    const zec = (await svc.listWallets()).find((w) => w.family === 'zcash')!;
    await svc.switchWallet(zec.id);
    expect(svc.isUnlocked() || (await svc.unlock(''))).toBe(true);
    return svc;
  }
  const watched = async (svc: LiveWalletService) =>
    (await svc.listWallets()).find((w) => w.family === 'zcash')!.zcashWatch!;

  it('keeps the list 1.9.0 wrote, with the further addresses watched here beside it', async () => {
    const svc = await openZcash();

    const entry = await zcashEntry();
    expect(entry.zcashWatch).toEqual(fifteen);
    expect(entry.zcashWatchMore).toHaveLength(25); // 20 of each chain, less the fifteen
    expect(await watched(svc)).toEqual([...fifteen, ...entry.zcashWatchMore!]);
  });

  it('still keeps it once a scan has watched further', async () => {
    const svc = await openZcash();
    const keys = zcashKeysFromSeed(await mnemonicToSeed(WORDS));
    zcashFunded.add(zcashAddressAt(keys, 0, 12));
    zcashFunded.add(zcashAddressAt(keys, 0, 25));

    await svc.discoverUsedAddresses({ zcash: zcashRpc as unknown as ZcashRpc });

    const entry = await zcashEntry();
    expect(entry.zcashWatch).toEqual(fifteen);
    expect(await watched(svc)).toContain(zcashAddressAt(keys, 0, 25));
    expect(entry.zcashWatchMore).toHaveLength(31); // /0 now reaches 25
  });

  it('writes a newly added Zcash wallet the same way', async () => {
    const svc = new LiveWalletService();
    setStorageForTests(new MemoryStorageAdapter());
    await svc.import(WORDS, 'own-password-1', 'bitcoin-mainnet');

    await svc.addZcashAccount(svc.activeWalletId()!);

    expect((await zcashEntry()).zcashWatch).toEqual(fifteen);
  });
});
