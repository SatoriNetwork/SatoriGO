// A wallet moved from Magic, taken to Ravencoin: Magic kept Ravencoin at
// Bitcoin's coin type (m/44'/0'/0'), so the coins it showed are there. The real
// move, store and wallet service over a scripted server, gone the person's way.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  /** Coins by script hash; an address with coins has history. */
  coins: new Map<string, { tx_hash: string; tx_pos: number; height: number; value: number }[]>(),
  /** The server answers no history read. */
  down: { value: false },
}));

vi.mock('../services/chain/electrumClient', async (original) => ({
  ...(await original<typeof import('../services/chain/electrumClient')>()),
  createElectrumClient: () => ({
    connect: async () => {},
    isConnected: () => true,
    endpoint: () => 'wss://fake',
    close: () => {},
    request: async (method: string, params: unknown[] = []) => {
      const held = hoisted.coins.get(params[0] as string) ?? [];
      if (method === 'blockchain.scripthash.get_history') {
        if (hoisted.down.value) throw new Error('socket closed mid-request');
        return held.map((c) => ({ tx_hash: c.tx_hash, height: c.height }));
      }
      if (method === 'blockchain.scripthash.get_balance') {
        return { confirmed: held.reduce((n, c) => n + c.value, 0), unconfirmed: 0 };
      }
      if (method === 'blockchain.scripthash.listunspent') return held;
      throw new Error(`unexpected ${method}`);
    },
  }),
}));

vi.mock('../services/prices', () => ({ fetchPrices: async () => ({}) }));

import { liveService, useLiveStore } from './liveStore';
import { planMagicImport, runMagicImport } from '../services/magicImport';
import { addressToScript, scriptToElectrumScripthash } from '../services/chain/keys';
import { getStorage, MemoryStorageAdapter, setStorageForTests } from '../services/storage';

/** A phrase BIP39 publishes among its test vectors, never to be funded. */
const WORDS =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
/** Its Ravencoin addresses: the wallet's own, and the receive and change ones
 *  at Bitcoin's coin type, where Magic kept its Ravencoin. */
const OWN = 'RDjNvZL1TJQ7R8L23jDutdEioQG4eTC38V';
const MAGIC_RECEIVE = 'RV7NLxDC7un7Yp9wRd4xNC9gdnn9HQttus';
const MAGIC_CHANGE = 'RSKVAkogTjwQAAZExNidaaQgRKFUaKgidz';
const APP_PASSWORD = 'one password for the whole wallet';

const state = () => useLiveStore.getState();

function fund(address: string, value: number, txid: string): void {
  hoisted.coins.set(scriptToElectrumScripthash(addressToScript(address)), [
    { tx_hash: txid.repeat(64), tx_pos: 0, height: 1, value },
  ]);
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

/** Magic held the words; the app is installed over it and opened. The move
 *  runs, the app has its password set (a moved wallet has none of its own),
 *  and the person picks Ravencoin in the list of chains. */
async function moveAndGoToRavencoin(): Promise<void> {
  const { items } = planMagicImport({ mnemonics: JSON.stringify([WORDS]) });
  expect(await runMagicImport(liveService(), items)).toEqual({ 'words-0': 'moved' });
  await state().init();
  expect(state().phase).toBe('force-app-password');
  expect((await state().completeForcedAppPassword(APP_PASSWORD)).ok).toBe(true);
  await state().finishForcedAppPassword();
  expect(state().phase).toBe('ready');

  // No password field is shown for it, and none is typed.
  expect(await state().refreshEnableChainWithoutPassword()).toBe(true);
  expect(await state().enableChain('ravencoin-mainnet', '')).toEqual({ ok: true });
  expect(state().address).toBe(OWN);
}

beforeEach(async () => {
  setStorageForTests(new MemoryStorageAdapter());
  hoisted.coins.clear();
  hoisted.down.value = false;
  vi.stubGlobal('fetch', async () => {
    throw new Error('offline');
  });
  await state().resetLiveWallet();
  fund(MAGIC_RECEIVE, 300_000_000, 'a');
  fund(MAGIC_CHANGE, 200_000_000, 'b');
});

describe('a wallet moved from Magic, taken to Ravencoin', () => {
  it("shows the coins Magic kept at Bitcoin's coin type, by the scan that starts by itself", async () => {
    await moveAndGoToRavencoin();
    await scanEnds();

    await showsMagicsCoins();
    expect(state().phase).toBe('ready');
    // Every address answered: no later open scans again.
    expect(await liveService().needsWiderScan()).toBe(false);
  }, 180_000);

  it('finds them at the next open when that scan could not read the server', async () => {
    hoisted.down.value = true;
    await moveAndGoToRavencoin();
    await scanEnds();
    expect(state().addresses).toEqual([{ index: 0, address: OWN }]);
    expect((await ravencoinEntry()).widerScanned).toBeUndefined();

    hoisted.down.value = false;
    state().lock();
    // The app password opens the app; the wallet opens with nothing more typed.
    expect(await state().unlockApp(APP_PASSWORD)).toBe(true);
    expect(state().phase).toBe('ready');
    expect(state().address).toBe(OWN);

    await showsMagicsCoins();
    await vi.waitFor(async () => expect((await ravencoinEntry()).widerScanned).toBe(true), { timeout: 30_000 });
  }, 180_000);
});
