// Where the scan looks beyond BIP-84 account 0: the addresses OTHER wallets of
// the same words use. The addresses below are the test words' own, checked
// against a second implementation (bip_utils 2.14.1); the BIP-84 and BIP-86 ones
// are also the BIPs' published vectors.
//
// The rule every test here leans on: what a wallet already shows does not move.

import { beforeEach, describe, expect, it } from 'vitest';
import { bytesToHex } from '@noble/hashes/utils';
import { LiveWalletService, type LiveNetworkId } from './liveWallet';
import { MemoryStorageAdapter, getStorage, setStorageForTests } from '../storage';
import { ELECTRUM_METHODS } from './network';
import {
  addressToHash160,
  addressToScript,
  deriveAddress,
  deriveWatched,
  mnemonicToSeed,
  scriptToElectrumScripthash,
} from './keys';
import { BITCOIN_MAINNET, LITECOIN_MAINNET } from './chainParams';
import type { ElectrumClient, ElectrumUtxo } from './electrumTypes';
import { coherentUtxos } from '../../test/prevout';

const WORDS =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

/** Bitcoin account 0: BIP-84 (the addresses GO shows) and BIP-44 (legacy). */
const BTC = {
  native0: 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu',
  native1: 'bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g',
  nativeChange0: 'bc1q8c6fshw2dlwun7ekn9qwf37cu2rn755upcp6el',
  legacy0: '1LqBGSKuX5yYUonjxT5qGfpUsXKYYWeabA',
  legacy1: '1Ak8PffB2meyfYnbXZR9EGfLfFZVpzJvQP',
  legacyChange0: '1J3J6EvPrv8q6AC3VCjWV45Uf3nssNMRtH',
};
const LTC = {
  native0: 'ltc1qjmxnz78nmc8nq77wuxh25n2es7rzm5c2rkk4wh',
  legacy0: 'LUWPbpM43E2p7ZSh8cyTBEkvpHmr3cB8Ez',
  legacy1: 'Ldatw8ZjgMGNUo5HMN6RgCrjmh7q494Si3',
  legacyChange0: 'LPCewns5E4BFTQ8NirD7sJZYFguXEJTxbL',
};

/** Bitcoin account 0's addresses this wallet only watches: BIP-49 and BIP-86. */
const WATCHED = {
  wrapped0: '37VucYSaXLCAsxYyAPfbSi9eh4iEcbShgf',
  wrapped1: '3LtMnn87fqUeHBUG414p9CWwnoV6E2pNKS',
  wrappedChange0: '34K56kSjgUCUSD8GTtuF7c9Zzwokbs6uZ7',
  taproot0: 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr',
  taproot1: 'bc1p4qhjn9zdvkux4e44uhx8tc55attvtyu358kutcqkudyccelu0was9fqzwh',
  taprootChange0: 'bc1p3qkhfews2uk44qtvauqyr2ttdsw7svhkl9nkm9s9c3x4ax5h60wqwruhk7',
};

/** The script an address pays to, P2SH included, which the wallet's own encoder
 *  refuses to build. */
const scriptOf = (address: string) =>
  address.startsWith('3')
    ? Uint8Array.of(0xa9, 0x14, ...addressToHash160(address).hash, 0x87)
    : addressToScript(address);
const shOf = (address: string) => scriptToElectrumScripthash(scriptOf(address));

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
});

/** A scripted server: which addresses have history, which hold coins, and every
 *  history read it was asked for. */
function chainClient() {
  const used = new Set<string>();
  const coins = new Map<string, ElectrumUtxo[]>();
  const raws = new Map<string, string>();
  const reads: string[] = [];
  let down = false;
  const client: ElectrumClient = {
    connect: async () => {},
    isConnected: () => true,
    endpoint: () => 'wss://fake',
    close: () => {},
    request: async (method: string, params: unknown[] = []) => {
      const key = params[0] as string;
      if (method === ELECTRUM_METHODS.getHistory) {
        if (down) throw new Error('socket closed mid-request');
        reads.push(key);
        return (used.has(key) ? [{ tx_hash: 'a'.repeat(64), height: 1 }] : []) as never;
      }
      if (method === ELECTRUM_METHODS.getBalance) {
        const confirmed = (coins.get(key) ?? []).reduce((n, c) => n + c.value, 0);
        return { confirmed, unconfirmed: 0 } as never;
      }
      if (method === ELECTRUM_METHODS.listUnspent) return (coins.get(key) ?? []) as never;
      if (method === ELECTRUM_METHODS.txGet) return raws.get(key) as never;
      if (method === ELECTRUM_METHODS.estimateFee) return 0.0001 as never;
      throw new Error(`unexpected ${method}`);
    },
  };
  return {
    client,
    reads,
    setDown: (value: boolean) => (down = value),
    use(...addresses: string[]) {
      for (const a of addresses) used.add(shOf(a));
    },
    fund(address: string, value: number, seedTxid: string) {
      const script = bytesToHex(scriptOf(address));
      const coin = { tx_hash: seedTxid.repeat(64), tx_pos: 0, height: 1, value };
      coins.set(shOf(address), coherentUtxos([coin], raws, script));
      used.add(shOf(address));
      return coins.get(shOf(address))![0];
    },
  };
}

