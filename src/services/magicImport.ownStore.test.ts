// The move from Magic on a store of its own: a service given a storage in memory. The real move, wallet
// service and vaults. A run there neither reads nor writes the app's own storage; the last two tests run the move
// on the app's storage too, to tell the runs of two stores apart.

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./chain/engine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./chain/engine')>()),
  loadEvmModules: async () => await import('./chain/evm'),
}));

import { planMagicImport, runMagicImport } from './magicImport';
import { LiveWalletService } from './chain/liveWallet';
import { EVRMORE_MAINNET, RAVENCOIN_MAINNET } from './chain/chainParams';
import { encodeWif } from './chain/keys';
import type { ElectrumClient } from './chain/electrumTypes';
import { getStorage, MemoryStorageAdapter, setStorageForTests } from './storage';
import { WatchedStorage } from '../test/watchedStorage';

// BIP39's own vectors.
const ABANDON = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const LETTER = 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above';
const LEGAL = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
/** A single key made up for this test, never to be funded. */
const WIF = encodeWif(new Uint8Array(32).fill(7), EVRMORE_MAINNET, true);

const offline = () =>
  ({ connect: async () => {}, isConnected: () => false, endpoint: () => 'wss://fake', close: () => {}, setPoolChain: () => {} }) as unknown as ElectrumClient;
const phoneService = () => new LiveWalletService(offline());
const serviceOn = (storage: MemoryStorageAdapter) => new LiveWalletService(offline(), { storage });

const words = (...phrases: string[]) => planMagicImport({ mnemonics: JSON.stringify(phrases) }).items;
const singleKey = () => planMagicImport({ wifs: JSON.stringify([WIF]) }).items;
const shown = async (svc: LiveWalletService) => (await svc.listWallets()).map((w) => [w.name, w.network, w.address]);

interface Record {
  version: 1;
  wallets: { id: string; name: string }[];
  activeId: string;
  rev?: number;
}

/** The app's storage with one wallet of words under a password of its own, and one under the app password,
 *  the app locked. The list of calls starts from there. */
async function lockedPhone(): Promise<WatchedStorage> {
  const phone = new WatchedStorage();
  setStorageForTests(phone);
  const svc = phoneService();
  await svc.import(LETTER, 'typed by hand', 'mainnet', 'Typed');
  await svc.import(ABANDON, '', 'mainnet', 'Locked');
  expect(await svc.setAppPassword('forgotten password')).toBe(true);
  await svc.migratePasswordlessWallets();
  svc.lockApp();
  phone.calls = [];
  return phone;
}

