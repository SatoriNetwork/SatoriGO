// The Zcash and Bittensor sides of LiveWalletService (the Zcash engine design
// notes §8, §9, §12.1 "liveWallet.zcash.test.ts"; the Bittensor engine design
// notes §8, §9, §12.1): "Add Zcash" and "Add Bittensor" copy the vault and
// share the seed group, unlock derives the published `abandon` vectors from
// the phrase (Zcash /0/0 by the BIP39 seed, Bittensor by the ENTROPY route),
// revealMnemonic answers the phrase (the one secret either entry has), the
// keys are dropped on lock, removeWallet drops the histories, and a sibling
// survives the backup file. Neither engine has a build flag, so nothing is
// mocked but storage; no network is touched (no refresh runs here).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveWalletService, ZCASH_NETWORK, TAO_NETWORK } from './liveWallet';
import { MemoryStorageAdapter, setStorageForTests, getStorage } from '../storage';
import { saveZcashHistory, emptyZcashHistory, zcashHistoryKey } from './zcash/historyCache';
import { saveTaoHistory, taoHistoryKey } from './substrate/historyClient';
import { zcashAddressAt, zcashKeysFromBip39 } from './zcash/keys';
import type { ZcashRpc } from './zcash/rpc';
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

// Published vectors, unit tests only (these accounts are live and used by
// strangers; they are never funded or shown with a Send here).
const VECTOR_MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
// Zcash /0/0 of the abandon phrase (Trust Wallet Core, Zashi, keys.test.ts).
const ZEC_ADDRESS = 't1XVXWCvpMgBvUaed4XDqWtgQgJSu1Ghz7F';
// Bittensor root account by the entropy route (polkadot.js, btcli, keys.test.ts).
const TAO_ADDRESS = '5EPCUjPxiHAcNooYipQFWr9NmmXJKpNG5RhcntXwbtUySrgH';
const PW = 'password-one';

interface StoredWallet {
  id: string;
  name: string;
  network: string;
  family?: string;
  kind?: string;
  vault: { iv: string; ciphertext: string; salt?: string };
  seedGroup?: string;
  zcashWatch?: string[];
  zcashWatchMore?: string[];
  passwordless?: boolean;
}

async function rawWallets(): Promise<StoredWallet[]> {
  const store = await getStorage().get<{ wallets: StoredWallet[] }>('liveWallets');
  return store?.wallets ?? [];
}

/** Every address an entry has watched: the fifteen release 1.9.0 reads, then the rest. */
const watchedOn = (w: StoredWallet) => [...(w.zcashWatch ?? []), ...(w.zcashWatchMore ?? [])];