async function imported(client: ElectrumClient, network: LiveNetworkId): Promise<LiveWalletService> {
  const svc = new LiveWalletService(client);
  await svc.import(WORDS, 'pw', network);
  return svc;
}

const storedEntry = async () => {
  const store = await getStorage().get<{ wallets: Record<string, unknown>[] }>('liveWallets');
  return store!.wallets[0];
};

describe('legacy (BIP-44) addresses of Bitcoin and Litecoin', () => {
  it('derives the reference addresses, and BIP-84 as before', async () => {
    const seed = await mnemonicToSeed(WORDS);
    const at = (net: typeof BITCOIN_MAINNET, change: 0 | 1, index: number, legacy: boolean) =>
      deriveAddress(seed, net, 0, change, index, legacy).address;
    expect(at(BITCOIN_MAINNET, 0, 0, false)).toBe(BTC.native0);
    expect(at(BITCOIN_MAINNET, 0, 1, false)).toBe(BTC.native1);
    expect(at(BITCOIN_MAINNET, 1, 0, false)).toBe(BTC.nativeChange0);
    expect(at(BITCOIN_MAINNET, 0, 0, true)).toBe(BTC.legacy0);
    expect(at(BITCOIN_MAINNET, 0, 1, true)).toBe(BTC.legacy1);
    expect(at(BITCOIN_MAINNET, 1, 0, true)).toBe(BTC.legacyChange0);
    expect(at(LITECOIN_MAINNET, 0, 0, false)).toBe(LTC.native0);
    expect(at(LITECOIN_MAINNET, 0, 0, true)).toBe(LTC.legacy0);
    expect(at(LITECOIN_MAINNET, 0, 1, true)).toBe(LTC.legacy1);
    expect(at(LITECOIN_MAINNET, 1, 0, true)).toBe(LTC.legacyChange0);
  });

  it('nothing that exists changes: a wallet with no legacy coins keeps its addresses and entry', async () => {
    const chain = chainClient();
    chain.use(BTC.native0, BTC.native1, BTC.nativeChange0);
    const svc = await imported(chain.client, 'bitcoin-mainnet');
    const before = await storedEntry();

    await svc.discoverUsedAddresses();

    expect(await svc.listAddresses()).toEqual([
      { index: 0, address: BTC.native0 },
      { index: 1, address: BTC.native1 },
      { index: 0, address: BTC.nativeChange0, change: true },
    ]);
    // Only the counts the old scan already wrote, and the mark.
    expect(await storedEntry()).toEqual({ ...before, addressCount: 2, changeCount: 1, widerScanned: true });
  });

  it.each([
    ['bitcoin-mainnet', BTC],
    ['litecoin-mainnet', LTC],
  ] as const)('%s: finds legacy coins, both chains, after the native ones', async (network, v) => {
    const chain = chainClient();
    chain.use(v.legacy1, v.legacyChange0);
    const svc = await imported(chain.client, network);

    const res = await svc.discoverUsedAddresses();

    expect(res).toMatchObject({ legacyCountBefore: 0, legacyCountAfter: 3, complete: true });
    const list = [
      { index: 0, address: v.native0 },
      { index: 0, address: v.legacy0, legacy: true },
      { index: 1, address: v.legacy1, legacy: true },
      { index: 0, address: v.legacyChange0, change: true, legacy: true },
    ];
    expect(await svc.listAddresses()).toEqual(list);

    // Kept: a fresh session shows them without scanning again.
    const later = new LiveWalletService(chainClient().client);
    expect(await later.unlock('pw')).toBe(true);
    expect(await later.listAddresses()).toEqual(list);
    expect(await later.needsWiderScan()).toBe(false);
  });

  it('spends legacy and native coins in one send, change to the primary address', async () => {
    const chain = chainClient();
    const legacy = chain.fund(BTC.legacy0, 60_000, 'a');
    const native = chain.fund(BTC.native0, 60_000, 'b');
    const svc = await imported(chain.client, 'bitcoin-mainnet');
    await svc.discoverUsedAddresses();

    const plan = await svc.buildEvrSend(BTC.native1, 100_000n, { feeRateSatPerByte: 2n });

    const outpoint = (txid: string) => (txid.match(/../g) as string[]).reverse().join('');
    expect(plan.built.rawHex).toContain(outpoint(legacy.tx_hash));
    expect(plan.built.rawHex).toContain(outpoint(native.tx_hash));
    // The legacy input is signed with the legacy key, not the primary one.
    const seed = await mnemonicToSeed(WORDS);
    const legacyKey = deriveAddress(seed, BITCOIN_MAINNET, 0, 0, 0, true);
    expect(plan.built.rawHex).toContain(bytesToHex(legacyKey.publicKey));
    expect(plan.built.rawHex).toContain(bytesToHex(addressToScript(BTC.native0)));
    expect((await svc.estimateMaxEvr()).totalSats).toBe(120_000n);
  });
});

