/**
 * @vitest-environment jsdom
 *
 * The open app's side of the alerts, with a stand-in for the phone: the real
 * store and wallet service, a real stored wallet record, nothing from the network.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NativeAlerts } from '../../platform/types';
import { EVRMORE_MAINNET } from '../chain/chainParams';
import type { LiveTransaction } from '../chain/electrumProvider';
import { addressToElectrumScripthash, privateKeyToDerived } from '../chain/keys';
import type { WalletEntry, WalletSummary } from '../chain/liveWallet';
import { electrumServersStorageKey } from '../chain/network';
import { getStorage, MemoryStorageAdapter, setStorageForTests } from '../storage';
import { mergeBalanceRows } from '../../store/balanceCache';
import { loadEvmChainInfos } from '../../store/evmChains';
import { runCheck, type CheckState, type Servers } from './run';
import { makeTx, Server } from './testing/electrum';
import type { Watch } from './watch';
import type { Alert } from './words';

const native = vi.hoisted(() => ({ alerts: null as unknown }));

vi.mock('#platform-native', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  get nativeAlerts() {
    return native.alerts as NativeAlerts | null;
  },
}));
// The test config leaves this engine out; an EVM wallet needs it.
vi.mock('../chain/engine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../chain/engine')>()),
  loadEvmModules: async () => import('../chain/evm'),
}));
vi.mock('../gateway', () => ({
  GATEWAY_URL: 'https://gw.test',
  HAS_GATEWAY: true,
  GATEWAY_CLIENT_TOKEN: 'sgw_test',
  gatewayUrl: () => 'https://gw.test',
  gatewayHeaders: () => ({ 'X-Satori-Client': 'sgw_test' }),
}));

// The store's wallet service owns a real Electrum client: a socket that
// refuses to open keeps it off the network.
class NoNetWebSocket {
  static readonly OPEN = 1;
  constructor() {
    throw new Error('no network in unit tests');
  }
}

// Published test phrase and key: never funded here.
const PHRASE = 'test test test test test test test test test test test junk';
const KEY_HEX = '0c28fca386c7a227600b2fe50b7cae11ec86d3bf1fbe471be89827e19d72aa1d';
const PW = 'password-one';

type Store = typeof import('../../store/liveStore');
type State = ReturnType<Store['useLiveStore']['getState']>;
let store: Store;
let app: typeof import('./app');
let summaries: WalletSummary[];
let record: { wallets: WalletEntry[] };
const named = (name: string) => summaries.find((w) => w.name === name)!;

/** A phone: keeps the watch and what was shown, as the shell does. */
function phone() {
  const kept = { watch: null as string | null, keys: [] as string[], shown: {} as Record<string, string> };
  let writing = 0;
  const alerts = {
    most: 0,
    /** While set, the phone takes no write until it ends. */
    slow: null as Promise<void> | null,
    watch: vi.fn(async (json: string, keys: string[]) => {
      alerts.most = Math.max(alerts.most, ++writing);
      await (alerts.slow ?? new Promise((r) => setTimeout(r, 0)));
      writing--;
      kept.watch = json;
      kept.keys = keys;
    }),
    watching: vi.fn(async () => kept.watch),
    shown: vi.fn(async (key: string, json: string) => {
      kept.shown[key] = json;
    }),
  };
  native.alerts = alerts;
  const watch = () => JSON.parse(kept.watch!) as Watch;
  return { kept, alerts, watch, account: (w: WalletSummary) => watch().accounts.filter((a) => a.walletId === w.id) };
}

let visibility = 'visible';
let leave = () => {};
/** The app open at a wallet, its Home in front. */
function at(wallet: WalletSummary, extra: Partial<State> = {}) {
  store.useLiveStore.setState({
    phase: 'ready',
    syncing: 'idle',
    wallets: summaries,
    activeWalletId: wallet.id,
    address: wallet.address,
    addresses: [{ index: 0, address: wallet.address }],
    txs: [],
    assets: [],
    network: null,
    lastSyncAt: null,
    offline: false,
    hideBalances: false,
    hiddenChains: [],
    evm: { chains: [], activeChainKey: null },
    evmTokens: { tracked: [], discovered: [] },
    ...extra,
  });
}
const join = () => {
  leave = app.joinAlerts();
  app.inFront('assets');
};
const row = (txid: string, extra: Partial<LiveTransaction> = {}): LiveTransaction => ({
  txid,
  asset: 'EVR',
  direction: 'in',
  amount: 1,
  feeEvr: 0,
  status: 'confirmed',
  blockHeight: 100,
  timestamp: 0,
  counterparty: '',
  ...extra,
});
const connected = (blockHeight: number): Partial<State> => ({
  network: { networkId: 'mainnet', state: 'connected', latencyMs: 0, blockHeight, serverVersion: '', updatedAt: 0 },
  lastSyncAt: 1,
});
const id = (n: number) => n.toString(16).padStart(64, '0');
const keyOf = (w: WalletSummary, chain = w.network) => `${w.id}:${chain}`;

