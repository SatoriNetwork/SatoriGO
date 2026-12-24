/**
 * @vitest-environment jsdom
 *
 * Featured pools on the staking screen: a featured pool is placed first,
 * above the regular order, with no mark on its row; every other row is as before,
 * and a failed featured read leaves the list rendering in its regular order.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { LiveStaking } from './LiveStaking';
import { NavProvider } from './LiveNav';
import { useLiveStore } from '../../store/liveStore';
import { fetchFeaturedPools } from '../../services/featuredPools';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import { pressEveryBack, pressEveryTab, unanswered } from '../../test/pressBack';
import { joinPool, leavePool, type PoolInfo } from '../../services/satoriPool';
import { LiveWalletService } from '../../services/chain/liveWallet';

// The EVM engine, as the build with it loads it: the store's join and leave want a Base account.
vi.mock('../../services/chain/engine', async (original) => ({
  ...(await original<typeof import('../../services/chain/engine')>()),
  loadEvmModules: async () => import('../../services/chain/evm'),
}));
vi.mock('../../services/satoriPool', async (original) => ({
  ...(await original<typeof import('../../services/satoriPool')>()),
  joinPool: vi.fn(),
  leavePool: vi.fn(),
}));

const NAV_VALUE = { tab: 'assets' as const, section: 'home' as const, openTab: () => {}, openSettings: () => {} };

const addr = (n: number) => '0x' + n.toString(16).padStart(40, '0');
const POOLS: PoolInfo[] = [
  { address: addr(1), alias: null, commission: 1 },
  { address: addr(2), alias: 'Alpha Pool', commission: 10 },
  { address: '0x' + 'AB'.repeat(20), alias: 'Beta Pool', commission: 40 },
];
const FEATURED_ADDR = '0x' + 'ab'.repeat(20);

const initialStaking = useLiveStore.getState().staking;
const initialRefresh = useLiveStore.getState().refreshStaking;

function renderScreen() {
  return render(
    <NavProvider value={NAV_VALUE}>
      <LiveStaking onBack={() => {}} />
    </NavProvider>,
  );
}

/** Stand-in for the store refresh: the pool list as given, plus the featured
 *  list read through the real fetchFeaturedPools against a stubbed fetch. */
function useRefreshWithFeatured() {
  useLiveStore.setState({
    refreshStaking: async () => {
      const featured = await fetchFeaturedPools('https://gateway.example');
      useLiveStore.setState((s) => ({
        staking: { ...s.staking, pools: POOLS, featured, addressStatuses: [], loading: false, loaded: true, error: null },
      }));
    },
  });
}

const rowCount = () =>
  screen
    .getByTestId('staking-pool-list')
    .querySelectorAll('.token-row')
    .length;

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
  useLiveStore.setState({ assets: [], staking: { ...initialStaking, addressStatuses: [] } });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useLiveStore.setState({ staking: initialStaking, refreshStaking: initialRefresh });
});

describe('featured pools on the staking screen', () => {
  it('places the featured pool first, with no mark on its row', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ pools: [FEATURED_ADDR] }) })));
    useRefreshWithFeatured();
    renderScreen();

    await waitFor(() => {
      const first = screen.getByTestId('staking-pool-list').querySelectorAll('.token-row')[0];
      expect(first).toHaveTextContent('Beta Pool');
    });
    const rows = screen.getByTestId('staking-pool-list').querySelectorAll('.token-row');
    expect(rows).toHaveLength(3);
    expect(rows[1]).toHaveTextContent('Alpha Pool');
    expect(rows[2]).toHaveTextContent('Unnamed pool');
    expect(screen.queryByText(/Featured/)).not.toBeInTheDocument();
  });

  it('still lists every pool in the regular order when the featured read fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('network down'); }));
    useRefreshWithFeatured();
    renderScreen();

    await waitFor(() => expect(rowCount()).toBe(3));
    const rows = screen.getByTestId('staking-pool-list').querySelectorAll('.token-row');
    expect(rows[0]).toHaveTextContent('Alpha Pool');
    expect(rows[1]).toHaveTextContent('Beta Pool');
    expect(rows[2]).toHaveTextContent('Unnamed pool');
    expect(screen.queryByTestId('staking-error')).not.toBeInTheDocument();
  });

  it('keeps the regular order for a featured address that is not an open pool', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ pools: [addr(99)] }) })));
    useRefreshWithFeatured();
    renderScreen();

    await waitFor(() => expect(rowCount()).toBe(3));
    const rows = screen.getByTestId('staking-pool-list').querySelectorAll('.token-row');
    expect(rows[0]).toHaveTextContent('Alpha Pool');
  });
});

