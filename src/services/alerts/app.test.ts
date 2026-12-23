/**
 * @vitest-environment jsdom
 *
 * The open app's side of the alerts, with a stand-in for the phone: the real
 * store and wallet service, a real stored wallet record, nothing from the network.
 */

import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NativeAlerts } from '../../platform/types';
import type { Kept as GroupKept } from '../../store/groupList';
import type { Kept as SafeKept } from '../../store/safeList';
import type { Kept as SafePaymentKept } from '../../store/safePayments';
import type { Row as ChannelRow } from '../../store/channels';
import { fakeKeys, recordOf } from '../../test/fakeGroups';
import { publish, readNotes, fakeRelays } from '../../test/fakeRelays';
import { fakeSafe, signSafeTx, K1, K2, O1, O2, O3, PAYEE, SAFE } from '../../test/fakeSafe';
import { EVRMORE_MAINNET, networkFor, RAVENCOIN_MAINNET } from '../chain/chainParams';
import { channelScript, signCommitment, timeoutLength, timeoutOfDays } from '../chain/channel';
import { claimSoonFrom } from '../chain/channelClock';
import { p2shAddress } from '../chain/p2sh';
import type { LiveTransaction } from '../chain/electrumProvider';
import type { ProposalToPublish } from '../nostr/groupShapes';
import { SAFE_CHAINS, safePayment, safeTxHash, type SafeTx } from '../chain/evm/safe';
import { writeSafeShare } from '../chain/evm/safeShare';
import { addressToElectrumScripthash, deriveAddress, mnemonicToSeed, privateKeyToDerived, pubkeyToAddress, type DerivedKey } from '../chain/keys';
import type { WalletEntry, WalletSummary } from '../chain/liveWallet';
import { electrumServersStorageKey } from '../chain/network';
import { signatureLetters } from '../nostr/groupNotes';
import { KIND } from '../nostr/kinds';
import { sealNote } from '../nostr/note';
import { getStorage, MemoryStorageAdapter, setStorageForTests } from '../storage';
import { mergeBalanceRows } from '../../store/balanceCache';
import { loadEvmChainInfos } from '../../store/evmChains';
import { liveServers, runCheck, type CheckState, type Servers } from './run';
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

