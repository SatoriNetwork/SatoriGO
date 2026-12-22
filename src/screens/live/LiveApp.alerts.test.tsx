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
});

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
});
