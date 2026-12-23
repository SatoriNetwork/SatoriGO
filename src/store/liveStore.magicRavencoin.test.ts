// A wallet moved from Magic, and its Ravencoin: Magic showed every wallet of
// words on Ravencoin too, kept at Bitcoin's coin type (m/44'/0'/0'), so the
// move makes the words' Ravencoin wallet and the coins it showed are there.
// Magic showed every single key there as well, at the key's own address, and
// the move makes that wallet too. The real move, store and wallet service over
// a scripted server, gone the person's way.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  /** Coins by script hash, `asset` naming the asset one holds; an address with
   *  coins has history. */
  coins: new Map<string, { tx_hash: string; tx_pos: number; height: number; value: number; asset?: string }[]>(),
  /** The transactions those coins are outputs of, by id. */
  raws: new Map<string, string>(),
  /** The server answers no history read. */
  down: { value: false },
  /** How many times a server was asked anything. */
  asked: { value: 0 },
}));

vi.mock('../services/chain/electrumClient', async (original) => ({
  ...(await original<typeof import('../services/chain/electrumClient')>()),
  createElectrumClient: () => ({
    connect: async () => {},
    isConnected: () => true,
    endpoint: () => 'wss://fake',
    close: () => {},
    request: async (method: string, params: unknown[] = []) => {
      hoisted.asked.value++;
      const [key, asset] = params as [string, string | true | undefined];
      const held = hoisted.coins.get(key) ?? [];
      const plain = held.filter((c) => c.asset === undefined);
      if (method === 'blockchain.scripthash.get_history') {
        if (hoisted.down.value) throw new Error('socket closed mid-request');
        return held.map((c) => ({ tx_hash: c.tx_hash, height: c.height }));
      }
      if (method === 'blockchain.scripthash.get_balance') {
        return { confirmed: plain.reduce((n, c) => n + c.value, 0), unconfirmed: 0 };
      }
      // Asked with `true` the server lists assets too; with a name, that asset.
      if (method === 'blockchain.scripthash.listunspent') {
        return asset === true ? held : asset ? held.filter((c) => c.asset === asset) : plain;
      }
      if (method === 'blockchain.asset.get_meta') {
        return { sats_in_circulation: 500_000_000, divisions: 0, reissuable: true, has_ipfs: false };
      }
      if (method === 'blockchain.transaction.get') return hoisted.raws.get(key);
      if (method === 'blockchain.estimatefee') return 0.0001;
      throw new Error(`unexpected ${method}`);
    },
  }),
}));

vi.mock('../services/prices', () => ({ fetchPrices: async () => ({}) }));

// The app's Base engine, which Daily's key moves into.
vi.mock('../services/chain/engine', async (original) => ({
  ...(await original<typeof import('../services/chain/engine')>()),
  loadEvmModules: async () => await import('../services/chain/evm'),
}));

import { secp256k1 } from '@noble/curves/secp256k1';
import { ripemd160 } from '@noble/hashes/ripemd160';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { base58check } from '@scure/base';
import { liveService, useLiveStore, walletOnChain } from './liveStore';
import { evmAddressOfKey, evrmoreAddressOfWords, planMagicImport, runMagicImport } from '../services/magicImport';
import { buildTransferAssetScriptFromHash160 } from '../services/chain/assetScript';
import { EVRMORE_MAINNET, RAVENCOIN_MAINNET } from '../services/chain/chainParams';
import {
  addressToHash160,
  addressToScript,
  deriveAddress,
  mnemonicToSeed,
  scriptToElectrumScripthash,
} from '../services/chain/keys';
import { signOwnOutputs, txid as computeTxid } from '../services/chain/txBuilder';
import { parseTxOutputs } from '../services/chain/verifyUtxo';
import { getStorage, MemoryStorageAdapter, setStorageForTests } from '../services/storage';
import { coherentUtxos, makePrevoutRaw } from '../test/prevout';

/** A phrase BIP39 publishes among its test vectors, never to be funded. */
const WORDS =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
/** Its Ravencoin addresses: the wallet's own, and the receive and change ones
 *  at Bitcoin's coin type, where Magic kept its Ravencoin. */