/** Nothing of a vault or a key is in what the shell is given. */
function noSecrets(watch: string) {
  const stored = JSON.stringify(record);
  expect(stored).toContain('ciphertext');
  for (const word of ['vault', 'ciphertext', 'salt', '"iv"', 'kdf', 'mnemonic', 'password', PHRASE, PW, KEY_HEX, 'seedGroup']) {
    expect(watch).not.toContain(word);
  }
  const strings = (v: unknown): string[] =>
    typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : [];
  for (const w of record.wallets) for (const secret of strings(w.vault)) if (secret.length > 8) expect(watch).not.toContain(secret);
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

/** The store gives no answer for the keys that begin so. */
function unread(head: string) {
  const storage = getStorage();
  const get = storage.get.bind(storage);
  return vi.spyOn(storage, 'get').mockImplementation(<T>(key: string) => (key.startsWith(head) ? Promise.reject(new Error('no answer')) : get<T>(key)));
}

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
    noSecrets(p.kept.watch!);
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
    const servers: Servers = { electrum: () => server.client(), zcash: none, neb: none, tao: none, evm: async () => none(), node: async () => none(), notes: none };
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

// Shared wallets on an EVM chain (Safe): what the screens keep of them, under the keys they keep it under.
const LIST = 'safeList:base';
const OTHER_SAFE = `0x${'5afe'.repeat(10)}`;
const pay = (nonce: bigint) => safePayment(PAYEE, 1n, nonce);
const hashOf = (tx: SafeTx, safe = SAFE) => safeTxHash(8453, safe, tx);
const paymentsKey = (safe = SAFE) => `safePayments:base:${safe.toLowerCase()}`;
/** A row of payments: the line that passes one on, and when it was sent from this phone what is followed. */
function payment(tx: SafeTx, keys: Uint8Array[], extra: { safe?: string; sentBy?: string } = {}): SafePaymentKept {
  const safe = extra.safe ?? SAFE;
  const share = writeSafeShare('base', safe, tx, keys.map((key) => signSafeTx(8453, safe, tx, key)));
  return extra.sentBy ? { share, sending: { txid: id(7), unsure: false, from: extra.sentBy, at: 1 } } : { share };
}
const listed = (extra: Partial<SafeKept> = {}): SafeKept => ({ address: SAFE, added: true, owners: [O1, O2, O3], threshold: 2, ...extra });
/** An EVM wallet of an address the test holds the key of, beside the stored ones. */
const owner = (walletId: string, address: string): WalletSummary => ({ ...named('Coins'), id: walletId, name: walletId, address });
const safesOf = (p: ReturnType<typeof phone>) => p.watch().accounts.filter((a) => a.kind === 'safe');

describe('writeWatch: the shared wallets (Safe) of the wallet', () => {
  afterEach(async () => {
    for (const key of Object.keys(SAFE_CHAINS)) await getStorage().remove(`safeList:${key}`);
    await getStorage().remove(paymentsKey());
    await getStorage().remove(paymentsKey(OTHER_SAFE));
  });

  it('one account for each EVM wallet and each shared wallet the person added that its address owns', async () => {
    const p = phone();
    const coins = named('Coins');
    const other = `0x${'ab'.repeat(20)}`;
    await getStorage().set(LIST, [
      // The chain names its owners in mixed capitals: they are the same address however written.
      listed({ name: 'Family', owners: [coins.address.toLowerCase(), O2] }),
      // Only Safe's service named it: anyone can make one that names this address.
      listed({ address: `0x${'1'.repeat(40)}`, added: false, owners: [coins.address] }),
      listed({ address: `0x${'2'.repeat(40)}`, added: undefined, owners: [coins.address] }),
      // Taken off the list.
      listed({ address: `0x${'3'.repeat(40)}`, hidden: true, owners: [coins.address] }),
      // Others own it: added to be looked at.
      listed({ address: `0x${'4'.repeat(40)}`, owners: [O2, O3] }),
      listed({ address: OTHER_SAFE, owners: [other] }),
      // Rows that are no shared wallet, which a damaged store or backup can hold: the rest is still written.
      { added: true, address: `0x${'5'.repeat(40)}` },
      { added: true, owners: [coins.address] },
      null,
    ]);
    // A wallet of another kind is no owner on this chain, whatever its address reads.
    at(coins, { wallets: [...summaries, { ...owner('neb', other), family: 'neb' }] });
    await app.writeWatch();
    expect(safesOf(p)).toEqual([
      {
        key: `safe:${coins.id}:base:${SAFE.toLowerCase()}`,
        walletId: coins.id,
        walletName: 'Coins',
        kind: 'safe',
        chain: 'base',
        addresses: [SAFE],
        safe: { owner: coins.address, name: 'Family' },
      },
    ]);
    expect(p.kept.keys).toContain(`safe:${coins.id}:base:${SAFE.toLowerCase()}`);
  });

  it('on every chain Safe is on that the person has not hidden', async () => {
    const p = phone();
    const coins = named('Coins');
    const chains = Object.keys(SAFE_CHAINS);
    for (const key of chains) await getStorage().set(`safeList:${key}`, [listed({ owners: [coins.address] })]);
    at(coins);
    await app.writeWatch();
    expect(safesOf(p).map((a) => a.chain).sort()).toEqual([...chains].sort());
    store.useLiveStore.setState({ hiddenChains: ['evm:bsc'] });
    await app.writeWatch();
    expect(safesOf(p).map((a) => a.chain).sort()).toEqual(chains.filter((key) => key !== 'bsc').sort());
  });

  it('answered holds what the owner signed on this phone and what was sent from here, and nothing else', async () => {
    const p = phone();
    await getStorage().set(LIST, [listed()]);
    const [mine, theirs, sent, both, elsewhere] = [pay(0n), pay(1n), pay(2n), pay(3n), pay(4n)];
    await getStorage().set(paymentsKey(), [
      payment(mine, [K1]),
      // Taken in as text, signed by another: it still waits for this one.
      payment(theirs, [K2]),
      // Sending is the sender's signature, and the row keeps none.
      payment(sent, [], { sentBy: O2 }),
      payment(both, [K2, K1]),
      // A row that is no payment of this shared wallet, and ones that are no row.
      payment(elsewhere, [K1], { safe: OTHER_SAFE }),
      { share: 'satori-safe:1:cut' },
      {},
      null,
    ]);
    at(named('Coins'), { wallets: [owner('one', O1), owner('two', O2), owner('three', O3)] });
    await app.writeWatch();
    const answered = Object.fromEntries(safesOf(p).map((a) => [a.walletId, a.safe!.answered]));
    expect(answered).toEqual({
      one: [hashOf(mine), hashOf(sent), hashOf(both)],
      two: [hashOf(theirs), hashOf(sent), hashOf(both)],
      three: [hashOf(sent)],
    });
  });

  it('two owners of one shared wallet are two accounts, and one address held twice is one', async () => {
    const p = phone();
    await getStorage().set(LIST, [listed()]);
    at(named('Coins'), { wallets: [owner('one', O1), owner('two', O2), owner('again', O1)] });
    await app.writeWatch();
    expect(safesOf(p).map((a) => [a.walletId, a.safe!.owner])).toEqual([
      ['one', O1],
      ['two', O2],
    ]);
  });

  it('written by a locked app all the same, with nothing secret in it', async () => {
    const p = phone();
    const coins = named('Coins');
    const tx = pay(0n);
    const row = payment(tx, [K1]);
    await getStorage().set(LIST, [listed({ owners: [coins.address, O1] })]);
    await getStorage().set(paymentsKey(), [row]);
    at(coins, { phase: 'locked', addresses: [], wallets: [...summaries, owner('one', O1)] });
    await app.writeWatch();
    expect(safesOf(p).map((a) => [a.walletId, a.safe!.answered ?? []])).toEqual([
      [coins.id, []],
      ['one', [hashOf(tx)]],
    ]);
    noSecrets(p.kept.watch!);
    // Neither a signature nor the text that passes a payment on: its id is enough.
    expect(p.kept.watch).not.toContain(signSafeTx(8453, SAFE, tx, K1).slice(2, 66));
    expect(p.kept.watch).not.toContain(row.share.slice(14));
  });

  it('a shared wallet taken off the list leaves the watch, and so does a removed wallet with its own', async () => {
    const p = phone();
    const coins = named('Coins');
    await getStorage().set(LIST, [listed({ owners: [coins.address] })]);
    at(coins);
    await app.writeWatch();
    expect(safesOf(p)).toHaveLength(1);
    await getStorage().set(LIST, [listed({ owners: [coins.address], hidden: true })]);
    await app.writeWatch();
    expect(safesOf(p)).toHaveLength(0);
    await getStorage().set(LIST, [listed({ owners: [coins.address] })]);
    await app.writeWatch();
    expect(safesOf(p)).toHaveLength(1);
    store.useLiveStore.setState({ wallets: summaries.filter((w) => w.id !== coins.id) });
    await app.writeWatch();
    expect(safesOf(p)).toHaveLength(0);
    expect(p.kept.keys.filter((key) => key.startsWith('safe:'))).toEqual([]);
  });

  it('a list of them that cannot be read costs their accounts only: the money is watched all the same', async () => {
    const p = phone();
    const coins = named('Coins');
    await getStorage().set(LIST, [listed({ owners: [coins.address] })]);
    at(coins);
    const broken = unread('safeList:');
    await app.writeWatch();
    broken.mockRestore();
    expect(p.kept.keys).toEqual(expect.arrayContaining([keyOf(named('Savings')), keyOf(coins, 'base')]));
    expect(safesOf(p)).toEqual([]);
  });

  it('written when the app leaves the front, for what changed in rows no store tells of', async () => {
    const p = phone();
    const coins = named('Coins');
    const turn = (to: string) => {
      visibility = to;
      document.dispatchEvent(new Event('visibilitychange'));
    };
    at(coins);
    join();
    await app.writeWatch();
    await getStorage().set(LIST, [listed({ owners: [coins.address] })]);
    await new Promise((r) => setTimeout(r, 20));
    expect(safesOf(p)).toHaveLength(0);
    turn('hidden');
    await vi.waitFor(() => expect(safesOf(p)).toHaveLength(1));
    // LiveApp gone: nothing listens on.
    leave();
    leave = () => {};
    await getStorage().remove(LIST);
    turn('visible');
    turn('hidden');
    await new Promise((r) => setTimeout(r, 20));
    expect(safesOf(p)).toHaveLength(1);
  });

  it('the check, from what the app wrote, tells of neither a payment signed here nor one sent from here', async () => {
    const p = phone();
    const fake = fakeSafe();
    vi.stubGlobal('fetch', fake.fetch);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      // Three must sign, so that what another signed still waits.
      fake.threshold = 3;
      await getStorage().set(LIST, [listed({ threshold: 3 })]);
      at(named('Coins'), { wallets: [owner('one', O1)] });
      await app.writeWatch();
      const state: Record<string, string> = {};
      const none = () => {
        throw new Error('not in this test');
      };
      const servers: Servers = { ...liveServers, electrum: none, zcash: none, neb: none, tao: none, notes: none };
      const run = async () => {
        const told: Alert[] = [];
        const kept = Object.fromEntries(Object.entries(state).map(([k, v]) => [k, JSON.parse(v)])) as CheckState;
        await runCheck({ ...p.watch(), accounts: safesOf(p) }, kept, async (key, alerts, next) => {
          told.push(...alerts);
          state[key] = JSON.stringify(next);
        }, { servers });
        return told.map((a) => a.id.split('|')[1]);
      };
      expect(await run()).toEqual([]);

      const [signed, sent, waiting] = [pay(0n), pay(1n), pay(2n)];
      for (const tx of [signed, sent, waiting]) fake.wait(tx, [K2]);
      await getStorage().set(paymentsKey(), [payment(signed, [K1]), payment(sent, [], { sentBy: O1 })]);
      await app.writeWatch();
      vi.setSystemTime(Date.now() + 3 * 3_600_000);
      expect(await run()).toEqual([hashOf(waiting)]);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      (globalThis as { WebSocket?: unknown }).WebSocket = NoNetWebSocket;
    }
  });
});

