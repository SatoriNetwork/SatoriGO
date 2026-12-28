/**
 * @vitest-environment jsdom
 *
 * The Satori tab's host (screens/satoriPage) stands beside the wallet's own pages, not among them: a lock takes those
 * away and not the host, so a send of the section's that is out keeps its screen.
 */

import { useEffect } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({ drawn: 0, gone: 0 }));

vi.mock('./screens/live/LiveApp', () => ({ LiveApp: () => null }));
vi.mock('./screens/satoriPage/SatoriPage', () => ({
  SatoriPage: ({ session }: { session: { unlocked: boolean } }) => {
    useEffect(() => {
      host.drawn++;
      return () => void host.gone++;
    }, []);
    return <p>{session.unlocked ? 'open' : 'locked'}</p>;
  },
}));

import { App } from './App';
import { useLiveStore } from './store/liveStore';

afterEach(cleanup);

describe("the Satori tab's host", () => {
  it('stays through a lock, and is told the wallet is locked', async () => {
    render(<App />);
    await act(async () => useLiveStore.setState({ phase: 'ready' }));
    await screen.findByText('open');
    await act(async () => useLiveStore.getState().lock());
    await screen.findByText('locked');
    expect(host).toEqual({ drawn: 1, gone: 0 });
  });
});
