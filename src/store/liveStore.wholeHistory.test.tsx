/**
 * @vitest-environment jsdom
 *
 * An EVM account with more history than the saved file keeps. A row once listed stays at a refresh,
 * neither Activity nor the export says it holds everything while Load older is still to be pressed,
 * and Load older finds every row, the ones above the oldest listed included.
 *
 * The real store, history module, saved file, indexer client and mapping, against a fake transfers
 * API that pages as the real one does: four newest lists of 100, each reaching back as far as it
 * happens to.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const ME = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
const OTHER = '0x3535353535353535353535353535353535353535';
const USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';

interface Transfer {
  side: 'fromAddress' | 'toAddress';
  category: 'external' | 'erc20';
  block: number;
  id: number;
}

const hoisted = vi.hoisted(() => ({
  ledger: [] as unknown[],
  /** Every batch of calls the transfers API was asked for. */
  asked: [] as Array<Array<{ method: string; params: unknown[] }>>,
  /** A page key the API refuses: that page cannot be read. */
  refuses: null as string | null,
  /** The hash the node gives the next payment sent. */
  sending: '',
}));

// No node here: a payment confirmed in the store is taken as broadcast.
vi.mock('./evmSend', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./evmSend')>()),
  broadcastEvmPlan: async () => ({ txid: hoisted.sending, nonce: 0n, rawHex: '0x' }),
}));

vi.mock('../services/chain/engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/chain/engine')>();
  return {
    ...actual,
    loadEvmModules: async () => {
      const mod = await import('../services/chain/evm');
      return {
        ...mod,
        alchemyRpcUrl: () => 'https://transfers.invalid',
        createEvmRpcClient: (chain: unknown) => ({
          chain,
          batch: async (calls: Array<{ method: string; params: unknown[] }>) => {
            hoisted.asked.push(calls);
            if (calls.some((c) => pageKeyOf(c) !== undefined && pageKeyOf(c) === hoisted.refuses)) throw new Error('no answer');
            return calls.map(answer);
          },
          call: async () => {
            throw new Error('not used');
          },
          activeEndpoint: () => null,
          lastLatencyMs: () => null,
        }),
      };
    },
  };
});

vi.mock('../services/chain/liveWallet', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/chain/liveWallet')>();
  class LiveWalletService {
    allowBroadcast = false;
    activeWalletId() {
      return 'w-1';
    }
    isUnlocked() {
      return true;
    }
    network() {
      return 'mainnet';
    }
    activeWalletFamily() {
      return 'evm';
    }
    evmChainKey() {
      return 'base';
    }
    getAddress() {
      return ME;
    }
    appUnlocked() {
      return true;
    }
    lock() {}
  }
  return { ...actual, LiveWalletService };
});

vi.mock('./evmBalances', () => ({
  refreshEvmWallet: async () => ({
    network: {
      networkId: 'mainnet',
      state: 'connected',
      latencyMs: 1,
      blockHeight: 1_000_000,
      serverVersion: 'json-rpc',
      updatedAt: Date.now(),
      tipTime: null,
    },
    assets: [],
    complete: true,
  }),
  readEvmDiscoveredBalances: async () => ({ rows: [], complete: true }),
  evmProviderFor: async () => (hoisted.sending ? { rpc: { batch: async () => [] } } : null),
}));
vi.mock('../services/prices', () => ({ fetchPrices: async () => ({}) }));

import { useLiveStore } from './liveStore';
import { resetEvmIndexersForTests } from './evmHistory';
import { loadEvmHistoryCache } from './evmHistoryCache';
import type { EvmSendPlan } from './evmSend';
import { MemoryStorageAdapter, setStorageForTests } from '../services/storage';
import { ActivityPager } from '../components/ActivityPager';
import { LiveSettings } from '../screens/live/LiveSettings';
import { NavProvider } from '../screens/live/LiveNav';
import type { WalletSummary } from '../services/chain/liveWallet';

const txid = (id: number) => '0x' + id.toString(16).padStart(64, '0');

const pageKeyOf = (call: { params: unknown[] }) => (call.params[0] as { pageKey?: string } | undefined)?.pageKey;