const OWN = 'RDjNvZL1TJQ7R8L23jDutdEioQG4eTC38V';
const MAGIC_RECEIVE = 'RV7NLxDC7un7Yp9wRd4xNC9gdnn9HQttus';
const MAGIC_CHANGE = 'RSKVAkogTjwQAAZExNidaaQgRKFUaKgidz';
/** Another of BIP39's own test vectors: a second wallet of Magic's. */
const OTHER_WORDS = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const APP_PASSWORD = 'one password for the whole wallet';
/** An asset made up for this test, and five of it in the chain's units. */
const ASSET = 'MAGICTHING';
const FIVE = 500_000_000n;

const state = () => useLiveStore.getState();

type Coin = { tx_hash: string; tx_pos: number; height: number; value: number; asset?: string };
const assetScript = (address: string, amount: bigint) =>
  bytesToHex(
    buildTransferAssetScriptFromHash160(addressToHash160(address).hash, ASSET, amount, RAVENCOIN_MAINNET.assetMarkerPrefix),
  );

function hold(address: string, coin: Coin): Coin {
  const at = scriptToElectrumScripthash(addressToScript(address));
  hoisted.coins.set(at, [...(hoisted.coins.get(at) ?? []), coin]);
  return coin;
}

/** Plain coin at `address`, an output of a transaction the server can show. */
function fund(address: string, value: number, txid: string): Coin {
  const script = bytesToHex(addressToScript(address));
  return hold(address, coherentUtxos([{ tx_hash: txid.repeat(64), tx_pos: 0, height: 1, value }], hoisted.raws, script)[0]);
}

/** `amount` of the asset at `address`, as a transfer left it there. */
function fundAsset(address: string, amount: bigint): Coin {
  const raw = makePrevoutRaw('c'.repeat(64), 1, 0, 0n, assetScript(address, amount));
  hoisted.raws.set(computeTxid(raw), raw);
  return hold(address, { tx_hash: computeTxid(raw), tx_pos: 0, height: 1, value: Number(amount), asset: ASSET });
}

const ravencoinEntry = async () =>
  (await getStorage().get<{ wallets: Record<string, unknown>[] }>('liveWallets'))!.wallets.find(
    (w) => w.network === 'ravencoin-mainnet',
  )!;

const scanEnds = () => vi.waitFor(() => expect(state().addressScan.result).not.toBeNull(), { timeout: 30_000 });

/** The scan found Magic's two addresses and their coins are in the balance. */
async function showsMagicsCoins(): Promise<void> {
  await vi.waitFor(
    () => expect(state().assets.find((a) => a.name === 'RVN')?.amountBase).toBe(500_000_000n),
    { timeout: 30_000 },
  );
  expect(state().addresses).toEqual([
    { index: 0, address: OWN },
    { index: 0, address: MAGIC_RECEIVE, legacy: true },
    { index: 0, address: MAGIC_CHANGE, change: true, legacy: true },
  ]);
}

const move = () => runMagicImport(liveService(), planMagicImport({ mnemonics: JSON.stringify([WORDS]) }).items);

/** The words' two wallets, as the list shows them. */
const BOTH = [
  ['Wallet 1', 'mainnet'],
  ['Wallet 1 (Ravencoin)', 'ravencoin-mainnet'],
];
const listed = async () => (await liveService().listWallets()).map((w) => [w.name, w.network]);

/** Magic held the words; the app is installed over it and opened. The move
 *  runs and the app has its password set (a moved wallet has none of its own).
 *  With nothing more asked or tapped the words have their Ravencoin wallet, and
 *  the person opens it from the list of chains. */
async function moveAndGoToRavencoin(): Promise<void> {
  expect(await move()).toEqual({ 'words-0': 'moved' });
  // No server is asked in the move: one that is silent or failing cannot hold it up.
  expect(hoisted.asked.value).toBe(0);
  await state().init();
  expect(state().phase).toBe('force-app-password');
  expect((await state().completeForcedAppPassword(APP_PASSWORD)).ok).toBe(true);
  await state().finishForcedAppPassword();
  expect(state().phase).toBe('ready');
  expect(await listed()).toEqual(BOTH);
  expect(state().address).toBe(evrmoreAddressOfWords(WORDS));

  // No password is asked for it.
  await state().switchChain('ravencoin-mainnet');
  expect(state().phase).toBe('ready');
  expect(state().address).toBe(OWN);
}

