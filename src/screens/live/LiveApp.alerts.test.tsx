/**
 * @vitest-environment jsdom
 *
 * LiveApp tells the alerts which screen is in front: money is counted as shown
 * only while Home is, on the tab that shows it.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const alerts = vi.hoisted(() => ({ joined: 0, left: 0, front: [] as unknown[] }));

vi.mock('../../services/alerts/app', () => ({
  joinAlerts: () => {
    alerts.joined++;
    return () => void alerts.left++;
  },
  inFront: (tab: unknown) => void alerts.front.push(tab),
}));
vi.mock('../../services/prices', () => ({ fetchPrices: async () => ({}) }));
vi.mock('./LiveLock', () => ({ LiveLock: () => null }));
vi.mock('./LiveHome', async () => {
  const { useNav } = await import('./LiveNav');
  return {
    LiveHome: () => {
      const nav = useNav();
      return (
        <>
          <button onClick={() => nav.openSettings()}>settings</button>
          <button onClick={() => nav.openTab('activity')}>activity</button>
        </>
      );
    },
  };
});
const tap = vi.hoisted(() => ({ notice: null as { walletId: string; to?: 'channels' | 'groups' } | null }));
vi.mock('#platform-native', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  nativeAlerts: {
    opened: async () => {
      const { notice } = tap;
      tap.notice = null;
      return notice;
    },
    onTap: () => () => undefined,
  },
}));
// As the real one: it opens at the tool it is given, and keeps for itself that it was closed to the list.
vi.mock('./LiveChainTools', async () => {
  const { useState } = await import('react');
  return {
    LiveChainTools: ({ open: first }: { open?: string }) => {
      const [open, setOpen] = useState(first);
      return (
        <>
          <p>tools: {open ?? 'the list'}</p>
          <button onClick={() => setOpen(undefined)}>close tool</button>
        </>
      );
    },
  };
});
vi.mock('./LiveSettings', () => ({ LiveSettings: ({ onBack }: { onBack: () => void }) => <button onClick={onBack}>back</button> }));

import { LiveApp } from './LiveApp';
import { useLiveStore } from '../../store/liveStore';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
  Object.assign(alerts, { joined: 0, left: 0, front: [] });
});

afterEach(() => {
  useLiveStore.getState().stopAutoRefresh();
  cleanup();
  vi.useRealTimers();
});

/** The app open on Home with one wallet, and a way to tap a notice of that wallet. */
async function openApp() {
  const switchWallet = vi.fn(async () => undefined);
  render(<LiveApp />);
  await waitFor(() => expect(useLiveStore.getState().phase).not.toBe('boot'));
  act(() => useLiveStore.setState({ phase: 'ready', syncing: 'idle', wallets: [{ id: 'w1' }] as never, activeWalletId: null, address: '', switchWallet }));
  const tapped = async (to?: 'channels' | 'groups') => {
    tap.notice = { walletId: 'w1', to };
    await act(async () => void window.dispatchEvent(new Event('satori-resume')));
  };
  return { switchWallet, tapped };
}

describe('LiveApp and the alerts', () => {
  it('joins them once, and says which screen is in front as it changes', async () => {
    const { unmount } = render(<LiveApp />);
    await waitFor(() => expect(useLiveStore.getState().phase).not.toBe('boot'));
    act(() => useLiveStore.setState({ phase: 'ready', syncing: 'idle', wallets: [], activeWalletId: null, address: '' }));
    expect(alerts.front.at(-1)).toBe('assets');
    fireEvent.click(screen.getByText('settings'));
    expect(alerts.front.at(-1)).toBe(null);
    fireEvent.click(screen.getByText('back'));
    expect(alerts.front.at(-1)).toBe('assets');
    fireEvent.click(screen.getByText('activity'));
    expect(alerts.front.at(-1)).toBe('activity');
    expect(alerts.joined).toBe(1);
    unmount();
    expect(alerts.left).toBe(1);
  });

  it.each(['channels', 'groups'] as const)("opens a notice at the wallet's tool it names (%s), and again at the next tap", async (tool) => {
    // Two taps of a person are never in the same millisecond.
    vi.useFakeTimers({ toFake: ['Date'] });
    const { switchWallet, tapped } = await openApp();
    await tapped(tool);
    expect(screen.getByText(`tools: ${tool}`)).toBeTruthy();
    expect(switchWallet.mock.calls).toEqual([['w1']]);
    // Closed to the list: the next tap opens it once more.
    fireEvent.click(screen.getByText('close tool'));
    expect(screen.getByText('tools: the list')).toBeTruthy();
    vi.setSystemTime(Date.now() + 1000);
    await tapped(tool);
    expect(screen.getByText(`tools: ${tool}`)).toBeTruthy();
  });

  it('opens a notice of money at Home, from another screen', async () => {
    const { switchWallet, tapped } = await openApp();
    fireEvent.click(screen.getByText('settings'));
    await tapped();
    expect(screen.getByText('settings')).toBeTruthy();
    expect(switchWallet.mock.calls).toEqual([['w1']]);
  });
});