/** One `alchemy_getAssetTransfers` answer from the ledger, newest first, 100 a page. */
function answer(call: { method: string; params: unknown[] }) {
  if (call.method !== 'alchemy_getAssetTransfers') return { ok: true as const, result: null };
  const p = call.params[0] as Record<string, unknown> & { category: string[] };
  const side = p.fromAddress ? 'fromAddress' : 'toAddress';
  const from = Number(p.fromBlock);
  const to = p.toBlock === 'latest' ? Infinity : Number(p.toBlock);
  const all = (hoisted.ledger as Transfer[])
    .filter((t) => t.side === side && p.category.includes(t.category) && t.block >= from && t.block <= to)
    .sort((a, b) => b.block - a.block);
  const at = Number(p.pageKey ?? 0);
  const transfers = all.slice(at, at + 100).map((t) => ({
    blockNum: '0x' + t.block.toString(16),
    uniqueId: `${txid(t.id)}:${t.category}`,
    hash: txid(t.id),
    from: side === 'fromAddress' ? ME : OTHER,
    to: side === 'fromAddress' ? OTHER : ME,
    value: 1,
    asset: t.category === 'erc20' ? 'USDC' : 'ETH',
    category: t.category,
    rawContract:
      t.category === 'erc20'
        ? { value: '0xf4240', address: USDC, decimal: '0x6' }
        : { value: '0x38d7ea4c68000', address: null, decimal: null },
    metadata: { blockTimestamp: new Date(1_700_000_000_000 + t.block * 1000).toISOString() },
  }));
  return { ok: true as const, result: { transfers, ...(all.length > at + 100 ? { pageKey: String(at + 100) } : {}) } };
}

let nextId = 1;
/** `count` transfers of one list, the newest at block `top`, one every `step` blocks. */
function list(side: Transfer['side'], category: Transfer['category'], count: number, top: number, step: number): Transfer[] {
  return Array.from({ length: count }, (_, i) => ({ side, category, block: top - i * step, id: nextId++ }));
}

/** 269 transfers. The newest read has 239 of them: 30 received coins are past its 100, though
 *  newer than the oldest row it lists. */
function busyLedger(): Transfer[] {
  return [
    ...list('fromAddress', 'external', 60, 989_000, 1_000),
    ...list('fromAddress', 'erc20', 60, 988_500, 1_000),
    ...list('toAddress', 'external', 130, 990_000, 10),
    ...list('toAddress', 'erc20', 19, 980_000, 2_000),
  ];
}

const BASE = {
  key: 'base',
  chainId: 8453,
  displayName: 'Base',
  nativeTicker: 'ETH',
  nativeDecimals: 18,
  explorerTxUrl: 'https://basescan.org/tx/{txid}',
  homepage: 'https://example.test',
  young: false,
  recentlyAdded: false,
  feeModel: 'eip1559' as const,
  l1DataFee: true,
  indexer: null,
  alchemy: true,
  trustWalletChain: null,
  tokenListSlug: null,
  defaultTokens: [],
};

const wallet: WalletSummary = {
  id: 'w-1',
  name: 'EVM account',
  network: '',
  createdAt: 1,
  active: true,
  kind: 'seed',
  address: ME,
  passwordless: false,
  family: 'evm',
  evmChainKey: 'base',
};

/** The app opened: nothing on screen, only what was saved to read from. */
function open() {
  useLiveStore.setState({
    phase: 'ready',
    address: ME,
    addresses: [{ index: 0, address: ME }],
    wallets: [wallet],
    activeWalletId: 'w-1',
    assets: [],
    txs: [],
    network: null,
    evm: { chains: [BASE], activeChainKey: 'base' },
    evmTokens: { tracked: [], discovered: [{ address: USDC, symbol: 'USDC', decimals: 6, trusted: true }] },
    historyIssue: null,
    olderHistory: { canLoadOlder: null, cursor: null, loading: false, error: null },
  });
}

/** One refresh, with its history read. */
async function refresh() {
  await useLiveStore.getState().refresh();
  // The first read also loads the EVM engine, which takes a moment in a fresh test process.
  await vi.waitFor(() => expect(useLiveStore.getState().historyLoading).toBe(false), { timeout: 10_000 });
}