/** The plain coin at Magic's receive address. */
let coin: Coin;

beforeEach(async () => {
  setStorageForTests(new MemoryStorageAdapter());
  hoisted.coins.clear();
  hoisted.raws.clear();
  hoisted.down.value = false;
  hoisted.asked.value = 0;
  vi.stubGlobal('fetch', async () => {
    throw new Error('offline');
  });
  await state().resetLiveWallet();
  coin = fund(MAGIC_RECEIVE, 300_000_000, 'a');
  fund(MAGIC_CHANGE, 200_000_000, 'b');
});

describe("a wallet moved from Magic, and its Ravencoin wallet", () => {
  it("shows the coins Magic kept at Bitcoin's coin type, by the scan that starts by itself", async () => {
    await moveAndGoToRavencoin();
    await scanEnds();

    await showsMagicsCoins();
    expect(state().phase).toBe('ready');
    // Every address answered: no later open scans again.
    expect(await liveService().needsWiderScan()).toBe(false);
  }, 180_000);

  it("shows coins at Ravencoin's own coin type alone, the same way", async () => {
    hoisted.coins.clear();
    const third = deriveAddress(await mnemonicToSeed(WORDS), RAVENCOIN_MAINNET, 0, 0, 2).address;
    fund(third, 400_000_000, 'd');
    await moveAndGoToRavencoin();
    await scanEnds();

    await vi.waitFor(
      () => expect(state().assets.find((a) => a.name === 'RVN')?.amountBase).toBe(400_000_000n),
      { timeout: 30_000 },
    );
    expect(state().addresses[2]).toEqual({ index: 2, address: third });
  }, 180_000);

  it('finds them at the next open when that scan could not read the server', async () => {
    hoisted.down.value = true;
    await moveAndGoToRavencoin();
    await scanEnds();
    expect(state().addresses).toEqual([{ index: 0, address: OWN }]);
    expect((await ravencoinEntry()).widerScanned).toBeUndefined();
    expect(await listed()).toEqual(BOTH);

    hoisted.down.value = false;
    state().lock();
    // The app password opens the app; the wallet opens with nothing more typed.
    expect(await state().unlockApp(APP_PASSWORD)).toBe(true);
    expect(state().phase).toBe('ready');
    expect(state().address).toBe(OWN);

    await showsMagicsCoins();
    await vi.waitFor(async () => expect((await ravencoinEntry()).widerScanned).toBe(true), { timeout: 30_000 });
  }, 180_000);

  it("counts an asset Magic kept there, and a send of it is signed by that address's own key", async () => {
    const asset = fundAsset(MAGIC_RECEIVE, FIVE);
    await moveAndGoToRavencoin();
    await scanEnds();
    await showsMagicsCoins();
    expect(state().assets.find((a) => a.name === ASSET)?.amountBase).toBe(FIVE);
    const seed = await mnemonicToSeed(WORDS);
    const to = deriveAddress(seed, RAVENCOIN_MAINNET, 0, 0, 1).address;

    const plan = await state().buildSend('5', to, ASSET);

    expect(state().error).toBeNull();
    const outputs = parseTxOutputs(plan!.built.rawHex);
    expect(outputs.map((o) => o.scriptHex)).toContain(assetScript(to, FIVE));
    // The same transaction, signed over what the chain holds for the asset and
    // for the coin that pays the fee, by the key at m/44'/0'/0'/0/0.
    const key = deriveAddress(seed, RAVENCOIN_MAINNET, 0, 0, 0, true);
    expect(key.address).toBe(MAGIC_RECEIVE);
    const input = (c: Coin, valueSats: bigint, scriptPubKeyHex: string) => ({
      txid: c.tx_hash,
      vout: c.tx_pos,
      valueSats,
      scriptPubKeyHex,
      privateKey: key.privateKey,
      publicKey: key.publicKey,
    });
    const signed = signOwnOutputs(
      [input(asset, FIVE, assetScript(MAGIC_RECEIVE, FIVE)), input(coin, 300_000_000n, bytesToHex(addressToScript(MAGIC_RECEIVE)))],
      outputs.map((o) => ({ valueSats: o.nValue, scriptPubKey: hexToBytes(o.scriptHex) })),
      0n,
    );
    expect(plan!.built.rawHex).toBe(signed.rawHex);
  }, 180_000);

  it('gives a wallet that already has its Ravencoin copy no second one', async () => {
    await move();
    // An open cut short before its note was kept: the move looks at everything again.
    expect(await move()).toEqual({ 'words-0': 'already' });
    expect(await listed()).toEqual(BOTH);
  }, 180_000);
});

