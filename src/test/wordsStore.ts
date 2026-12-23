// Sets of words (BIP39's own vectors) in the real store and wallet service, offline, for store tests.
import { expect, vi } from 'vitest';
import { MemoryStorageAdapter, setStorageForTests } from '../services/storage';
import { resetEvmProvidersForTests } from '../store/evmBalances';
import { _setMoneroLibraryForTests } from '../services/chain/monero/scanner';

export const WORDS_A = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
export const WORDS_B = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
export const WORDS_C = 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above';

export const CHAINS: [string, string][] = [
  ['Ravencoin', 'ravencoin-mainnet'],
  ['Bitcoin', 'bitcoin-mainnet'],
  ['Litecoin', 'litecoin-mainnet'],
  ['Doge', 'dogecoin-mainnet'],
  ['EVM (Base)', 'evm:base'],
  ['Monero', 'xmr:mainnet'],
  ['Zcash', 'zec:mainnet'],
  ['Bittensor', 'tao:mainnet'],
  ['NEB', 'neb:mainnet'],
];

class NoNetWebSocket {
  static readonly OPEN = 1;
  constructor() {
    throw new Error('no network in unit tests');
  }
}

export const settle = (ms = 20) => new Promise((r) => setTimeout(r, ms));

export async function store() {
  (globalThis as { WebSocket?: unknown }).WebSocket = NoNetWebSocket;
  return (await import('../store/liveStore'));
}

/** A fill still running would write back the marks a test is about to take off: waits it out. */
export async function filled() {
  const { liveService } = await store();
  await (liveService() as unknown as { seedIds: Promise<unknown> }).seedIds;
}

export async function fresh() {
  const { useLiveStore } = await store();
  setStorageForTests(new MemoryStorageAdapter());
  resetEvmProvidersForTests();
  // The Monero node answers its height; the scanner itself is not loaded.
  vi.stubGlobal('fetch', async (url: unknown) =>
    String(url).includes('get_info') || String(url).includes('xmr') || String(url).includes('json_rpc')
      ? new Response(JSON.stringify({ result: { height: 3_772_398, status: 'OK', nettype: 'mainnet' }, height: 3_772_398, status: 'OK', nettype: 'mainnet' }))
      : new Response('{}', { status: 503 }),
  );
  _setMoneroLibraryForTests(async () => {
    throw new Error('no Monero library in this test');
  });
  // A wallet is open in every state these tests read its id in.
  const s = () => useLiveStore.getState() as ReturnType<typeof useLiveStore.getState> & { activeWalletId: string };
  await s().resetLiveWallet();
  await s().init();
  for (let i = 0; i < 100 && (s().evm.chains.length === 0 || !s().monero.chain); i++) await settle(5);
  return s;
}

type S = Awaited<ReturnType<typeof fresh>>;

/** A set of words added as the Add wallet screen adds it (no password). */
export async function add(s: S, words: string, name: string | undefined, network = 'mainnet') {
  await s().importWallet(words, '', name, network as never);
  await s().loadWallets();
  return s().activeWalletId;
}

export async function to(s: S, id: string) {
  await s().switchWallet(id);
  await s().loadWallets();
  expect(s().activeWalletId).toBe(id);
}

/** "Add" in the network list, from the wallet `from`. */
export async function enable(s: S, from: string, chain: string) {
  await to(s, from);
  expect(await s().enableChain(chain, ''), `Add ${chain}`).toEqual({ ok: true });
  await s().loadWallets();
  return s().activeWalletId;
}

/** The network picked in the list, with `from` on screen: what is open after it. */
export async function pick(s: S, from: string, chain: string) {
  await to(s, from);
  await s().switchChain(chain);
  await s().loadWallets();
  return s().wallets.find((w) => w.id === s().activeWalletId)!;
}