async function loadOlderToTheEnd() {
  for (let press = 0; press < 20 && useLiveStore.getState().olderHistory.canLoadOlder === true; press++) {
    await useLiveStore.getState().loadOlderActivity();
  }
}

const listed = () => useLiveStore.getState().txs.map((t) => t.txid);
const saved = async () => (await loadEvmHistoryCache('base', ME))?.rows ?? [];

/** What Activity's last page says under the list. */
function lastPage(): 'load older' | 'whole' | 'neither' {
  cleanup();
  render(<ActivityPager page={1} totalPages={1} onPage={() => {}} idPrefix="activity" />);
  if (screen.queryByTestId('activity-load-older')) return 'load older';
  return screen.queryByText('That is the whole history this wallet can list.') ? 'whole' : 'neither';
}

/** What Settings says the export holds. */
function exportWords(): string {
  cleanup();
  useLiveStore.setState({ settingsMode: 'expert' });
  render(
    <NavProvider value={{ tab: 'assets', section: 'settings', openTab: () => {}, openSettings: () => {} }}>
      <LiveSettings onBack={() => {}} onOpenAddressBook={() => {}} />
    </NavProvider>,
  );
  fireEvent.click(screen.getByTestId('live-settings-row-transactions'));
  return screen.getByTestId('live-export-note').textContent ?? '';
}

beforeEach(() => {
  nextId = 1;
  hoisted.asked = [];
  hoisted.refuses = null;
  hoisted.sending = '';
  setStorageForTests(new MemoryStorageAdapter());
  resetEvmIndexersForTests();
  open();
});

afterEach(() => {
  cleanup();
});

describe('an account with more history than the saved file keeps', () => {
  it('keeps every listed row at a refresh, and saves 200 from the first read on', async () => {
    hoisted.ledger = busyLedger();
    await refresh();
    const first = listed();
    expect(first).toHaveLength(239);
    expect(await saved()).toHaveLength(200);
    expect(lastPage()).toBe('load older');

    await refresh();
    expect(listed()).toEqual(first);
    expect(await saved()).toHaveLength(200);
    expect(lastPage()).toBe('load older');
    expect(exportWords()).toBe(
      'Download the 239 transactions listed so far as a CSV file. For older ones, first press Load older at the end of Activity.',
    );
  });

  it('opened again, calls the saved 200 neither whole nor all', async () => {
    hoisted.ledger = busyLedger();
    await refresh();
    open();
    // Before anything has answered, only the saved rows are known.
    useLiveStore.setState({ txs: await saved() });
    expect(exportWords()).toMatch(/^Download the 200 transactions listed so far/);

    open();
    await refresh();
    expect(listed()).toHaveLength(200);
    expect(lastPage()).toBe('load older');
    expect(exportWords()).toMatch(/^Download the 200 transactions listed so far/);
  });

  it('keeps the whole list, and may still call it whole, at a refresh after Load older reached the end', async () => {
    hoisted.ledger = list('fromAddress', 'external', 250, 989_000, 10);
    await refresh();
    await loadOlderToTheEnd();
    const walked = listed();
    expect(walked).toHaveLength(250);

    await refresh();
    expect(listed()).toEqual(walked);
    expect(lastPage()).toBe('whole');
    expect(exportWords()).toBe('Download all 250 transactions as a CSV file.');
    expect(await saved()).toHaveLength(100);
  });

  it('lets Load older find every row, the ones newer than the oldest listed too', async () => {
    hoisted.ledger = busyLedger();
    await refresh();
    open();
    await refresh();

    await useLiveStore.getState().loadOlderActivity();
    expect(listed().length).toBeGreaterThan(200);

    await loadOlderToTheEnd();
    expect(new Set(listed())).toEqual(new Set((hoisted.ledger as Transfer[]).map((t) => txid(t.id))));
    expect(listed()).toHaveLength(269);
    expect(lastPage()).toBe('whole');
    expect(exportWords()).toBe('Download all 269 transactions as a CSV file.');
  });

  it('keeps a list longer than a thousand rows: the walk drops nothing', async () => {
    hoisted.ledger = list('fromAddress', 'external', 1_100, 989_000, 10);
    await refresh();
    await loadOlderToTheEnd();
    expect(listed()).toHaveLength(1_100);
    expect(lastPage()).toBe('whole');
  });

  it('keeps more than a thousand rows at the next refresh too', async () => {
    hoisted.ledger = list('fromAddress', 'external', 1_100, 989_000, 10);
    await refresh();
    await loadOlderToTheEnd();
    const walked = listed();
    expect(walked).toHaveLength(1_100);

    await refresh();
    expect(listed()).toEqual(walked);
  });
});

