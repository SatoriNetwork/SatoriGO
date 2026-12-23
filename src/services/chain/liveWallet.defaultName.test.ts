// The name a wallet gets when the person gives it none is never one that is taken, and a name that was
// given stays as it is. The Monero wallet's own default is in liveWallet.monero.test.ts.

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./engine')>();
  return { ...actual, loadEvmModules: async () => await import('./evm') };
});

import { LiveWalletService } from './liveWallet';
import { planMagicImport, runMagicImport } from '../magicImport';
import { MemoryStorageAdapter, setStorageForTests, getStorage } from '../storage';

// BIP39's own test vectors.
const WORDS = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const OTHER_WORDS = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
// Keys made for this test.
const KEY = '11'.repeat(32);

let svc: LiveWalletService;

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
  svc = new LiveWalletService();
});

const names = async () => (await svc.listWallets()).map((w) => w.name);
const make = () => svc.import(WORDS, '', 'mainnet');

/** As a backup or the old app can leave it: a renaming here would take the spaces off the ends. */
async function stored(name: string): Promise<void> {
  const store = (await getStorage().get<{ wallets: { name: string }[] }>('liveWallets'))!;
  store.wallets[0].name = name;
  await getStorage().set('liveWallets', store);
}

describe('a default name', () => {
  it('goes one further while a wallet has it', async () => {
    await make();
    await make();
    await svc.removeWallet((await svc.listWallets())[0].id);
    await make();
    expect(await names()).toEqual(['Wallet 2', 'Wallet 3']);
  });

  it('starts from the number the count gives, not from the first free one', async () => {
    await make();
    await make();
    const [a, b] = await svc.listWallets();
    await svc.renameWallet(a.id, 'Savings');
    await svc.renameWallet(b.id, 'Spending');
    await make();
    expect(await names()).toEqual(['Savings', 'Spending', 'Wallet 3']);
  });

  it('is taken by the name in any capitals, with spaces at the ends or a network behind it, and by no other', async () => {
    await make();
    const next: Record<string, string> = {};
    for (const there of [
      'Wallet 2',
      ' wALLET 2 ',
      'Wallet 2 (Ravencoin)',
      'wallet 2 (evm) ',
      'Wallet 2 (Bitcoin BLAKE2b)',
      'Wallet 2 (Monero)',
      'Wallet 2 (NEB)',
      'Wallet 20',
      'Wallet 2 (old)',
      'My Wallet 2',
    ]) {
      await stored(there);
      await make();
      const added = (await svc.listWallets())[1];
      next[there] = added.name;
      await svc.removeWallet(added.id);
    }
    expect(next).toEqual({
      'Wallet 2': 'Wallet 3',
      ' wALLET 2 ': 'Wallet 3',
      'Wallet 2 (Ravencoin)': 'Wallet 3',
      'wallet 2 (evm) ': 'Wallet 3',
      'Wallet 2 (Bitcoin BLAKE2b)': 'Wallet 3',
      'Wallet 2 (Monero)': 'Wallet 3',
      'Wallet 2 (NEB)': 'Wallet 3',
      'Wallet 20': 'Wallet 2',
      'Wallet 2 (old)': 'Wallet 2',
      'My Wallet 2': 'Wallet 2',
    });
  });

  it.each([
    ['an EVM key', 'Wallet 2', 'Wallet 3', () => svc.importPrivateKey(KEY, '', 'mainnet', undefined, { family: 'evm' })],
    ['a key on Evrmore', 'Satori wallet 2', 'Satori wallet 3', () => svc.importPrivateKey(KEY, '', 'mainnet')],
    ['a NEB key', 'NEB wallet 1', 'NEB wallet 2', () => svc.importNebKey(KEY, '')],
  ])('of %s is not taken either', async (_what, there, expected, add) => {
    await make();
    await stored(there);
    await add();
    expect(await names()).toEqual([there, expected]);
  });

  it('is not the same for two wallets made at once', async () => {
    await Promise.all([svc.import(WORDS, '', 'mainnet'), svc.import(OTHER_WORDS, '', 'mainnet')]);
    expect((await names()).sort()).toEqual(['Wallet 1', 'Wallet 2']);
  });
});

describe('a name that was given stays as it is, taken or not', () => {
  it('typed by the person', async () => {
    await make();
    await svc.import(OTHER_WORDS, '', 'mainnet', 'Wallet 1');
    await svc.importPrivateKey(KEY, '', 'mainnet', 'Wallet 1');
    await svc.importPrivateKey(KEY, '', 'mainnet', 'Wallet 1', { family: 'evm' });
    await svc.importNebKey(KEY, '', 'Wallet 1');
    expect(await names()).toEqual(Array(5).fill('Wallet 1'));
  });

  it('brought from the old app', async () => {
    await make();
    const { items } = planMagicImport({
      mnemonics: JSON.stringify([OTHER_WORDS]),
      walletNames: JSON.stringify({ [OTHER_WORDS]: 'Wallet 1' }),
    });
    await runMagicImport(svc, items);
    expect(await names()).toEqual(['Wallet 1', 'Wallet 1', 'Wallet 1 (Ravencoin)']);
  });

  it('brought from a backup file', async () => {
    await svc.import(OTHER_WORDS, '', 'mainnet');
    const { text } = await svc.exportBackup('file-password');
    setStorageForTests(new MemoryStorageAdapter());
    svc = new LiveWalletService();
    await make();
    await svc.readBackupFile(text, 'file-password');
    expect(await svc.applyRestore('merge')).toEqual({ ok: true, wallets: 1 });
    expect(await names()).toEqual(['Wallet 1', 'Wallet 1']);
  });
});