beforeAll(async () => {
  (globalThis as { WebSocket?: unknown }).WebSocket = NoNetWebSocket;
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  setStorageForTests(new MemoryStorageAdapter());
  store = await import('../../store/liveStore');
  app = await import('./app');
  const svc = store.liveService();
  await svc.import(PHRASE, PW, 'mainnet', 'Savings');
  const source = (await svc.listWallets())[0].id;
  await svc.importPrivateKey(KEY_HEX, PW, 'mainnet', 'Key');
  await svc.import(PHRASE, PW, 'mainnet', 'Coins', '', { family: 'evm' });
  await svc.switchWallet(source);
  await svc.unlock(PW);
  await svc.addSubstrateAccount(source, PW, 'Tao');
  // Last, so that it is the one open in the service: the wallet whose block
  // rewards are paid to a bare key.
  await svc.import(PHRASE, PW, 'xfer-mainnet', 'Miner');
  await svc.switchWallet(named0(await svc.listWallets(), 'Miner').id);
  await svc.unlock(PW);
  summaries = await svc.listWallets();
  record = (await getStorage().get<{ wallets: WalletEntry[] }>('liveWallets'))!;
}, 120_000);
const named0 = (list: WalletSummary[], name: string) => list.find((w) => w.name === name)!;

beforeEach(() => {
  visibility = 'visible';
});

afterEach(async () => {
  leave();
  leave = () => {};
  app.inFront(null);
  await app.writeWatch();
  native.alerts = null;
});

