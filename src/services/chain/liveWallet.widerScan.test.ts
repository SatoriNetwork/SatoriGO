// Where the scan looks beyond BIP-84 account 0: the addresses OTHER wallets of
// the same words use. The addresses below are the test words' own, checked
// against a second implementation (bip_utils 2.14.1); the BIP-84 and BIP-86 ones
// are also the BIPs' published vectors.
//
// The rule every test here leans on: what a wallet already shows does not move.

import { beforeEach, describe, expect, it } from 'vitest';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import * as secp256k1 from '@noble/secp256k1';
import { LiveWalletService, type LiveNetworkId } from './liveWallet';
import { MemoryStorageAdapter, getStorage, setStorageForTests } from '../storage';
import { ELECTRUM_METHODS } from './network';
import {
  addressToHash160,
  addressToScript,
  deriveAddress,
  mnemonicToSeed,
  scriptToElectrumScripthash,
} from './keys';
import { BITCOIN_MAINNET, EVRMORE_MAINNET, RAVENCOIN_MAINNET } from './chainParams';
import { buildAndSignEvrTx, legacySighash } from './txBuilder';
import { parseTx } from './verifyUtxo';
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
/** Ravencoin account 0: its own addresses (coin type 175) and the ones at
 *  Bitcoin's coin type, m/44'/0'/0', where another wallet of the words kept it. */
const RVN = {
  native0: 'RDjNvZL1TJQ7R8L23jDutdEioQG4eTC38V',
  legacy0: 'RV7NLxDC7un7Yp9wRd4xNC9gdnn9HQttus',
  legacyChange0: 'RSKVAkogTjwQAAZExNidaaQgRKFUaKgidz',
};

