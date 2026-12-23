// A wallet in a backup file and a wallet on this phone are the same where their
// key is the same, whatever id each was given: typed in by hand, a phrase has a
// new one. It is not added a second time, and Replace does not name it as gone.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mnemonicToSeed } from '@scure/bip39';
import * as secp256k1 from '@noble/secp256k1';
import { bytesToHex } from '@noble/hashes/utils';
import { getStorage, MemoryStorageAdapter, setStorageForTests } from '../storage';
import { EVRMORE_MAINNET } from './chainParams';
import type { ElectrumClient } from './electrumTypes';
import { deriveAddress } from './keys';
import { LiveWalletService } from './liveWallet';

// Real scrypt, several times a test: see recovery.test.ts.
vi.setConfig({ testTimeout: 120_000 });

// BIP39's own test vectors.
const ONE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const TWO = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const THREE = 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong';
const KEY = bytesToHex(secp256k1.utils.randomPrivateKey());
const PW = 'wallet-password-one';
const FILE_PW = 'the backup file password';

const offlineClient = {
  connect: async () => {},
  isConnected: () => false,
  endpoint: () => 'wss://fake',
  close: () => {},
  request: async () => {
    throw new Error('no network in unit tests');
  },
  setPoolChain: () => {},
} as unknown as ElectrumClient;

/** A phone with nothing on it. */
function newPhone(): LiveWalletService {
  setStorageForTests(new MemoryStorageAdapter());
  return new LiveWalletService(offlineClient);
}

/** The backup saved by a phone holding what `fill` puts on it. No app password on either
 *  side, so its wallets can be added to another such phone's. */
async function backupOf(fill: (svc: LiveWalletService) => Promise<void>): Promise<string> {
  const svc = newPhone();
  await fill(svc);
  return (await svc.exportBackup(FILE_PW)).text;
}

async function open(svc: LiveWalletService, file: string) {
  const read = await svc.readBackupFile(file, FILE_PW);
  if (!read.ok) throw new Error(read.reason);
  const { preview } = read;
  const names = (list: { name: string }[]) => list.map((w) => w.name);
  return {
    gaining: names(preview.gaining),
    losing: names(preview.losing),
    alreadyHere: names(preview.wallets.filter((w) => preview.alreadyHere.includes(w.id))),
  };
}

const onPhone = async (svc: LiveWalletService) => (await svc.listWallets()).map((w) => w.name);

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
});

describe('a wallet of the file that is already here under another id', () => {
  it('typed in by hand, is not added a second time, and what the file has of it on another chain is', async () => {
    const file = await backupOf(async (svc) => {
      await svc.import(ONE, PW, 'mainnet', 'Wallet A');
      await svc.import(TWO, PW, 'mainnet', 'Wallet B');
      await svc.import(ONE, PW, 'ravencoin-mainnet', 'Wallet A (Ravencoin)');
      await svc.importPrivateKey(KEY, PW, 'mainnet', 'Key');
    });
    const svc = newPhone();
    await svc.import(ONE, PW, 'mainnet', 'Typed');
    await svc.importPrivateKey(KEY, PW, 'mainnet', 'Typed key');

    expect(await open(svc, file)).toEqual({
      gaining: ['Wallet B', 'Wallet A (Ravencoin)'],
      losing: [],
      alreadyHere: ['Wallet A', 'Wallet A (Ravencoin)', 'Key'],
    });
    expect(await svc.applyRestore('merge')).toEqual({ ok: true, wallets: 2 });
    expect(await onPhone(svc)).toEqual(['Typed', 'Typed key', 'Wallet B', 'Wallet A (Ravencoin)']);
  });

  it('on a chain the file does not have it on, is not one that replacing removes', async () => {
    const file = await backupOf((svc) => svc.import(ONE, PW, 'mainnet', 'Wallet A'));
    const svc = newPhone();
    await svc.import(ONE, PW, 'ravencoin-mainnet', 'Typed');
    await svc.import(THREE, PW, 'mainnet', 'Only here');

    expect(await open(svc, file)).toEqual({ gaining: ['Wallet A'], losing: ['Only here'], alreadyHere: ['Wallet A'] });
  });

  it('typed in by hand, takes the addresses the file had of it, and looks for its coins again', async () => {
    type Stored = { wallets: Record<string, unknown>[] };
    const stored = async () => (await getStorage().get<Stored>('liveWallets'))!;
    const file = await backupOf(async (svc) => {
      await svc.import(ONE, PW, 'ravencoin-mainnet', 'Wallet A');
      await svc.import(THREE, PW, 'mainnet', 'Wallet C');
      const store = await stored();
      Object.assign(store.wallets[0], { addressCount: 3, changeCount: 2 });
      await getStorage().set('liveWallets', store);
    });
    const svc = newPhone();
    await svc.import(ONE, PW, 'ravencoin-mainnet', 'Typed');
    await svc.import(TWO, PW, 'mainnet', 'Only here');
    const [, onlyHere] = (await stored()).wallets;

    await open(svc, file);
    expect(await svc.applyRestore('merge')).toEqual({ ok: true, wallets: 1 });

    const after = (await stored()).wallets;
    expect(after[0]).toMatchObject({ name: 'Typed', addressCount: 3, changeCount: 2, widerScanned: false });
    expect(after[1]).toEqual(onlyHere);
  });

  it('one address on two networks is two entries, and the one that is gone here is added', async () => {
    // Bitcoin BLAKE2b has Bitcoin's keys and addresses.
    const file = await backupOf((svc) => svc.import(ONE, PW, 'bitcoin-mainnet', 'Wallet A'));
    const svc = newPhone();
    await svc.import(ONE, PW, 'bitcoinblake2b-mainnet', 'Typed');

    expect(await open(svc, file)).toEqual({ gaining: ['Wallet A'], losing: [], alreadyHere: ['Wallet A'] });
    expect(await svc.applyRestore('merge')).toEqual({ ok: true, wallets: 1 });
    expect(await onPhone(svc)).toEqual(['Typed', 'Wallet A']);
  });

  it('entries with no address kept are not all one: each is known by its id alone', async () => {
    const forget = async () => {
      const store = (await getStorage().get<{ wallets: { address?: string }[] }>('liveWallets'))!;
      for (const w of store.wallets) delete w.address;
      await getStorage().set('liveWallets', store);
    };
    const file = await backupOf(async (svc) => {
      await svc.import(ONE, PW, 'mainnet', 'Wallet A');
      await forget();
    });
    const svc = newPhone();
    await svc.import(TWO, PW, 'mainnet', 'Only here');
    await forget();

    expect(await open(svc, file)).toEqual({ gaining: ['Wallet A'], losing: ['Only here'], alreadyHere: [] });
    expect(await svc.applyRestore('merge')).toEqual({ ok: true, wallets: 1 });
    expect(await onPhone(svc)).toEqual(['Only here', 'Wallet A']);
  });

  it('a single key is not the phrase whose first address it holds', async () => {
    const first = deriveAddress(await mnemonicToSeed(ONE), EVRMORE_MAINNET, 0, 0, 0);
    const file = await backupOf((svc) => svc.import(ONE, PW, 'mainnet', 'Wallet A'));
    const svc = newPhone();
    await svc.importPrivateKey(bytesToHex(first.privateKey), PW, 'mainnet', 'One key');

    expect(await open(svc, file)).toEqual({ gaining: ['Wallet A'], losing: ['One key'], alreadyHere: [] });
    expect(await svc.applyRestore('merge')).toEqual({ ok: true, wallets: 1 });
    expect(await onPhone(svc)).toEqual(['One key', 'Wallet A']);
  });
});

