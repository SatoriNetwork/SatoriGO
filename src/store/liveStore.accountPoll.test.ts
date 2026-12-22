// Switching between two accounts of one phrase keeps the wallet open, so the
// screen never leaves 'ready' and nothing there starts the balance poll again.

import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Script hashes with history: the first address alone, so the unlock's scan ends soon. */
const used = vi.hoisted(() => new Set<string>());

vi.mock('../services/chain/electrumClient', async (original) => ({
  ...(await original<typeof import('../services/chain/electrumClient')>()),
  createElectrumClient: () => ({
    connect: async () => {},
    isConnected: () => true,
    endpoint: () => 'wss://fake',
    close: () => {},
    request: async (method: string, params: unknown[] = []) => {
      if (method === 'blockchain.scripthash.get_history') {
        return used.has(params[0] as string) ? [{ tx_hash: 'a'.repeat(64), height: 1 }] : [];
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

beforeEach(() => setStorageForTests(new MemoryStorageAdapter()));

describe('switching to another account of the same phrase', () => {
  it('keeps the balance poll running', async () => {
    const { address } = deriveAddress(await mnemonicToSeed(WORDS), BITCOIN_MAINNET, 0, 0, 0);
    used.add(scriptToElectrumScripthash(addressToScript(address)));
    const before = new LiveWalletService();
    await before.import(WORDS, 'pw', 'bitcoin-mainnet');
    const first = before.activeWalletId()!;
    await before.addUtxoAccount();
    before.lock();
    expect(await state().unlock('pw')).toBe(true);
    await state().loadWallets();
    await vi.waitFor(() => expect(state().addressScan.result).not.toBeNull(), { timeout: 30_000 });

    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      state().startAutoRefresh(); // what the screen does on 'ready'
      await state().switchWallet(first);
      expect(state().phase).toBe('ready');

      const refresh = vi.fn(async () => {});
      const real = state().refresh;
      useLiveStore.setState({ refresh });
      vi.advanceTimersByTime(60_000);
      useLiveStore.setState({ refresh: real });
      expect(refresh).toHaveBeenCalled();
    } finally {
      state().stopAutoRefresh();
      vi.useRealTimers();
    }
  });
});