describe('writeWatch: what the check is to look at', () => {
  it('hands the shell every wallet, with addresses and nothing of a vault', async () => {
    const p = phone();
    at(named('Savings'));
    await getStorage().set(`pinnedAssets:${named('Savings').id}`, ['SATORI']);
    const read = vi.spyOn(getStorage(), 'get');
    await app.writeWatch();
    // The sealed record of the wallets is not opened for it.
    const keys = read.mock.calls.map(([key]) => key);
    read.mockRestore();
    expect(keys).toContain(`pinnedAssets:${named('Savings').id}`);
    expect(keys).not.toContain('liveWallets');
    expect(p.kept.keys).toEqual(p.watch().accounts.map((a) => a.key));
    expect(p.kept.keys).toEqual(expect.arrayContaining([keyOf(named('Savings')), keyOf(named('Key')), keyOf(named('Tao')), keyOf(named('Miner'))]));
    const stored = JSON.stringify(record);
    expect(stored).toContain('ciphertext');
    for (const word of ['vault', 'ciphertext', 'salt', '"iv"', 'kdf', 'mnemonic', 'password', PHRASE, PW, KEY_HEX, 'seedGroup']) {
      expect(p.kept.watch).not.toContain(word);
    }
    const strings = (v: unknown): string[] =>
      typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : [];
    for (const w of record.wallets) for (const secret of strings(w.vault)) if (secret.length > 8) expect(p.kept.watch).not.toContain(secret);
  });

  it('is written only when it differs from what the shell keeps', async () => {
    const p = phone();
    at(named('Savings'));
    await app.writeWatch();
    await app.writeWatch();
    expect(p.alerts.watch).toHaveBeenCalledTimes(1);
    // The shell kept nothing (the switch was off): it is written again.
    p.kept.watch = null;
    await app.writeWatch();
    expect(p.alerts.watch).toHaveBeenCalledTimes(2);
  });

  it('follows the app: hidden balances reach it, one write at a time, and changes in a row end with the last', async () => {
    const p = phone();
    at(named('Savings'));
    join();
    // Nothing here asks for the watch: the app writes it by itself.
    await vi.waitFor(() => expect(p.watch().hideBalances).toBe(false));
    store.useLiveStore.setState({ hideBalances: true });
    await vi.waitFor(() => expect(p.watch().hideBalances).toBe(true));
    // Changes that come while the phone is still taking one wait for it, and the last one stays.
    let taken = () => {};
    p.alerts.slow = new Promise((r) => (taken = r));
    store.useLiveStore.setState({ hideBalances: false });
    await vi.waitFor(() => expect(p.alerts.watch).toHaveBeenCalledTimes(3));
    store.useLiveStore.setState({ hideBalances: true });
    store.useLiveStore.setState({ hideBalances: false });
    store.useLiveStore.setState({ hideBalances: true });
    await new Promise((r) => setTimeout(r, 5));
    expect(p.alerts.watch).toHaveBeenCalledTimes(3);
    p.alerts.slow = null;
    taken();
    await vi.waitFor(() => expect(p.alerts.watch).toHaveBeenCalledTimes(4));
    await vi.waitFor(() => expect(p.watch().hideBalances).toBe(true));
    expect(p.alerts.most).toBe(1);
  });

  it('a change that comes just as a write ends is written by the time its own call answers', async () => {
    const p = phone();
    at(named('Savings'));
    await app.writeWatch();
    for (let turns = 0; turns < 12; turns++) {
      const hide = !store.useLiveStore.getState().hideBalances;
      let late: Promise<void> | undefined;
      p.alerts.watch.mockImplementationOnce(async (json: string, keys: string[]) => {
        p.kept.watch = json;
        p.kept.keys = keys;
        // A second change, a few turns of the page after the phone took the first.
        void (async () => {
          for (let i = 0; i < turns; i++) await null;
          store.useLiveStore.setState({ hideBalances: !hide });
          late = app.writeWatch();
        })();
      });
      store.useLiveStore.setState({ hideBalances: hide });
      await app.writeWatch();
      await vi.waitFor(() => expect(late).toBeDefined());
      await late;
      expect(p.watch().hideBalances, `${turns} turns after`).toBe(!hide);
    }
  });

  it('a wallet removed leaves the watch', async () => {
    const p = phone();
    at(named('Savings'));
    await app.writeWatch();
    expect(p.account(named('Key'))).toHaveLength(1);
    store.useLiveStore.setState({ wallets: summaries.filter((w) => w.id !== named('Key').id) });
    await app.writeWatch();
    expect(p.account(named('Key'))).toHaveLength(0);
    expect(p.kept.keys).not.toContain(keyOf(named('Key')));
  });

  it('keeps the watch while the app has no list of wallets, and empties it when the app says there is none', async () => {
    const p = phone();
    at(named('Savings'));
    await app.writeWatch();
    const before = p.kept.watch;
    // The app starts with an empty list and fills it before it leaves the start.
    store.useLiveStore.setState({ phase: 'boot', wallets: [] });
    await app.writeWatch();
    // A list that could not be read leaves a locked app with none.
    store.useLiveStore.setState({ phase: 'locked' });
    await app.writeWatch();
    store.useLiveStore.setState({ phase: 'onboarding', error: 'the store gave no answer' });
    await app.writeWatch();
    expect(p.kept.watch).toBe(before);
    expect(p.alerts.watch).toHaveBeenCalledTimes(1);
    // The last wallet removed: nothing is left to watch.
    store.useLiveStore.setState({ phase: 'onboarding', error: null, activeWalletId: null });
    await app.writeWatch();
    expect(p.watch().accounts).toEqual([]);
    expect(p.kept.keys).toEqual([]);
  });

  it('watches a Zcash wallet at every address its entry in the list of wallets names', async () => {
    const p = phone();
    const zec = { ...named('Savings'), id: 'zec', name: 'Zec', family: 'zcash' as const, zcashWatch: ['t1first', 't1more'] };
    at(named('Savings'), { wallets: [...summaries, zec] });
    await app.writeWatch();
    expect(p.account(zec)[0]).toMatchObject({ kind: 'zcash', addresses: ['t1first', 't1more'] });
  });

  it('watches an EVM account on every chain the person has not hidden', async () => {
    const p = phone();
    const every = (await loadEvmChainInfos()).map((c) => c.key);
    expect(every).toEqual(expect.arrayContaining(['base', 'bsc']));
    at(named('Coins'));
    await app.writeWatch();
    expect(p.account(named('Coins')).map((a) => a.chain)).toEqual(every);
    store.useLiveStore.setState({ hiddenChains: ['evm:bsc'] });
    await app.writeWatch();
    expect(p.account(named('Coins')).map((a) => a.chain)).toEqual(every.filter((key) => key !== 'bsc'));
  });

  it('writes nothing while the app starts, whatever of it lands first: no account leaves the watch for a moment', async () => {
    const p = phone();
    const coins = named('Coins');
    const chains = await loadEvmChainInfos();
    at(coins, { hideBalances: true, evm: { chains, activeChainKey: 'base' } });
    await app.writeWatch();
    const before = p.kept.keys;
    expect(before).toEqual(expect.arrayContaining([keyOf(coins, 'base'), keyOf(coins, 'bsc'), keyOf(named('Savings'))]));
    // The app starts again: nothing of it is loaded yet.
    store.useLiveStore.setState({ phase: 'boot', wallets: [], activeWalletId: null, addresses: [], hideBalances: false, evm: { chains: [], activeChainKey: null } });
    join();
    // The wallets land before the settings, and the start ends before the chains are there.
    store.useLiveStore.setState({ wallets: summaries, activeWalletId: coins.id });
    await app.writeWatch();
    store.useLiveStore.setState({ hideBalances: true });
    await app.writeWatch();
    store.useLiveStore.setState({ phase: 'locked' });
    await app.writeWatch();
    store.useLiveStore.setState({ evm: { chains, activeChainKey: 'base' } });
    await app.writeWatch();
    for (const [, keys] of p.alerts.watch.mock.calls) expect(keys).toEqual(expect.arrayContaining(before));
    expect(p.alerts.watch).toHaveBeenCalledTimes(1);
  });

  it('adds the addresses of the open wallet, and only to their own wallet', async () => {
    const p = phone();
    const savings = named('Savings');
    at(savings, { addresses: [{ index: 0, address: savings.address }, { index: 1, address: 'Esecond' }] });
    await app.writeWatch();
    expect(p.account(savings)[0].addresses).toEqual([savings.address, 'Esecond']);
    // Locked, the wallet keeps what was learned while it was open.
    store.useLiveStore.setState({ phase: 'locked', addresses: [] });
    await app.writeWatch();
    expect(p.account(savings)[0].addresses).toEqual([savings.address, 'Esecond']);
    // In the middle of a change of wallet the store names one wallet and lists
    // the addresses of another: they are not given to the first.
    const q = phone();
    at(savings, { addresses: [{ index: 0, address: named('Key').address }, { index: 1, address: 'Eother' }] });
    await app.writeWatch();
    expect(q.account(savings)[0].addresses).toEqual([savings.address]);
    expect(q.account(named('Key'))[0].addresses).toEqual([named('Key').address]);
  });

  it("takes the person's own servers, the assets they added or removed, and their tokens", async () => {
    const p = phone();
    const savings = named('Savings');
    const coins = named('Coins');
    const token = (symbol: string, trusted?: boolean) => ({ address: `0x${symbol}`, symbol, decimals: 6, ...(trusted === undefined ? {} : { trusted }) });
    await getStorage().set(electrumServersStorageKey('mainnet'), ['wss://own.example:50004']);
    await getStorage().set(`pinnedAssets:${savings.id}`, ['MINE']);
    await getStorage().set(`hiddenAssets:${savings.id}`, ['JUNK']);
    await getStorage().set(`evmTokens:${coins.id}:base`, [token('ADDED')]);
    // A found token is vouched for only under the rule in force.
    await getStorage().set(`evmDiscovered:${coins.id}:base`, [{ ...token('GOOD', true), trustRule: store.TOKEN_TRUST_RULE }, token('OLD', true), token('SPAM', false)]);
    at(savings, { evm: { chains: [{ key: 'base' }] as State['evm']['chains'], activeChainKey: null } });
    await app.writeWatch();
    expect(p.account(savings)[0]).toMatchObject({ servers: ['wss://own.example:50004'], named: ['MINE'], hidden: ['JUNK'] });
    expect(p.account(named('Key'))[0].servers).toEqual(['wss://own.example:50004']);
    expect(p.account(named('Key'))[0].named).toBeUndefined();
    expect(p.account(named('Miner'))[0].servers).toBeUndefined();
    expect(p.account(coins).find((a) => a.chain === 'base')!.tokens!.map((t) => t.symbol)).toEqual(['ADDED', 'GOOD']);
    await getStorage().remove(electrumServersStorageKey('mainnet'));
  });

  it('watches the block rewards of an open wallet whose chain pays them to a bare key', async () => {
    const p = phone();
    const miner = named('Miner');
    // The open wallet derives its keys in the service, which hands each public key to the reader.
    expect(store.liveService().getAddress(0)).toBe(miner.address);
    at(miner);
    await app.writeWatch();
    const [account] = p.account(miner);
    expect(account.rewardScripthashes).toHaveLength(1);
    expect(account.rewardScripthashes![0]).toMatch(/^[0-9a-f]{64}$/);
    expect(account.rewardScripthashes![0]).not.toBe(addressToElectrumScripthash(miner.address));
    // No other chain has them.
    expect(p.account(named('Savings'))[0].rewardScripthashes).toBeUndefined();
  });

  it('calls nothing where there is no phone', async () => {
    const p = phone();
    native.alerts = null;
    at(named('Savings'), { txs: [row(id(1))] });
    join();
    store.useLiveStore.setState({ hideBalances: true, txs: [row(id(2))] });
    await app.writeWatch();
    expect(p.alerts.watching).not.toHaveBeenCalled();
    expect(p.alerts.watch).not.toHaveBeenCalled();
    expect(p.alerts.shown).not.toHaveBeenCalled();
  });
});