describe('a backup with more addresses of a wallet that is here, and no wallet the phone lacks', () => {
  type Stored = { wallets: Record<string, unknown>[] };
  const stored = async () => (await getStorage().get<Stored>('liveWallets'))!;

  /** The file saved while the phone's first wallet had `counts`, the phone then left as it was before. */
  async function fileWith(svc: LiveWalletService, counts: object): Promise<string> {
    const before = await stored();
    const [first, ...rest] = before.wallets;
    await getStorage().set('liveWallets', { ...before, wallets: [{ ...first, ...counts }, ...rest] });
    const { text } = await svc.exportBackup(FILE_PW);
    await getStorage().set('liveWallets', before);
    return text;
  }

  async function preview(svc: LiveWalletService, file: string) {
    const read = await svc.readBackupFile(file, FILE_PW);
    if (!read.ok) throw new Error(read.reason);
    return read.preview;
  }

  it.each([
    ['receive addresses', { addressCount: 3 }],
    ['change addresses', { changeCount: 2 }],
  ])('offers its %s, and adding takes them with no wallet twice', async (_what, counts) => {
    const svc = newPhone();
    await svc.import(ONE, PW, 'ravencoin-mainnet', 'Wallet A');
    const [was] = (await stored()).wallets;
    const file = await fileWith(svc, counts);

    expect(await preview(svc, file)).toMatchObject({ canMerge: true, gaining: [], bringsMore: true });
    expect(await svc.applyRestore('merge')).toEqual({ ok: true, wallets: 0 });
    expect((await stored()).wallets).toEqual([{ ...was, ...counts }]);
    expect((await preview(svc, file)).bringsMore).toBe(false);
  });

  it('offers them from a copy under another id too, and adding looks for its coins again', async () => {
    const file = await backupOf(async (svc) => {
      await svc.import(ONE, PW, 'ravencoin-mainnet', 'Wallet A');
      const store = await stored();
      Object.assign(store.wallets[0], { addressCount: 3 });
      await getStorage().set('liveWallets', store);
    });
    const svc = newPhone();
    await svc.import(ONE, PW, 'ravencoin-mainnet', 'Typed');

    expect(await preview(svc, file)).toMatchObject({ gaining: [], bringsMore: true });
    expect(await svc.applyRestore('merge')).toEqual({ ok: true, wallets: 0 });
    expect((await stored()).wallets).toMatchObject([{ name: 'Typed', addressCount: 3, widerScanned: false }]);
  });

  it('offers nothing, and writes nothing, where the phone has the most already', async () => {
    const svc = newPhone();
    await svc.import(ONE, PW, 'ravencoin-mainnet', 'Wallet A');
    const file = (await svc.exportBackup(FILE_PW)).text;
    const store = await stored();
    Object.assign(store.wallets[0], { addressCount: 2 });
    await getStorage().set('liveWallets', store);

    expect(await preview(svc, file)).toMatchObject({ gaining: [], bringsMore: false });
    expect(await svc.applyRestore('merge')).toEqual({ ok: true, wallets: 0 });
    expect(await stored()).toEqual(store);
  });
});

describe('a backup saved before a wallet was renamed', () => {
  it('adds what is gone from the phone, and the wallet that is here keeps its new name', async () => {
    const svc = newPhone();
    await svc.import(ONE, PW, 'mainnet', 'Old name');
    await svc.import(TWO, PW, 'mainnet', 'Wallet B');
    const file = (await svc.exportBackup(FILE_PW)).text;
    const [first, second] = await svc.listWallets();
    await svc.renameWallet(first.id, 'New name');
    await svc.removeWallet(second.id);

    await open(svc, file);
    expect(await svc.applyRestore('merge')).toEqual({ ok: true, wallets: 1 });
    expect(await onPhone(svc)).toEqual(['New name', 'Wallet B']);
  });
});