describe('writeWatch: the shared wallets (multisig) of each wallet', () => {
  const [B, C] = [fakeKeys('alerts bob')[0], fakeKeys('alerts carol')[0]];
  /** The wallets' own keys: the first two of Savings, and the first of Key and of Miner. */
  let S0: DerivedKey, S1: DerivedKey, K: DerivedKey, M: DerivedKey;

  beforeAll(async () => {
    const seed = await mnemonicToSeed(PHRASE);
    [S0, S1] = [0, 1].map((i) => deriveAddress(seed, EVRMORE_MAINNET, 0, 0, i));
    K = privateKeyToDerived(hexToBytes(KEY_HEX), EVRMORE_MAINNET);
    M = deriveAddress(seed, networkFor('xfer-mainnet'), 0, 0, 0);
    expect([S0, K, M].map((k) => k.address)).toEqual(['Savings', 'Key', 'Miner'].map((name) => named(name).address));
  });
  afterEach(async () => {
    for (const key of await getStorage().keys()) if (key.startsWith('groupList:')) await getStorage().remove(key);
  });

  const hex = (k: { publicKey: Uint8Array }) => bytesToHex(k.publicKey);
  const row = (keys: readonly { publicKey: Uint8Array }[], more: Partial<GroupKept> = {}): GroupKept => ({ record: recordOf(2, keys.map(hex)), from: 'here', ...more });
  /** The list a wallet keeps, found by its first key. */
  const keep = (first: DerivedKey, ...rows: GroupKept[]) => getStorage().set(`groupList:evrmore-mainnet:${hex(first)}`, rows);
  const groupsIn = (p: ReturnType<typeof phone>) => p.watch().accounts.filter((a) => a.kind === 'group');
  const members = (p: ReturnType<typeof phone>) => Object.fromEntries(groupsIn(p).map((a) => [a.walletName, a.group!.members]));
  const sorted = (...keys: { publicKey: Uint8Array }[]) => keys.map(hex).sort();

  it('one account for each wallet and chain, however many shared wallets it keeps there: its keys in them and the other members', async () => {
    const p = phone();
    // With rows that are none, which a damaged store or backup can hold: the rest is still written.
    const damaged = [{ record: { p2shAddress: 'x', participantPubkeys: ['junk', 5] }, from: 'here' }, { record: { p2shAddress: 'y' } }, null];
    await keep(S0, row([S0, B]), ...(damaged as unknown as GroupKept[]), row([S0, C]));
    await keep(K, row([K, C]));
    await getStorage().set('groupList:evrmore-mainnet:not-a-key', [row([S0, B])]);
    at(named('Coins'));
    await app.writeWatch();
    const account = (w: WalletSummary, mine: DerivedKey, others: string[]) => ({
      key: `${w.id}:mainnet:group`,
      walletId: w.id,
      walletName: w.name,
      kind: 'group',
      chain: 'mainnet',
      addresses: [],
      group: { myKeys: [hex(mine)], members: others },
    });
    expect(groupsIn(p)).toEqual([account(named('Savings'), S0, sorted(B, C)), account(named('Key'), K, sorted(C))]);
    expect(p.kept.keys).toEqual(expect.arrayContaining([`${named('Savings').id}:mainnet:group`, `${named('Key').id}:mainnet:group`]));
  });

  it('the same keys held twice are one', async () => {
    const p = phone();
    await keep(S0, row([S0, B]));
    at(named('Coins'), { wallets: [...summaries, { ...named('Savings'), id: 'twin', name: 'Twin' }] });
    await app.writeWatch();
    expect(groupsIn(p).map((a) => a.walletId)).toEqual([named('Savings').id]);
  });

  it("a key of any wallet of the person's own is no member, of a wallet not opened and of another network too", async () => {
    const p = phone();
    await keep(S0, row([S0, K, M, B]));
    await keep(K, row([K, S0]));
    at(named('Coins'));
    await app.writeWatch();
    // With nobody else in it there is nothing to look for.
    expect(members(p)).toEqual({ Savings: sorted(B) });
    // The same key kept on another network is the person's there too, and its lists here stay the Evrmore wallet's.
    const raven = { ...named('Key'), id: 'raven', name: 'Raven', network: 'ravencoin-mainnet', address: pubkeyToAddress(K.publicKey, RAVENCOIN_MAINNET) };
    await keep(K, row([K, C]));
    at(named('Coins'), { wallets: [raven, ...summaries] });
    await app.writeWatch();
    expect(members(p)).toEqual({ Savings: sorted(B), Key: sorted(C) });
  });

  it('a later key of a wallet, learned while it was open, is its own, and a locked app keeps what was captured', async () => {
    const p = phone();
    const savings = named('Savings');
    await keep(S0, row([S1, B]));
    await keep(K, row([K, S1, C]));
    at(named('Coins'));
    await app.writeWatch();
    // Not yet seen: no key of Savings is known to be in its shared wallet, and the other of Key's is taken for a member's.
    expect(members(p)).toEqual({ Key: sorted(S1, C) });
    at(savings, { addresses: [{ index: 0, address: S0.address }, { index: 1, address: S1.address }] });
    await app.writeWatch();
    expect(members(p)).toEqual({ Savings: sorted(B), Key: sorted(C) });
    const captured = groupsIn(p);
    expect(captured[0].group!.myKeys).toEqual([hex(S1)]);
    store.useLiveStore.setState({ phase: 'locked', addresses: [] });
    await app.writeWatch();
    expect(groupsIn(p)).toEqual(captured);
  });

  it('a shared wallet hidden, or a wallet removed, leaves the watch', async () => {
    const p = phone();
    await keep(S0, row([S0, B]));
    await keep(K, row([K, C]));
    at(named('Coins'));
    await app.writeWatch();
    expect(Object.keys(members(p))).toEqual(['Savings', 'Key']);
    await keep(S0, row([S0, B], { hidden: true }));
    await app.writeWatch();
    expect(Object.keys(members(p))).toEqual(['Key']);
    store.useLiveStore.setState({ wallets: summaries.filter((w) => w.id !== named('Key').id) });
    await app.writeWatch();
    expect(groupsIn(p)).toEqual([]);
    expect(p.kept.keys.filter((key) => key.endsWith(':group'))).toEqual([]);
  });

  it('a list of them that cannot be read costs their accounts only: the money is watched all the same', async () => {
    const p = phone();
    await keep(S0, row([S0, B]));
    at(named('Coins'));
    const broken = unread('groupList:');
    await app.writeWatch();
    broken.mockRestore();
    expect(p.kept.keys).toEqual(expect.arrayContaining([keyOf(named('Savings')), keyOf(named('Coins'), 'base')]));
    expect(groupsIn(p)).toEqual([]);
  });

  it('holds public keys and names only', async () => {
    const p = phone();
    await keep(S0, row([S0, B], { name: 'Family' }));
    at(named('Savings'), { phase: 'locked', addresses: [] });
    await app.writeWatch();
    expect(groupsIn(p)).toHaveLength(1);
    noSecrets(p.kept.watch!);
    for (const own of [S0, S1, K, M]) {
      expect(p.kept.watch).not.toContain(bytesToHex(own.privateKey));
      expect(p.kept.watch).not.toContain(own.wif);
    }
    for (const word of PHRASE.split(' ')) expect(JSON.stringify(groupsIn(p))).not.toContain(word);
  });

  it("the check, from what the app wrote, tells that another member signed, and nothing of a note by the person's own wallet", async () => {
    const p = phone();
    fakeRelays.reset();
    await keep(S0, row([S0, K, B]));
    at(named('Coins'));
    await app.writeWatch();
    const state: CheckState = {};
    const none = () => {
      throw new Error('not in this test');
    };
    const servers: Servers = { ...liveServers, electrum: none, zcash: none, neb: none, tao: none, notes: readNotes };
    const look = async () => {
      const told: Alert[] = [];
      await runCheck({ ...p.watch(), accounts: groupsIn(p) }, state, async (key, alerts, next) => {
        told.push(...alerts);
        state[key] = next;
      }, { servers });
      return told.map(({ walletId, title, text }) => ({ walletId, title, text }));
    };
    const signs = (signer: DerivedKey | typeof B, payment: string) =>
      publish(
        signatureLetters(
          { id: payment, participantPubkeys: [S0, K, B].map(hex), signatures: [{ [hex(signer)]: 'signed' }] } as unknown as ProposalToPublish,
          hex(signer),
        ).map((letter) => sealNote(letter, signer.privateKey)),
      );
    expect(await look()).toEqual([]);
    await signs(K, '11'.repeat(32));
    await signs(S0, '22'.repeat(32));
    expect(await look()).toEqual([]);
    await signs(B, '33'.repeat(32));
    expect(await look()).toEqual([
      { walletId: named('Savings').id, title: 'A member signed a payment', text: 'Open Shared wallets in Savings to see if it needs you.' },
    ]);
  });
});

