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
import { pressEveryBack, pressEveryTab } from '../../test/pressBack';
import type { PoolInfo } from '../../services/satoriPool';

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

describe('joining or leaving a pool that is not answered yet', () => {
  it('Back changes nothing, and what came of it is told', () => {
    const onBack = vi.fn();
    useLiveStore.setState((s) => ({ refreshStaking: async () => {}, staking: { ...s.staking, pools: POOLS, loaded: true, submitting: true } }));
    render(
      <NavProvider value={NAV_VALUE}>
        <LiveStaking onBack={onBack} />
      </NavProvider>,
    );
    pressEveryBack();
    expect(onBack).not.toHaveBeenCalled();

    act(() => useLiveStore.setState((s) => ({ staking: { ...s.staking, submitting: false, error: 'the pool said no' } })));
    expect(screen.getByTestId('staking-error').textContent).toContain('the pool said no');
    fireEvent.click(screen.getByLabelText('Back'));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('a bottom tab changes nothing, and leaves once what came of it is on the screen', () => {
    const openTab = vi.fn();
    const openSettings = vi.fn();
    useLiveStore.setState((s) => ({ refreshStaking: async () => {}, staking: { ...s.staking, pools: POOLS, loaded: true, submitting: true } }));
    render(
      <NavProvider value={{ ...NAV_VALUE, openTab, openSettings }}>
        <LiveStaking onBack={() => {}} />
      </NavProvider>,
    );
    pressEveryTab();
    expect(openTab).not.toHaveBeenCalled();
    expect(openSettings).not.toHaveBeenCalled();

    act(() => useLiveStore.setState((s) => ({ staking: { ...s.staking, submitting: false, error: 'the pool said no' } })));
    pressEveryTab();
    expect(openTab.mock.calls).toEqual([['assets'], ['activity'], ['network']]);
    expect(openSettings).toHaveBeenCalledTimes(1);
  });

  it('Claim rewards does not leave, and does once what came of it is on the screen', () => {
    const onRewards = vi.fn();
    useLiveStore.setState((s) => ({ refreshStaking: async () => {}, staking: { ...s.staking, pools: POOLS, loaded: true, submitting: true } }));
    render(
      <NavProvider value={NAV_VALUE}>
        <LiveStaking onBack={() => {}} onRewards={onRewards} />
      </NavProvider>,
    );
    fireEvent.click(screen.getByTestId('staking-rewards'));
    expect(onRewards).not.toHaveBeenCalled();

    act(() => useLiveStore.setState((s) => ({ staking: { ...s.staking, submitting: false, error: 'the pool said no' } })));
    fireEvent.click(screen.getByTestId('staking-rewards'));
    expect(onRewards).toHaveBeenCalledTimes(1);
  });
});