describe('joining while the amount is unread', () => {
  const scan = (owed?: object) => ({ scanning: false, scanned: 0, result: null, error: null, owed });
  const satori = [{ name: 'SATORI', amountBase: 100_000_000n, scale: 8, decimals: 8, isNative: false }];
  afterEach(() => useLiveStore.setState({ address: '', addressScan: scan() }));

  it('Join is held and says it is loading, not that there is no SATORI, until the scan ends', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ pools: [] }) })));
    useLiveStore.setState({ address: addr(9), assets: [], addressScan: scan({}) });
    useRefreshWithFeatured();
    renderScreen();

    const join = () => screen.getByTestId(`staking-join-${POOLS[2].address.slice(0, 8)}`);
    const note = () => screen.queryByTestId(`staking-join-note-${POOLS[2].address.slice(0, 8)}`);
    await waitFor(() => expect(rowCount()).toBe(3));
    expect(join()).toBeDisabled();
    expect(note()).toHaveTextContent('Loading…');

    // Some SATORI read on the first addresses: still a part.
    act(() => useLiveStore.setState({ assets: satori }));
    expect(join()).toBeDisabled();
    expect(note()).toHaveTextContent('Loading…');

    act(() => useLiveStore.setState({ addressScan: scan() }));
    expect(join()).toBeEnabled();
    expect(note()).toBeNull();
  });
});

describe('joining or leaving a pool that is not answered yet', () => {
  afterEach(() => vi.restoreAllMocks());

  /** A Base account on the screen, and the press that joins or leaves, through the store's own action: the pool has
   *  been asked and has not answered. */
  async function asked(does: 'join' | 'leave', props: { onBack?(): void; onRewards?(): void } = {}, nav = NAV_VALUE) {
    const pool = unanswered<void>();
    const call = vi.mocked(does === 'join' ? joinPool : leavePool);
    call.mockReset().mockReturnValue(pool.answer as ReturnType<typeof call>);
    vi.stubGlobal('fetch', async () => Promise.reject(new Error('offline')));
    // The chains are read once, as the app starts; the account is Base's, with a key that signs.
    await useLiveStore.getState().init();
    await waitFor(() => expect(useLiveStore.getState().evm.chains.length).toBeGreaterThan(0));
    vi.spyOn(LiveWalletService.prototype, 'activeWalletFamily').mockReturnValue('evm');
    vi.spyOn(LiveWalletService.prototype, 'evmChainKey').mockReturnValue('base');
    vi.spyOn(LiveWalletService.prototype, 'satoriPoolSigner').mockReturnValue({ address: addr(9), sign: () => ({ aliasPubkey: '', signature: '' }) });
    useLiveStore.setState((s) => ({
      refreshStaking: async () => {},
      assets: [{ name: 'SATORI', amountBase: 100n, scale: 0 }] as unknown as typeof s.assets,
      staking: { ...s.staking, pools: POOLS, loaded: true, addressStatuses: does === 'leave' ? [{ address: addr(9), poolAddress: POOLS[2].address }] : [] },
    }));
    render(
      <NavProvider value={nav}>
        <LiveStaking onBack={props.onBack ?? (() => {})} onRewards={props.onRewards} />
      </NavProvider>,
    );
    fireEvent.click(screen.getByTestId(does === 'join' ? `staking-join-${POOLS[2].address.slice(0, 8)}` : 'staking-leave'));
    fireEvent.click(screen.getByTestId('staking-confirm-submit'));
    await waitFor(() => expect(call).toHaveBeenCalled());
    return pool;
  }

  /** The pool says no, and the screen tells it. */
  async function refused(pool: { refused(err: Error): void }) {
    act(() => pool.refused(new Error('the pool said no')));
    await waitFor(() => expect(screen.getByTestId('staking-error').textContent).toContain('the pool said no'));
  }

  it('Back changes nothing, and what came of it is told', async () => {
    const onBack = vi.fn();
    const pool = await asked('join', { onBack });
    pressEveryBack();
    expect(onBack).not.toHaveBeenCalled();

    await refused(pool);
    fireEvent.click(screen.getByLabelText('Back'));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('a bottom tab changes nothing, and leaves once what came of it is on the screen', async () => {
    const openTab = vi.fn();
    const openSettings = vi.fn();
    const pool = await asked('leave', {}, { ...NAV_VALUE, openTab, openSettings });
    pressEveryTab();
    expect(openTab).not.toHaveBeenCalled();
    expect(openSettings).not.toHaveBeenCalled();

    await refused(pool);
    pressEveryTab();
    expect(openTab.mock.calls).toEqual([['assets'], ['activity'], ['network']]);
    expect(openSettings).toHaveBeenCalledTimes(1);
  });

  it('Claim rewards does not leave, and does once what came of it is on the screen', async () => {
    const onRewards = vi.fn();
    const pool = await asked('join', { onRewards });
    fireEvent.click(screen.getByTestId('staking-rewards'));
    expect(onRewards).not.toHaveBeenCalled();

    await refused(pool);
    fireEvent.click(screen.getByTestId('staking-rewards'));
    expect(onRewards).toHaveBeenCalledTimes(1);
  });
});