describe('wrapped (BIP-49) and taproot (BIP-86) addresses of Bitcoin: watched only', () => {
  it('derives the reference addresses and their scripts', async () => {
    const seed = await mnemonicToSeed(WORDS);
    const rows = [
      [49, 0, 0, WATCHED.wrapped0],
      [49, 0, 1, WATCHED.wrapped1],
      [49, 1, 0, WATCHED.wrappedChange0],
      [86, 0, 0, WATCHED.taproot0],
      [86, 0, 1, WATCHED.taproot1],
      [86, 1, 0, WATCHED.taprootChange0],
    ] as const;
    for (const [purpose, change, index, address] of rows) {
      const got = deriveWatched(seed, BITCOIN_MAINNET, purpose, 0, change, index);
      expect(got.address).toBe(address);
      expect(got.script).toEqual(scriptOf(address));
    }
  });

  it('reports their coins apart: in no address list, balance or send', async () => {
    const chain = chainClient();
    chain.fund(BTC.native0, 70_000, '1');
    chain.fund(WATCHED.wrapped1, 30_000, '3');
    chain.use(WATCHED.taproot0);
    chain.fund(WATCHED.taprootChange0, 5_000, '4');
    const svc = await imported(chain.client, 'bitcoin-mainnet');
    expect(await svc.getWatchedSats()).toBeNull();

    expect((await svc.discoverUsedAddresses()).complete).toBe(true);

    expect(await svc.getWatchedSats()).toBe(35_000n);
    expect(await svc.listAddresses()).toEqual([{ index: 0, address: BTC.native0 }]);
    expect((await svc.estimateMaxEvr()).totalSats).toBe(70_000n);
    expect((await storedEntry()).watched).toEqual({
      '49': { receive: 2, change: 0 },
      '86': { receive: 1, change: 1 },
    });
  });
});

describe('the one scan an unlock runs on a wallet from before', () => {
  it('is owed by an imported Bitcoin wallet until a scan has had every answer', async () => {
    const chain = chainClient();
    const svc = await imported(chain.client, 'bitcoin-mainnet');
    expect(await svc.needsWiderScan()).toBe(true);

    chain.setDown(true);
    expect((await svc.discoverUsedAddresses()).complete).toBe(false);
    expect(await svc.needsWiderScan()).toBe(true);

    chain.setDown(false);
    expect((await svc.discoverUsedAddresses()).complete).toBe(true);
    expect(await svc.needsWiderScan()).toBe(false);
  });

  it('a lock mid-scan ends it, and it is still owed', async () => {
    const chain = chainClient();
    const svc = await imported(chain.client, 'bitcoin-mainnet');

    const res = await svc.discoverUsedAddresses({
      onProgress: ({ scanned }) => scanned === 3 && svc.lock(),
    });

    expect(res.complete).toBe(false);
    expect(chain.reads.length).toBe(3);
    expect(await svc.unlock('pw')).toBe(true);
    expect(await svc.needsWiderScan()).toBe(true);
  });

  it('is not owed by new words, nor by a chain with nothing added', async () => {
    const made = new LiveWalletService(chainClient().client);
    await made.create('pw', { network: 'bitcoin-mainnet' });
    expect(await made.needsWiderScan()).toBe(false);

    setStorageForTests(new MemoryStorageAdapter());
    const chain = chainClient();
    const evr = await imported(chain.client, 'mainnet');
    expect(await evr.needsWiderScan()).toBe(false);
    await evr.discoverUsedAddresses();
    expect(chain.reads.length).toBe(40);
    expect((await storedEntry()).widerScanned).toBeUndefined();
  });
});

