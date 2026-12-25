// "Add Monero" while the open wallet is one that keeps no BIP39 seed in memory (Zcash, Bittensor, NEB):
// it holds its own copy of the phrase's vault, so the words are read from that and Monero is added there,
// as on any other wallet of the phrase.
//
// Real LiveWalletService + in-memory storage (the liveStore.enableChainAppKey shape). fetch answers the
// Monero node's get_info with a tip and nothing else, so no refresh reaches a network.

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../services/chain/engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/chain/engine')>();
  return {
    ...actual,
    loadEvmModules: async () => await import('../services/chain/evm'),
    loadMoneroModules: async () => {
      const real = await import('../services/chain/monero');
      return { ...real, deleteMoneroCache: async () => {}, deleteAllMoneroCaches: async () => {} };
    },
  };
});

vi.mock('../services/gateway', () => ({
  GATEWAY_URL: 'https://gw.test',
  HAS_GATEWAY: true,
  GATEWAY_CLIENT_TOKEN: 'sgw_test',
  gatewayUrl: () => 'https://gw.test',
  gatewayHeaders: () => ({ 'X-Satori-Client': 'sgw_test' }),
}));

import { MemoryStorageAdapter, setStorageForTests, getStorage } from '../services/storage';
import type { WalletEntry } from '../services/chain/liveWallet';
import { MONERO_RELEASE_HEIGHT, moneroKeysFromBip39Seed, primaryAddress, restoreHeightForNewWallet } from '../services/chain/monero';
import { mnemonicToSeed } from '../services/chain/keys';

class NoNetWebSocket {
  static readonly OPEN = 1;
  constructor() {
    throw new Error('no network in unit tests');
  }
}

const VECTOR_MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
// The Monero address of those words (liveWallet.monero.test.ts, keys.test.ts).
const VECTOR_XMR = '43SMrTtLZsyZL81653f6b3BWpU5u6XZ2SRdAaM1MxLCGDcTq6mKi9D11ZgN2hbmCdS9j66xu8Wz3J9wgiwkYssLnEK44756';
const PW = 'wallet-password-one';
const APP_PW = 'one password for the whole wallet';
const TIP = 3_900_000;

const SIBLINGS = [
  ['Zcash', 'zec:mainnet', 'zcash'],
  ['Bittensor', 'tao:mainnet', 'substrate'],
  ['NEB', 'neb:mainnet', 'neb'],
] as const;

type LiveStoreModule = typeof import('./liveStore');
let mod: LiveStoreModule;
const state = () => mod.useLiveStore.getState();

async function entries(): Promise<WalletEntry[]> {
  return (await getStorage().get<{ wallets: WalletEntry[] }>('liveWallets'))!.wallets;
}
const moneroEntry = async () => (await entries()).find((w) => w.family === 'monero');

/** "Add Monero" from the open wallet. Its landing opens the scanner, which these tests are not about. */
async function addMonero(password: string) {
  const landing = state().openAddedMoneroWallet;
  mod.useLiveStore.setState({ openAddedMoneroWallet: async () => {} });
  try {
    return await state().enableChain('xmr:mainnet', password);
  } finally {
    mod.useLiveStore.setState({ openAddedMoneroWallet: landing });
  }
}

beforeAll(async () => {
  (globalThis as { WebSocket?: unknown }).WebSocket = NoNetWebSocket;
  mod = await import('./liveStore');
});

beforeEach(async () => {
  setStorageForTests(new MemoryStorageAdapter());
  vi.stubGlobal('fetch', async (url: unknown) =>
    String(url).includes('/xmr/')
      ? new Response(JSON.stringify({ jsonrpc: '2.0', id: '0', result: { height: TIP, status: 'OK', nettype: 'mainnet' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      : new Response('{}', { status: 503 }),
  );
  await state().resetLiveWallet();
  await state().init();
  for (let i = 0; i < 50 && !state().monero.chain; i++) await new Promise((r) => setTimeout(r, 5));
});

afterEach(async () => {
  state().stopAutoRefresh();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await new Promise((r) => setTimeout(r, 30));
});

describe('Add Monero from a wallet of the phrase that keeps no seed', () => {
  it.each(SIBLINGS)('a %s wallet: added at the phrase\'s own Monero address and start height', async (_name, chain, family) => {
    await state().importWallet(VECTOR_MNEMONIC, PW, 'Wallet 1', 'mainnet');
    expect(await state().enableChain(chain, PW)).toEqual({ ok: true });
    expect(state().wallets.find((w) => w.active)?.family).toBe(family);

    expect(await addMonero(PW)).toEqual({ ok: true });
    const [source] = await entries();
    const added = (await moneroEntry())!;
    expect(added.address).toBe(VECTOR_XMR);
    expect(added.name).toBe('Wallet 1 (Monero)');
    // An imported phrase may hold Monero from any time since the release.
    expect(added.restoreHeight).toBe(MONERO_RELEASE_HEIGHT);
    expect([added.seedId, added.seedGroup]).toEqual([source.seedId, source.seedGroup]);
  }, 120_000);

  it('a phrase with a passphrase gets its own Monero wallet from there, not the bare words\' one', async () => {
    await state().importWallet(VECTOR_MNEMONIC, PW, 'Wallet 1', 'mainnet', 'TREZOR');
    expect(await state().enableChain('zec:mainnet', PW)).toEqual({ ok: true });

    expect(await addMonero(PW)).toEqual({ ok: true });
    const own = primaryAddress(moneroKeysFromBip39Seed(await mnemonicToSeed(VECTOR_MNEMONIC, 'TREZOR')));
    expect(own).not.toBe(VECTOR_XMR);
    expect((await moneroEntry())!.address).toBe(own);
  }, 120_000);

  it('a phrase made here starts near the tip from there too', async () => {
    await state().createWallet(PW);
    state().clearPendingMnemonic();
    await state().loadWallets();
    expect(await state().enableChain('zec:mainnet', PW)).toEqual({ ok: true });

    expect(await addMonero(PW)).toEqual({ ok: true });
    expect((await moneroEntry())!.restoreHeight).toBe(restoreHeightForNewWallet(TIP));
  }, 120_000);

  it('a wrong password is said as one, and adds nothing', async () => {
    await state().importWallet(VECTOR_MNEMONIC, PW, 'Wallet 1', 'mainnet');
    expect(await state().enableChain('zec:mainnet', PW)).toEqual({ ok: true });

    expect(await addMonero('not the password')).toEqual({ ok: false, error: 'Incorrect password.' });
    expect(await moneroEntry()).toBeUndefined();
  }, 120_000);

  it('an open app-protected wallet adds it with no password typed', async () => {
    await state().importWallet(VECTOR_MNEMONIC, PW, 'Wallet 1', 'mainnet');
    expect((await state().setAppPassword(APP_PW)).ok).toBe(true);
    state().lock();
    expect(await state().unlockApp(APP_PW)).toBe(true);
    expect(await state().unlock(PW)).toBe(true); // moves it under the app password
    await state().loadWallets();
    expect(await state().enableChain('zec:mainnet', '')).toEqual({ ok: true });

    expect(await addMonero('')).toEqual({ ok: true });
    expect((await moneroEntry())!.address).toBe(VECTOR_XMR);
  }, 120_000);
});