/** The words' first address on Ravencoin, worked out here from the words. */
const ravencoinOf = async (words: string) => deriveAddress(await mnemonicToSeed(words), RAVENCOIN_MAINNET, 0, 0, 0).address;

/** Magic held two wallets of different words under these names; the move ran and the app has its password. */
async function moveTwo(first: string, second: string): Promise<void> {
  const held = {
    mnemonics: JSON.stringify([WORDS, OTHER_WORDS]),
    walletNames: JSON.stringify({ [WORDS]: first, [OTHER_WORDS]: second }),
  };
  expect(await runMagicImport(liveService(), planMagicImport(held).items)).toEqual({ 'words-0': 'moved', 'words-1': 'moved' });
  await state().init();
  expect((await state().completeForcedAppPassword(APP_PASSWORD)).ok).toBe(true);
  await state().finishForcedAppPassword();
  expect(state().phase).toBe('ready');
  expect(await listed()).toEqual([
    [first, 'mainnet'],
    [`${first} (Ravencoin)`, 'ravencoin-mainnet'],
    [second, 'mainnet'],
    [`${second} (Ravencoin)`, 'ravencoin-mainnet'],
  ]);
}

/** The person opens the wallet Magic showed for these words, as the list of wallets does. */
async function openEvrmoreOf(words: string): Promise<void> {
  const evrmore = evrmoreAddressOfWords(words);
  await state().switchWallet(state().wallets.find((w) => w.address === evrmore)!.id);
  expect(state().phase).toBe('ready');
  expect(state().address).toBe(evrmore);
}

describe('two wallets of Magic, of different words, whatever they are called', () => {
  it.each([
    ['the same name', 'Savings', 'Savings'],
    ['names that differ only in case', 'Savings', 'savings'],
    ["one named as the other's Ravencoin wallet is", 'X', 'X (Ravencoin)'],
    ['one named as the other with its own chain after it', 'X', 'X (Evrmore)'],
  ])(
    '%s: from each, Ravencoin in the list of chains is the wallet of its own words, and Evrmore from there is too',
    async (_case, first, second) => {
      expect(await ravencoinOf(WORDS)).toBe(OWN);
      await moveTwo(first, second);

      for (const words of [OTHER_WORDS, WORDS, OTHER_WORDS]) {
        await openEvrmoreOf(words);
        await state().switchChain('ravencoin-mainnet');
        // No password is asked for it.
        expect(state().phase).toBe('ready');
        expect(state().address).toBe(await ravencoinOf(words));
        await state().switchChain('mainnet');
        expect(state().phase).toBe('ready');
        expect(state().address).toBe(evrmoreAddressOfWords(words));
      }
    },
    240_000,
  );

  it('offers Ravencoin anew to a wallet whose own the person removed, and never opens the other of that name', async () => {
    await moveTwo('Savings', 'Savings');
    const own = await ravencoinOf(WORDS);
    await state().removeWallet(state().wallets.find((w) => w.address === own)!.id);

    await openEvrmoreOf(WORDS);
    expect(walletOnChain(state().wallets, 'ravencoin-mainnet')).toBeNull();
    await state().switchChain('ravencoin-mainnet');
    expect(state().address).toBe(evrmoreAddressOfWords(WORDS));
    // The other's is where it was, for the other.
    await openEvrmoreOf(OTHER_WORDS);
    await state().switchChain('ravencoin-mainnet');
    expect(state().address).toBe(await ravencoinOf(OTHER_WORDS));
  }, 240_000);
});