describe('LiveWalletService: Zcash', () => {
  let svc: LiveWalletService;

  beforeEach(async () => {
    setStorageForTests(new MemoryStorageAdapter());
    svc = new LiveWalletService(offlineClient);
    await svc.import(VECTOR_MNEMONIC, PW, 'mainnet', 'Wallet 1');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('addZcashAccount: a vault-copy sibling with the public watch set, shared seed group, active and unlocked at /0/0', async () => {
    const sourceId = svc.activeWalletId()!;
    const summary = await svc.addZcashAccount(sourceId);
    expect(summary.family).toBe('zcash');
    expect(summary.network).toBe(ZCASH_NETWORK);
    expect(summary.address).toBe(ZEC_ADDRESS);
    expect(summary.active).toBe(true);
    expect(summary.name).toBe('Wallet 1 (Zcash)');
    expect(summary.kind).toBe('seed');
    // Forty public watch addresses, /0/0 first, all t1.
    expect(summary.zcashWatch).toHaveLength(40);
    expect(summary.zcashWatch?.[0]).toBe(ZEC_ADDRESS);
    expect(new Set(summary.zcashWatch).size).toBe(40);
    for (const a of summary.zcashWatch ?? []) expect(a).toMatch(/^t1/);

    // The service landed on it, unlocked: one shown address, no UTXO key.
    expect(svc.activeWalletId()).toBe(summary.id);
    expect(svc.activeWalletFamily()).toBe('zcash');
    expect(svc.isUnlocked()).toBe(true);
    expect(svc.getAddress(0)).toBe(ZEC_ADDRESS);
    expect(() => svc.deriveKey(0)).toThrow(/Zcash/);

    // zcashKeysOfActive hands out a COPY: zeroing it leaves the session's keys.
    const copy = svc.zcashKeysOfActive();
    expect(copy.primary.address).toBe(ZEC_ADDRESS);
    expect(copy.watch).toHaveLength(40);
    copy.primary.privateKey.fill(0);
    expect(svc.zcashKeysOfActive().primary.privateKey.some((b) => b !== 0)).toBe(true);

    // Byte for byte the source's vault: no new secret was written (§9).
    const stored = await rawWallets();
    const source = stored.find((w) => w.id === sourceId)!;
    const sibling = stored.find((w) => w.id === summary.id)!;
    expect(sibling.vault).toEqual(source.vault);
    expect(sibling.family).toBe('zcash');
    expect(sibling.network).toBe(ZCASH_NETWORK);
    expect(watchedOn(sibling)).toEqual(summary.zcashWatch);
    expect(sibling.seedGroup).toBeTruthy();
    expect(source.seedGroup).toBe(sibling.seedGroup);

    // The public summary carries the Zcash field and nothing secret.
    const listed = (await svc.listWallets()).find((w) => w.id === summary.id)!;
    expect(Object.keys(listed).sort()).toEqual(
      ['active', 'address', 'createdAt', 'family', 'id', 'kind', 'name', 'network', 'passwordless', 'seedGroup', 'zcashWatch', 'origin', 'seedId'].sort(),
    );
    expect(listed).not.toHaveProperty('vault');
    // A UTXO summary did not sprout the Zcash field.
    expect((await svc.listWallets()).find((w) => w.id === sourceId)!).not.toHaveProperty('zcashWatch');
  });

  it('addZcashAccount refuses a second Zcash sibling of the same phrase, and a pk source', async () => {
    const sourceId = svc.activeWalletId()!;
    await svc.addZcashAccount(sourceId);
    await svc.switchWallet(sourceId);
    await svc.unlock(PW);
    await expect(svc.addZcashAccount(sourceId)).rejects.toThrow('already-added');
    // Not the active wallet: locked.
    await expect(svc.addZcashAccount('nope')).rejects.toThrow('unknown-wallet');
  });

  it('addZcashAccount from a Bittensor sibling (no seed in memory) reads the phrase from the vault with the password', async () => {
    const sourceId = svc.activeWalletId()!;
    const tao = await svc.addSubstrateAccount(sourceId, PW);
    expect(svc.activeWalletFamily()).toBe('substrate');
    await expect(svc.addZcashAccount(tao.id)).rejects.toThrow('locked');
    await expect(svc.addZcashAccount(tao.id, undefined, { password: 'wrong' })).rejects.toThrow('wrong-password');
    const zec = await svc.addZcashAccount(tao.id, undefined, { password: PW });
    expect(zec.address).toBe(ZEC_ADDRESS);
    expect(svc.activeWalletFamily()).toBe('zcash');
  });

  it('lock drops the keys; unlock re-derives the same address and backfills a missing watch set', async () => {
    const sourceId = svc.activeWalletId()!;
    const summary = await svc.addZcashAccount(sourceId);
    svc.lock();
    expect(svc.isUnlocked()).toBe(false);
    expect(() => svc.zcashKeysOfActive()).toThrow(/locked/);
    // Strip the cached watch set, as a hand-edited backup could.
    const store = await getStorage().get<{ wallets: StoredWallet[] }>('liveWallets');
    for (const w of store!.wallets) if (w.id === summary.id) delete w.zcashWatch;
    await getStorage().set('liveWallets', store);
    svc = new LiveWalletService(offlineClient);
    await svc.switchWallet(summary.id);
    expect(await svc.unlock(PW)).toBe(true);
    expect(svc.getAddress(0)).toBe(ZEC_ADDRESS);
    expect(svc.zcashKeysOfActive().watch).toHaveLength(40);
    const after = (await rawWallets()).find((w) => w.id === summary.id)!;
    expect(watchedOn(after)).toHaveLength(40);
    expect(after.zcashWatch?.[0]).toBe(ZEC_ADDRESS);
  });

  it('revealMnemonic answers the phrase (the one secret a Zcash sibling has); no WIF is offered', async () => {
    await svc.addZcashAccount(svc.activeWalletId()!);
    expect(await svc.revealMnemonic(PW)).toBe(VECTOR_MNEMONIC);
    expect(await svc.revealMnemonic('wrong')).toBe(null);
    expect(await svc.revealPrivateKeyWif(PW)).toBe(null);
    const secret = await svc.revealSecret(PW);
    expect(secret).toEqual({ kind: 'mnemonic', mnemonic: VECTOR_MNEMONIC });
  });

  it('removeWallet drops the history cache and the local send records with the entry', async () => {
    const summary = await svc.addZcashAccount(svc.activeWalletId()!);
    await saveZcashHistory(summary.id, emptyZcashHistory());
    await getStorage().set(`zec:sends:${summary.id}`, [{ txid: 'aa', expiryHeight: 1, sentAt: 1, hex: '' }]);
    expect(await getStorage().get(zcashHistoryKey(summary.id))).not.toBeNull();
    await svc.removeWallet(summary.id);
    expect(await getStorage().get(zcashHistoryKey(summary.id))).toBeFalsy();
    expect(await getStorage().get(`zec:sends:${summary.id}`)).toBeFalsy();
    expect((await rawWallets()).some((w) => w.id === summary.id)).toBe(false);
  });

  it('changePassword re-encrypts the sibling with its source (shared seed group)', async () => {
    const sourceId = svc.activeWalletId()!;
    const summary = await svc.addZcashAccount(sourceId);
    await svc.switchWallet(sourceId);
    await svc.unlock(PW);
    expect(await svc.changePassword(PW, 'password-two')).toBe(true);
    svc.lock();
    await svc.switchWallet(summary.id);
    expect(await svc.unlock(PW)).toBe(false);
    expect(await svc.unlock('password-two')).toBe(true);
    expect(svc.getAddress(0)).toBe(ZEC_ADDRESS);
  });

  /** A gateway with these addresses holding a coin and no other history. */
  const gateway = (funded: string[], whileReading: () => void = () => {}) => {
    const calls: string[] = [];
    const rpc = {
      info: async () => ({ height: 3_700_000 }),
      utxos: async (addresses: string[]) => {
        calls.push('utxos');
        return { utxos: funded.filter((a) => addresses.includes(a)).map((address) => ({ address })) };
      },
      txs: async () => {
        calls.push('txs');
        whileReading();
        return { txs: [], truncated: false };
      },
    } as unknown as ZcashRpc;
    return { rpc, calls };
  };

  it('a first scan of an empty Zcash wallet: one utxos call and 20 addresses of history, then not owed', async () => {
    await svc.addZcashAccount(svc.activeWalletId()!);
    expect(await svc.needsWiderScan()).toBe(true);
    const { rpc, calls } = gateway([]);
    const res = await svc.discoverUsedAddresses({ zcash: rpc });
    expect(res).toMatchObject({ scanned: 20, addressCountAfter: 20, changeCountAfter: 20, complete: true });
    expect(calls.filter((c) => c === 'utxos')).toHaveLength(1);
    expect(calls.filter((c) => c === 'txs')).toHaveLength(20 * 17); // 17 spans from the floor
    expect(await svc.needsWiderScan()).toBe(false);
  });

  it('a find past the floor grows the watch list and the keys, which a later unlock derives again', async () => {
    const summary = await svc.addZcashAccount(svc.activeWalletId()!);
    const session = svc.zcashKeysOfActive().watch.map((k) => k.address);
    const keys = await zcashKeysFromBip39(VECTOR_MNEMONIC);
    const at = (change: 0 | 1, index: number) => zcashAddressAt(keys, change, index);
    // /0/19 holds a coin, so /0/25 is within the gap; change /1/19 and then /1/21.
    const res = await svc.discoverUsedAddresses({ zcash: gateway([at(0, 19), at(0, 25), at(1, 19), at(1, 21)]).rpc });
    expect(res).toMatchObject({ addressCountBefore: 20, addressCountAfter: 26, changeCountBefore: 20, changeCountAfter: 22 });
    // This walk stops at the last used one, so it cannot say how many between had history.
    expect(res.usedFurther).toBeNull();
    const grown = [...Array.from({ length: 26 }, (_, i) => at(0, i)), ...Array.from({ length: 22 }, (_, i) => at(1, i))];
    expect(grown.slice(0, 20)).toEqual(session.slice(0, 20));
    expect(svc.zcashKeysOfActive().watch.map((k) => k.address)).toEqual(grown);
    const kept = watchedOn((await rawWallets()).find((w) => w.id === summary.id)!);
    expect([...kept].sort()).toEqual([...grown].sort());
    svc.lock();
    await svc.unlock(PW);
    expect(svc.zcashKeysOfActive().watch.map((k) => k.address)).toEqual(grown);

    // A restored file cannot make it derive past the cap.
    const store = await getStorage().get<{ wallets: { id: string; zcashCounts?: { receive: number } }[] }>('liveWallets');
    store!.wallets.find((w) => w.id === summary.id)!.zcashCounts!.receive = 501;
    await getStorage().set('liveWallets', store);
    svc.lock();
    await svc.unlock(PW);
    expect(svc.zcashKeysOfActive().watch).toHaveLength(500 + 22);
  });

  it('an entry with the fifteen watch addresses of 1.9.0 grows at its unlock', async () => {
    const summary = await svc.addZcashAccount(svc.activeWalletId()!);
    const full = summary.zcashWatch!;
    const store = await getStorage().get<{ wallets: StoredWallet[] }>('liveWallets');
    for (const w of store!.wallets) {
      if (w.id !== summary.id) continue;
      w.zcashWatch = full.slice(0, 15);
      delete w.zcashWatchMore;
    }
    await getStorage().set('liveWallets', store);
    svc.lock();
    await svc.unlock(PW);
    expect(watchedOn((await rawWallets()).find((w) => w.id === summary.id)!)).toEqual(full);
  });

  it('a Zcash scan that stopped at the last address it may look at is not complete, on either chain', async () => {
    await svc.addZcashAccount(svc.activeWalletId()!);
    const keys = await zcashKeysFromBip39(VECTOR_MNEMONIC);
    // A coin on every 20th address up to `last`, so the walk gets that far.
    const upTo = (change: 0 | 1, last: number) =>
      [...Array.from({ length: Math.floor((last + 1) / 20) }, (_, i) => 20 * i + 19), last].map((i) =>
        zcashAddressAt(keys, change, i),
      );
    const scan = async (funded: string[]) =>
      (await svc.discoverUsedAddresses({ zcash: gateway(funded).rpc })).complete;

    // The receive chain ends by the rule, the change chain at the limit.
    expect(await scan([...upTo(0, 19), ...upTo(1, 499)])).toBe(false);
    // Used up to 490, so only 9 empty ones were seen above it.
    expect(await scan(upTo(0, 490))).toBe(false);
    // 20 empty ones above 479, the last of them the last address it may look at.
    expect(await scan(upTo(0, 479))).toBe(true);
  }, 120_000);

  it('a gateway that does not answer, or a lock mid-scan, leaves the Zcash scan owed', async () => {
    await svc.addZcashAccount(svc.activeWalletId()!);
    const silent = gateway([], () => {
      throw new Error('gateway busy');
    });
    expect(await svc.discoverUsedAddresses({ zcash: silent.rpc })).toMatchObject({ complete: false, failedReads: 1 });
    expect(await svc.needsWiderScan()).toBe(true);

    // Locked once the addresses are derived, their history still being read.
    expect((await svc.discoverUsedAddresses({ zcash: gateway([], () => svc.lock()).rpc })).complete).toBe(false);
    await svc.unlock(PW);
    expect(await svc.needsWiderScan()).toBe(true);
  });

  it('a Zcash scan cut by a lock stops reading, and goes on where it was at the next unlock', async () => {
    await svc.addZcashAccount(svc.activeWalletId()!);
    // Locked while the eighth address is being read.
    let read = 0;
    const cut = gateway([], () => {
      if (++read === 7 * 17 + 1) svc.lock();
    });
    expect((await svc.discoverUsedAddresses({ zcash: cut.rpc })).complete).toBe(false);
    expect(cut.calls.filter((c) => c === 'txs')).toHaveLength(8 * 17);

    await svc.unlock(PW);
    expect(await svc.needsWiderScan()).toBe(true);
    const rest = gateway([]);
    expect((await svc.discoverUsedAddresses({ zcash: rest.rpc, byItself: true })).complete).toBe(true);
    expect(rest.calls.filter((c) => c === 'txs')).toHaveLength((20 - 8) * 17);
    expect(await svc.needsWiderScan()).toBe(false);
    // Once it has finished, what it kept to go on from is gone.
    expect(JSON.stringify(await getStorage().get('liveWallets'))).not.toContain('widerScanRead');
  });

  it('a used wallet cut in its change chain goes on there, each chain past its own empty addresses', async () => {
    await svc.addZcashAccount(svc.activeWalletId()!);
    // /0/0 holds a coin, so /0/1../0/20 are read, then the change chain. Locked
    // while the fifth change address, /1/15, is being read.
    let read = 0;
    const cut = gateway([ZEC_ADDRESS], () => {
      if (++read === (20 + 4) * 17 + 1) svc.lock();
    });
    expect((await svc.discoverUsedAddresses({ zcash: cut.rpc })).complete).toBe(false);
    expect(cut.calls.filter((c) => c === 'txs')).toHaveLength((20 + 5) * 17);

    await svc.unlock(PW);
    const rest = gateway([ZEC_ADDRESS]);
    expect((await svc.discoverUsedAddresses({ zcash: rest.rpc, byItself: true })).complete).toBe(true);
    expect(rest.calls.filter((c) => c === 'txs')).toHaveLength(15 * 17); // /1/0../1/14 alone
  });

  it('two windows scanning at once: the one that ends last leaves no list behind', async () => {
    await svc.addZcashAccount(svc.activeWalletId()!);
    // The popup beside the side panel: a second page, its own service on the same storage.
    const other = new LiveWalletService(offlineClient);
    await other.unlock(PW);
    let asked!: () => void;
    let answer!: () => void;
    const reading = new Promise<void>((done) => (asked = done));
    const held = new Promise<void>((done) => (answer = done));
    const slow = gateway([]).rpc;
    const late = other.discoverUsedAddresses({
      zcash: { ...slow, txs: async (...args) => (asked(), await held, slow.txs(...args)) },
    });
    await reading;
    await svc.discoverUsedAddresses({ zcash: gateway([]).rpc });
    expect(await svc.needsWiderScan()).toBe(false);
    answer();
    expect((await late).complete).toBe(true);
    expect(JSON.stringify(await getStorage().get('liveWallets'))).not.toContain('widerScanRead');
  });
});

describe('LiveWalletService: Bittensor (family substrate)', () => {
  let svc: LiveWalletService;

  beforeEach(async () => {
    setStorageForTests(new MemoryStorageAdapter());
    svc = new LiveWalletService(offlineClient);
    await svc.import(VECTOR_MNEMONIC, PW, 'mainnet', 'Wallet 1');
  });

  it('addSubstrateAccount: a vault-copy sibling derived by the entropy route, shared seed group, active and unlocked', async () => {
    const sourceId = svc.activeWalletId()!;
    const summary = await svc.addSubstrateAccount(sourceId, PW);
    expect(summary.family).toBe('substrate');
    expect(summary.network).toBe(TAO_NETWORK);
    expect(summary.address).toBe(TAO_ADDRESS);
    expect(summary.active).toBe(true);
    expect(summary.name).toBe('Wallet 1 (Bittensor)');
    expect(summary.kind).toBe('seed');

    expect(svc.activeWalletId()).toBe(summary.id);
    expect(svc.activeWalletFamily()).toBe('substrate');
    expect(svc.isUnlocked()).toBe(true);
    expect(svc.getAddress(0)).toBe(TAO_ADDRESS);
    expect(() => svc.deriveKey(0)).toThrow(/Bittensor/);

    // substrateAccountOfActive hands out a COPY of the mini secret.
    const copy = svc.substrateAccountOfActive();
    expect(copy.address).toBe(TAO_ADDRESS);
    expect(copy.miniSecret).toHaveLength(32);
    copy.miniSecret.fill(0);
    expect(svc.substrateAccountOfActive().miniSecret.some((b) => b !== 0)).toBe(true);

    const stored = await rawWallets();
    const source = stored.find((w) => w.id === sourceId)!;
    const sibling = stored.find((w) => w.id === summary.id)!;
    expect(sibling.vault).toEqual(source.vault);
    expect(sibling.family).toBe('substrate');
    expect(sibling.seedGroup).toBe(source.seedGroup);
    expect(sibling).not.toHaveProperty('zcashWatch');

    const listed = (await svc.listWallets()).find((w) => w.id === summary.id)!;
    expect(Object.keys(listed).sort()).toEqual(
      ['active', 'address', 'createdAt', 'family', 'id', 'kind', 'name', 'network', 'passwordless', 'seedGroup', 'origin', 'seedId'].sort(),
    );
    expect(listed).not.toHaveProperty('vault');
  });

  it('addSubstrateAccount needs the password (the words, not the seed) and refuses a wrong one before writing', async () => {
    const sourceId = svc.activeWalletId()!;
    await expect(svc.addSubstrateAccount(sourceId, 'wrong')).rejects.toThrow('wrong-password');
    expect((await rawWallets()).length).toBe(1);
    await svc.addSubstrateAccount(sourceId, PW);
    await svc.switchWallet(sourceId);
    await svc.unlock(PW);
    await expect(svc.addSubstrateAccount(sourceId, PW)).rejects.toThrow('already-added');
  });

  it('lock drops the account; unlock re-derives the same SS58 address', async () => {
    const summary = await svc.addSubstrateAccount(svc.activeWalletId()!, PW);
    svc.lock();
    expect(svc.isUnlocked()).toBe(false);
    expect(() => svc.substrateAccountOfActive()).toThrow(/locked/);
    svc = new LiveWalletService(offlineClient);
    await svc.switchWallet(summary.id);
    expect(await svc.unlock(PW)).toBe(true);
    expect(svc.getAddress(0)).toBe(TAO_ADDRESS);
  });

  it('revealMnemonic answers the phrase; removeWallet drops the local send history', async () => {
    const summary = await svc.addSubstrateAccount(svc.activeWalletId()!, PW);
    expect(await svc.revealMnemonic(PW)).toBe(VECTOR_MNEMONIC);
    expect(await svc.revealPrivateKeyWif(PW)).toBe(null);
    await saveTaoHistory(summary.id, []);
    expect(await getStorage().get(taoHistoryKey(summary.id))).not.toBeNull();
    await svc.removeWallet(summary.id);
    expect(await getStorage().get(taoHistoryKey(summary.id))).toBeFalsy();
  });

  it('a phrase with a BIP39 passphrase derives a different account (the passphrase goes into the salt)', async () => {
    setStorageForTests(new MemoryStorageAdapter());
    svc = new LiveWalletService(offlineClient);
    await svc.import(VECTOR_MNEMONIC, PW, 'mainnet', 'With passphrase', 'TREZOR');
    const summary = await svc.addSubstrateAccount(svc.activeWalletId()!, PW);
    expect(summary.address).not.toBe(TAO_ADDRESS);
    expect(summary.address).toMatch(/^5/);
  });
});
