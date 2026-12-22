// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { WatchedCoinsNote } from './WatchedCoinsNote';
import { RETRY_DELAYS_MS } from './ImmatureRewardsNote';
import { liveService, useLiveStore } from '../../store/liveStore';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const note = (address = 'bc1qx', hide = false) => (
  <WatchedCoinsNote address={address} balanceKey="0" ticker="BTC" scale={8} hide={hide} />
);
const line = () => screen.queryByTestId('live-watched-coins');
/** Let a read that has answered reach the screen. */
const settle = () => act(async () => {});

describe('the line for coins this wallet can see and not spend', () => {
  it('says how much, hidden with the balances, and nothing of one wallet under another', async () => {
    const read = vi.spyOn(liveService(), 'getWatchedSats').mockResolvedValue(35_000n);
    const view = render(note());
    await settle();
    expect(line()?.textContent).toContain('0.00035 BTC is on wrapped or Taproot addresses');
    expect(line()?.textContent).toContain('cannot spend');
    view.rerender(note('bc1qx', true));
    expect(line()?.textContent).toContain('•••• BTC');

    read.mockResolvedValue(null);
    view.rerender(note('bc1qother'));
    expect(line()).toBeNull(); // not yet read for this one
    await settle();
    expect(line()).toBeNull(); // and it has none
  });

  it('reads again after a read that failed, and after a scan', async () => {
    vi.useFakeTimers();
    const read = vi.spyOn(liveService(), 'getWatchedSats').mockRejectedValueOnce(new Error('not connected'));
    read.mockResolvedValue(null);
    render(note());
    await act(() => vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0]));
    expect(read).toHaveBeenCalledTimes(2);

    // A scan is what finds these addresses, and finding them moves no balance.
    read.mockResolvedValue(35_000n);
    await act(async () => {
      useLiveStore.setState((s) => ({ addressScan: { ...s.addressScan, result: { found: 0 } as never } }));
    });
    expect(line()).not.toBeNull();
  });
});