describe('the move on a store of its own', () => {
  beforeEach(() => setStorageForTests(new MemoryStorageAdapter()));

  it('brings two phrases and a single key there, open with no password, and leaves a locked phone as it was', async () => {
    const items = planMagicImport({ mnemonics: JSON.stringify([LETTER, LEGAL]), wifs: JSON.stringify([WIF]) }).items;
    // The ordinary move, on an empty phone: what to compare with.
    await runMagicImport(phoneService(), items);
    const ordinary = await shown(phoneService());

    const phone = await lockedPhone();
    const before = await phone.everything();
    const svc = serviceOn(new MemoryStorageAdapter());
    const results = await runMagicImport(svc, items);

    expect(items.map((item) => results[item.key])).toEqual(['moved', 'moved', 'moved']);
    expect(await shown(svc)).toEqual(ordinary);
    expect(await svc.hasAppPassword()).toBe(false);
    for (const wallet of await svc.listWallets()) {
      svc.lock();
      svc.adoptWallet(wallet.id);
      expect(await svc.unlock('')).toBe(true);
      expect(svc.getAddress()).toBe(wallet.address);
    }
    expect(phone.calls).toEqual([]);
    expect(await phone.everything()).toBe(before);
  }, 180_000);

  it('brings Daily’s words and key there too, with the app’s storage not touched', async () => {
    const phone = await lockedPhone();
    const svc = serviceOn(new MemoryStorageAdapter());
    const items = planMagicImport({ 'daily.evmMnemonic': LEGAL, 'daily.evmPrivateKey': `0x${'07'.repeat(32)}` }).items;

    expect(await runMagicImport(svc, items)).toEqual({ 'daily-words': 'moved', 'daily-key': 'moved' });
    expect((await svc.listWallets()).map((w) => [w.family, w.address])).toEqual(items.map((item) => ['evm', item.address]));
    expect(phone.calls).toEqual([]);
  }, 120_000);

  it('keeps the record of used wallets there', async () => {
    const phone = await lockedPhone();
    const own = new MemoryStorageAdapter();
    const svc = serviceOn(own);
    await runMagicImport(svc, words(LEGAL));

    const [evrmore, ravencoin] = await svc.listWallets();
    const record = await own.get<{ id: string; chain: string }[]>('magicUsed');
    expect(record?.map((entry) => [entry.id, entry.chain])).toEqual([
      [evrmore.id, EVRMORE_MAINNET.chainId],
      [evrmore.id, 'base'],
      [ravencoin.id, RAVENCOIN_MAINNET.chainId],
    ]);
    expect(phone.calls).toEqual([]);
  }, 120_000);

  it('sees a wallet with a password of its own that the store starts with, and makes no second one', async () => {
    const phone = await lockedPhone();
    const before = await phone.everything();
    // A copy of the one wallet the app password does not lock.
    const typed = (await phone.get<Record>('liveWallets'))!.wallets.filter((w) => w.name === 'Typed');
    phone.calls = [];
    const own = new MemoryStorageAdapter();
    await own.set('liveWallets', { version: 1, wallets: typed, activeId: typed[0].id, rev: 1 } satisfies Record);
    const svc = serviceOn(own);

    expect(await runMagicImport(svc, words(LETTER))).toEqual({ 'words-0': 'own' });
    // Its Ravencoin wallet is made beside it, as the ordinary move makes one.
    expect((await svc.listWallets()).map((w) => [w.name, w.passwordless])).toEqual([
      ['Typed', false],
      ['Wallet 1 (Ravencoin)', true],
    ]);
    expect(phone.calls).toEqual([]);
    expect(await phone.everything()).toBe(before);
  }, 120_000);

  it('runs for each store on its own: two stores at once are two runs with their own results', async () => {
    const [one, two] = [new MemoryStorageAdapter(), new MemoryStorageAdapter()];
    const first = runMagicImport(serviceOn(one), words(LETTER));
    const second = runMagicImport(serviceOn(two), singleKey());
    const third = runMagicImport(phoneService(), words(LEGAL));
    expect(second).not.toBe(first);
    expect(third).not.toBe(first);
    expect(third).not.toBe(second);
    expect(await first).toEqual({ 'words-0': 'moved' });
    expect(await second).toEqual({ 'wif-0': 'moved' });
    expect(await third).toEqual({ 'words-0': 'moved' });

    const namesOn = async (svc: LiveWalletService) => (await svc.listWallets()).map((w) => w.name);
    expect(await namesOn(serviceOn(one))).toEqual(['Wallet 1', 'Wallet 1 (Ravencoin)']);
    expect(await namesOn(serviceOn(two))).toEqual(['Keypair 1', 'Keypair 1 (Ravencoin)']);
    expect(await namesOn(phoneService())).toEqual(['Wallet 1', 'Wallet 1 (Ravencoin)']);
  }, 120_000);

  it('runs once for one store, whichever service asks', async () => {
    const own = new MemoryStorageAdapter();
    const first = runMagicImport(serviceOn(own), words(LETTER));
    expect(runMagicImport(serviceOn(own), singleKey())).toBe(first);
    // The app's store by name and by none given is the one store.
    const onPhone = runMagicImport(phoneService(), words(LEGAL));
    expect(runMagicImport(serviceOn(getStorage() as MemoryStorageAdapter), singleKey())).toBe(onPhone);
    expect(await first).toEqual({ 'words-0': 'moved' });
    expect(await onPhone).toEqual({ 'words-0': 'moved' });
  }, 120_000);
});