describe('what a first scan of an empty wallet reads', () => {
  it.each([
    ['bitcoin-mainnet', 100],
    ['litecoin-mainnet', 60],
  ] as const)('%s: %i history reads', async (network, count) => {
    const chain = chainClient();
    const svc = await imported(chain.client, network);
    await svc.discoverUsedAddresses();
    expect(chain.reads.length).toBe(count);
  });
});

/** Bitcoin account 1 (m/…/1'), the same words. */
const ACCOUNT1 = {
  native0: 'bc1qku0qh0mc00y8tk0n65x2tqw4trlspak0fnjmfz',
  native1: 'bc1qx0tpa0ctsy5v8xewdkpf69hhtz5cw0rf5uvyj6',
  nativeChange0: 'bc1qt0x83f5vmnapgl2gjj9r3d67rcghvjaqrvgpck',
  legacy0: '15qucUWKf95Fo58FdCBhUTSAtsm22HHE2Q',
  wrapped0: '35eszW2wmZ4hn7hfG5LGqxw5xCPjZcEJPM',
};

const accountAddress = async (account: number, legacy = false) =>
  deriveAddress(await mnemonicToSeed(WORDS), BITCOIN_MAINNET, account, 0, 0, legacy).address;

/** The listed wallets as [name, account]. */
const accounts = async (svc: LiveWalletService) =>
  (await svc.listWallets()).map((w) => [w.name, w.account ?? 0]);

