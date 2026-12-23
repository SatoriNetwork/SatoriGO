// A wallet out of a backup file looks for its coins once more. The file says the
// look was had on the phone that saved it, and coins may sit on addresses first
// used since: without it the new phone shows 0 there.
// The real store, wallet service and backup file over a scripted server.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  /** Coins by script hash; an address with coins has history. */
  coins: new Map<string, { tx_hash: string; tx_pos: number; height: number; value: number }[]>(),
  /** The transactions those coins are outputs of, by id. */
  raws: new Map<string, string>(),
  /** The server answers no history read. */
  down: { value: false },
  /** Script hashes whose history the server never answers. */
  broken: new Set<string>(),
  /** The script hash of each history read that reached the server. */
  reads: [] as string[],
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
      if (method === 'blockchain.scripthash.get_history') {
        if (hoisted.down.value || hoisted.broken.has(key)) throw new Error('socket closed mid-request');
        hoisted.reads.push(key);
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

import { useLiveStore } from './liveStore';
import { EVRMORE_MAINNET, RAVENCOIN_MAINNET } from '../services/chain/chainParams';
import { addressToScript, deriveAddress, mnemonicToSeed, scriptToElectrumScripthash } from '../services/chain/keys';
import { getStorage, MemoryStorageAdapter, setStorageForTests } from '../services/storage';
import { coherentUtxos } from '../test/prevout';
import { bytesToHex } from '@noble/hashes/utils';
import { entropyToMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import { base58check } from '@scure/base';
import { sha256 } from '@noble/hashes/sha256';

// Real scrypt, several times a test: see recovery.test.ts.
vi.setConfig({ testTimeout: 180_000 });

/** BIP39's own test vectors (entropy of one byte repeated), never to be funded. */
const words = (byte: number) => entropyToMnemonic(new Uint8Array(16).fill(byte), wordlist);
const EVR_WORDS = words(0x00);
const RVN_WORDS = words(0x7f);
const HERE_WORDS = words(0x80);
/** A single key made for this test. */
const KEY = base58check(sha256).encode(new Uint8Array([0x80, ...new Uint8Array(32).fill(7), 0x01]));

const PW = 'wallet-password-one';
const FILE_PW = 'the backup file password';
const COIN = 100_000_000;
const state = () => useLiveStore.getState();

type Net = typeof EVRMORE_MAINNET;
const addressOf = async (w: string, net: Net, change: 0 | 1, index: number, old = false, account = 0) =>
  deriveAddress(await mnemonicToSeed(w), net, account, change, index, old).address;
const scriptHashOf = (address: string) => scriptToElectrumScripthash(addressToScript(address));

let txid = 0;
function fund(address: string, coins: number) {
  const script = addressToScript(address);
  const id = (++txid).toString(16).padStart(2, '0').repeat(32);
  hoisted.coins.set(
    scriptHashOf(address),
    coherentUtxos([{ tx_hash: id, tx_pos: 0, height: 1, value: coins * COIN }], hoisted.raws, bytesToHex(script)),
  );
}

interface Entry {
  id: string;
  name: string;
  widerScanned?: boolean;
  widerScanRead?: Record<string, Record<number, boolean>>;
}
const entries = async () => (await getStorage().get<{ wallets: Entry[] }>('liveWallets'))!.wallets;
const entry = async (name: string) => (await entries()).find((w) => w.name === name)!;

/** Time for what an open starts on its own, a scan included, to have run. */
const settled = async () => {
  let before = -1;
  while (before !== hoisted.asked.value || state().addressScan.scanning) {
    before = hoisted.asked.value;
    await new Promise((r) => setTimeout(r, 200));
  }
};

/** A phone with nothing on it. */
async function newPhone(): Promise<void> {
  state().lock();
  setStorageForTests(new MemoryStorageAdapter());
  await state().resetLiveWallet();
}

/** "Open this wallet", as a tap on it does, and the password where it asks. */
async function open(name: string): Promise<void> {
  await state().loadWallets();
  const id = state().wallets.find((w) => w.name === name)!.id;
  if (state().activeWalletId !== id || state().phase !== 'ready') {
    await state().switchWallet(id);
    if (state().phase !== 'ready') expect(await state().unlock(PW)).toBe(true);
  }
  await settled();
}

/** Lock and open again: the same wallet's next open. */
async function reopen(): Promise<void> {
  state().lock();
  hoisted.reads.length = 0;
  expect(await state().unlock(PW)).toBe(true);
  await settled();
}

const held = () => state().assets.find((a) => a.name === 'EVR' || a.name === 'RVN')?.amountBase ?? 0n;
/** How much the open wallet shows, once it has read. */
const shows = (coins: number) => vi.waitFor(() => expect(held()).toBe(BigInt(coins * COIN)), { timeout: 30_000 });

async function importHere(w: string, name: string, chain: 'mainnet' | 'ravencoin-mainnet'): Promise<void> {
  await state().importWallet(w, PW, name, chain);
  await settled();
}

/** The old phone: each wallet opened and looked at, so the file says the look
 *  was had, then saved. */
async function oldPhone(): Promise<string> {
  await importHere(EVR_WORDS, 'Evr', 'mainnet');
  await importHere(RVN_WORDS, 'Raven', 'ravencoin-mainnet');
  await state().importPrivateKeyWallet(KEY, PW, 'Key', 'mainnet');
  await settled();
  // A wallet the look was had on for certain, as one moved from the old app has.
  const store = (await getStorage().get<{ wallets: Entry[] }>('liveWallets'))!;
  store.wallets.find((w) => w.name === 'Evr')!.widerScanned = true;
  await getStorage().set('liveWallets', store);
  expect((await entry('Raven')).widerScanned).toBe(true);
  return save();
}

async function save(): Promise<string> {
  const saved = await state().exportBackup(FILE_PW);
  if (!saved.ok) throw new Error(saved.error);
  return saved.text;
}

/** Paid, after the file was made, on addresses nothing had used by then. */
async function paidSince(): Promise<void> {
  fund(await addressOf(EVR_WORDS, EVRMORE_MAINNET, 0, 3), 7);
  fund(await addressOf(EVR_WORDS, EVRMORE_MAINNET, 1, 1), 9);
  fund(await addressOf(RVN_WORDS, RAVENCOIN_MAINNET, 0, 2, true), 8);
}

async function restore(text: string, mode: 'replace' | 'merge'): Promise<void> {
  expect((await state().readBackupFile(text, FILE_PW)).ok).toBe(true);
  expect(await state().applyRestore(mode)).toEqual({ ok: true });
  await state().loadWallets();
}

/** The header no longer says Syncing for a look (AddressScanState.owed). */
const notSyncing = () => vi.waitFor(() => expect(state().addressScan.owed).toBeUndefined(), { timeout: 30_000 });

/** The restored wallets find what was paid since, each at its first open, and
 *  look no more at the next. */
async function findsOnce(): Promise<void> {
  expect((await entry('Evr')).widerScanned).toBe(false);
  expect((await entry('Raven')).widerScanned).toBe(false);
  const later = { Evr: await addressOf(EVR_WORDS, EVRMORE_MAINNET, 0, 10), Raven: await addressOf(RVN_WORDS, RAVENCOIN_MAINNET, 0, 10, true) };
  for (const [name, coins] of [['Evr', 16], ['Raven', 8]] as const) {
    await open(name);
    await shows(coins);
    await notSyncing();
    expect((await entry(name)).widerScanned).toBe(true);

    await reopen();
    await shows(coins);
    expect(state().addressScan).toMatchObject({ scanning: false, result: null });
    expect(hoisted.reads).not.toContain(scriptHashOf(later[name]));
  }
}

beforeEach(async () => {
  hoisted.coins.clear();
  hoisted.raws.clear();
  hoisted.broken.clear();
  hoisted.down.value = false;
  hoisted.reads.length = 0;
  vi.stubGlobal('fetch', async () => {
    throw new Error('offline');
  });
  await newPhone();
});

describe('a wallet out of a backup file, paid on a later address after the file was made', () => {
  it('by Replace on a phone with nothing on it: found at its first open, and not looked for again', async () => {
    const file = await oldPhone();
    await paidSince();

    await newPhone();
    await restore(file, 'replace');

    await findsOnce();
  });

  it('by Replace on a phone with wallets of its own', async () => {
    const file = await oldPhone();
    await paidSince();
    await newPhone();
    await importHere(HERE_WORDS, 'Here', 'mainnet');

    await restore(file, 'replace');

    expect((await entries()).map((w) => w.name)).toEqual(['Evr', 'Raven', 'Key']);
    await findsOnce();
  });

  it('by Add: the wallets added look, the one that was here keeps its own mark', async () => {
    const file = await oldPhone();
    await paidSince();
    await newPhone();
    await importHere(HERE_WORDS, 'Here', 'mainnet');
    const here = await entry('Here');

    await restore(file, 'merge');

    expect(await entry('Here')).toEqual(here);
    await findsOnce();
  });

  it('by Add on the phone that saved it: only the wallet removed since comes back owing a look', async () => {
    const file = await oldPhone();
    await paidSince();
    await state().removeWallet((await entry('Raven')).id);
    await settled();
    const evr = await entry('Evr');

    await restore(file, 'merge');

    // 'Evr' is in the file too, but it was not taken from there.
    expect(await entry('Evr')).toEqual(evr);
    expect((await entry('Raven')).widerScanned).toBe(false);
    await open('Raven');
    await shows(8);
  });

  it('a single private key owes no look', async () => {
    const file = await oldPhone();
    await newPhone();
    await restore(file, 'replace');
    expect((await entry('Key')).widerScanned).toBeUndefined();

    await open('Key');

    expect(state().addressScan).toMatchObject({ scanning: false, result: null });
  });

  it('a server silent at the first open and back at the next: found then', async () => {
    const file = await oldPhone();
    await paidSince();
    await newPhone();
    await restore(file, 'replace');

    hoisted.down.value = true;
    await open('Evr');
    // Still owed, and not left saying Syncing for it.
    await notSyncing();
    expect((await entry('Evr')).widerScanned).toBe(false);
    await shows(0);

    hoisted.down.value = false;
    await reopen();
    await shows(16);
    expect((await entry('Evr')).widerScanned).toBe(true);
  });

  it('a file saved with the look half had asks again for what was empty then', async () => {
    // The old phone's server never answered one address, so the look was not
    // whole, and what it had answered, "nothing there", was kept.
    hoisted.broken.add(scriptHashOf(await addressOf(RVN_WORDS, RAVENCOIN_MAINNET, 0, 5)));
    await importHere(RVN_WORDS, 'Raven', 'ravencoin-mainnet');
    await vi.waitFor(() => expect(state().addressScan.result?.complete).toBe(false), { timeout: 30_000 });
    expect((await entry('Raven')).widerScanRead?.['0/legacy/0']?.[2]).toBe(false);
    const file = await save();
    hoisted.broken.clear();
    fund(await addressOf(RVN_WORDS, RAVENCOIN_MAINNET, 0, 2, true), 8);

    await newPhone();
    await restore(file, 'replace');
    expect((await entry('Raven')).widerScanRead).toBeUndefined();
    await open('Raven');

    await shows(8);
  });

  it('an account first used after the file was made is found too', async () => {
    const file = await oldPhone();
    fund(await addressOf(EVR_WORDS, EVRMORE_MAINNET, 0, 0), 2);
    fund(await addressOf(EVR_WORDS, EVRMORE_MAINNET, 0, 0, false, 1), 4);
    await newPhone();
    await restore(file, 'replace');

    await open('Evr');
    await open('Account 2');

    await shows(4);
  });
});
