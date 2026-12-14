// The NEB side of LiveWalletService (docs/design/neb-engine.md §2, §8): a NEB
// wallet from a phrase of its own, "Add NEB" as a vault-copy sibling, a wallet
// from an imported 64-hex key, unlock back to the same address, the secret
// behind the password gate, and removal. The addresses are the ones the NEB
// project's own wallet printed for these secrets. Nothing is mocked but
// storage; no network is touched.

import { beforeEach, describe, expect, it } from 'vitest';
import { LiveWalletService, NEB_NETWORK } from './liveWallet';
import { MemoryStorageAdapter, setStorageForTests, getStorage } from '../storage';
import { nebSendsKey } from './neb/sendLog';
import type { ElectrumClient } from './electrumTypes';

const offlineClient = {
  connect: async () => {},
  isConnected: () => false,
  endpoint: () => 'wss://fake',
  close: () => {},
  request: async () => {
    throw new Error('no network in unit tests');
  },
} as unknown as ElectrumClient;

// The public test phrase: never funded here.
const PHRASE = 'test test test test test test test test test test test junk';
const SECRET_0 = '839085dfcdf252086922a5dbe65b67705f7c298905e85e8a2e4c626db6f5e451';
const ADDRESS_0 = 'neb1c08rqkk8lz739r325lq86ua65znxhjewarqv0zmapvcvs5ef0ltqjs33c5';
// Account 1 of the same phrase, used here only as "some other key".
const SECRET_1 = '13f6f2246f1ef68c1c8ae8965a78bc9f862b2dab5595776a4cdc401d2acbf444';
const ADDRESS_1 = 'neb1awrnyc7s5kunlngj333ngd6xq2xmwt5zfgrkarcy97fy9tsr700sw2v2ky';
const PW = 'password-one';

interface StoredWallet {
  id: string;
  name: string;
  network: string;
  family?: string;
  kind?: string;
  address?: string;
  vault: { iv: string; ciphertext: string; salt?: string };
  seedGroup?: string;
}

async function rawWallets(): Promise<StoredWallet[]> {
  const store = await getStorage().get<{ wallets: StoredWallet[] }>('liveWallets');
  return store?.wallets ?? [];
}

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

