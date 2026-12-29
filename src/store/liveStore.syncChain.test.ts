// A history sync belongs to the chain it began on. Bitcoin and Bitcoin BLAKE2b share a wallet's addresses and the
// transactions up to their split, so a sync still running when a person moves from one to the other must neither go on
// with the other's server nor be drawn there. The phone's store is made slow here: that is what leaves a sync running.

import { beforeEach, describe, expect, it, vi } from 'vitest';

/** The first address of BIP39's published test phrase, on both chains. */
const ADDRESS = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';

const server = vi.hoisted(() => ({
  /** The chain the shared client is pointed at, so whose server an ask reaches. */
  chain: 'mainnet',
  /** What each chain's server lists for the address: txid to its block's time. No time: listed and not given. */
  lists: {} as Record<string, [string, number | null][]>,
  /** The satoshis of the one coin each chain's server has on the address. */
  coins: {} as Record<string, number>,
  /** A chain's server answers nothing until this resolves. */
  held: {} as Record<string, Promise<void>>,
  /** X Coin's rewards, by the script hash of the bare public key each was paid to. */
  rewards: {} as Record<string, { txid: string; value: number; address: string }[]>,
  asked: 0,
}));

vi.mock('../services/chain/electrumClient', async (original) => {
  const { scriptedClient } = await import('../test/scriptedServer');
  const { addressToElectrumScripthash } = await import('../services/chain/keys');
  return {
    ...(await original<typeof import('../services/chain/electrumClient')>()),
    createElectrumClient: () =>
      scriptedClient(
        async (method, params = []) => {
          server.asked++;
          const chain = server.chain;
          await server.held[chain];
          const [key] = params as [string];
          const listed = server.lists[chain] ?? [];
          const rewards = chain === 'xfer-mainnet' ? server.rewards : {};
          if (method === 'blockchain.headers.subscribe') return { height: 900_000, hex: '' };
          if (method === 'blockchain.scripthash.get_history') {
            if (rewards[key]) return rewards[key].map((r) => ({ tx_hash: r.txid, height: 700_000 }));
            if (key !== addressToElectrumScripthash('bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu')) return [];
            // Newest first is the order they are written in.
            return listed.map(([tx_hash], i) => ({ tx_hash, height: 800_000 - i }));
          }
          if (method === 'blockchain.scripthash.listunspent') {
            if (rewards[key]) return rewards[key].map((r) => ({ tx_hash: r.txid, tx_pos: 0, height: 700_000, value: r.value }));
            const value = server.coins[chain];
            if (!value || key !== addressToElectrumScripthash('bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu')) return [];
            return [{ tx_hash: 'c'.repeat(64), tx_pos: 0, height: 700_000, value }];
          }
          if (method === 'blockchain.transaction.get') {
            const reward = Object.values(rewards).flat().find((r) => r.txid === key);
            if (reward) {
              const scriptPubKey = { type: 'pubkey', addresses: [reward.address] };
              return { txid: key, time: 1_760_000_000, vin: [], vout: [{ n: 0, value: reward.value / 1e8, scriptPubKey }] };
            }
            const time = listed.find(([txid]) => txid === key)?.[1];
            if (!time) throw new Error('Electrum error: missing transaction (code -32603)');
            const scriptPubKey = { address: 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu' };
            return { txid: key, time, vin: [], vout: [{ n: 0, value: 0.00001, scriptPubKey }] };
          }
          throw new Error(`unexpected ${method}`);
        },
        (chain) => {
          server.chain = chain;
        },
      ),
  };
});

/** What an EVM account's two reads answer: its balances, and its history. */
const evm = vi.hoisted(() => ({ balances: vi.fn(), history: vi.fn() }));
// The engine this build's tests leave out, for the EVM account below.
vi.mock('../services/chain/engine', async (original) => ({
  ...(await original<object>()),
  loadEvmModules: () => import('../services/chain/evm'),
}));
vi.mock('./evmBalances', async (original) => ({ ...(await original<object>()), refreshEvmWallet: evm.balances }));
vi.mock('./evmHistory', async (original) => ({ ...(await original<object>()), refreshEvmHistory: evm.history }));

vi.mock('../services/prices', async (original) => (await import('../test/scriptedServer')).withNoPrices(await original<object>()));

import { useLiveStore } from './liveStore';
import { evmChainTarget, loadEvmChainInfos } from './evmChains';
import { XFER_MAINNET } from '../services/chain/chainParams';
import { deriveAddress, mnemonicToSeed, p2pkScript, scriptToElectrumScripthash } from '../services/chain/keys';
import { getCachedTransactions } from '../services/chain/txCache';
import { MemoryStorageAdapter, setStorageForTests } from '../services/storage';

/** A phrase BIP39 publishes among its test vectors, never to be funded. */
const WORDS = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const PASSWORD = 'one password for the whole wallet';
const BITCOIN = 'bitcoin-mainnet';
const BLAKE = 'bitcoinblake2b-mainnet';
const EVRMORE = 'mainnet';
type Chain = typeof BITCOIN | typeof BLAKE | typeof EVRMORE | 'xfer-mainnet' | ReturnType<typeof evmChainTarget>;
const TICKER = { [BITCOIN]: 'BTC', [BLAKE]: 'XBT' };

/** Each test's own ids: the wallet service outlives a test, and with it what it has read. */
let made = 0;
const id = () => (++made).toString(16).padStart(64, '0');
/** Thirty payments both chains have from before the split (a sync reads 25, writes them down, then the other 5), and
 *  one of a single chain. */
let SHARED: string[];
let OWN: string;
const [ON_BITCOIN, ON_BLAKE] = [1_700_000_000, 1_750_000_000];
const lists = (time: number, ids: string[]) => ids.map((txid): [string, number] => [txid, time]);

/** A store that answers one read or one write of a chain's saved history only when released. */
class SlowStorage extends MemoryStorageAdapter {
  private next: { op: 'get' | 'set'; chain: Chain } | null = null;
  release: (() => void) | null = null;
  hold(op: 'get' | 'set', chain: Chain) {
    this.next = { op, chain };
    this.release = null;
  }
  private async wait(op: 'get' | 'set', key: string) {
    if (this.next?.op !== op || key !== `txcache:${this.next.chain}:${ADDRESS}`) return;
    this.next = null;
    await new Promise<void>((resolve) => (this.release = resolve));
  }
  override async get<T>(key: string) {
    await this.wait('get', key);
    return super.get<T>(key);
  }
  override async set<T>(key: string, value: T) {
    await this.wait('set', key);
    return super.set(key, value);
  }
}

const state = () => useLiveStore.getState();
const drawn = () => state().txs.map((t) => t.txid);
let storage: SlowStorage;

/** Nothing asked of a server for a while: every sync there was has ended. */
async function quiet() {
  for (let before = -1; before !== server.asked; ) {
    before = server.asked;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
const held = () => vi.waitFor(() => expect(storage.release).not.toBeNull(), { timeout: 20_000 });
/** The chain's server stops answering, until the function returned here is called. */
function holdServer(chain: Chain) {
  let answer!: () => void;
  server.held[chain] = new Promise((resolve) => (answer = resolve));
  return answer;
}

/** A wallet of the words on `first`, and one on `second` to move to; `first` is left open. */
async function walletOn(first: Chain) {
  await state().importWallet(WORDS, PASSWORD, undefined, first);
  await quiet();
}
/** To a wallet already there: unlocked, and its screen then asks for a refresh. */
async function moveTo(chain: Chain) {
  await state().switchChain(chain);
  if (state().phase === 'locked') await state().unlock(PASSWORD);
  expect(state().phase).toBe('ready');
  void state().refresh();
}

beforeEach(async () => {
  storage = new SlowStorage();
  setStorageForTests(storage);
  vi.stubGlobal('fetch', async () => {
    throw new Error('offline');
  });
  server.lists = {};
  server.coins = {};
  server.held = {};
  server.rewards = {};
  SHARED = Array.from({ length: 30 }, id);
  OWN = id();
  await state().resetLiveWallet();
});

describe('a sync still running when the chain is changed', () => {
  it.each([
    [BITCOIN, ON_BITCOIN, BLAKE, ON_BLAKE],
    [BLAKE, ON_BLAKE, BITCOIN, ON_BITCOIN],
  ] as const)('saves nothing for %s that another chain answered', async (from, time, to, other) => {
    server.lists = { [from]: lists(time, SHARED), [to]: lists(other, SHARED) };
    storage.hold('set', from);
    await walletOn(from);
    await held(); // 25 read, the last 5 not asked yet
    await state().enableChain(to, PASSWORD);
    await quiet();
    storage.release!();
    await quiet();

    const saved = await getCachedTransactions(from, ADDRESS);
    expect([...new Set(saved.map((t) => `${t.asset} ${t.timestamp / 1000}`))]).toEqual([`${TICKER[from]} ${time}`]);
    expect(saved).toHaveLength(25);
  }, 60_000);

  it('draws nothing of its own on the chain moved to: no row, no progress, no note', async () => {
    server.lists = { [BITCOIN]: lists(ON_BITCOIN, SHARED), [BLAKE]: [[OWN, ON_BLAKE]] };
    storage.hold('set', BITCOIN);
    await walletOn(BITCOIN);
    await held();
    await state().enableChain(BLAKE, PASSWORD);
    await quiet();
    expect(drawn()).toEqual([OWN]);
    storage.release!();
    await quiet();

    expect(drawn()).toEqual([OWN]);
    expect(state().syncProgress).toBeNull();
    expect(state().historyIssue).toBeNull();
  }, 60_000);

  it('left and come back to while its first sync runs, lets that run draw nothing over the new one', async () => {
    server.lists = { [BITCOIN]: lists(ON_BITCOIN, SHARED), [BLAKE]: [[OWN, ON_BLAKE]] };
    storage.hold('set', BITCOIN);
    await walletOn(BITCOIN);
    await held(); // 25 read, the last 5 not asked yet
    await state().enableChain(BLAKE, PASSWORD);
    await quiet();
    await moveTo(BITCOIN);
    await quiet();
    expect(drawn()).toEqual(SHARED);
    storage.release!(); // the first run ends now, its last asks refused
    await quiet();

    expect(drawn()).toEqual(SHARED);
    expect(state().historyIssue).toBeNull();
  }, 60_000);

  it('begun while the saved list was still being read, neither draws that list nor reads for it, nor calls the wallet offline', async () => {
    server.lists = { [BITCOIN]: lists(ON_BITCOIN, SHARED), [BLAKE]: [[OWN, ON_BLAKE]] };
    server.coins = { [BITCOIN]: 1_000, [BLAKE]: 2_000 };
    await walletOn(BITCOIN);
    await state().enableChain(BLAKE, PASSWORD);
    await quiet();
    storage.hold('get', BITCOIN);
    await moveTo(BITCOIN);
    await held();
    await moveTo(BLAKE);
    await quiet();
    storage.release!();
    await quiet();

    expect(drawn()).toEqual([OWN]);
    expect((await getCachedTransactions(BITCOIN, ADDRESS)).map((t) => t.txid)).not.toContain(OWN);
    expect(state().assets.map((a) => [a.name, a.amountBase])).toEqual([[TICKER[BLAKE], 2_000n]]);
    expect(state().offline).toBe(false);
  }, 60_000);
});

describe('the first sync\'s banner, on an address both chains have', () => {
  it('raised by the chain moved to, is not taken down by a run of the chain left', async () => {
    server.lists = { [BITCOIN]: lists(ON_BITCOIN, SHARED), [BLAKE]: [] };
    await walletOn(BITCOIN);
    await state().enableChain(BLAKE, PASSWORD);
    await quiet();
    storage.hold('get', BITCOIN);
    await moveTo(BITCOIN);
    await held();
    const answer = holdServer(BLAKE); // its first sync, nothing saved, lasts until answered
    await moveTo(BLAKE);
    await vi.waitFor(() => expect(state().syncing).toBe('initial'));
    storage.release!();
    await quiet();
    expect(state().syncing).toBe('initial');

    answer();
    await quiet();
    expect(state().syncing).toBe('idle');
  }, 60_000);

});

describe('the first sync\'s banner, when another network is opened while it is up', () => {
  const BASE = evmChainTarget('base');
  const BASE_READ = { network: { state: 'connected', blockHeight: 50_000_001 }, assets: [], complete: true };
  beforeEach(async () => {
    evm.balances.mockReset().mockResolvedValue(BASE_READ);
    evm.history.mockReset().mockResolvedValue({ txs: [], issue: null, tokensSeen: [] });
    useLiveStore.setState({ evm: { chains: await loadEvmChainInfos(), activeChainKey: null } });
  });

  it('is not shown on Base for Evrmore\'s first look, and is shown again back on Evrmore', async () => {
    const answer = holdServer(EVRMORE);
    await walletOn(EVRMORE);
    expect(state().syncing).toBe('initial');
    await state().enableChain(BASE, PASSWORD);
    await quiet();
    expect(state().syncing).toBe('idle');
    await moveTo(EVRMORE);
    await vi.waitFor(() => expect(state().syncing).toBe('initial'));
    await moveTo(BASE);
    await quiet();
    expect(state().syncing).toBe('idle');
    await moveTo(EVRMORE);
    await vi.waitFor(() => expect(state().syncing).toBe('initial'));

    answer();
    await quiet();
    expect(state().syncing).toBe('idle');
  }, 60_000);

  it('is Evrmore\'s own after a first look on Base still running, which does not take it down', async () => {
    let answerBase!: (read: unknown) => void;
    evm.balances.mockImplementationOnce(() => new Promise((resolve) => (answerBase = resolve)));
    await walletOn(BASE);
    expect(state().syncing).toBe('idle');
    const answer = holdServer(EVRMORE);
    await state().enableChain(EVRMORE, PASSWORD);
    await vi.waitFor(() => expect(state().syncing).toBe('initial'));
    answerBase(BASE_READ);
    await quiet();
    expect(state().syncing).toBe('initial');

    answer();
    await quiet();
    expect(state().syncing).toBe('idle');
  }, 60_000);

  it('is not raised on Base by a look that was still reading the saved list when Base was opened', async () => {
    storage.hold('get', BITCOIN);
    await walletOn(BITCOIN);
    await held();
    await state().enableChain(BASE, PASSWORD);
    await quiet();
    const shown: string[] = [];
    const stop = useLiveStore.subscribe((s) => shown.push(s.syncing));
    storage.release!();
    await quiet();
    stop();

    expect(shown).not.toContain('initial');
  }, 60_000);
});

describe('X Coin, whose rewards go to a bare public key, left and come back to', () => {
  it('still counts them in the balance and in Activity, on the first address and on the next', async () => {
    const seed = await mnemonicToSeed(WORDS);
    const keys = [0, 1].map((i) => deriveAddress(seed, XFER_MAINNET, 0, 0, i));
    /** A reward of `coins` to each of the two keys; returns their ids. */
    const win = (coins: number) =>
      keys.map((key) => {
        const reward = { txid: id(), value: coins * 1e8, address: key.address };
        (server.rewards[scriptToElectrumScripthash(p2pkScript(key.publicKey))] ??= []).push(reward);
        return reward.txid;
      });
    const before = win(5);
    await walletOn('xfer-mainnet'); // the import's scan finds the second key by its reward
    await state().enableChain(BITCOIN, PASSWORD);
    await quiet();
    const away = win(7); // won while on the other chain: nothing saved can answer for these
    await moveTo('xfer-mainnet');
    await quiet();
    await state().refresh(); // the next tick: the sync begun on the way back may have had the first address only
    await quiet();

    expect(state().assets.map((a) => [a.name, a.amountBase])).toEqual([['XFER', 2_400_000_000n]]);
    expect([...drawn()].sort()).toEqual([...before, ...away].sort());
  }, 60_000);
});

describe('an EVM account, left for Bitcoin and come back to while its history is being read', () => {
  it('draws what that read brings: the Electrum provider replaced on the way is not its own', async () => {
    const row = {
      txid: `0x${'11'.repeat(32)}`,
      asset: 'ETH',
      direction: 'in' as const,
      amount: 0.5,
      feeEvr: 0,
      status: 'confirmed' as const,
      blockHeight: 50_000_000,
      timestamp: 1_725_000_000_000,
      counterparty: `0x${'35'.repeat(20)}`,
    };
    evm.balances.mockResolvedValue({ network: { state: 'connected', blockHeight: 50_000_001 }, assets: [], complete: true });
    evm.history.mockResolvedValue({ txs: null, issue: { message: 'rate-limited', detail: '429' }, tokensSeen: [] });
    useLiveStore.setState({ evm: { chains: await loadEvmChainInfos(), activeChainKey: null } });

    await walletOn(evmChainTarget('base'));
    // Base is open, and its read is held. The one begun on the way back is refused for asking too often.
    let answer: ((history: unknown) => void) | undefined;
    evm.history.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    void state().refresh();
    await vi.waitFor(() => expect(answer).toBeDefined(), { timeout: 20_000 });
    await state().enableChain(BITCOIN, PASSWORD);
    await quiet();
    const before = evm.history.mock.calls.length;
    await moveTo(evmChainTarget('base'));
    await quiet();
    expect(evm.history.mock.calls.length).toBeGreaterThan(before); // the way back asked for itself
    answer!({ txs: [row], issue: null, tokensSeen: [] });
    await quiet();

    expect(drawn()).toEqual([row.txid]);
  }, 60_000);
});

describe('a transaction read on one chain', () => {
  it('is not answered from memory on another: not its row, not its time', async () => {
    const [both, bitcoins] = SHARED;
    // Both listed on BLAKE2b: one in a later block there, the other not given at all.
    server.lists = { [BITCOIN]: lists(ON_BITCOIN, [both, bitcoins]), [BLAKE]: [[both, ON_BLAKE], [bitcoins, null]] };
    await walletOn(BITCOIN);
    expect(drawn()).toEqual([both, bitcoins]);
    await state().enableChain(BLAKE, PASSWORD);
    await quiet();

    expect(state().txs.map((t) => [t.txid, t.timestamp / 1000])).toEqual([[both, ON_BLAKE]]);
  }, 60_000);
});
