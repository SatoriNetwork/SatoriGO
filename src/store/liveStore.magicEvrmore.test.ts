// A wallet moved from Magic, on Evrmore: Magic gave a new receive address after
// each receipt and left the change of each send on the change chain, so most of
// what it held is past the first address. The move asks no server, so the
// wallet is owed a scan when it is first opened.
// The real move, store and wallet service over a scripted server.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  /** Coins by script hash; an address with coins has history. */
  coins: new Map<string, { tx_hash: string; tx_pos: number; height: number; value: number }[]>(),
  /** The transactions those coins are outputs of, by id. */
  raws: new Map<string, string>(),
  /** The server answers no history read. */
  down: { value: false },
  /** How many times a server was asked anything, and how many of those were for history. */
  asked: { value: 0 },
  histories: { value: 0 },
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
      if (method === 'blockchain.scripthash.get_history') {
        hoisted.histories.value++;
        if (hoisted.down.value) throw new Error('socket closed mid-request');
        return held.map((c) => ({ tx_hash: c.tx_hash, height: c.height }));
      }
      if (method === 'blockchain.scripthash.get_balance') {
        return { confirmed: held.reduce((n, c) => n + c.value, 0), unconfirmed: 0 };
      }
      // Asked for an asset by name, there is none here.
      if (method === 'blockchain.scripthash.listunspent') return typeof asset === 'string' ? [] : held;
      if (method === 'blockchain.transaction.get') return hoisted.raws.get(key);
      if (method === 'blockchain.estimatefee') return 0.0001;
      throw new Error(`unexpected ${method}`);
    },
  }),
}));

vi.mock('../services/prices', () => ({ fetchPrices: async () => ({}) }));
vi.mock('#platform-native', async (original) => ({
  ...(await original<typeof import('#platform-native')>()),
  nativePhoneLock: async () => 'passed' as const,
}));
vi.mock('../services/phoneLock', async (original) => ({
  ...(await original<typeof import('../services/phoneLock')>()),
  opensByPhoneLock: true,
  passPhoneLock: async () => true,
}));

import { liveService, useLiveStore } from './liveStore';
import { evrmoreAddressOfWords, planMagicImport, runMagicImport } from '../services/magicImport';
import { EVRMORE_MAINNET } from '../services/chain/chainParams';
import { addressToScript, deriveAddress, mnemonicToSeed, scriptToElectrumScripthash } from '../services/chain/keys';
import { parseTx } from '../services/chain/verifyUtxo';
import { getStorage, MemoryStorageAdapter, setStorageForTests } from '../services/storage';
import { coherentUtxos } from '../test/prevout';
import { bytesToHex } from '@noble/hashes/utils';

/** Phrases BIP39 publishes among its test vectors, never to be funded. */
const WORDS =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const OTHER_WORDS = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const APP_PASSWORD = 'one password for the whole wallet';
const EVR = 100_000_000;

const state = () => useLiveStore.getState();

const addressOf = async (words: string, change: 0 | 1, index: number) =>
  deriveAddress(await mnemonicToSeed(words), EVRMORE_MAINNET, 0, change, index).address;

/** Plain coin where Magic leaves it: past the first receive address, or on change. */
async function fund(words: string, change: 0 | 1, index: number, value: number, txid: string) {
  const address = await addressOf(words, change, index);
  const script = addressToScript(address);
  const coin = coherentUtxos(
    [{ tx_hash: txid.repeat(64), tx_pos: 0, height: 1, value }],
    hoisted.raws,
    bytesToHex(script),
  )[0];
  const at = scriptToElectrumScripthash(script);
  hoisted.coins.set(at, [...(hoisted.coins.get(at) ?? []), coin]);
  return coin;
}

const entries = async () =>
  (await getStorage().get<{ wallets: Record<string, unknown>[] }>('liveWallets'))!.wallets;
/** The stored Evrmore wallet of these words. */
const evrmoreEntry = async (words: string) =>
  (await entries()).find((w) => w.address === evrmoreAddressOfWords(words))!;

const held = () => state().assets.find((a) => a.name === 'EVR')?.amountBase;
const shows = (sats: number) =>
  vi.waitFor(() => expect(held()).toBe(BigInt(sats)), { timeout: 30_000 });
const scanEnds = () => vi.waitFor(() => expect(state().addressScan.result).not.toBeNull(), { timeout: 30_000 });
/** Time for what an open starts on its own, a scan included, to have run. */
const settled = async () => {
  let before = -1;
  while (before !== hoisted.asked.value || state().addressScan.scanning) {
    before = hoisted.asked.value;
    await new Promise((r) => setTimeout(r, 200));
  }
};

/** Magic held these words; the app is installed over it and opened. */
async function move(...phrases: string[]): Promise<void> {
  const items = planMagicImport({ mnemonics: JSON.stringify(phrases) }).items;
  const results = await runMagicImport(liveService(), items);
  expect(Object.values(results)).toEqual(phrases.map(() => 'moved'));
  // No server is asked in the move.
  expect(hoisted.asked.value).toBe(0);
  await state().init();
  expect(state().phase).toBe('force-app-password');
}