describe('what the app has shown the person', () => {
  const shownOf = (p: ReturnType<typeof phone>, key: string) => (p.kept.shown[key] ? JSON.parse(p.kept.shown[key]) : undefined);

  it('notes the payments on the screen: pending first, then the newest, no more than 200', async () => {
    const p = phone();
    const savings = named('Savings');
    at(savings);
    join();
    expect(p.alerts.shown).not.toHaveBeenCalled();
    const many = Array.from({ length: 250 }, (_, i) => row(id(1000 + i), { blockHeight: 1000 + i }));
    const txs = [
      row(id(1), { blockHeight: 50 }),
      row(id(2), { direction: 'out', blockHeight: 5000 }),
      ...many,
      row(id(3), { status: 'pending', blockHeight: undefined }),
      row(id(1249), { asset: 'SATORI', blockHeight: 1249 }),
    ];
    store.useLiveStore.setState({ txs });
    const { txids } = shownOf(p, keyOf(savings));
    expect(Object.keys(p.kept.shown)).toEqual([keyOf(savings)]);
    expect(txids).toHaveLength(200);
    expect(txids.slice(0, 3)).toEqual([id(3), id(1249), id(1248)]);
    expect(txids).not.toContain(id(2));
    expect(txids).not.toContain(id(1));
    // The same rows again are not written again.
    store.useLiveStore.setState({ txs: [...txs] });
    expect(p.alerts.shown).toHaveBeenCalledTimes(1);
  });

  it('notes nothing behind the lock, during a change of wallet, or while the app is not in front', async () => {
    const p = phone();
    at(named('Savings'));
    join();
    store.useLiveStore.setState({ phase: 'locked', txs: [row(id(1))] });
    store.useLiveStore.setState({ phase: 'ready', syncing: 'switching', txs: [row(id(2))] });
    visibility = 'hidden';
    store.useLiveStore.setState({ syncing: 'idle', txs: [row(id(3))] });
    expect(p.alerts.shown).not.toHaveBeenCalled();
    visibility = 'visible';
    store.useLiveStore.setState({ txs: [row(id(4))] });
    expect(shownOf(p, keyOf(named('Savings')))).toEqual({ txids: [id(4)] });
  });

  it('notes only while Home is the screen in front: nothing from Settings, and at once when back', async () => {
    const p = phone();
    const savings = named('Savings');
    at(savings);
    join();
    app.inFront(null);
    store.useLiveStore.setState({ txs: [row(id(1))] });
    expect(p.alerts.shown).not.toHaveBeenCalled();
    app.inFront('network');
    expect(p.alerts.shown).not.toHaveBeenCalled();
    app.inFront('assets');
    expect(shownOf(p, keyOf(savings))).toEqual({ txids: [id(1)] });
  });

  it('counts hidden balances as not shown, and payment rows only where they are listed', async () => {
    const p = phone();
    const savings = named('Savings');
    const coins = named('Coins');
    // Dots where the balance would be: no rise was seen.
    at(savings, { hideBalances: true, txs: [row(id(1))] });
    join();
    expect(p.alerts.shown).not.toHaveBeenCalled();
    // The list of payments was in front: its rows count.
    app.inFront('activity');
    expect(shownOf(p, keyOf(savings))).toEqual({ txids: [id(1)] });
    // A wallet read by its balances has nothing to note while they are dots.
    app.inFront('assets');
    const native = { name: 'ETH', amountBase: 5n, scale: 18, decimals: 18, isNative: true };
    at(coins, { hideBalances: true, evm: { chains: [{ key: 'base', defaultTokens: [] }] as never, activeChainKey: 'base' }, assets: [native], ...connected(10) });
    expect(p.kept.shown[keyOf(coins, 'base')]).toBeUndefined();
    store.useLiveStore.setState({ hideBalances: false });
    expect(shownOf(p, keyOf(coins, 'base'))).toEqual({ block: 10, balances: [{ asset: '', base: '5' }] });
  });

  it('notes the balances of an EVM account with their block, a token only when its symbol names one contract', async () => {
    const p = phone();
    const coins = named('Coins');
    const contract = (n: number) => `0x${n.toString(16).toUpperCase().padStart(40, 'A')}`;
    const token = (n: number, symbol: string, trusted?: boolean) => ({ address: contract(n), symbol, decimals: 6, ...(trusted === undefined ? {} : { trusted }) });
    const balance = (name: string, amountBase: bigint, isNative = false) => ({ name, amountBase, scale: 6, decimals: 6, isNative });
    const state: Partial<State> = {
      evm: { chains: [{ key: 'base', defaultTokens: [token(1, 'USDC')] }] as never, activeChainKey: 'base' },
      evmTokens: { tracked: [token(2, 'MINE'), token(3, 'TWIN')], discovered: [token(4, 'TWIN', true), token(5, 'SPAM', false)] } as never,
    };
    const rows = () => [balance('ETH', 5n, true), balance('USDC', 7n), balance('MINE', 9n), balance('TWIN', 1n), balance('SPAM', 2n), balance('ODD', 3n)];
    // What is on the screen before the first answer is a copy kept from before.
    at(coins, { ...state, assets: rows() });
    join();
    store.useLiveStore.setState(connected(1234));
    // An answer sets its rows and its block in one go. None of these is a whole one.
    store.useLiveStore.setState({ ...connected(1234), assets: rows(), lastSyncAt: null });
    store.useLiveStore.setState({ ...connected(1234), assets: rows(), offline: true });
    store.useLiveStore.setState({ network: { ...connected(1234).network!, state: 'offline' }, assets: rows(), offline: false });
    store.useLiveStore.setState({ ...connected(0), assets: rows() });
    expect(p.alerts.shown).not.toHaveBeenCalled();
    store.useLiveStore.setState({ ...connected(1234), assets: rows() });
    expect(Object.keys(p.kept.shown)).toEqual([keyOf(coins, 'base')]);
    expect(shownOf(p, keyOf(coins, 'base'))).toEqual({
      block: 1234,
      balances: [
        { asset: '', base: '5' },
        { asset: contract(1).toLowerCase(), base: '7' },
        { asset: contract(2).toLowerCase(), base: '9' },
      ],
    });
    // The list of payments in front shows no balance.
    app.inFront('activity');
    store.useLiveStore.setState({ ...connected(1300), assets: [balance('ETH', 6n, true)] });
    expect(shownOf(p, keyOf(coins, 'base')).block).toBe(1234);
  });

  it('notes a balance only at the block it was read at: a row kept from an earlier answer is left out', async () => {
    const p = phone();
    const coins = named('Coins');
    const usdc = { address: `0x${'c'.repeat(40)}`, symbol: 'USDC', decimals: 6 };
    const mine = { address: `0x${'d'.repeat(40)}`, symbol: 'MINE', decimals: 6 };
    const balance = (name: string, amountBase: bigint, isNative = false) => ({ name, amountBase, scale: 6, decimals: 6, isNative });
    at(coins, { evm: { chains: [{ key: 'base', defaultTokens: [usdc] }] as never, activeChainKey: 'base' }, evmTokens: { tracked: [mine], discovered: [] } as never });
    join();
    store.useLiveStore.setState({ ...connected(100), assets: [balance('ETH', 5n, true), balance('USDC', 7n), balance('MINE', 9n)] });
    expect(shownOf(p, keyOf(coins, 'base')).balances).toHaveLength(3);
    // One token did not answer: the store keeps its row as it was and sets the new block beside it.
    const kept = mergeBalanceRows(store.useLiveStore.getState().assets, [balance('ETH', 6n, true), balance('USDC', 7n)], false);
    expect(kept.map((r) => r.name)).toEqual(['ETH', 'USDC', 'MINE']);
    store.useLiveStore.setState({ ...connected(101), assets: kept });
    expect(shownOf(p, keyOf(coins, 'base'))).toEqual({
      block: 101,
      balances: [
        { asset: '', base: '6' },
        { asset: usdc.address, base: '7' },
      ],
    });
    // Nothing answered but the block: no balance is noted at it.
    store.useLiveStore.setState(connected(102));
    expect(shownOf(p, keyOf(coins, 'base')).block).toBe(101);
    // Rows that come with no block of their own are not noted under the one before.
    store.useLiveStore.setState({ assets: [balance('ETH', 50n, true)] });
    expect(shownOf(p, keyOf(coins, 'base')).block).toBe(101);
  });

  it('notes a Bittensor balance as the check counts it: free and reserved, at the finalized block', async () => {
    const p = phone();
    const tao = named('Tao');
    const account = { exists: true, info: { free: 5_000n, reserved: 2_000n }, spendable: 0n, finalizedHash: '0x', finalizedNumber: 77 };
    at(tao, { tao: { ...store.useLiveStore.getState().tao, account: account as never } });
    join();
    expect(p.alerts.shown).not.toHaveBeenCalled();
    store.useLiveStore.setState(connected(77));
    expect(shownOf(p, keyOf(tao))).toEqual({ block: 77, balances: [{ asset: '', base: '7000' }] });
  });

  it('notes nothing of a Monero wallet', async () => {
    const p = phone();
    const monero = { ...named('Savings'), id: 'xmr', family: 'monero' as const };
    at(monero, { wallets: [...summaries, monero], txs: [row(id(1))], assets: [{ name: 'XMR', amountBase: 5n, scale: 12, decimals: 12, isNative: true }], ...connected(9) });
    join();
    expect(p.alerts.shown).not.toHaveBeenCalled();
  });
});