describe('further accounts (BIP-44) of the same words', () => {
  it('each with history becomes a wallet, up to the first with none', async () => {
    const chain = chainClient();
    chain.use(BTC.native0, ACCOUNT1.native1, ACCOUNT1.legacy0);
    // Account 2 has legacy coins only; account 4 is behind the unused account 3.
    chain.use(await accountAddress(2, true), await accountAddress(4));
    const svc = await imported(chain.client, 'bitcoin-mainnet');
    const before = await svc.listAddresses();

    const res = await svc.discoverUsedAddresses();

    expect(res).toMatchObject({ accountsAdded: 2, complete: true, addressCountAfter: 1 });
    expect(await accounts(svc)).toEqual([
      ['Wallet 1', 0],
      ['Account 2', 1],
      ['Account 3', 2],
    ]);
    const list = await svc.listWallets();
    expect(list.map((w) => w.active)).toEqual([true, false, false]);
    expect(list[1].address).toBe(ACCOUNT1.native0);
    expect(new Set(list.map((w) => w.seedGroup))).toEqual(new Set([BTC.native0]));
    expect(await svc.listAddresses()).toEqual(before);
    expect((await svc.discoverUsedAddresses()).accountsAdded).toBe(0);

    // An account opens with no password, and shows and spends its own.
    await svc.switchWallet(list[1].id);
    expect(svc.isUnlocked()).toBe(true);
    expect(await svc.needsWiderScan()).toBe(false);
    expect(await svc.listAddresses()).toEqual([
      { index: 0, address: ACCOUNT1.native0 },
      { index: 1, address: ACCOUNT1.native1 },
      { index: 0, address: ACCOUNT1.legacy0, legacy: true },
    ]);
    chain.fund(ACCOUNT1.legacy0, 80_000, 'a');
    const plan = await svc.buildEvrSend(BTC.native1, 50_000n, { feeRateSatPerByte: 2n });
    const seed = await mnemonicToSeed(WORDS);
    const signer = deriveAddress(seed, BITCOIN_MAINNET, 1, 0, 0, true);
    expect(plan.built.rawHex).toContain(bytesToHex(signer.publicKey));
    // Its change comes back to its own first address.
    expect(plan.built.rawHex).toContain(bytesToHex(addressToScript(ACCOUNT1.native0)));
    expect(await svc.revealPrivateKeyWif('pw')).toBe(deriveAddress(seed, BITCOIN_MAINNET, 1, 0, 0).wif);

    // A new session on that account derives it again.
    const later = new LiveWalletService(chainClient().client);
    later.adoptWallet(list[1].id);
    expect(await later.unlock('pw')).toBe(true);
    expect(later.getAddress(0)).toBe(ACCOUNT1.native0);
  });

  it('an account watches its own wrapped coins', async () => {
    const chain = chainClient();
    chain.use(BTC.native0);
    chain.fund(ACCOUNT1.wrapped0, 9_000, '2');
    const svc = await imported(chain.client, 'bitcoin-mainnet');

    expect((await svc.discoverUsedAddresses()).accountsAdded).toBe(1);

    expect(await svc.getWatchedSats()).toBeNull();
    await svc.switchWallet((await svc.listWallets())[1].id);
    expect(await svc.getWatchedSats()).toBe(9_000n);
  });

  it.each([
    ['bitcoin-mainnet', BTC.native0, 80],
    ['litecoin-mainnet', LTC.native0, 40],
    ['mainnet', null, 20],
  ] as const)('%s: a used wallet asks %s for account 2 in %i reads', async (network, address, extra) => {
    const chain = chainClient();
    const svc = await imported(chain.client, network);
    chain.use(address ?? svc.getAddress(0));
    await svc.discoverUsedAddresses({ accounts: false });
    const without = chain.reads.length;
    chain.reads.length = 0;
    await svc.discoverUsedAddresses();
    expect(chain.reads.length - without).toBe(extra);
  });

  it('a connection lost while asking leaves the scan owed', async () => {
    const chain = chainClient();
    chain.use(BTC.native0);
    const svc = await imported(chain.client, 'bitcoin-mainnet');

    const res = await svc.discoverUsedAddresses({
      // 101 reads are the used account's own.
      onProgress: ({ scanned }) => scanned === 110 && chain.setDown(true),
    });

    expect(res).toMatchObject({ complete: false, accountsAdded: 0 });
    expect(await svc.needsWiderScan()).toBe(true);
  });

  it('"Add account" takes the next number, and a switch keeps the words open', async () => {
    const chain = chainClient();
    chain.use(BTC.native0, ACCOUNT1.native0);
    const svc = await imported(chain.client, 'bitcoin-mainnet');
    const first = svc.activeWalletId()!;

    const second = await svc.addUtxoAccount();
    expect(second.account).toBe(1);
    expect(svc.activeWalletId()).toBe(second.id);
    expect(svc.getAddress(0)).toBe(ACCOUNT1.native0);
    expect((await svc.addUtxoAccount()).account).toBe(2);
    expect(await accounts(svc)).toEqual([
      ['Wallet 1', 0],
      ['Account 2', 1],
      ['Account 3', 2],
    ]);
    await svc.switchWallet(first);
    expect(svc.isUnlocked()).toBe(true);
    expect(svc.getAddress(0)).toBe(BTC.native0);

    // The same words on another chain are another group: a switch there locks.
    await svc.import(WORDS, 'pw', 'litecoin-mainnet');
    const litecoin = svc.activeWalletId()!;
    await svc.switchWallet(first);
    expect(svc.isUnlocked()).toBe(false);
    await svc.unlock('pw');
    await svc.switchWallet(litecoin);
    expect(svc.isUnlocked()).toBe(false);
  });

  it('"Add account" waits for the last account to have history, of any type', async () => {
    const chain = chainClient();
    const svc = await imported(chain.client, 'bitcoin-mainnet');
    await expect(svc.addUtxoAccount()).rejects.toThrow('account-unused');
    // 20 addresses each of native, legacy, wrapped and taproot: what a scan asks.
    expect(chain.reads).toHaveLength(80);
    expect(await accounts(svc)).toEqual([['Wallet 1', 0]]);

    chain.use(BTC.legacy1); // not the first address, and not native
    expect((await svc.addUtxoAccount()).account).toBe(1);
    // The new one is unused: no third behind it.
    await expect(svc.addUtxoAccount()).rejects.toThrow('account-unused');
    chain.use(ACCOUNT1.wrapped0);
    expect((await svc.addUtxoAccount()).account).toBe(2);
  });

  it('"Add account" adds nothing when the history cannot be read', async () => {
    const chain = chainClient();
    const svc = await imported(chain.client, 'bitcoin-mainnet');
    chain.setDown(true);
    await expect(svc.addUtxoAccount()).rejects.toThrow('account-check-failed');
    expect(await accounts(svc)).toEqual([['Wallet 1', 0]]);
  });

  it('a later scan finds every account "Add account" made and used, up to its 20', async () => {
    const chain = chainClient();
    chain.use(BTC.native0);
    const svc = await imported(chain.client, 'bitcoin-mainnet');
    for (let account = 1; account < 20; account++) {
      await svc.addUtxoAccount();
      chain.use(await accountAddress(account));
    }
    await expect(svc.addUtxoAccount()).rejects.toThrow('account-limit-reached');

    setStorageForTests(new MemoryStorageAdapter()); // the same words on another device
    const later = await imported(chain.client, 'bitcoin-mainnet');
    expect((await later.discoverUsedAddresses()).accountsAdded).toBe(19);
  });
});