/** Bitcoin account 0's addresses this wallet only watches: BIP-49 and BIP-86. */
const WATCHED = {
  wrapped1: '3LtMnn87fqUeHBUG414p9CWwnoV6E2pNKS',
  taproot0: 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr',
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

/** A scripted server: which addresses have history, which hold coins, every
 *  history read it was asked for, and what happens while one is answered. */
function chainClient() {
  const used = new Set<string>();
  const coins = new Map<string, ElectrumUtxo[]>();
  const raws = new Map<string, string>();
  const reads: string[] = [];
  let down = false;
  const failures = new Map<string, Error[]>();
  let during = async (_read: number): Promise<unknown> => undefined;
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
        await during(reads.length);
        const failure = failures.get(key)?.shift();
        if (failure) throw failure;
        return (used.has(key) ? [{ tx_hash: 'a'.repeat(64), height: 1 }] : []) as never;
      }
      if (method === ELECTRUM_METHODS.getBalance) {
        const sum = (mined: boolean) =>
          (coins.get(key) ?? []).reduce((n, c) => (c.height > 0 === mined ? n + c.value : n), 0);
        return { confirmed: sum(true), unconfirmed: sum(false) } as never;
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
    /** The next history reads of `address` fail, one with each error. */
    fail(address: string, ...errors: Error[]) {
      failures.set(shOf(address), errors);
    },
    atRead(read: number, then: () => Promise<unknown>) {
      during = async (n) => n === read && (await then());
    },
    use(...addresses: string[]) {
      for (const a of addresses) used.add(shOf(a));
    },
    fund(address: string, value: number, seedTxid: string, height = 1) {
      const script = bytesToHex(scriptOf(address));
      const coin = { tx_hash: seedTxid.repeat(64), tx_pos: 0, height, value };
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

// The wider scan is many more reads than the account's own chains: what those
// hold is shown when they end, not when everything has.
describe("the account's own addresses, while the wider scan goes on", () => {
  it.each([
    ['receive', [BTC.native1], { addressCount: 2 }],
    ['change', [BTC.nativeChange0], { changeCount: 1 }],
  ])('a used %s address is stored, and said so, before anywhere else is asked', async (_, used, counts) => {
    const chain = chainClient();
    chain.use(...used);
    const svc = await imported(chain.client, 'bitcoin-mainnet');
    const told: { beyond: boolean; entry: Promise<unknown> }[] = [];

    await svc.discoverUsedAddresses({
      onOwnAddresses: () => told.push({ beyond: chain.reads.includes(shOf(BTC.legacy0)), entry: storedEntry() }),
    });

    expect(told.map((t) => t.beyond)).toEqual([false]);
    expect(await told[0].entry).toMatchObject(counts);
  });

  it('nothing is said when they are as they were', async () => {
    const chain = chainClient();
    const svc = await imported(chain.client, 'bitcoin-mainnet');
    let told = 0;

    await svc.discoverUsedAddresses({ onOwnAddresses: () => told++ });

    expect(told).toBe(0);
  });
});

describe('legacy (BIP-44) addresses of Bitcoin and Litecoin', () => {
  it.each([
    ['bitcoin-mainnet', BTC],
    ['litecoin-mainnet', LTC],
  ] as const)('%s: finds legacy coins, both chains, after the native ones', async (network, v) => {
    const chain = chainClient();
    chain.use(v.legacy1, v.legacyChange0);
    const svc = await imported(chain.client, network);

    const res = await svc.discoverUsedAddresses();

    // Legacy receive 0 is covered on the way to 1, and has no history of its own.
    expect(res).toMatchObject({ legacyCountBefore: 0, legacyCountAfter: 3, usedFurther: 2, complete: true });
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
    // Nothing a later scan does not see again is forgotten.
    await later.discoverUsedAddresses();
    expect(await later.listAddresses()).toEqual(list);
  });

  it('keeps what one scan saw, though a later one misses it and sees more elsewhere', async () => {
    const chain = chainClient();
    chain.use(BTC.legacy0, BTC.legacyChange0);
    const svc = await imported(chain.client, 'bitcoin-mainnet');
    await svc.discoverUsedAddresses();

    // The next server does not show the change, and shows a later receive address.
    const other = chainClient();
    other.use(deriveAddress(await mnemonicToSeed(WORDS), BITCOIN_MAINNET, 0, 0, 4, true).address);
    const later = new LiveWalletService(other.client);
    await later.unlock('pw');
    await later.discoverUsedAddresses();

    expect((await storedEntry()).legacy).toEqual({ receive: 5, change: 1 });
  });

  it('spends legacy and native coins in one send, change to the primary address', async () => {
    const chain = chainClient();
    const legacy = chain.fund(BTC.legacy0, 60_000, 'a');
    const native = chain.fund(BTC.native0, 60_000, 'b');
    const svc = await imported(chain.client, 'bitcoin-mainnet');
    await svc.discoverUsedAddresses();

    const plan = await svc.buildEvrSend(BTC.native1, 100_000n, { feeRateSatPerByte: 2n });

    // Each input signed with its own address's key: signing is deterministic, so
    // the same keys give the same bytes.
    const seed = await mnemonicToSeed(WORDS);
    const input = (coin: ElectrumUtxo, address: string, isLegacy: boolean) => ({
      txid: coin.tx_hash,
      vout: coin.tx_pos,
      valueSats: BigInt(coin.value),
      scriptPubKeyHex: bytesToHex(addressToScript(address)),
      ...deriveAddress(seed, BITCOIN_MAINNET, 0, 0, 0, isLegacy),
    });
    const expected = buildAndSignEvrTx({
      inputs: [input(native, BTC.native0, false), input(legacy, BTC.legacy0, true)],
      outputs: [{ address: BTC.native1, valueSats: 100_000n }],
      changeAddress: BTC.native0,
      feeSats: plan.feeSats,
      net: BITCOIN_MAINNET,
    });
    expect(plan.built.rawHex).toBe(expected.rawHex);
    expect((await svc.estimateMaxEvr()).totalSats).toBe(120_000n);
  });
});

describe("Ravencoin kept at Bitcoin's coin type (m/44'/0'/0')", () => {
  const derived = async (change: 0 | 1, legacy: boolean, index = 0) =>
    deriveAddress(await mnemonicToSeed(WORDS), RAVENCOIN_MAINNET, 0, change, index, legacy);

  it('is derived there, beside its own addresses at 175', async () => {
    const at = async (change: 0 | 1, legacy: boolean) => {
      const { path, address } = await derived(change, legacy);
      return [path, address];
    };
    expect(await at(0, false)).toEqual(["m/44'/175'/0'/0/0", RVN.native0]);
    expect(await at(0, true)).toEqual(["m/44'/0'/0'/0/0", RVN.legacy0]);
    expect(await at(1, true)).toEqual(["m/44'/0'/0'/1/0", RVN.legacyChange0]);
  });

  it('finds the receive and the change address with history, and counts their coins', async () => {
    const chain = chainClient();
    chain.fund(RVN.legacy0, 300_000_000, 'a');
    chain.fund(RVN.legacyChange0, 200_000_000, 'b');
    const svc = await imported(chain.client, 'ravencoin-mainnet');

    const res = await svc.discoverUsedAddresses();

    expect(res).toMatchObject({ legacyCountBefore: 0, legacyCountAfter: 2, complete: true });
    // Marked, so the Receive page never offers them.
    expect(await svc.listAddresses()).toEqual([
      { index: 0, address: RVN.native0 },
      { index: 0, address: RVN.legacy0, legacy: true },
      { index: 0, address: RVN.legacyChange0, change: true, legacy: true },
    ]);
    expect((await svc.estimateMaxEvr()).totalSats).toBe(500_000_000n);
  });

  it("a send spends one, signed by that address's own key, change to the primary address", async () => {
    const chain = chainClient();
    const coin = chain.fund(RVN.legacy0, 500_000_000, 'a');
    const svc = await imported(chain.client, 'ravencoin-mainnet');
    await svc.discoverUsedAddresses();
    const to = (await derived(0, false, 1)).address;

    const plan = await svc.buildEvrSend(to, 100_000_000n);

    const tx = parseTx(plan.built.rawHex);
    expect(tx.inputs.map((i) => [i.txid, i.vout])).toEqual([[coin.tx_hash, coin.tx_pos]]);
    expect(tx.outputs).toEqual([
      { nValue: 100_000_000n, scriptHex: bytesToHex(addressToScript(to)) },
      { nValue: 400_000_000n - plan.feeSats, scriptHex: bytesToHex(addressToScript(RVN.native0)) },
    ]);
    // The input's script: the signature with its hash type, then the public key.
    const { scriptSig } = tx.inputs[0];
    const der = scriptSig.slice(1, scriptSig[0]);
    const key = await derived(0, true);
    expect(bytesToHex(scriptSig.slice(scriptSig[0] + 2))).toBe(bytesToHex(key.publicKey));
    const int = (at: number) => BigInt(`0x${bytesToHex(der.slice(at + 2, at + 2 + der[at + 1]))}`);
    const signature = new secp256k1.Signature(int(2), int(4 + der[3]));
    const signed = legacySighash(
      {
        version: tx.version,
        locktime: tx.locktime,
        inputs: tx.inputs.map((i) => ({ ...i, witness: [] })),
        outputs: tx.outputs.map((o) => ({ valueSats: o.nValue, scriptPubKey: hexToBytes(o.scriptHex) })),
      },
      0,
      addressToScript(RVN.legacy0),
    );
    expect(secp256k1.verify(signature, signed, key.publicKey)).toBe(true);
    expect(secp256k1.verify(signature, signed, (await derived(0, false)).publicKey)).toBe(false);
  });

  it('is not looked for on Evrmore: no read more, though coins sit there', async () => {
    const chain = chainClient();
    const there = deriveAddress(await mnemonicToSeed(WORDS), { ...EVRMORE_MAINNET, coinType: 0 }, 0, 0, 0).address;
    chain.fund(there, 500_000_000, 'a');
    const svc = await imported(chain.client, 'mainnet');
    const own = await svc.listAddresses();

    const res = await svc.discoverUsedAddresses();

    expect(res).toMatchObject({ legacyCountAfter: 0, complete: true });
    expect(chain.reads.length).toBe(40);
    expect(chain.reads).not.toContain(shOf(there));
    expect(await svc.listAddresses()).toEqual(own);
  });
});

describe('wrapped (BIP-49) and taproot (BIP-86) addresses of Bitcoin: watched only', () => {
  it('reports their coins apart: in no address list, balance or send', async () => {
    const chain = chainClient();
    chain.fund(BTC.native0, 70_000, '1');
    chain.fund(WATCHED.wrapped1, 30_000, '3');
    chain.use(WATCHED.taproot0);
    chain.fund(WATCHED.taprootChange0, 5_000, '4', 0); // not in a block yet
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

    // A dead connection ends the scan: it does not go on to every other address.
    chain.setDown(true);
    expect(await svc.discoverUsedAddresses()).toMatchObject({ failedReads: 5, complete: false });
    chain.setDown(false);
    // A scan that asks for no further account is not the one owed.
    await svc.discoverUsedAddresses({ accounts: false });
    expect(await svc.needsWiderScan()).toBe(true);

    // One read fails, and the scan goes on past it.
    chain.fail(BTC.native1, new Error('request timeout'));
    const res = await svc.discoverUsedAddresses();
    expect(res).toMatchObject({ failedReads: 1, complete: false });
    expect(await svc.needsWiderScan()).toBe(true);

    expect((await svc.discoverUsedAddresses()).complete).toBe(true);
    expect(await svc.needsWiderScan()).toBe(false);
  });

  it.each([
    ['in its first chain', false, 3],
    ['in its last address type', false, 90],
    ['while asking for account 2', true, 170],
  ])('a lock %s ends the scan: not complete, and still owed', async (_, used, at) => {
    const chain = chainClient();
    if (used) chain.use(BTC.native0);
    const svc = await imported(chain.client, 'bitcoin-mainnet');

    let sent = 0; // reads out when the lock came: they cannot be taken back
    const res = await svc.discoverUsedAddresses({
      onProgress: ({ scanned }) => {
        if (scanned !== at) return;
        sent = chain.reads.length;
        svc.lock();
      },
    });

    expect(res.complete).toBe(false);
    expect(sent).toBeGreaterThanOrEqual(at);
    expect(chain.reads.length).toBe(sent);
    expect(await svc.unlock('pw')).toBe(true);
    expect(await svc.needsWiderScan()).toBe(true);
  });

  /** A scan by itself, cut by a lock as its read `at` is answered, then unlocked again. */
  const cutAt = async (chain: ReturnType<typeof chainClient>, svc: LiveWalletService, at: number) => {
    chain.atRead(at, async () => svc.lock());
    expect((await svc.discoverUsedAddresses({ byItself: true })).complete).toBe(false);
    chain.atRead(0, async () => undefined);
    expect(await svc.unlock('pw')).toBe(true);
  };

  it.each([
    ['bitcoin-mainnet', BTC],
    ['litecoin-mainnet', LTC],
  ] as const)('%s: cut by a lock, it goes on at the next unlock past what was answered', async (network, v) => {
    const chain = chainClient();
    chain.use(v.native0, v.legacy1);
    const svc = await imported(chain.client, network);
    await svc.discoverUsedAddresses({ byItself: true });
    const whole = [...chain.reads];

    setStorageForTests(new MemoryStorageAdapter());
    chain.reads.length = 0;
    const again = await imported(chain.client, network);
    await cutAt(chain, again, 50); // past both used addresses
    // The lock comes as read 50 is answered; those sent with it are kept too.
    expect(chain.reads.length).toBeGreaterThanOrEqual(50);
    expect(chain.reads.length).toBeLessThan(whole.length);
    expect(await again.needsWiderScan()).toBe(true);
    expect((await again.discoverUsedAddresses({ byItself: true })).complete).toBe(true);

    // Each address asked once over the two, and what the first found is counted.
    expect(chain.reads).toEqual(whole);
    const entry = await storedEntry();
    expect(entry).toMatchObject({ legacy: { receive: 2, change: 0 }, widerScanned: true });
    expect(entry).not.toHaveProperty('widerScanRead');
  });

  it('a read that failed is not taken as answered: the next unlock asks it again', async () => {
    const chain = chainClient();
    chain.use(BTC.legacy0);
    chain.fail(BTC.legacy0, new Error('request timeout'));
    const svc = await imported(chain.client, 'bitcoin-mainnet');
    await svc.discoverUsedAddresses({ byItself: true });
    expect((await storedEntry()).legacy).toBeUndefined();

    await svc.discoverUsedAddresses({ byItself: true });
    expect(await storedEntry()).toMatchObject({ legacy: { receive: 1, change: 0 }, widerScanned: true });
  });

  it('a scan the person asks for reads every address again, one noted empty among them', async () => {
    const chain = chainClient();
    const svc = await imported(chain.client, 'bitcoin-mainnet');
    await cutAt(chain, svc, 50);
    chain.use(BTC.legacy0); // a coin since, on an address the cut scan found empty
    chain.reads.length = 0;

    await svc.discoverUsedAddresses();

    expect(chain.reads[40]).toBe(shOf(BTC.legacy0));
    expect(await storedEntry()).toMatchObject({ legacy: { receive: 1, change: 0 } });
    expect(await storedEntry()).not.toHaveProperty('widerScanRead');
  });

  it('is not owed by new words, nor by a chain with nothing added', async () => {
    const made = new LiveWalletService(chainClient().client);
    await made.create('pw', { network: 'bitcoin-mainnet' });
    expect(await made.needsWiderScan()).toBe(false);
    await made.addZcashAccount(made.activeWalletId()!); // the same new words
    expect(await made.needsWiderScan()).toBe(false);

    setStorageForTests(new MemoryStorageAdapter());
    const chain = chainClient();
    const evr = await imported(chain.client, 'mainnet');
    expect(await evr.needsWiderScan()).toBe(false);
    await evr.discoverUsedAddresses({ byItself: true });
    expect(chain.reads.length).toBe(40);
    // A chain that may scan at every unlock keeps no answer: it asks all again.
    await evr.discoverUsedAddresses({ byItself: true });
    expect(chain.reads.length).toBe(80);
    expect((await storedEntry()).widerScanned).toBeUndefined();
    expect(await storedEntry()).not.toHaveProperty('widerScanRead');
  });
});

describe('what a first scan of an empty wallet reads', () => {
  it.each([
    ['bitcoin-mainnet', 100],
    ['litecoin-mainnet', 60],
    ['ravencoin-mainnet', 60],
  ] as const)('%s: %i history reads, and only the mark is written', async (network, count) => {
    const chain = chainClient();
    const svc = await imported(chain.client, network);
    const before = await storedEntry();
    await svc.discoverUsedAddresses();
    expect(chain.reads.length).toBe(count);
    expect(await storedEntry()).toEqual({ ...before, widerScanned: true });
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

  it("says as found this account's used addresses, never another account's", async () => {
    const chain = chainClient();
    // Each account has one used address past the first, and Account 2 a used change address too.
    chain.use(BTC.native0, BTC.native1, ACCOUNT1.native1, ACCOUNT1.nativeChange0);
    const svc = await imported(chain.client, 'bitcoin-mainnet');

    expect(await svc.discoverUsedAddresses()).toMatchObject({ accountsAdded: 1, usedFurther: 1 });
  });

  it('an owed scan cut short on Evrmore: the account it found still owes its own', async () => {
    const chain = chainClient();
    const seed = await mnemonicToSeed(WORDS);
    const at = (account: number, index: number) => deriveAddress(seed, EVRMORE_MAINNET, account, 0, index).address;
    chain.use(at(0, 0), at(1, 0));
    chain.fail(at(0, 3), new Error('request timeout'));
    const svc = new LiveWalletService(chain.client);
    await svc.import(WORDS, 'pw', 'mainnet', undefined, '', { owesScan: true });

    expect(await svc.discoverUsedAddresses({ byItself: true })).toMatchObject({ accountsAdded: 1, complete: false });

    await svc.switchWallet((await svc.listWallets())[1].id);
    expect(await svc.needsWiderScan()).toBe(true);
  });

  it('an account of a wallet with no password says so, and opens with none', async () => {
    const chain = chainClient();
    chain.use(BTC.native0);
    const svc = new LiveWalletService(chain.client);
    await svc.import(WORDS, '', 'bitcoin-mainnet');
    const { id } = await svc.addUtxoAccount();

    // The app reads this mark to unlock without asking, and to ask for an app password.
    expect((await svc.listWallets()).map((w) => w.passwordless)).toEqual([true, true]);
    const later = new LiveWalletService(chain.client);
    later.adoptWallet(id);
    expect(await later.unlock('')).toBe(true);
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
    // A removed account's number is left for a scan to give back: never a second account 3.
    chain.use(await accountAddress(2));
    await svc.removeWallet(second.id);
    expect((await svc.addUtxoAccount()).account).toBe(3);
    await svc.switchWallet(first);
    expect(svc.isUnlocked()).toBe(true);
    expect(svc.getAddress(0)).toBe(BTC.native0);

    // Bitcoin BLAKE2b has Bitcoin's addresses, so the words name the same group
    // there. Its accounts are still its own, and a switch between the two locks.
    await svc.import(WORDS, 'pw', 'bitcoinblake2b-mainnet');
    expect((await svc.addUtxoAccount()).account).toBe(1);
    await svc.switchWallet(first);
    expect(svc.isUnlocked()).toBe(false);
  });

  it('one phrase imported twice: "Change password" moves only the copy the password opens', async () => {
    const chain = chainClient();
    chain.use(BTC.native0, ACCOUNT1.native0);
    const svc = await imported(chain.client, 'bitcoin-mainnet');
    const first = svc.activeWalletId()!;
    await svc.addUtxoAccount();
    await svc.import(WORDS, 'other pw', 'bitcoin-mainnet');
    await svc.addUtxoAccount();
    const stored = async () => (await getStorage().get<{ wallets: { vault: unknown; seedGroup?: string }[] }>('liveWallets'))!.wallets;
    const before = await stored();
    expect(new Set(before.map((w) => w.seedGroup)).size).toBe(1);

    await svc.switchWallet(first);
    expect(await svc.changePassword('pw', 'new pw')).toBe(true);

    const after = await stored();
    expect(after[1].vault).toEqual(after[0].vault);
    expect(after[0].vault).not.toEqual(before[0].vault);
    expect(after.slice(2)).toEqual(before.slice(2));
  });

  it('"Add account" waits for the last account to have history, of any type', async () => {
    const chain = chainClient();
    const svc = await imported(chain.client, 'bitcoin-mainnet');
    chain.setDown(true);
    await expect(svc.addUtxoAccount()).rejects.toThrow('account-check-failed');
    chain.setDown(false);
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

  it('"Add account" asks the 20 addresses of a type together, one type after another', async () => {
    const chain = chainClient();
    const svc = await imported(chain.client, 'bitcoin-mainnet');
    let outWithTheFirst = 0;
    chain.atRead(1, async () => {
      await new Promise((resolve) => setTimeout(resolve));
      outWithTheFirst = chain.reads.length;
    });
    await expect(svc.addUtxoAccount()).rejects.toThrow('account-unused');
    expect(outWithTheFirst).toBe(20);
    expect(chain.reads).toHaveLength(80);
  });

  // The second tap is made from inside a history read of what it lands on.
  it('adds an account once, though "Add account" lands in the middle of a scan or of another tap', async () => {
    const chain = chainClient();
    chain.use(BTC.native0, ACCOUNT1.native0);
    const svc = await imported(chain.client, 'bitcoin-mainnet');

    // 101 reads are account 1's own: the tap lands as the scan reads account 2.
    chain.atRead(102, () => svc.addUtxoAccount());
    await svc.discoverUsedAddresses();
    expect(await accounts(svc)).toEqual([
      ['Wallet 1', 0],
      ['Account 2', 1],
    ]);

    chain.atRead(chain.reads.length + 1, () => svc.addUtxoAccount());
    await expect(svc.addUtxoAccount()).rejects.toThrow('could not save the account');
    expect(await accounts(svc)).toEqual([
      ['Wallet 1', 0],
      ['Account 2', 1],
      ['Account 3', 2],
    ]);
  });

  it('a scan looks past an account it already holds, though that one has nothing yet', async () => {
    const chain = chainClient();
    chain.use(BTC.native0);
    const svc = await imported(chain.client, 'bitcoin-mainnet');
    const first = svc.activeWalletId()!;
    await svc.addUtxoAccount(); // account 2, still empty
    chain.use(await accountAddress(2)); // coins behind it, from a wallet that skips numbers
    await svc.switchWallet(first);

    expect((await svc.discoverUsedAddresses()).accountsAdded).toBe(1);
    expect(await accounts(svc)).toEqual([
      ['Wallet 1', 0],
      ['Account 2', 1],
      ['Account 3', 2],
    ]);
  });

  it('a scan gives back a removed Account 1, from an account nothing has used yet', async () => {
    const chain = chainClient();
    chain.use(BTC.native0);
    const svc = await imported(chain.client, 'bitcoin-mainnet');
    const first = svc.activeWalletId()!;
    await svc.addUtxoAccount(); // Account 2, still empty, and open
    await svc.removeWallet(first);
    chain.reads.length = 0;

    expect(await svc.discoverUsedAddresses()).toMatchObject({ accountsAdded: 1, complete: true });

    expect(await accounts(svc)).toEqual([
      ['Account 2', 1],
      ['Account 1', 0],
    ]);
    expect((await svc.listWallets())[1].address).toBe(BTC.native0);
    // Past the highest one held, BIP-44: nothing behind an unused account.
    expect(chain.reads).not.toContain(shOf(await accountAddress(2)));
  });

  it('a removed account nothing used does not end the scan below the ones held', async () => {
    const chain = chainClient();
    chain.use(BTC.native0, ACCOUNT1.native0);
    const svc = await imported(chain.client, 'bitcoin-mainnet');
    const first = svc.activeWalletId()!;
    const second = await svc.addUtxoAccount();
    await svc.addUtxoAccount(); // Account 3
    await svc.removeWallet(second.id);
    await svc.switchWallet(first);
    const empty = chainClient(); // Account 2 has no history here, Account 4 does
    empty.use(BTC.native0, await accountAddress(3));
    const later = new LiveWalletService(empty.client);
    later.adoptWallet(first);
    await later.unlock('pw');

    expect((await later.discoverUsedAddresses()).accountsAdded).toBe(1);

    expect(await accounts(later)).toEqual([
      ['Wallet 1', 0],
      ['Account 3', 2],
      ['Account 4', 3],
    ]);
  });

  it('a scan makes no second Account 1 of words that were imported twice', async () => {
    const chain = chainClient();
    chain.use(BTC.native0);
    const svc = await imported(chain.client, 'bitcoin-mainnet');
    const first = svc.activeWalletId()!;
    const second = await svc.addUtxoAccount();
    await svc.import(WORDS, 'pw', 'bitcoin-mainnet');
    await svc.removeWallet(first);
    await svc.switchWallet(second.id);
    await svc.unlock('pw');

    expect((await svc.discoverUsedAddresses()).accountsAdded).toBe(0);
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

describe('a switch while a scan runs', () => {
  const entries = async () =>
    (await getStorage().get<{ wallets: { id: string; addressCount?: number }[] }>('liveWallets'))!.wallets;
  const counted = async () => (await entries()).map((w) => w.addressCount ?? 1);

  it('to another account of the words: the scan stays with the account it began on', async () => {
    const chain = chainClient();
    chain.use(BTC.native0, BTC.native1);
    const svc = await imported(chain.client, 'bitcoin-mainnet');
    const first = svc.activeWalletId()!;
    const second = await svc.addUtxoAccount();
    await svc.switchWallet(first);
    chain.atRead(chain.reads.length + 1, () => svc.switchWallet(second.id));

    await svc.discoverUsedAddresses();

    expect(await counted()).toEqual([2, 1]);
  });

  it('to other words: the scan ends, and neither wallet gets the other\'s answer', async () => {
    const others = 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong';
    const chain = chainClient();
    chain.use(deriveAddress(await mnemonicToSeed(others), BITCOIN_MAINNET, 0, 0, 1).address);
    const svc = await imported(chain.client, 'bitcoin-mainnet');
    const first = svc.activeWalletId()!;
    await svc.import(others, 'pw', 'bitcoin-mainnet');
    const second = svc.activeWalletId()!;
    await svc.switchWallet(first);
    await svc.unlock('pw');
    chain.atRead(1, async () => {
      await svc.switchWallet(second);
      await svc.unlock('pw');
    });

    expect((await svc.discoverUsedAddresses()).complete).toBe(false);

    expect(await counted()).toEqual([1, 1]);
  });
});
