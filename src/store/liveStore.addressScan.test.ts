// Store side of gap-limit receive-address discovery (KNOWN_LIMITATIONS item 15).
//
// The scan itself is the service's job and is pinned in
// services/chain/liveWallet.gapScan.test.ts. What these tests pin is the STORE
// contract a UI depends on: the loading flag, the live progress counter, the
// result shape ("found N more addresses" vs "nothing found"), that a scan which
// found nothing costs no extra network reads, that two scans cannot overlap, and
// that an import auto-scans exactly once while a create never does.
//
// The real LiveWalletService is mocked (as in liveStoreRefresh.test.ts) so the
// scan's outcome can be scripted; storage is the in-memory adapter, so no
// WebSocket or chrome.storage is touched.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  provider: {
    getNetworkStatus: vi.fn(),
    getAllAssetBalances: vi.fn(),
    getAddressHistory: vi.fn(),
    classifyTxHash: vi.fn(),
    getAssetMeta: vi.fn(),
    getAssetBalance: vi.fn(),
  },
  discoverUsedAddresses: vi.fn(),
  listAddresses: vi.fn(),
  importSeed: vi.fn(),
  create: vi.fn(),
  unlock: vi.fn(),
  needsWiderScan: vi.fn(),
  network: vi.fn(),
  family: vi.fn(),
  listWallets: vi.fn(),
  inUse: 'w1',
}));

vi.mock('../services/chain/liveWallet', () => {
  class BroadcastGatedError extends Error {}
  class LiveWalletService {
    private locks = 0;
    lockCount() {
      return this.locks;
    }
    activeWalletFamily() {
      return hoisted.family() ?? 'utxo';
    }
    evmChainKey() {
      return null;
    }
    allowBroadcast = false;
    getProvider() {
      return hoisted.provider;
    }
    activeWalletId() {
      return hoisted.inUse;
    }
    isUnlocked() {
      return true;
    }
    /** No app password on this install: the real service answers false. The
     *  import landing reads it to notice a lock pressed mid-import. */
    appUnlocked() {
      return false;
    }
    network() {
      return hoisted.network() ?? 'mainnet';
    }
    unlock(...args: unknown[]) {
      return hoisted.unlock(...args);
    }
    needsWiderScan() {
      return hoisted.needsWiderScan();
    }
    getAddress() {
      return ADDR;
    }
    async listWallets() {
      return hoisted.listWallets() ?? [];
    }
    listAddresses(...args: unknown[]) {
      return hoisted.listAddresses(...args);
    }
    discoverUsedAddresses(...args: unknown[]) {
      return hoisted.discoverUsedAddresses(...args);
    }
    import(...args: unknown[]) {
      return hoisted.importSeed(...args);
    }
    create(...args: unknown[]) {
      return hoisted.create(...args);
    }
    lock() {}
    lockApp() {
      this.locks++;
    }
    async switchWallet() {}
    // As the real one: the wallet it added is the one in use by the time it answers.
    async addZcashAccount() {
      hoisted.inUse = 'w2';
      hoisted.family.mockReturnValue('zcash');
      return { id: 'w2' };
    }
    async importPrivateKey() {}
  }
  // liveStore reads the cap for its "address limit reached" copy, so the mocked
  // module has to carry it too.
  return { LiveWalletService, BroadcastGatedError, MAX_RECEIVE_ADDRESSES: 100 };
});

// No gateway is built into tests; the scan only hands it on, at its own pace.
const gateway = vi.hoisted(() => ({ info: async () => ({ height: 1 }), txs: vi.fn() }));
vi.mock('./zcashBalances', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  zcashRpcClient: () => ({ info: gateway.info, txs: (...args: unknown[]) => gateway.txs(...args) }),
}));

import { useLiveStore } from './liveStore';
import { ZcashRpcError } from '../services/chain/zcash/rpc';
import { MemoryStorageAdapter, setStorageForTests } from '../services/storage';
import type { NetworkStatus } from '../types/domain';

const ADDR = 'Escanprimary000000000000000000000';
const VECTOR_MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

