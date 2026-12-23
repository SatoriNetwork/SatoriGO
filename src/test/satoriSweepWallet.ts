// The open Base account of fresh words, with an Evrmore wallet of the same words beside it, in the real
// store over a SatoriChain. One wallet serves a whole file, since making one takes seconds; the chain is
// new for each test.
import { HDKey } from '@scure/bip32';
import { generateMnemonic, mnemonicToSeedSync } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import { expect, vi } from 'vitest';
import type { WalletEntry } from '../services/chain/liveWallet';
import { publicKeyToEvmAddress } from '../services/chain/evm';
import { MemoryStorageAdapter, setStorageForTests } from '../services/storage';
import { resetEvmProvidersForTests } from '../store/evmBalances';
import { resetUnansweredEvmSendsForTests } from '../store/evmSend';
import { lossyNode, type LossyNode } from './lossyNode';
import { SatoriChain } from './satoriChain';

export const ONE = 10n ** 18n;

/** The waits of a run pass at once: from here until vi.useRealTimers(), only `quickly` moves the clock. */
export const fakeTime = () => vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
export async function quickly<T>(run: Promise<T>): Promise<T> {
  let over = false;
  const end = () => (over = true);
  run.then(end, end);
  while (!over) {
    await vi.advanceTimersByTimeAsync(500);
    await new Promise((resolve) => setImmediate(resolve));
  }
  return run;
}

export async function openSweepWallet() {
  vi.stubGlobal('WebSocket', class {
    static readonly OPEN = 1;
    constructor() {
      throw new Error('no network in unit tests');
    }
  });
  const words = generateMnemonic(wordlist);
  const root = HDKey.fromMasterSeed(mnemonicToSeedSync(words));
  const storage = new MemoryStorageAdapter();
  setStorageForTests(storage);
  const w = { chain: new SatoriChain(), node: null as unknown as LossyNode };
  const newChain = () => {
    w.chain = new SatoriChain();
    w.node = lossyNode((url, init) => w.chain.fetch(url, init));
    resetEvmProvidersForTests();
    resetUnansweredEvmSendsForTests();
  };
  newChain();
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => w.node.fetch(url, init));
  const mod = await import('../store/liveStore');
  const state = () => mod.useLiveStore.getState();
  const until = (f: () => unknown) => vi.waitFor(f, { timeout: 20_000, interval: 5 });
  await state().init();
  await until(() => expect(state().evm.chains.length).toBeGreaterThan(0));
  const svc = mod.liveService();
  await svc.import(words, '', 'mainnet', 'Evrmore');
  const store = (await storage.get<{ wallets: WalletEntry[] }>('liveWallets'))!;
  Object.assign(store.wallets[0], { addressCount: 4, changeCount: 2 });
  await storage.set('liveWallets', store);
  /** How many receive addresses the Evrmore wallet has used. */
  const useAddresses = async (addressCount: number) => {
    const now = (await storage.get<{ wallets: WalletEntry[] }>('liveWallets'))!;
    Object.assign(now.wallets[0], { addressCount });
    await storage.set('liveWallets', now);
  };
  await state().importWallet(words, '', 'Base', 'evm:base');
  await until(() => expect(state().evm.activeChainKey).toBe('base'));
  state().stopAutoRefresh();
  return {
    w,
    store: mod.useLiveStore,
    svc,
    state,
    until,
    storage,
    useAddresses,
    newChain: () => {
      state().clearSatoriSweep();
      newChain();
    },
    sweep: () => state().satoriRewards.sweep,
    me: state().address!,
    /** The Base address of an Evrmore address, as `0/3`. */
    key: (rest: string) => publicKeyToEvmAddress(root.derive(`m/44'/175'/0'/${rest}`).publicKey!).toLowerCase(),
    /** Review and Confirm, as a person presses them. */
    press: () => {
      const run = async () => {
        const plan = await state().planSatoriSweep();
        if (!plan) throw new Error(state().satoriRewards.sweep.error ?? 'no plan');
        state().arm(true);
        await state().confirmSatoriSweep();
        return plan;
      };
      return vi.isFakeTimers() ? quickly(run()) : run();
    },
  };
}
export type SweepWallet = Awaited<ReturnType<typeof openSweepWallet>>;