async function setPassword(): Promise<void> {
  expect((await state().completeForcedAppPassword(APP_PASSWORD)).ok).toBe(true);
  await state().finishForcedAppPassword();
  expect(state().phase).toBe('ready');
}

beforeEach(async () => {
  setStorageForTests(new MemoryStorageAdapter());
  hoisted.coins.clear();
  hoisted.raws.clear();
  hoisted.down.value = false;
  vi.stubGlobal('fetch', async () => {
    throw new Error('offline');
  });
  await state().resetLiveWallet();
  hoisted.asked.value = 0;
  hoisted.histories.value = 0;
});

describe('the Evrmore wallet of words moved from Magic', () => {
  it('counts coins at receive 1 and change 0 once the app password is set, and spends them', async () => {
    const received = await fund(WORDS, 0, 1, 7 * EVR, 'e');
    const change = await fund(WORDS, 1, 0, EVR, 'f');
    await move(WORDS);
    await setPassword();
    expect(state().address).toBe(evrmoreAddressOfWords(WORDS));

    await shows(8 * EVR);
    expect(state().addresses).toEqual([
      { index: 0, address: await addressOf(WORDS, 0, 0) },
      { index: 1, address: await addressOf(WORDS, 0, 1) },
      { index: 0, address: await addressOf(WORDS, 1, 0), change: true },
    ]);

    // More than either coin alone: both are spent, each signed by its own key.
    const plan = await state().buildSend('7.5', await addressOf(OTHER_WORDS, 0, 0), 'EVR');
    expect(state().error).toBeNull();
    expect(parseTx(plan!.built.rawHex).inputs.map((i) => i.txid).sort()).toEqual([received.tx_hash, change.tx_hash].sort());
  }, 180_000);

  it('counts them after "Not now", opened by the phone\'s lock', async () => {
    await fund(WORDS, 0, 1, 7 * EVR, 'e');
    await fund(WORDS, 1, 0, EVR, 'f');
    await move(WORDS);
    await state().declineAppPassword();
    expect(state().phase).toBe('ready');

    await shows(8 * EVR);
  }, 180_000);

  it('is scanned once: no later open scans it by itself', async () => {
    await fund(WORDS, 0, 1, 7 * EVR, 'e');
    await move(WORDS);
    await setPassword();
    await scanEnds();
    await shows(7 * EVR);
    await settled();

    state().lock();
    expect(await state().unlockApp(APP_PASSWORD)).toBe(true);
    await shows(7 * EVR);
    await settled();
    expect(state().addressScan).toMatchObject({ scanning: false, result: null });
  }, 180_000);

  it('is scanned when it is switched to, for a second moved wallet', async () => {
    await fund(OTHER_WORDS, 0, 2, 3 * EVR, 'c');
    await fund(OTHER_WORDS, 1, 1, 2 * EVR, 'd');
    await move(WORDS, OTHER_WORDS);
    await setPassword();
    await scanEnds();

    const other = state().wallets.find((w) => w.address === evrmoreAddressOfWords(OTHER_WORDS))!;
    await state().switchWallet(other.id);
    expect(state().phase).toBe('ready');

    await shows(5 * EVR);
  }, 180_000);

  it('is scanned again at the next open when the server failed at the first', async () => {
    await fund(WORDS, 0, 1, 7 * EVR, 'e');
    await fund(WORDS, 1, 0, EVR, 'f');
    hoisted.down.value = true;
    await move(WORDS);
    await setPassword();
    await scanEnds();
    await settled();
    expect(state().addresses).toHaveLength(1);
    expect((await evrmoreEntry(WORDS)).widerScanned).toBe(false);

    hoisted.down.value = false;
    state().lock();
    expect(await state().unlockApp(APP_PASSWORD)).toBe(true);

    await shows(8 * EVR);
    await vi.waitFor(async () => expect((await evrmoreEntry(WORDS)).widerScanned).toBe(true), { timeout: 30_000 });
  }, 180_000);
});

describe('a wallet the person makes or imports in the app', () => {
  it.each([
    ['created', () => state().createWallet('', 'Made here', 'mainnet')],
    ['imported', () => state().importWallet(WORDS, '', 'Typed in', 'mainnet')],
  ])('%s: no open scans it by itself', async (_how, add) => {
    await add();
    state().clearPendingMnemonic();
    // The import's own scan, asked for by the person's act, ends first.
    await settled();
    hoisted.histories.value = 0;
    state().lock();
    expect(await state().unlock('')).toBe(true);
    await settled();

    expect(state().addressScan).toMatchObject({ scanning: false, result: null });
    expect(await liveService().needsWiderScan()).toBe(false);
  }, 180_000);
});