const netConnected: NetworkStatus = {
  networkId: 'mainnet',
  state: 'connected',
  latencyMs: 5,
  blockHeight: 100,
  serverVersion: 'ElectrumX Evrmore',
  updatedAt: 1_700_000_000_000,
};

/** A full AddressScanResult with sensible defaults, overridable per test. */
function scanResult(over: Partial<{
  scanned: number;
  highestUsedIndex: number;
  addressCountBefore: number;
  addressCountAfter: number;
  changeCountBefore: number;
  changeCountAfter: number;
  legacyCountBefore: number;
  legacyCountAfter: number;
  watchedCountBefore: number;
  watchedCountAfter: number;
  accountsAdded: number;
  changeScanned: number;
  failedReads: number;
  complete: boolean;
  usedFurther: number | null;
}>) {
  return {
    scanned: 20,
    highestUsedIndex: -1,
    addressCountBefore: 1,
    addressCountAfter: 1,
    changeCountBefore: 0,
    changeCountAfter: 0,
    legacyCountBefore: 0,
    legacyCountAfter: 0,
    watchedCountBefore: 0,
    watchedCountAfter: 0,
    accountsAdded: 0,
    changeScanned: 20,
    failedReads: 0,
    complete: true,
    ...over,
  };
}

function addressList(n: number) {
  return Array.from({ length: n }, (_, i) => ({ index: i, address: `${ADDR}-${i}` }));
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
type Deferred = ReturnType<typeof deferred<ReturnType<typeof scanResult>>>;

const state = () => useLiveStore.getState();

beforeEach(() => {
  vi.resetAllMocks();
  hoisted.inUse = 'w1';
  setStorageForTests(new MemoryStorageAdapter());
  hoisted.provider.getNetworkStatus.mockResolvedValue(netConnected);
  hoisted.provider.getAllAssetBalances.mockResolvedValue([]);
  hoisted.provider.getAddressHistory.mockResolvedValue([]);
  useLiveStore.setState({
    phase: 'ready',
    address: ADDR,
    addresses: [{ index: 0, address: ADDR }],
    assets: [],
    txs: [],
    addressScan: { scanning: false, scanned: 0, result: null, error: null },
  });
});

afterEach(() => {
  vi.useRealTimers();
  useLiveStore.setState({
    address: '',
    addresses: [],
    txs: [],
    assets: [],
    addressScan: { scanning: false, scanned: 0, result: null, error: null },
  });
});

describe('liveStore.scanForUsedAddresses', () => {
  it('reports how many addresses it found and reloads them', async () => {
    hoisted.discoverUsedAddresses.mockResolvedValue(
      scanResult({ scanned: 26, highestUsedIndex: 5, addressCountAfter: 6 }),
    );
    hoisted.listAddresses.mockResolvedValue(addressList(6));

    const res = await state().scanForUsedAddresses();

    expect(res).toEqual({ ok: true, found: 5 });
    const s = state();
    expect(s.addressScan.scanning).toBe(false);
    expect(s.addressScan.error).toBeNull();
    expect(s.addressScan.result).toEqual({
      found: 5,
      addressCount: 6,
      complete: true,
      failedReads: 0,
      watched: 0,
      accountsAdded: 0,
    });
    // The newly covered addresses are on screen, and their balances were fetched.
    expect(s.addresses.length).toBe(6);
    await vi.waitFor(() => expect(hoisted.provider.getAllAssetBalances).toHaveBeenCalled());
  });

  // Another wallet of the words was paid at every other address.
  it('reports the used ones as found, not every address it added, and reloads them all', async () => {
    hoisted.discoverUsedAddresses.mockResolvedValue(scanResult({ addressCountAfter: 9, usedFurther: 4 }));
    hoisted.listAddresses.mockResolvedValue(addressList(9));

    await state().scanForUsedAddresses();

    expect(state().addressScan.result).toMatchObject({ found: 4, addressCount: 9 });
    expect(state().addresses.length).toBe(9);
  });

  it('reports "nothing found" without spending a single extra network read', async () => {
    // Nothing grew, so the wallet derives exactly the addresses it already had:
    // re-reading them would be pure load on the server for no new information.
    hoisted.discoverUsedAddresses.mockResolvedValue(scanResult({ highestUsedIndex: 0 }));

    const res = await state().scanForUsedAddresses();

    expect(res).toEqual({ ok: true, found: 0 });
    expect(state().addressScan.result).toEqual({
      found: 0,
      addressCount: 1,
      complete: true,
      failedReads: 0,
      watched: 0,
      accountsAdded: 0,
    });
    expect(hoisted.listAddresses).not.toHaveBeenCalled();
    expect(hoisted.provider.getAllAssetBalances).not.toHaveBeenCalled();
  });

  it('gives a Zcash scan the gateway it asks, at the pace that gateway lets through', async () => {
    hoisted.family.mockReturnValue('zcash');
    hoisted.discoverUsedAddresses.mockResolvedValue(scanResult({}));
    await state().scanForUsedAddresses();
    const handed = hoisted.discoverUsedAddresses.mock.calls[0][0].zcash;
    expect(handed.info).toBe(gateway.info);
    // "Asked too often" is waited out, not passed on to the scan.
    vi.useFakeTimers();
    gateway.txs.mockRejectedValueOnce(new ZcashRpcError('http', 'busy', 429)).mockResolvedValue({ txs: [] });
    const answered = expect(handed.txs('t1', 1, 2)).resolves.toEqual({ txs: [] });
    await vi.runAllTimersAsync();
    await answered;
  });

  it('exposes live progress while the scan runs', async () => {
    const gate = deferred<ReturnType<typeof scanResult>>();
    hoisted.discoverUsedAddresses.mockImplementation(
      (opts: { onProgress?: (p: { scanned: number; highestUsedIndex: number }) => void }) => {
        opts.onProgress?.({ scanned: 1, highestUsedIndex: 0 });
        opts.onProgress?.({ scanned: 7, highestUsedIndex: 0 });
        return gate.promise;
      },
    );

    const pending = state().scanForUsedAddresses();
    await vi.waitFor(() => expect(state().addressScan.scanned).toBe(7));
    expect(state().addressScan.scanning).toBe(true);
    expect(state().addressScan.result).toBeNull();

    gate.resolve(scanResult({ scanned: 21, highestUsedIndex: 0 }));
    await pending;
    expect(state().addressScan.scanning).toBe(false);
    expect(state().addressScan.scanned).toBe(21);
  });

  it("reads the balance again as soon as the account's own addresses are in, the scan still running", async () => {
    const gate = deferred<ReturnType<typeof scanResult>>();
    let ownIn = () => {};
    hoisted.listAddresses.mockResolvedValue(addressList(3));
    hoisted.discoverUsedAddresses.mockImplementation((opts: { onOwnAddresses: () => void }) => {
      ownIn = opts.onOwnAddresses;
      return gate.promise;
    });

    const run = state().scanForUsedAddresses();
    ownIn();

    await vi.waitFor(() => expect(hoisted.provider.getAllAssetBalances).toHaveBeenCalled());
    expect(state().addresses).toHaveLength(3);
    expect(state().addressScan.scanning).toBe(true);
    // A scan the screen no longer waits for reloads nothing.
    state().lock();
    hoisted.listAddresses.mockClear();
    ownIn();
    expect(hoisted.listAddresses).not.toHaveBeenCalled();
    gate.resolve(scanResult({}));
    await run;
  });

  it('surfaces a PARTIAL result so the UI can say the answer is a lower bound', async () => {
    hoisted.discoverUsedAddresses.mockResolvedValue(
      scanResult({ scanned: 42, highestUsedIndex: -1, failedReads: 3, complete: false }),
    );

    await state().scanForUsedAddresses();

    expect(state().addressScan.result).toEqual({
      found: 0,
      addressCount: 1,
      complete: false,
      failedReads: 3,
      watched: 0,
      accountsAdded: 0,
    });
  });

  it('fails cleanly on a locked wallet and never leaves the flag stuck', async () => {
    hoisted.discoverUsedAddresses.mockRejectedValue(new Error('Live wallet is locked'));

    const res = await state().scanForUsedAddresses();

    expect(res).toEqual({ ok: false, error: 'Unlock this wallet before scanning.' });
    expect(state().addressScan.scanning).toBe(false);
    expect(state().addressScan.error).toBe('Unlock this wallet before scanning.');
    expect(state().addressScan.result).toBeNull();
  });

  // Each of these puts another screen up, and the scan it interrupted still ends.
  const answers = (scan: Deferred) => scan.resolve(scanResult({ addressCountAfter: 6, accountsAdded: 2 }));
  it.each([
    ['a lock', () => state().lock(), (scan: Deferred) => scan.reject(new Error('Live wallet is locked'))],
    ['a switch to another wallet', () => state().switchWallet('w2'), answers],
    ['a new wallet', () => state().createWallet('pw', undefined, 'mainnet'), answers],
    ['an imported private key', () => state().importPrivateKeyWallet('key', 'pw'), answers],
  ])('shows nothing of a scan that ends after %s', async (_, leave, end) => {
    hoisted.create.mockResolvedValue({ mnemonic: VECTOR_MNEMONIC });
    const answer = deferred<ReturnType<typeof scanResult>>();
    let progress!: (p: { scanned: number }) => void;
    hoisted.discoverUsedAddresses.mockImplementation((opts: { onProgress: typeof progress }) => {
      progress = opts.onProgress;
      return answer.promise;
    });
    const scan = state().scanForUsedAddresses();

    await leave();
    progress({ scanned: 7 });
    end(answer);
    await scan;

    expect(state().addressScan).toEqual({ scanning: false, scanned: 0, result: null, error: null });
  });

  it('refuses a second scan while one is running', async () => {
    const gate = deferred<ReturnType<typeof scanResult>>();
    hoisted.discoverUsedAddresses.mockReturnValue(gate.promise);

    const first = state().scanForUsedAddresses();
    const second = await state().scanForUsedAddresses();

    expect(second.ok).toBe(false);
    expect(hoisted.discoverUsedAddresses).toHaveBeenCalledTimes(1);

    gate.resolve(scanResult({}));
    await first;
  });
});

describe('liveStore — when the scan runs by itself', () => {
  it('scans ONCE after a seed IMPORT (the case the limitation describes)', async () => {
    hoisted.importSeed.mockResolvedValue(undefined);
    hoisted.listAddresses.mockResolvedValue(addressList(1));
    hoisted.discoverUsedAddresses.mockResolvedValue(scanResult({ highestUsedIndex: 0 }));

    await state().importWallet(VECTOR_MNEMONIC, 'pw');

    await vi.waitFor(() => expect(hoisted.discoverUsedAddresses).toHaveBeenCalledTimes(1));
  });

  // The claim is what says Syncing and shows no amount (AddressScanState.owed, firstLoad.ts).
  it('claims after a seed IMPORT until the scan has ended, as an open does', async () => {
    hoisted.importSeed.mockResolvedValue(undefined);
    hoisted.listAddresses.mockResolvedValue(addressList(1));
    let end = (_: ReturnType<typeof scanResult>) => {};
    hoisted.discoverUsedAddresses.mockReturnValue(new Promise((resolve) => (end = resolve)));

    await state().importWallet(VECTOR_MNEMONIC, 'pw');

    expect(state().addressScan.owed).toBeDefined();
    await vi.waitFor(() => expect(hoisted.discoverUsedAddresses).toHaveBeenCalledTimes(1));
    expect(state().addressScan.owed).toBeDefined();
    end(scanResult({ highestUsedIndex: 0 }));
    await vi.waitFor(() => expect(state().addressScan.owed).toBeUndefined());
  });

  it.each(['evm:base', 'neb:mainnet'] as const)('claims nothing for an account of one address (%s)', async (network) => {
    const { refresh, discoverEvmAccounts } = state();
    useLiveStore.setState({ refresh: async () => {}, discoverEvmAccounts: async () => ({ ok: true, added: 0 }) });
    hoisted.family.mockReturnValue(network === 'neb:mainnet' ? 'neb' : 'evm');
    hoisted.importSeed.mockResolvedValue(undefined);
    hoisted.listAddresses.mockResolvedValue(addressList(1));

    await state().importWallet(VECTOR_MNEMONIC, 'pw', undefined, network);

    expect(state().addressScan.owed).toBeUndefined();
    useLiveStore.setState({ refresh, discoverEvmAccounts });
  });

  it.each([
    ['mainnet', 'utxo'],
    ['evm:base', 'evm'],
  ] as const)('looks for no more and claims nothing after a KEY import (%s)', async (network, family) => {
    const { refresh, discoverEvmAccounts } = state();
    const read = vi.fn(async () => {});
    const accounts = vi.fn(async () => ({ ok: true, added: 0 }));
    useLiveStore.setState({ refresh: read, discoverEvmAccounts: accounts });
    hoisted.family.mockReturnValue(family);
    hoisted.listAddresses.mockResolvedValue(addressList(1));

    await state().importPrivateKeyWallet('key', 'pw', undefined, network);

    expect(state().addressScan.owed).toBeUndefined();
    await vi.waitFor(() => expect(read).toHaveBeenCalled());
    await new Promise((done) => setTimeout(done, 0));
    expect(hoisted.discoverUsedAddresses).not.toHaveBeenCalled();
    expect(accounts).not.toHaveBeenCalled();
    useLiveStore.setState({ refresh, discoverEvmAccounts });
  });

  it('does NOT scan after CREATE — a freshly generated seed has no history to find', async () => {
    hoisted.create.mockResolvedValue({ mnemonic: VECTOR_MNEMONIC });
    hoisted.listAddresses.mockResolvedValue(addressList(1));

    await state().createWallet('pw', undefined, 'mainnet');
    // Let the fire-and-forget loadAddresses -> refresh chain settle.
    await vi.waitFor(() => expect(hoisted.provider.getAllAssetBalances).toHaveBeenCalled());

    expect(hoisted.discoverUsedAddresses).not.toHaveBeenCalled();
  });

  // X Coin's desktop wallet moves the lottery to the next key of the same
  // phrase after a restart, so rewards can land on an address this wallet has
  // not derived, long after the import. Found on a real wallet 2026-11-18.
  it('scans again on every UNLOCK of an X Coin wallet', async () => {
    hoisted.network.mockReturnValue('xfer-mainnet');
    hoisted.unlock.mockResolvedValue(true);
    hoisted.needsWiderScan.mockResolvedValue(false);
    hoisted.listAddresses.mockResolvedValue(addressList(4));
    hoisted.discoverUsedAddresses.mockResolvedValue(
      scanResult({ highestUsedIndex: 4, addressCountBefore: 4, addressCountAfter: 5 }),
    );

    expect(await state().unlock('pw')).toBe(true);
    await vi.waitFor(() => expect(hoisted.discoverUsedAddresses).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(state().addressScan.result?.found).toBe(1));
    // The balance known so far was read BEFORE the scan started.
    expect(hoisted.provider.getAllAssetBalances.mock.invocationCallOrder[0]).toBeLessThan(
      hoisted.discoverUsedAddresses.mock.invocationCallOrder[0],
    );

    expect(await state().unlock('pw')).toBe(true);
    await vi.waitFor(() => expect(hoisted.discoverUsedAddresses).toHaveBeenCalledTimes(2));
    // A repeat scan asks for no further accounts.
    expect(hoisted.discoverUsedAddresses.mock.calls[0][0]).toMatchObject({ accounts: false });
  });

  // A wallet imported before the scan looked at legacy addresses finds them by
  // itself: the service owes that scan until one has had every answer.
  it('runs the owed wider scan on UNLOCK, and counts what it found there', async () => {
    hoisted.network.mockReturnValue('bitcoin-mainnet');
    hoisted.unlock.mockResolvedValue(true);
    hoisted.needsWiderScan.mockResolvedValue(true);
    hoisted.listAddresses.mockResolvedValue(addressList(1));
    // The accounts it makes are there to list only once it has answered.
    hoisted.discoverUsedAddresses.mockImplementation(async () => {
      hoisted.listWallets.mockReturnValue([{ id: 'w1' }, { id: 'w2' }]);
      return scanResult({ legacyCountAfter: 2, watchedCountAfter: 1, accountsAdded: 3 });
    });

    expect(await state().unlock('pw')).toBe(true);

    await vi.waitFor(() => expect(state().addressScan.result?.found).toBe(2));
    expect(state().addressScan.result).toMatchObject({ watched: 1, accountsAdded: 3 });
    expect(hoisted.discoverUsedAddresses).toHaveBeenCalledTimes(1);
    // The one-time scan is the one that looks for further accounts. Running by
    // itself, it goes on from what a cut one was answered, and no removed
    // account comes back.
    expect(hoisted.discoverUsedAddresses.mock.calls[0][0]).toMatchObject({ accounts: true, byItself: true });
    // The accounts it made are read into the switcher.
    await vi.waitFor(() => expect(state().wallets).toHaveLength(2));
  });

  // Two more ways a wallet comes to be open, neither through the lock screen.
  it.each([
    ['a switch that keeps the words open', () => state().switchWallet('w2')],
    ['Zcash is added to the words', () => state().enableChain('zec:mainnet', '')],
  ])('runs the owed scan after %s', async (_, open) => {
    useLiveStore.setState({ wallets: [{ id: 'w1', name: 'Wallet 1', kind: 'seed', passwordless: true } as never], activeWalletId: 'w1' });
    hoisted.needsWiderScan.mockResolvedValue(true);
    hoisted.listAddresses.mockResolvedValue(addressList(1));
    hoisted.discoverUsedAddresses.mockResolvedValue(scanResult({}));

    await open();

    await vi.waitFor(() => expect(hoisted.discoverUsedAddresses).toHaveBeenCalledTimes(1));
  });

  // Zcash added while the unlock's first read is still out: what the unlock owed was of the wallet left.
  it('does not start an unlock’s owed scan on a wallet added before its first read ended', async () => {
    hoisted.unlock.mockResolvedValue(true);
    hoisted.needsWiderScan.mockResolvedValue(true);
    hoisted.listWallets.mockReturnValue([{ id: 'w1', name: 'Wallet 1', kind: 'seed', passwordless: true }]);
    hoisted.listAddresses.mockResolvedValue(addressList(1));
    hoisted.discoverUsedAddresses.mockResolvedValue(scanResult({}));
    const { refresh, loadWalletAssets } = state();
    const firstRead = deferred<void>();
    const landing = deferred<void>();
    const read = vi.fn(async () => {}).mockReturnValueOnce(firstRead.promise);
    const lists = vi.fn(() => landing.promise);
    useLiveStore.setState({ refresh: read, loadWalletAssets: lists });
    try {
      expect(await state().unlock('pw')).toBe(true);
      await vi.waitFor(() => expect(read).toHaveBeenCalled());
      const added = state().enableChain('zec:mainnet', '');
      // The added wallet is on screen, its lists still loading.
      await vi.waitFor(() => expect(lists).toHaveBeenCalledTimes(2));
      firstRead.resolve();
      await new Promise((r) => setTimeout(r, 20));
      expect(hoisted.discoverUsedAddresses).not.toHaveBeenCalled();

      // Its own open still looks.
      landing.resolve();
      expect(await added).toEqual({ ok: true });
      await vi.waitFor(() => expect(hoisted.discoverUsedAddresses).toHaveBeenCalledTimes(1));
    } finally {
      useLiveStore.setState({ refresh, loadWalletAssets });
    }
  });

  it('does NOT scan on unlock on a chain whose rewards go to a chosen address', async () => {
    hoisted.unlock.mockResolvedValue(true);
    hoisted.listAddresses.mockResolvedValue(addressList(1));

    expect(await state().unlock('pw')).toBe(true);
    await vi.waitFor(() => expect(hoisted.provider.getAllAssetBalances).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));

    expect(hoisted.discoverUsedAddresses).not.toHaveBeenCalled();
  });

  it('does not scan when the password was wrong', async () => {
    hoisted.network.mockReturnValue('xfer-mainnet');
    hoisted.unlock.mockResolvedValue(false);

    expect(await state().unlock('nope')).toBe(false);
    await new Promise((r) => setTimeout(r, 20));

    expect(hoisted.discoverUsedAddresses).not.toHaveBeenCalled();
  });
});
