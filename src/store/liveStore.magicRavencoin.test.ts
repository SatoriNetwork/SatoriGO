// A wallet moved from Magic, and its Ravencoin: Magic showed every wallet of
// words on Ravencoin too, kept at Bitcoin's coin type (m/44'/0'/0'), so the
// move makes the words' Ravencoin wallet and the coins it showed are there.
// The real move, store and wallet service over a scripted server, gone the
// person's way.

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

import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { liveService, useLiveStore, walletOnChain } from './liveStore';
import { evrmoreAddressOfWords, planMagicImport, runMagicImport } from '../services/magicImport';
import { buildTransferAssetScriptFromHash160 } from '../services/chain/assetScript';
import { RAVENCOIN_MAINNET } from '../services/chain/chainParams';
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
