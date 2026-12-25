/**
 * A lock clears the Monero slice but cannot stop an open already running. Unlocked again, that wallet is
 * still opening, and the screens read the slice.
 */

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const engine = vi.hoisted(() => ({ finish: (_host: unknown) => {} }));

vi.mock('../services/chain/engine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/chain/engine')>()),
  loadMoneroModules: async () => ({
    openMoneroWallet: () => new Promise((resolve) => (engine.finish = resolve)),
    zeroMoneroKeys: () => {},
    MONERO_RELEASE_HEIGHT: 1,
  }),
}));

import { LiveWalletService } from '../services/chain/liveWallet';
import { MemoryStorageAdapter, setStorageForTests } from '../services/storage';

let store: (typeof import('./liveStore'))['useLiveStore'];
const state = () => store.getState();
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

/** The unlocked wallet on screen is the Monero wallet `id`. */
function onScreen(id: string) {
  const proto = LiveWalletService.prototype;
  vi.spyOn(proto, 'activeWalletFamily').mockReturnValue('monero');
  vi.spyOn(proto, 'activeWalletId').mockReturnValue(id);
  vi.spyOn(proto, 'isUnlocked').mockReturnValue(true);
  vi.spyOn(proto, 'listWallets').mockResolvedValue([]);
  vi.spyOn(proto, 'moneroKeysOfActive').mockReturnValue({} as ReturnType<LiveWalletService['moneroKeysOfActive']>);
}

/** Starts opening w1, then locks: the engine has not answered. */
async function lockedWhileOpening() {
  onScreen('w1');
  const first = state().openMoneroHost();
  await settle();
  expect(state().monero.status).toBe('opening');
  await state().closeMoneroHost();
  return { first };
}

beforeAll(async () => {
  setStorageForTests(new MemoryStorageAdapter());
  store = (await import('./liveStore')).useLiveStore;
});

afterEach(async () => {
  // A test that failed half way leaves an open running, which the next would only wait on.
  engine.finish({ walletId: 'left', close: async () => {} });
  await settle();
  await state().closeMoneroHost();
  vi.restoreAllMocks();
});

describe('a Monero open that a lock came in the middle of', () => {
  it('is said to be opening again once the wallet is back on screen', async () => {
    const { first } = await lockedWhileOpening();
    const second = state().openMoneroHost();
    expect(state().monero.status).toBe('opening');
    engine.finish({ walletId: 'w1', close: async () => {} });
    await Promise.all([first, second]);
    expect(state().monero.host?.walletId).toBe('w1');
  });

  it('is not called opening for another wallet, which it will not open', async () => {
    const { first } = await lockedWhileOpening();
    onScreen('w2');
    const second = state().openMoneroHost();
    engine.finish({ walletId: 'w1', close: async () => {} });
    await Promise.all([first, second]);
    expect(state().monero.status).toBe('closed');
  });
});
