// Which wallets out of a backup file owe the look for their coins again
// (needsWiderScan): those of words, of the families that have one. A family with
// none must not be left owing it, as it would owe it for ever.
// The service and the backup file; the scan itself is the Evrmore one in
// store/liveStore.restoreScan.test.ts and Zcash's here.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getStorage, MemoryStorageAdapter, setStorageForTests } from '../storage';
import { createBackup } from './backup';
import type { ElectrumClient } from './electrumTypes';
import { LiveWalletService } from './liveWallet';
import { zcashAddressAt, zcashKeysFromBip39 } from './zcash/keys';
import type { ZcashRpc } from './zcash/rpc';

// Real scrypt, several times a test: see recovery.test.ts.
vi.setConfig({ testTimeout: 120_000 });

// BIP39's own test vector.
const WORDS = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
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

interface Stored {
  id: string;
  family?: string;
  widerScanned?: boolean;
}
const stored = async () => (await getStorage().get<{ wallets: Stored[] }>('liveWallets'))!.wallets;

/** The file, restored on a phone with nothing on it. */
async function onNewPhone(file: string): Promise<LiveWalletService> {
  setStorageForTests(new MemoryStorageAdapter());
  const svc = new LiveWalletService(offlineClient);
  expect((await svc.readBackupFile(file, FILE_PW)).ok).toBe(true);
  expect(await svc.applyRestore('replace')).toMatchObject({ ok: true });
  return svc;
}

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
});

describe('a restore marks the wallets that have a look to run', () => {
  it('of words, on the Evrmore-like chains and Zcash; no other family, and no single key', async () => {
    const entry = (id: string, more: Record<string, unknown>) => ({
      id,
      name: id,
      network: 'mainnet',
      createdAt: 1,
      vault: { salt: 'AA==', iv: 'AA==', ciphertext: 'AA==' },
      ...more,
    });
    const wallets = [
      // An entry stored before families and kinds is of words, on a chain of that kind.
      entry('evrmore', {}),
      entry('ravencoin', { kind: 'seed', network: 'ravencoin-mainnet', widerScanned: true }),
      entry('bitcoin', { kind: 'seed', family: 'utxo', network: 'bitcoin-mainnet', widerScanned: true }),
      entry('zcash', { kind: 'seed', family: 'zcash', network: 'zcash', widerScanned: true }),
      entry('evm', { kind: 'seed', family: 'evm', network: 'evm' }),
      entry('monero', { kind: 'seed', family: 'monero', network: 'monero' }),
      entry('tao', { kind: 'seed', family: 'substrate', network: 'tao' }),
      entry('nebulai', { kind: 'seed', family: 'neb', network: 'neb' }),
      entry('key', { kind: 'pk' }),
    ];
    const file = await createBackup({ version: 1, wallets, activeId: 'evrmore' }, FILE_PW, new Date());

    await onNewPhone(file);

    expect(Object.fromEntries((await stored()).map((w) => [w.id, w.widerScanned]))).toEqual({
      evrmore: false,
      ravencoin: false,
      bitcoin: false,
      zcash: false,
      evm: undefined,
      monero: undefined,
      tao: undefined,
      nebulai: undefined,
      key: undefined,
    });
  });

  it('TAO and Nebulai wallets of words owe no look once opened', async () => {
    const old = new LiveWalletService(offlineClient);
    await old.import(WORDS, PW, 'mainnet', 'Evr');
    const source = old.activeWalletId()!;
    const tao = await old.addSubstrateAccount(source, PW);
    await old.switchWallet(source);
    await old.unlock(PW);
    const neb = await old.addNebAccount(source);
    const { text } = await old.exportBackup(FILE_PW);

    const svc = await onNewPhone(text);

    for (const { id } of [tao, neb]) {
      await svc.switchWallet(id);
      expect(await svc.unlock(PW)).toBe(true);
      expect(await svc.needsWiderScan()).toBe(false);
    }
  });

  it('a Zcash wallet looks again, finds what was paid since, and is not owed a second time', async () => {
    const old = new LiveWalletService(offlineClient);
    await old.import(WORDS, PW, 'mainnet', 'Evr');
    const zec = await old.addZcashAccount(old.activeWalletId()!);
    const keys = await zcashKeysFromBip39(WORDS);
    /** A gateway with these addresses holding a coin and no other history. */
    const gateway = (funded: string[]) =>
      ({
        info: async () => ({ height: 3_700_000 }),
        utxos: async (addresses: string[]) => ({
          utxos: funded.filter((a) => addresses.includes(a)).map((address) => ({ address })),
        }),
        txs: async () => ({ txs: [], truncated: false }),
      }) as unknown as ZcashRpc;
    await old.discoverUsedAddresses({ zcash: gateway([]) });
    expect(await old.needsWiderScan()).toBe(false);
    const { text } = await old.exportBackup(FILE_PW);
    // Paid since, /0/19 and then /0/25, past the twenty watched from the start.
    const paid = gateway([zcashAddressAt(keys, 0, 19), zcashAddressAt(keys, 0, 25)]);

    const svc = await onNewPhone(text);
    await svc.switchWallet(zec.id);
    expect(await svc.unlock(PW)).toBe(true);
    expect(await svc.needsWiderScan()).toBe(true);

    expect(await svc.discoverUsedAddresses({ zcash: paid, byItself: true })).toMatchObject({
      addressCountAfter: 26,
      complete: true,
    });
    expect(await svc.needsWiderScan()).toBe(false);
  });
});
