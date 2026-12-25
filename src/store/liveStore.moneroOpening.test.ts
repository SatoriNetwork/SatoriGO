/**
 * A lock clears the Monero slice but cannot stop an open already running. Unlocked again, that wallet is
 * still opening, and the screens read the slice. Nor can another wallet opened meanwhile stop a look
 * already asking the node: its answer is not for the wallet now on screen.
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
import type { MoneroBalance, MoneroWalletHost } from '../services/chain/monero/scanner';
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

describe('a look at a synced wallet that was left while its height was asked', () => {
  it('writes nothing onto the wallet opened meanwhile', async () => {
    onScreen('w1');
    let answer: (b: MoneroBalance) => void = () => {};
    const host = (walletId: string, rest: object = {}) => ({ walletId, close: async () => {}, ...rest }) as unknown as MoneroWalletHost;
    const left = host('w1', { balance: () => new Promise<MoneroBalance>((resolve) => (answer = resolve)) });
    store.setState((s) => ({ address: '4w1', monero: { ...s.monero, host: left, status: 'synced' } }));
    const look = state().refresh({ silent: true });
    await settle();

    onScreen('w2');
    const other = host('w2');
    store.setState((s) => ({ address: '4w2', monero: { ...s.monero, host: other, status: 'opening' } }));
    answer({ total: 0n, unlocked: 0n, height: 10, daemonHeight: 10 });
    await look;
    expect(state().monero.status).toBe('opening');
    expect(state().monero.host).toBe(other);
  });
});
