// A removed account and the two scans that could give it back, gone the person's
// way: the real store and the real wallet service over a scripted server.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => {
  /** Script hashes with history. */
  const used = new Set<string>();
  return { used };
});

vi.mock('../services/chain/electrumClient', async (original) => ({
  ...(await original<typeof import('../services/chain/electrumClient')>()),
  createElectrumClient: () => ({
    connect: async () => {},
    isConnected: () => true,
    endpoint: () => 'wss://fake',
    close: () => {},
    request: async (method: string, params: unknown[] = []) => {
      if (method === 'blockchain.scripthash.get_history') {
        return hoisted.used.has(params[0] as string) ? [{ tx_hash: 'a'.repeat(64), height: 1 }] : [];
      }
      if (method === 'blockchain.scripthash.get_balance') return { confirmed: 0, unconfirmed: 0 };
      if (method === 'blockchain.scripthash.listunspent') return [];
      throw new Error(`unexpected ${method}`);
    },
  }),
}));

vi.mock('../services/prices', () => ({ fetchPrices: async () => ({}) }));

import { useLiveStore } from './liveStore';
import { LiveWalletService } from '../services/chain/liveWallet';
import { BITCOIN_MAINNET } from '../services/chain/chainParams';
import { addressToScript, deriveAddress, mnemonicToSeed, scriptToElectrumScripthash } from '../services/chain/keys';
import { MemoryStorageAdapter, setStorageForTests } from '../services/storage';

const WORDS =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

const state = () => useLiveStore.getState();

/** The listed wallets as [name, account]. */
const accounts = async () =>
  (await new LiveWalletService().listWallets()).map((w) => [w.name, w.account ?? 0]);

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
  hoisted.used.clear();
  useLiveStore.setState({ addressScan: { scanning: false, scanned: 0, result: null, error: null } });
});

/** Words whose first three accounts have history. The person imports them, adds
 *  an account, removes the first and locks; then unlocks, and the scan that
 *  unlock runs by itself ends. */
async function removeTheFirstAndUnlock(): Promise<void> {
  const seed = await mnemonicToSeed(WORDS);
  for (const account of [0, 1, 2]) {
    const { address } = deriveAddress(seed, BITCOIN_MAINNET, account, 0, 0);
    hoisted.used.add(scriptToElectrumScripthash(addressToScript(address)));
  }
  const before = new LiveWalletService();
  await before.import(WORDS, 'pw', 'bitcoin-mainnet');
  const first = before.activeWalletId()!;
  await before.addUtxoAccount(); // Account 2, and open
  await before.removeWallet(first);
  before.lock();

  expect(await state().unlock('pw')).toBe(true);
  await vi.waitFor(() => expect(state().addressScan.result).not.toBeNull(), { timeout: 60_000 });
}

describe('a removed account', () => {
  it('stays removed through the scan an unlock runs by itself, which looks past the highest one held', async () => {
    await removeTheFirstAndUnlock();

    expect(await accounts()).toEqual([
      ['Account 2', 1],
      ['Account 3', 2],
    ]);
  }, 120_000);

  it('comes back by the scan the person asks for', async () => {
    await removeTheFirstAndUnlock();

    expect((await state().scanForUsedAddresses()).ok).toBe(true);

    expect(await accounts()).toEqual([
      ['Account 2', 1],
      ['Account 3', 2],
      ['Account 1', 0],
    ]);
  }, 120_000);
});