describe('a press of Load older that fails part of the way', () => {
  it('is taken up again at the page that failed, and lists every row once', async () => {
    const all = list('fromAddress', 'external', 450, 989_000, 10);
    const every = all.map((t) => txid(t.id));
    // Two reads, a hundred newer transfers between them: 200 listed, the first two pages of a walk.
    hoisted.ledger = all.slice(100);
    await refresh();
    hoisted.ledger = all;
    await refresh();
    expect(listed()).toEqual(every.slice(0, 200));

    hoisted.refuses = '200';
    await useLiveStore.getState().loadOlderActivity();
    expect(useLiveStore.getState().olderHistory.error).toMatch(/could not be loaded/);
    expect(listed()).toEqual(every.slice(0, 200));

    hoisted.refuses = null;
    hoisted.asked = [];
    await useLiveStore.getState().loadOlderActivity();
    expect(hoisted.asked[0].map(pageKeyOf)).toEqual(['200']);
    expect(listed()).toEqual(every.slice(0, 300));

    await loadOlderToTheEnd();
    expect(listed()).toEqual(every);
    expect(lastPage()).toBe('whole');
  });
});

describe('an account with less than a page of history', () => {
  it('lists, saves and says what it did before', async () => {
    hoisted.ledger = [...list('fromAddress', 'external', 3, 989_000, 1_000), ...list('toAddress', 'erc20', 2, 980_000, 2_000)];
    await refresh();
    const first = listed();
    expect(first).toHaveLength(5);
    await refresh();
    expect(listed()).toEqual(first);
    expect(await saved()).toHaveLength(5);
    expect(lastPage()).toBe('load older');
    expect(exportWords()).toBe('Download all 5 transactions as a CSV file.');

    await useLiveStore.getState().loadOlderActivity();
    expect(listed()).toEqual(first);
    expect(lastPage()).toBe('whole');
  });
});

/** A payment confirmed in the wallet: listed at once, from the plan, as pending. */
async function send(id: number) {
  hoisted.sending = txid(id);
  useLiveStore.setState({
    evmSend: {
      chainKey: 'base',
      from: ME,
      to: OTHER,
      asset: { kind: 'native', ticker: 'ETH', decimals: 18 },
      amountBase: 10n ** 15n,
      quote: { estimatedTotal: 10n ** 12n },
    } as unknown as EvmSendPlan,
  });
  await useLiveStore.getState().confirmEvmSend();
}

const statuses = (id: number) => useLiveStore.getState().txs.filter((t) => t.txid === txid(id)).map((t) => t.status);

describe('a payment just sent', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is gone at a refresh after its time if the source never lists it, and if it does is there once, as the source says', async () => {
    hoisted.ledger = list('fromAddress', 'external', 3, 989_000, 1_000);
    await refresh();
    const before = listed();

    await send(9001); // dropped: the source never has it
    await send(9002);
    await refresh();
    expect(statuses(9001)).toEqual(['pending']);
    expect(statuses(9002)).toEqual(['pending']);

    hoisted.ledger = [...hoisted.ledger, { side: 'fromAddress', category: 'external', block: 989_500, id: 9002 }];
    // Past the ten minutes a row nobody lists is kept.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 11 * 60_000);
    await refresh();
    expect(listed()).toEqual([txid(9002), ...before]);
    expect(statuses(9002)).toEqual(['confirmed']);
    expect(useLiveStore.getState().txs[0].blockHeight).toBe(989_500);
  });
});