describe('the open app and the check together', () => {
  it('money the app showed of the wallet in front is not told; the money of another wallet is', async () => {
    const p = phone();
    const savings = named('Savings');
    const other = named('Key');
    at(savings);
    join();
    await app.writeWatch();

    const server = new Server();
    const payer = privateKeyToDerived(new Uint8Array(32).fill(9), EVRMORE_MAINNET).address;
    const pay = (to: string, salt: number) => {
      const theirs = makeTx([{ txid: 'ab'.repeat(32), vout: 0 }], [{ to: payer, value: 5_00000000n }], 1000 + salt);
      server.all.set(theirs.id, theirs);
      return server.add(makeTx([{ txid: theirs.id, vout: 0 }], [{ to, value: 5_00000000n }], salt));
    };
    const none = () => {
      throw new Error('not in this test');
    };
    const servers: Servers = { electrum: () => server.client(), zcash: none, neb: none, tao: none, evm: async () => none(), node: async () => none(), proposals: none };
    const state: Record<string, string> = {};
    const parsed = (strings: Record<string, string>) => Object.fromEntries(Object.entries(strings).map(([k, v]) => [k, JSON.parse(v)]));
    const run = async () => {
      const told: Alert[] = [];
      await runCheck(p.watch(), parsed(state) as CheckState, async (key, alerts, next) => {
        told.push(...alerts);
        state[key] = JSON.stringify(next);
      }, { servers, shown: parsed(p.kept.shown) });
      return told;
    };

    expect(await run()).toEqual([]);
    const seen = pay(savings.address, 1);
    pay(other.address, 2);
    // The open app lists the payment to the wallet in front, as its refresh does.
    store.useLiveStore.setState({ txs: [row(seen.id, { status: 'pending', blockHeight: undefined })] });
    const told = await run();
    expect(told.map((a) => a.walletId)).toEqual([other.id]);
    expect(await run()).toEqual([]);
  });
});
