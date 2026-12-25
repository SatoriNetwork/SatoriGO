/**
 * @vitest-environment jsdom
 *
 * The Monero home during a scan: the balance and the header status say what is
 * true while wallet2 is still reading the chain. Real store; only
 * `activeFamily` is pinned (a Monero wallet needs the engine to exist), and
 * the Monero slice is set directly, the way the scan's progress reports set it,
 * or a fake wallet host is looked at through the store's own refresh.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, cleanup, fireEvent } from '@testing-library/react';

const hoisted = vi.hoisted(() => ({ family: 'monero' as string }));

vi.mock('../../store/liveStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../store/liveStore')>();
  return { ...actual, activeFamily: () => hoisted.family };
});

vi.mock('../../services/prices', () => ({
  fetchPrices: async () => ({}),
}));

import { LiveWalletService } from '../../services/chain/liveWallet';
import type { MoneroBalance, MoneroSyncProgress } from '../../services/chain/monero/scanner';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import { NavProvider } from './LiveNav';

class NoNetWebSocket {
  static readonly OPEN = 1;
  constructor() {
    throw new Error('no network in unit tests');
  }
}

type LiveStoreModule = typeof import('../../store/liveStore');
let storeMod: LiveStoreModule;
let LiveHome: (typeof import('./LiveHome'))['LiveHome'];
const state = () => storeMod.useLiveStore.getState();

const NAV_VALUE = { tab: 'assets' as const, section: 'home' as const, openTab: () => {}, openSettings: () => {} };
function renderHome() {
  return render(
    <NavProvider value={NAV_VALUE}>
      <LiveHome onReceive={() => {}} onSend={() => {}} onSelectAsset={() => {}} onSelectTx={() => {}} />
    </NavProvider>,
  );
}

const SYNC = { height: 3_100_000, startHeight: 3_000_000, endHeight: 3_200_000, percent: 50 };
const BALANCE = { total: 2_000_000_000_000n, unlocked: 2_000_000_000_000n, height: 3_200_000, daemonHeight: 3_200_000 };
const NETWORK = {
  networkId: 'mainnet',
  state: 'connected' as const,
  latencyMs: 0,
  blockHeight: 3_200_000,
  serverVersion: 'monerod',
  updatedAt: 1,
  tipTime: null,
};

function setMonero(monero: Partial<ReturnType<typeof state>['monero']>, rest: Record<string, unknown> = {}) {
  storeMod.useLiveStore.setState((s) => ({ monero: { ...s.monero, ...monero }, ...rest }));
}

beforeAll(async () => {
  (globalThis as { WebSocket?: unknown }).WebSocket = NoNetWebSocket;
  storeMod = await import('../../store/liveStore');
  LiveHome = (await import('./LiveHome')).LiveHome;
});

beforeEach(async () => {
  hoisted.family = 'monero';
  setStorageForTests(new MemoryStorageAdapter());
  await state().resetLiveWallet();
  await state().init();
});

afterEach(() => {
  state().stopAutoRefresh();
  cleanup();
});

describe('Monero home during the first scan of a new wallet', () => {
  beforeEach(() => {
    setMonero(
      { status: 'syncing', balance: null, sync: SYNC },
      { loadingRefresh: true, assets: [], network: null, offline: false, lastSyncAt: null },
    );
  });

  it('shows a pending balance and its line instead of a grey placeholder, never "0"', () => {
    renderHome();
    expect(screen.getByTestId('live-balance-hero')).toHaveTextContent('…');
    expect(screen.getByTestId('live-balance-hero').textContent).not.toMatch(/\b0\b/);
    expect(screen.getByTestId('live-xmr-balance-pending')).toHaveTextContent('Balance appears when the scan finishes.');
    // The hero's placeholder is the 160px bar; the asset list's own rows are not under test.
    expect(Array.from(document.querySelectorAll<HTMLElement>('.skeleton')).some((e) => e.style.width === '160px')).toBe(false);
    // The bar stays.
    expect(screen.getByTestId('live-xmr-sync-progress')).toBeTruthy();
  });

  it('the pill names the scan height and says syncing, not connecting', () => {
    renderHome();
    const pill = screen.getByTestId('live-network-pill');
    expect(pill.getAttribute('data-block')).toBe('3100000');
    expect(screen.getByTestId('sync-status')).toHaveTextContent('Syncing 100,000/200,000');
    expect(screen.getByTestId('live-led').getAttribute('data-state')).toBe('syncing');
  });

  it('before the first progress report the label is plain Syncing', () => {
    setMonero({ sync: null });
    renderHome();
    expect(screen.getByTestId('sync-status')).toHaveTextContent('Syncing…');
    expect(screen.getByTestId('live-network-pill').getAttribute('data-block')).toBeNull();
  });
});

describe('Monero home during a re-scan of a wallet that already synced', () => {
  it('never says Synced or shows the connected dot while the scan runs, and keeps the known balance', () => {
    setMonero(
      { status: 'syncing', balance: BALANCE, sync: SYNC },
      { loadingRefresh: false, assets: [], network: NETWORK, offline: false, lastSyncAt: 1 },
    );
    renderHome();
    expect(screen.getByTestId('sync-status')).toHaveTextContent('Syncing 100,000/200,000');
    expect(screen.getByTestId('live-led').getAttribute('data-state')).toBe('syncing');
    expect(screen.getByTestId('live-balance-hero')).toHaveTextContent('2');
    expect(screen.queryByTestId('live-xmr-balance-pending')).toBeNull();
  });
});

describe('Monero home once synced is unchanged', () => {
  it('shows the green dot with no status words and the balance', () => {
    setMonero(
      { status: 'synced', balance: BALANCE, sync: null },
      { loadingRefresh: false, assets: [], network: NETWORK, offline: false, lastSyncAt: 1 },
    );
    renderHome();
    expect(screen.queryByTestId('sync-status')).toBeNull();
    expect(screen.getByTestId('live-led').getAttribute('data-state')).toBe('connected');
    expect(screen.getByTestId('live-network-pill').getAttribute('data-block')).toBe('3200000');
    expect(screen.queryByTestId('live-xmr-balance-pending')).toBeNull();
    expect(screen.getByTestId('live-xmr-sync')).toHaveTextContent('Synced to block 3,200,000.');
  });
});

describe('a synced Monero wallet looked at again', () => {
  const TIP = 3_835_508;
  const SYNCED = 'Synced to block 3,835,508.';
  const at = (height: number, daemonHeight: number): MoneroBalance => ({ total: 0n, unlocked: 0n, height, daemonHeight });
  const report = (height: number, startHeight: number, endHeight: number): MoneroSyncProgress => ({
    height,
    startHeight,
    endHeight,
    percent: endHeight > startHeight ? ((height - startHeight) / (endHeight - startHeight)) * 100 : 100,
  });

  /** Home on a synced wallet whose node stands at `nodeTip`. The look it then takes stays open:
   *  `says` is one progress report of it, `ends` its end. */
  async function look(nodeTip: number, start: () => unknown = () => void state().refresh({ silent: true })) {
    const proto = LiveWalletService.prototype;
    vi.spyOn(proto, 'activeWalletFamily').mockReturnValue('monero');
    vi.spyOn(proto, 'activeWalletId').mockReturnValue('w1');
    let onProgress: (p: MoneroSyncProgress) => void = () => {};
    let finish: (b: MoneroBalance) => void = () => {};
    let now = at(TIP, nodeTip);
    const host = {
      walletId: 'w1',
      balance: async () => now,
      history: async () => [],
      sync: (cb: typeof onProgress) => {
        onProgress = cb;
        return new Promise<MoneroBalance>((resolve) => (finish = resolve));
      },
      close: async () => {},
    } as unknown as NonNullable<ReturnType<typeof state>['monero']['host']>;
    setMonero(
      { host, status: 'synced', balance: at(TIP, TIP), sync: null },
      { address: '4synced', loadingRefresh: false, assets: [], network: { ...NETWORK, blockHeight: TIP }, offline: false, lastSyncAt: 1 },
    );
    renderHome();
    const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
    await act(async () => {
      start();
      await settle();
    });
    return {
      says: async (p: MoneroSyncProgress) => act(async () => onProgress(p)),
      ends: async (height: number) =>
        act(async () => {
          now = at(height, height);
          finish(now);
          await settle();
        }),
    };
  }
  const line = () => screen.getByTestId('live-xmr-sync').textContent;
  const header = () => screen.queryByTestId('sync-status')?.textContent ?? '';

  afterEach(() => vi.restoreAllMocks());

  it.each([
    ['the look it takes by itself', undefined],
    ['a press of Refresh', () => fireEvent.click(screen.getByLabelText('Refresh'))],
  ])('never reads Syncing when there is no block to read: %s', async (_, start) => {
    const scan = await look(TIP, start);
    const seen = [[line(), header()]];
    await scan.says(report(TIP, TIP, TIP));
    seen.push([line(), header()]);
    await scan.ends(TIP);
    seen.push([line(), header()]);
    expect(seen).toEqual([
      [SYNCED, ''],
      [SYNCED, ''],
      [SYNCED, ''],
    ]);
  });

  it('says it is syncing at once when it is behind, then counts the new blocks', async () => {
    const scan = await look(TIP + 20);
    expect(line()).toBe('Syncing with the Monero network. Keep this window open.');
    await scan.says(report(TIP + 10, TIP, TIP + 20));
    expect(screen.getByTestId('live-xmr-sync-line').textContent).toBe('Syncing 10 / 20 blocks (50%)');
    expect(header()).toContain('Syncing 10/20');
    await scan.ends(TIP + 20);
    expect(line()).toBe('Synced to block 3,835,528.');
  });

  it('counts a block that came in after the look began', async () => {
    const scan = await look(TIP);
    await scan.says(report(TIP, TIP, TIP + 1));
    expect(screen.getByTestId('live-xmr-sync-line').textContent).toBe('Syncing 0 / 1 blocks (0%)');
    await scan.ends(TIP + 1);
    expect(line()).toBe('Synced to block 3,835,509.');
  });
});

describe('the line under the balance before the first progress report', () => {
  it.each([
    ['the phone app', true, 'Keep the app open.'],
    ['the extension', false, 'Keep this window open.'],
  ])('in %s', (_, phone, words) => {
    if (phone) document.documentElement.dataset.native = 'true';
    setMonero(
      { status: 'syncing', balance: null, sync: null },
      { loadingRefresh: true, assets: [], network: null, offline: false, lastSyncAt: null },
    );
    renderHome();
    expect(screen.getByTestId('live-xmr-sync').textContent).toBe(`Syncing with the Monero network. ${words}`);
    delete document.documentElement.dataset.native;
  });
});
