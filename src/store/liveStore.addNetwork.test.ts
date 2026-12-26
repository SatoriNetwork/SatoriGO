// "Add" of a network with an engine of its own, through the store: what each service call is given, and what
// the person reads for each answer. The service's own "add" is stood in for; the rest is real.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryStorageAdapter, setStorageForTests } from '../services/storage';
import { LiveWalletService } from '../services/chain/liveWallet';

vi.mock('../services/chain/engine', async (original) => ({
  ...(await original<typeof import('../services/chain/engine')>()),
  loadEvmModules: async () => await import('../services/chain/evm'),
  loadMoneroModules: async () => ({ ...(await import('../services/chain/monero')), deleteMoneroCache: async () => {}, deleteAllMoneroCaches: async () => {} }),
}));
// Zcash and Bittensor are offered where a gateway is built in.
vi.mock('../services/gateway', () => ({
  GATEWAY_URL: 'https://gw.test',
  HAS_GATEWAY: true,
  GATEWAY_CLIENT_TOKEN: 'sgw_test',
  gatewayUrl: () => 'https://gw.test',
  gatewayHeaders: () => ({}),
}));

const WORDS = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const PW = 'its password';
const MONERO = { moneroUsedBefore: true, moneroRestoreHeight: 3_800_000 };

const NETWORKS = [
  ['xmr:mainnet', 'Monero', 'monero', 'addMoneroAccount', (id: string) => [id, 'Main (Monero)', { usedBefore: true, restoreHeight: 3_800_000, password: PW }]],
  ['zec:mainnet', 'Zcash', 'zcash', 'addZcashAccount', (id: string) => [id, 'Main (Zcash)', { password: PW }]],
  ['tao:mainnet', 'Bittensor', 'substrate', 'addSubstrateAccount', (id: string) => [id, PW, 'Main (Bittensor)']],
  ['neb:mainnet', 'NEB', 'neb', 'addNebAccount', (id: string) => [id, 'Main (NEB)', { password: PW }]],
] as const;

let mod: typeof import('./liveStore');
const state = () => mod.useLiveStore.getState();

beforeAll(async () => {
  vi.stubGlobal(
    'WebSocket',
    class {
      constructor() {
        throw new Error('no network in unit tests');
      }
    },
  );
  mod = await import('./liveStore');
});

beforeEach(async () => {
  setStorageForTests(new MemoryStorageAdapter());
  vi.stubGlobal('fetch', async () => new Response('{}', { status: 503 }));
  await state().resetLiveWallet();
  await state().init();
  await vi.waitFor(() => expect(state().monero.chain).toBeTruthy(), { timeout: 20_000 });
  await state().importWallet(WORDS, PW, 'Main', 'mainnet');
  await state().loadWallets();
});

afterEach(() => {
  state().stopAutoRefresh();
  vi.restoreAllMocks();
});

describe('"Add" of a network with an engine of its own', () => {
  it.each(NETWORKS)('%s: its own call and arguments, and its own words', async (chain, noun, family, call, given) => {
    const main = state().activeWalletId!;
    const add = vi.spyOn(LiveWalletService.prototype, call) as unknown as ReturnType<typeof vi.fn>;
    const press = (password = PW) => state().enableChain(chain, password, MONERO);
    const realOpen = state().openAddedMoneroWallet;
    const open = vi.fn(async () => {});
    mod.useLiveStore.setState({ openAddedMoneroWallet: open });
    try {
      expect(await press('not the password')).toEqual({ ok: false, error: 'Incorrect password.' });
      expect(add).not.toHaveBeenCalled();

      for (const [thrown, read] of [
        ['locked', `Unlock this wallet before adding ${noun}.`],
        ['already-added', `You already have a ${noun} wallet for this recovery phrase.`],
        ['wrong-password', 'Incorrect password.'],
        ['the service said no', 'the service said no'],
      ]) {
        add.mockRejectedValueOnce(new Error(thrown));
        expect(await press()).toEqual({ ok: false, error: read });
      }
      expect(open).not.toHaveBeenCalled();

      add.mockClear();
      add.mockResolvedValueOnce({ id: 'the new one' });
      expect(await press()).toEqual({ ok: true });
      expect(add.mock.calls).toEqual([given(main)]);
      expect(open).toHaveBeenCalledWith('the new one');

      // The service is on a wallet of that network and the list has not caught up.
      vi.spyOn(LiveWalletService.prototype, 'activeWalletFamily').mockReturnValue(family);
      expect(await press()).toEqual({ ok: false, error: `You already have a ${noun} wallet.` });
      expect(add).toHaveBeenCalledTimes(1);
    } finally {
      mod.useLiveStore.setState({ openAddedMoneroWallet: realOpen });
    }
  }, 120_000);

  it('a build without Monero says so', async () => {
    const { monero } = state();
    const carried = mod.describeChain('xmr:mainnet', state().evm.chains);
    expect(carried?.family).toBe('monero');
    mod.useLiveStore.setState({ monero: { ...monero, chain: null } });
    try {
      expect(await state().enableChain('xmr:mainnet', PW)).toEqual({ ok: false, error: 'This build does not carry Monero.' });
    } finally {
      mod.useLiveStore.setState({ monero });
    }
  }, 120_000);
});