/** A single key made up for these tests, never to be funded. */
const KEY = Uint8Array.from({ length: 32 }, (_, i) => 0x51 + 3 * i);
const b58c = base58check(sha256);
/** The key as Magic keeps it: a WIF, of either version byte Magic takes. */
const wifOf = (compressed: boolean, version = 0x80) => b58c.encode(Uint8Array.from([version, ...KEY, ...(compressed ? [1] : [])]));
/** Its address under a chain's version byte, worked out here from the curve:
 *  not by the wallet's code, nor by the move's. */
const addressOf = (compressed: boolean, version: number) =>
  b58c.encode(Uint8Array.from([version, ...ripemd160(sha256(secp256k1.getPublicKey(KEY, compressed)))]));
const EVRMORE = 0x21;
const RAVENCOIN = 0x3c;
const WIF = wifOf(true);
const KEY_EVRMORE = addressOf(true, EVRMORE);
const KEY_RAVENCOIN = addressOf(true, RAVENCOIN);

/** Magic held these; the move ran, nothing asked of any server, and the app has its password. */
async function moveHeld(held: Record<string, string>, expected: Record<string, string>): Promise<void> {
  expect(await runMagicImport(liveService(), planMagicImport(held).items)).toEqual(expected);
  expect(hoisted.asked.value).toBe(0);
  await state().init();
  expect((await state().completeForcedAppPassword(APP_PASSWORD)).ok).toBe(true);
  await state().finishForcedAppPassword();
  expect(state().phase).toBe('ready');
}

const shown = async () => (await liveService().listWallets()).map((w) => [w.name, w.kind, w.address]);
/** The wallet in use: of words or a single key, and at which address. */
const inUse = () => {
  const w = state().wallets.find((x) => x.id === state().activeWalletId)!;
  return [w.kind, w.address];
};
/** The person opens a wallet from the list of wallets. */
async function open(kind: 'seed' | 'pk', address: string): Promise<void> {
  await state().switchWallet(state().wallets.find((w) => w.kind === kind && w.address === address)!.id);
  expect(state().phase).toBe('ready');
  expect(inUse()).toEqual([kind, address]);
}
/** From the wallet in use, Ravencoin in the list of chains, then Evrmore there:
 *  each opens with no password asked. */
async function thereAndBack(kind: 'seed' | 'pk', evrmore: string, ravencoin: string): Promise<void> {
  await open(kind, evrmore);
  await state().switchChain('ravencoin-mainnet');
  expect(state().phase).toBe('ready');
  expect(inUse()).toEqual([kind, ravencoin]);
  await state().switchChain('mainnet');
  expect(state().phase).toBe('ready');
  expect(inUse()).toEqual([kind, evrmore]);
}
const coinsShown = (amount: bigint) =>
  vi.waitFor(() => expect(state().assets.find((a) => a.name === 'RVN')?.amountBase).toBe(amount), { timeout: 30_000 });