describe('LiveWalletService: NEB', () => {
  let svc: LiveWalletService;

  beforeEach(() => {
    setStorageForTests(new MemoryStorageAdapter());
    svc = new LiveWalletService(offlineClient);
  });

  it('a NEB wallet imported from a phrase lands on the official-wallet address, active and unlocked', async () => {
    await svc.import(PHRASE, PW, 'mainnet', 'My NEB', '', { family: 'neb' });
    expect(svc.isUnlocked()).toBe(true);
    expect(svc.getAddress(0)).toBe(ADDRESS_0);
    const [w] = await rawWallets();
    expect(w.family).toBe('neb');
    expect(w.network).toBe(NEB_NETWORK);
    expect(w.kind).toBe('seed');
    expect(w.address).toBe(ADDRESS_0);
    expect(await svc.listAddresses()).toEqual([{ index: 0, address: ADDRESS_0 }]);
    // The builder's copy carries the right secret, and is the caller's to zero.
    const copy = svc.nebAccountOfActive();
    expect(hex(copy.secret)).toBe(SECRET_0);
    copy.secret.fill(0);
    expect(hex(svc.nebAccountOfActive().secret)).toBe(SECRET_0);
  });

  it('a NEB wallet created here returns its phrase once and derives its address from it', async () => {
    const { mnemonic } = await svc.create(PW, { family: 'neb', name: 'Fresh' });
    const address = svc.getAddress(0);
    expect(address.startsWith('neb1')).toBe(true);
    expect(address.length).toBe(62);
    expect(await svc.revealMnemonic(PW)).toBe(mnemonic);
    // The same words imported into a clean install give the same address.
    setStorageForTests(new MemoryStorageAdapter());
    const other = new LiveWalletService(offlineClient);
    await other.import(mnemonic, PW, 'mainnet', undefined, '', { family: 'neb' });
    expect(other.getAddress(0)).toBe(address);
  });

  it('a BIP39 passphrase gives a different NEB address, and unlock finds it again', async () => {
    await svc.import(PHRASE, PW, 'mainnet', undefined, 'extra words', { family: 'neb' });
    const address = svc.getAddress(0);
    expect(address).not.toBe(ADDRESS_0);
    svc.lock();
    expect(await svc.unlock(PW)).toBe(true);
    expect(svc.getAddress(0)).toBe(address);
  });

  it('lock drops the account; unlock derives the same address; a wrong password does not unlock', async () => {
    await svc.import(PHRASE, PW, 'mainnet', undefined, '', { family: 'neb' });
    svc.lock();
    expect(svc.isUnlocked()).toBe(false);
    expect(() => svc.nebAccountOfActive()).toThrow();
    expect(await svc.unlock('not-the-password')).toBe(false);
    expect(svc.isUnlocked()).toBe(false);
    expect(await svc.unlock(PW)).toBe(true);
    expect(svc.getAddress(0)).toBe(ADDRESS_0);
  });

  it('the secret is revealed only behind the password, as the 64 hex the official wallet imports', async () => {
    await svc.import(PHRASE, PW, 'mainnet', undefined, '', { family: 'neb' });
    expect(await svc.revealNebSecret('not-the-password')).toBeNull();
    expect(await svc.revealNebSecret(PW)).toBe(SECRET_0);
    // No WIF exists for a NEB wallet.
    expect(await svc.revealPrivateKeyWif(PW)).toBeNull();
  });

  it('refuses a second NEB wallet for the same phrase', async () => {
    await svc.import(PHRASE, PW, 'mainnet', undefined, '', { family: 'neb' });
    await expect(svc.import(PHRASE, PW, 'mainnet', undefined, '', { family: 'neb' })).rejects.toThrow(/already have a NEB wallet/);
    expect((await rawWallets()).length).toBe(1);
  });

  it('addNebAccount: a vault-copy sibling of a seed wallet, same address as a NEB wallet from that phrase', async () => {
    await svc.import(PHRASE, PW, 'mainnet', 'Wallet 1');
    const sourceId = svc.activeWalletId()!;
    const summary = await svc.addNebAccount(sourceId);
    expect(summary.family).toBe('neb');
    expect(summary.address).toBe(ADDRESS_0);
    expect(summary.name).toBe('Wallet 1 (NEB)');
    const wallets = await rawWallets();
    const source = wallets.find((w) => w.id === sourceId)!;
    const neb = wallets.find((w) => w.family === 'neb')!;
    expect(neb.vault).toEqual(source.vault);
    expect(neb.seedGroup).toBe(source.seedGroup);
    expect(svc.getAddress(0)).toBe(ADDRESS_0);
    await expect(svc.addNebAccount(sourceId)).rejects.toThrow();
    expect((await rawWallets()).length).toBe(2);
  });

  it('importNebKey: one address from the 64 hex, unlocks back to it, reveals the same hex', async () => {
    const summary = await svc.importNebKey(SECRET_1.toUpperCase(), PW, 'Mined');
    expect(summary.address).toBe(ADDRESS_1);
    expect(summary.kind).toBe('pk');
    expect(summary.family).toBe('neb');
    svc.lock();
    expect(await svc.unlock(PW)).toBe(true);
    expect(svc.getAddress(0)).toBe(ADDRESS_1);
    expect(await svc.revealNebSecret(PW)).toBe(SECRET_1);
    // A key wallet has no recovery phrase to show.
    expect(await svc.revealMnemonic(PW)).toBeNull();
    await expect(svc.importNebKey(SECRET_1, PW)).rejects.toThrow('already-added');
  });

  it('importNebKey refuses anything that is not 64 hex and writes nothing', async () => {
    for (const bad of ['', 'abc', SECRET_1.slice(1), `${SECRET_1}00`, `0x${SECRET_1}zz`, PHRASE]) {
      await expect(svc.importNebKey(bad, PW)).rejects.toThrow();
    }
    expect((await rawWallets()).length).toBe(0);
  });

  it('an entry whose vault opens to another address is refused at unlock', async () => {
    await svc.import(PHRASE, PW, 'mainnet', undefined, '', { family: 'neb' });
    svc.lock();
    const store = (await getStorage().get<{ wallets: StoredWallet[]; activeId: string }>('liveWallets'))!;
    store.wallets[0].address = ADDRESS_1;
    await getStorage().set('liveWallets', store);
    const fresh = new LiveWalletService(offlineClient);
    await expect(fresh.unlock(PW)).rejects.toThrow(/does not match/);
    expect(fresh.isUnlocked()).toBe(false);
  });

  it('removeWallet drops the local send log with the wallet', async () => {
    await svc.import(PHRASE, PW, 'mainnet', undefined, '', { family: 'neb' });
    const id = svc.activeWalletId()!;
    await getStorage().set(nebSendsKey(id), [{ txid: 'x' }]);
    await svc.removeWallet(id);
    expect(await getStorage().get(nebSendsKey(id))).toBeFalsy();
    expect((await rawWallets()).length).toBe(0);
  });
});