describe('writeWatch: the payment channels that pay each wallet', () => {
  const [B, C] = [fakeKeys('alerts bob')[0], fakeKeys('alerts carol')[0]];
  /** The first key of Savings, of Key and of Miner. */
  let S: DerivedKey, K: DerivedKey, M: DerivedKey;
  /** Savings', for its later keys. */
  let seed: Uint8Array;

  beforeAll(async () => {
    seed = await mnemonicToSeed(PHRASE);
    S = deriveAddress(seed, EVRMORE_MAINNET, 0, 0, 0);
    K = privateKeyToDerived(hexToBytes(KEY_HEX), EVRMORE_MAINNET);
    M = deriveAddress(seed, networkFor('xfer-mainnet'), 0, 0, 0);
  });
  afterEach(async () => {
    for (const key of await getStorage().keys()) if (key.startsWith('channels:')) await getStorage().remove(key);
  });

  const hex = (k: { publicKey: Uint8Array }) => bytesToHex(k.publicKey);
  const row = (payer: { publicKey: Uint8Array }, paid: { publicKey: Uint8Array }, more: Partial<ChannelRow> = {}): ChannelRow => ({
    script: bytesToHex(channelScript({ senderPubkey: payer.publicKey, receiverPubkey: paid.publicKey, timeout: 100 })),
    from: 'relay',
    hidden: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    commitments: [],
    coins: [],
    ...more,
  });
  /** The list a wallet keeps, found by its first key. */
  const keep = (first: DerivedKey, ...rows: ChannelRow[]) => getStorage().set(`channels:evrmore-mainnet:${hex(first)}`, rows);
  const channelsIn = (p: ReturnType<typeof phone>) => p.watch().accounts.filter((a) => a.kind === 'channel');
  const payers = (p: ReturnType<typeof phone>) => Object.fromEntries(channelsIn(p).map((a) => [a.walletName, a.channel!.payers]));

  it('rule 1: one account for each wallet paid on a channel, with its key and the payers of the channels that pay it', async () => {
    const p = phone();
    await keep(S, row(B, S), row(C, S, { hidden: true }), row(S, C), row(K, S), row(M, S), { script: 'junk' } as ChannelRow);
    await keep(K, row(C, K));
    await getStorage().set('channels:evrmore-mainnet:not-a-key', [row(B, S)]);
    at(named('Coins'));
    await app.writeWatch();
    const account = (w: WalletSummary, mine: DerivedKey, from: { publicKey: Uint8Array }) => ({
      key: `${w.id}:mainnet:channel`,
      walletId: w.id,
      walletName: w.name,
      kind: 'channel',
      chain: 'mainnet',
      addresses: [],
      channel: { myKey: hex(mine), payers: [hex(from)] },
    });
    expect(channelsIn(p)).toEqual([account(named('Savings'), S, B), account(named('Key'), K, C)]);
    expect(p.kept.keys).toEqual(expect.arrayContaining([`${named('Savings').id}:mainnet:channel`, `${named('Key').id}:mainnet:channel`]));
  });

  it('a channel on a later key of the wallet is watched too, each key with the payers of its own channels', async () => {
    const p = phone();
    const [L, L2] = [1, 2].map((n) => deriveAddress(seed, EVRMORE_MAINNET, 0, 0, n));
    const onL = (payer: { publicKey: Uint8Array }, more: Partial<ChannelRow> = {}) => row(payer, L, { key: hex(L), ...more });
    // Paid on the later key by Carol and by this wallet's own first key; a hidden channel names a third key.
    const rows = [row(B, S), onL(C), onL(S), row(B, L2, { key: hex(L2), hidden: true })];
    await keep(S, ...rows);
    at(named('Coins'));
    await app.writeWatch();
    const id = named('Savings').id;
    const first = { key: `${id}:mainnet:channel`, walletId: id, walletName: 'Savings', kind: 'channel', chain: 'mainnet', addresses: [] };
    const atFirst = { ...first, channel: { myKey: hex(S), payers: [hex(B)] } };
    const later = { ...first, key: `${id}:mainnet:channel:${hex(L)}`, channel: { myKey: hex(L), payers: [hex(C)], later: true } };
    expect(channelsIn(p)).toEqual([atFirst, later]);
    expect(p.kept.keys).toEqual(expect.arrayContaining([atFirst.key, later.key]));
    // The key gone, and back.
    await keep(S, row(B, S), onL(C, { hidden: true }));
    await app.writeWatch();
    expect(channelsIn(p)).toEqual([atFirst]);
    expect(p.kept.keys).not.toContain(later.key);
    await keep(S, onL(C));
    await app.writeWatch();
    expect(channelsIn(p)).toEqual([later]);
    expect(p.kept.keys).toContain(later.key);
  });

  const claimsIn = (p: ReturnType<typeof phone>) => p.watch().accounts.filter((a) => a.kind === 'claim');
  const addressOfRow = (r: ChannelRow) => p2shAddress(hexToBytes(r.script), EVRMORE_MAINNET);

  it('to claim: an account for each channel that pays a wallet, with its script, its payer and the key paid, on the servers chosen', async () => {
    const p = phone();
    const L = deriveAddress(seed, EVRMORE_MAINNET, 0, 0, 1);
    const paidFirst = row(B, S);
    const paidLater = row(C, L, { key: hex(L) });
    // And none for a hidden one, one this wallet pays, one the person pays from a wallet of their own.
    await keep(S, paidFirst, paidLater, row(C, S, { hidden: true }), row(S, C), row(K, S));
    await getStorage().set(electrumServersStorageKey('mainnet'), ['wss://mine.example:50004']);
    at(named('Coins'));
    await app.writeWatch();
    await getStorage().remove(electrumServersStorageKey('mainnet'));
    const id = named('Savings').id;
    const account = (r: ChannelRow, mine: DerivedKey, from: { publicKey: Uint8Array }) => ({
      key: `${id}:mainnet:claim:${addressOfRow(r)}`,
      walletId: id,
      walletName: 'Savings',
      kind: 'claim',
      chain: 'mainnet',
      addresses: [addressOfRow(r)],
      servers: ['wss://mine.example:50004'],
      claim: { myKey: hex(mine), payer: hex(from), script: r.script, spends: [] },
    });
    expect(claimsIn(p)).toEqual([account(paidFirst, S, B), account(paidLater, L, C)]);
    expect(p.kept.keys).toEqual(expect.arrayContaining(claimsIn(p).map((a) => a.key)));
    noSecrets(p.kept.watch!);
  });

  it('to claim: what the best payment kept spends of the coins left, and from when the list calls for it, by the oldest of them', async () => {
    const p = phone();
    const payer = fakeKeys('alerts bob')[0];
    const script = bytesToHex(channelScript({ senderPubkey: payer.publicKey, receiverPubkey: S.publicKey, timeout: timeoutOfDays(30) }));
    const { seconds } = timeoutLength(timeoutOfDays(30)) as { seconds: number };
    const [OLD, NEW] = [1_700_000_000, 1_700_500_000];
    const coin = (n: number, since: number) => ({ txid: id(n), vout: 0, value: '500000000', height: n * 100, since });
    const channel = { script: hexToBytes(script), net: EVRMORE_MAINNET };
    const offer = (coins: ReturnType<typeof coin>[]) =>
      signCommitment(channel, { coins: coins.map((c) => ({ ...c, valueSats: BigInt(c.value) })), known: [], pay: { coin: 100_000_000n, assets: {} }, senderKey: payer.privateKey }).commitment;
    const both = [coin(1, OLD), coin(2, NEW)];
    const kept = (coins: ChannelRow['coins'], commitments = [offer(both)]) => keep(S, row(B, S, { script, coins, commitments }));
    at(named('Coins'));
    const claim = async () => {
      await app.writeWatch();
      return claimsIn(p)[0].claim!;
    };
    const soon = (since: number) => claimSoonFrom({ seconds }, since + seconds);

    await kept(both);
    expect(await claim()).toMatchObject({ spends: [`${id(1)}:0`, `${id(2)}:0`], from: soon(OLD) });
    // The older one is gone from the chain: the payment cannot be claimed, and the newer one's lock is what runs.
    await kept([{ ...both[0], spent: true }, both[1]]);
    expect(await claim()).toMatchObject({ spends: [], from: soon(NEW) });
    // All gone: nothing to look at before a whole lock has run on the newest ever seen.
    await kept(both.map((c) => ({ ...c, spent: true as const })));
    expect(await claim()).toMatchObject({ spends: [], from: soon(NEW) });
    // None in a block yet: no time to count from. The payment over them is kept all the same.
    await kept(both.map(({ height: _h, since: _s, ...c }) => c));
    expect(await claim()).toEqual({ myKey: hex(S), payer: hex(payer), script, spends: [`${id(1)}:0`, `${id(2)}:0`] });
    // Nothing kept to claim with.
    await kept(both, []);
    expect((await claim()).spends).toEqual([]);
  });

  it('the same keys held twice are one', async () => {
    const p = phone();
    await keep(S, row(B, S));
    at(named('Coins'), { wallets: [...summaries, { ...named('Savings'), id: 'twin', name: 'Twin' }] });
    await app.writeWatch();
    expect(channelsIn(p).map((a) => a.walletId)).toEqual([named('Savings').id]);
  });

  it('a channel hidden, or a wallet removed, leaves the watch', async () => {
    const p = phone();
    await keep(S, row(B, S));
    await keep(K, row(C, K));
    at(named('Coins'));
    await app.writeWatch();
    expect(payers(p)).toEqual({ Savings: [hex(B)], Key: [hex(C)] });
    expect(claimsIn(p).map((a) => a.walletName)).toEqual(['Savings', 'Key']);
    await keep(S, row(B, S, { hidden: true }));
    await app.writeWatch();
    expect(Object.keys(payers(p))).toEqual(['Key']);
    store.useLiveStore.setState({ wallets: summaries.filter((w) => w.id !== named('Key').id) });
    await app.writeWatch();
    expect(channelsIn(p)).toEqual([]);
    expect(claimsIn(p)).toEqual([]);
    expect(p.kept.keys.filter((key) => key.includes(':channel') || key.includes(':claim:'))).toEqual([]);
  });

  it('rule 6: a list of them that cannot be read costs their accounts only: the money is watched all the same', async () => {
    const p = phone();
    await keep(S, row(B, S));
    at(named('Coins'));
    const broken = unread('channels:');
    await app.writeWatch();
    broken.mockRestore();
    expect(p.kept.keys).toEqual(expect.arrayContaining([keyOf(named('Savings')), keyOf(named('Coins'), 'base')]));
    expect(channelsIn(p)).toEqual([]);
  });

  it('rule 5: holds public keys and names only, written by a locked app all the same', async () => {
    const p = phone();
    await keep(S, row(B, S));
    at(named('Savings'), { phase: 'locked', addresses: [] });
    await app.writeWatch();
    expect(channelsIn(p)).toHaveLength(1);
    noSecrets(p.kept.watch!);
    for (const own of [S, K, M]) {
      expect(p.kept.watch).not.toContain(bytesToHex(own.privateKey));
      expect(p.kept.watch).not.toContain(own.wif);
    }
    for (const word of PHRASE.split(' ')) expect(JSON.stringify(channelsIn(p))).not.toContain(word);
  });

  it("the check, from what the app wrote, tells that a channel paying a wallet was updated, and nothing of one it pays from", async () => {
    const p = phone();
    fakeRelays.reset();
    const [B2] = fakeKeys('alerts dora');
    await keep(S, row(B, S), row(S, B2));
    at(named('Coins'));
    await app.writeWatch();
    const state: CheckState = {};
    const none = () => {
      throw new Error('not in this test');
    };
    const servers: Servers = { ...liveServers, electrum: none, zcash: none, neb: none, tao: none, notes: readNotes };
    const look = async () => {
      const told: Alert[] = [];
      await runCheck({ ...p.watch(), accounts: channelsIn(p) }, state, async (key, alerts, next) => {
        told.push(...alerts);
        state[key] = next;
      }, { servers });
      return told.map(({ walletId, title, text }) => ({ walletId, title, text }));
    };
    const says = (from: { privateKey: Uint8Array }, to: { publicKey: Uint8Array }) =>
      publish([sealNote({ kind: KIND.CHANNEL_PAYMENT, to: hex(to), name: 'the channel', content: '{}' }, from.privateKey)]);
    expect(await look()).toEqual([]);
    // What the one this wallet pays writes back is no payment to it.
    await says(B2, S);
    expect(await look()).toEqual([]);
    await says(B, S);
    expect(await look()).toEqual([{ walletId: named('Savings').id, title: 'Payment channel updated', text: 'Open Savings to see it.' }]);
  });

  it('the check asks the relays for the notes to a later key too, and tells its update', async () => {
    const p = phone();
    fakeRelays.reset();
    const L = deriveAddress(seed, EVRMORE_MAINNET, 0, 0, 1);
    await keep(S, row(B, S), row(C, L, { key: hex(L) }));
    at(named('Coins'));
    await app.writeWatch();
    const state: CheckState = {};
    const none = () => {
      throw new Error('not in this test');
    };
    const servers: Servers = { ...liveServers, electrum: none, zcash: none, neb: none, tao: none, notes: readNotes };
    const look = async () => {
      const told: string[] = [];
      await runCheck({ ...p.watch(), accounts: channelsIn(p) }, state, async (key, alerts, next) => {
        told.push(...alerts.map((a) => `${a.walletId} ${a.title}`));
        state[key] = next;
      }, { servers });
      return told;
    };
    const now = Math.floor(Date.now() / 1000);
    const says = (from: { privateKey: Uint8Array }, to: { publicKey: Uint8Array }, at = now - 100) =>
      publish([sealNote({ kind: KIND.CHANNEL_PAYMENT, to: hex(to), name: 'the channel', content: '{}', at }, from.privateKey)]);
    const updated = [`${named('Savings').id} Payment channel updated`];
    expect(await look()).toEqual([]);
    // Bob pays on the first key, not on this one.
    await says(B, L);
    expect(await look()).toEqual([]);
    await says(C, L);
    expect(await look()).toEqual(updated);
    expect(await look()).toEqual([]);
    await says(C, L, now);
    expect(await look()).toEqual(updated);
  });
});