describe("a single key moved from Magic, and its Ravencoin wallet", () => {
  it.each([
    ['the names Magic gave them', undefined, undefined],
    ['the same name', 'Savings', 'Savings'],
    ['names that differ only in case', 'savings', 'Savings'],
  ])(
    "beside a wallet of words, under %s: each has its own on Ravencoin, the words' first in the list, and the list of chains opens each its own",
    async (_case, wordsName, keyName) => {
      fund(KEY_RAVENCOIN, 700_000_000, 'e');
      const [words, key] = [wordsName ?? 'Wallet 1', keyName ?? 'Keypair 1'];
      await moveHeld(
        {
          mnemonics: JSON.stringify([WORDS]),
          wifs: JSON.stringify([WIF]),
          ...(wordsName ? { walletNames: JSON.stringify({ [WORDS]: wordsName, [WIF]: keyName }) } : {}),
        },
        { 'words-0': 'moved', 'wif-0': 'moved' },
      );
      expect(await shown()).toEqual([
        [words, 'seed', evrmoreAddressOfWords(WORDS)],
        [`${words} (Ravencoin)`, 'seed', OWN],
        [key, 'pk', KEY_EVRMORE],
        [`${key} (Ravencoin)`, 'pk', KEY_RAVENCOIN],
      ]);

      await thereAndBack('pk', KEY_EVRMORE, KEY_RAVENCOIN);
      await thereAndBack('seed', evrmoreAddressOfWords(WORDS), OWN);
      await thereAndBack('pk', KEY_EVRMORE, KEY_RAVENCOIN);
      // The coins Magic showed at the key on Ravencoin are in that wallet.
      await state().switchChain('ravencoin-mainnet');
      await coinsShown(700_000_000n);
    },
    240_000,
  );

  it('an uncompressed key has the uncompressed address there, beside the same key compressed and named alike', async () => {
    const [evrmore, ravencoin] = [addressOf(false, EVRMORE), addressOf(false, RAVENCOIN)];
    expect(ravencoin).not.toBe(KEY_RAVENCOIN);
    fund(ravencoin, 900_000_000, 'f');
    await moveHeld(
      { wifs: JSON.stringify([wifOf(false), WIF]), walletNames: JSON.stringify({ [wifOf(false)]: 'Cold', [WIF]: 'Cold' }) },
      { 'wif-0': 'moved', 'wif-1': 'moved' },
    );
    expect(await shown()).toEqual([
      ['Cold', 'pk', evrmore],
      ['Cold (Ravencoin)', 'pk', ravencoin],
      ['Cold', 'pk', KEY_EVRMORE],
      ['Cold (Ravencoin)', 'pk', KEY_RAVENCOIN],
    ]);

    await thereAndBack('pk', KEY_EVRMORE, KEY_RAVENCOIN);
    await thereAndBack('pk', evrmore, ravencoin);
    await state().switchChain('ravencoin-mainnet');
    await coinsShown(900_000_000n);
  }, 240_000);

  it("one form's Ravencoin wallet gone: that form is offered Add, not the other form's wallet, and Add makes its own", async () => {
    const [evrmore, ravencoin] = [addressOf(false, EVRMORE), addressOf(false, RAVENCOIN)];
    await moveHeld({ wifs: JSON.stringify([wifOf(false), WIF]) }, { 'wif-0': 'moved', 'wif-1': 'moved' });
    await state().removeWallet(state().wallets.find((w) => w.address === ravencoin)!.id);
    await open('pk', evrmore);
    expect(walletOnChain(state().wallets, 'ravencoin-mainnet')).toBe(null);

    expect(await state().enableChain('ravencoin-mainnet', '')).toEqual({ ok: true });
    expect(inUse()).toEqual(['pk', ravencoin]);
    await thereAndBack('pk', evrmore, ravencoin);
    await thereAndBack('pk', KEY_EVRMORE, KEY_RAVENCOIN);
  }, 240_000);

  it('a key Magic holds twice, under both version bytes it takes, gets one wallet on each chain', async () => {
    await moveHeld({ wifs: JSON.stringify([WIF, WIF, wifOf(true, 0xef)]) }, { 'wif-0': 'moved', 'wif-2': 'already' });
    expect(await shown()).toEqual([
      ['Keypair 1', 'pk', KEY_EVRMORE],
      ['Keypair 1 (Ravencoin)', 'pk', KEY_RAVENCOIN],
    ]);
  }, 240_000);

  it("Daily's bare hex key, which Magic kept for Base alone, gets none, and the single key beside it has its own", async () => {
    // A key made up for this test, as Daily keeps its own: bare hex.
    const daily = bytesToHex(Uint8Array.from({ length: 32 }, (_, i) => 0x23 + 5 * i));
    await moveHeld({ wifs: JSON.stringify([WIF]), 'daily.evmPrivateKey': daily }, { 'wif-0': 'moved', 'daily-key': 'moved' });
    expect(await shown()).toEqual([
      ['Keypair 1', 'pk', KEY_EVRMORE],
      ['Keypair 1 (Ravencoin)', 'pk', KEY_RAVENCOIN],
      ['Satori Daily', 'pk', evmAddressOfKey(daily)],
    ]);
    await thereAndBack('pk', KEY_EVRMORE, KEY_RAVENCOIN);
  }, 240_000);

  it("is in all the same when its Ravencoin wallet cannot be made: no half of one is left, the words' is not opened for it, and it is offered", async () => {
    const svc = liveService();
    const real = svc.importPrivateKey.bind(svc);
    // Saved, then the call fails: half an import.
    const failing = vi.spyOn(svc, 'importPrivateKey').mockImplementation(async (...args) => {
      await real(...args);
      if (args[2] === 'ravencoin-mainnet') throw new Error('disk full');
    });
    try {
      await moveHeld({ mnemonics: JSON.stringify([WORDS]), wifs: JSON.stringify([WIF]) }, { 'words-0': 'moved', 'wif-0': 'half' });
    } finally {
      failing.mockRestore();
    }
    expect(await shown()).toEqual([
      ['Wallet 1', 'seed', evrmoreAddressOfWords(WORDS)],
      ['Wallet 1 (Ravencoin)', 'seed', OWN],
      ['Keypair 1', 'pk', KEY_EVRMORE],
    ]);

    await open('pk', KEY_EVRMORE);
    expect(walletOnChain(state().wallets, 'ravencoin-mainnet')).toBeNull();
    await state().switchChain('ravencoin-mainnet');
    expect(inUse()).toEqual(['pk', KEY_EVRMORE]);
  }, 240_000);

  it("offers Ravencoin anew to a key whose own the person removed, makes it with no password, and never opens the words' for it", async () => {
    await moveHeld({ mnemonics: JSON.stringify([WORDS]), wifs: JSON.stringify([WIF]) }, { 'words-0': 'moved', 'wif-0': 'moved' });
    await state().removeWallet(state().wallets.find((w) => w.kind === 'pk' && w.address === KEY_RAVENCOIN)!.id);

    await open('pk', KEY_EVRMORE);
    expect(walletOnChain(state().wallets, 'ravencoin-mainnet')).toBeNull();
    await state().switchChain('ravencoin-mainnet');
    expect(inUse()).toEqual(['pk', KEY_EVRMORE]);
    // What the list of chains then does: the key's own, made under the app password without asking for it.
    expect(await state().refreshEnableChainWithoutPassword()).toBe(true);
    expect(await state().enableChain('ravencoin-mainnet', '')).toEqual({ ok: true });
    expect(inUse()).toEqual(['pk', KEY_RAVENCOIN]);
    await thereAndBack('pk', KEY_EVRMORE, KEY_RAVENCOIN);
    // The words' is where it was, for the words.
    await thereAndBack('seed', evrmoreAddressOfWords(WORDS), OWN);
  }, 240_000);

  it("a key that is the words' first address, in before the words: each of the two wallets there has its own on Ravencoin, the key's first in the list", async () => {
    const first = deriveAddress(await mnemonicToSeed(WORDS), EVRMORE_MAINNET, 0, 0, 0);
    expect(first.address).toBe(evrmoreAddressOfWords(WORDS));
    const held = { mnemonics: JSON.stringify([WORDS]), wifs: JSON.stringify([first.wif]) };
    // A look at which the words could not be read yet, then one at which they could.
    expect(await runMagicImport(liveService(), planMagicImport({ wifs: held.wifs }).items)).toEqual({ 'wif-0': 'moved' });
    await moveHeld(held, { 'words-0': 'moved', 'wif-0': 'already' });
    expect(await shown()).toEqual([
      ['Keypair 1', 'pk', first.address],
      ['Keypair 1 (Ravencoin)', 'pk', OWN],
      ['Wallet 1', 'seed', first.address],
      ['Wallet 1 (Ravencoin)', 'seed', OWN],
    ]);

    await thereAndBack('seed', first.address, OWN);
    await thereAndBack('pk', first.address, OWN);
    await thereAndBack('seed', first.address, OWN);
  }, 240_000);
});
