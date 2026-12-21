// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { WatchedCoinsNote } from './WatchedCoinsNote';
import { liveService } from '../../store/liveStore';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const note = (hide = false) => (
  <WatchedCoinsNote address="bc1qx" balanceKey="0" ticker="BTC" scale={8} hide={hide} />
);

describe('the line for coins this wallet can see and not spend', () => {
  it('says how much, and to move it from the wallet that made the address', async () => {
    vi.spyOn(liveService(), 'getWatchedSats').mockResolvedValue(35_000n);
    render(note());
    const line = await screen.findByTestId('live-watched-coins');
    expect(line.textContent).toContain('0.00035 BTC is on wrapped or Taproot addresses');
    expect(line.textContent).toContain('cannot spend');
  });

  it('hides the amount with the balances', async () => {
    vi.spyOn(liveService(), 'getWatchedSats').mockResolvedValue(35_000n);
    render(note(true));
    expect((await screen.findByTestId('live-watched-coins')).textContent).toContain('•••• BTC');
  });

  it('is nothing when there are none', async () => {
    const read = vi.spyOn(liveService(), 'getWatchedSats').mockResolvedValue(null);
    render(note());
    await vi.waitFor(() => expect(read).toHaveBeenCalled());
    expect(screen.queryByTestId('live-watched-coins')).toBeNull();
  });
});
