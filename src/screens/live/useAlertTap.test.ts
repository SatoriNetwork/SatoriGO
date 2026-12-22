/**
 * @vitest-environment jsdom
 *
 * A tap on a notice of money received, with a stand-in for the phone.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useAlertTap } from './useAlertTap';
import { useLiveStore } from '../../store/liveStore';
import type { NativeAlerts } from '../../platform/types';

const native = vi.hoisted(() => ({ alerts: null as unknown }));

vi.mock('#platform-native', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  get nativeAlerts() {
    return native.alerts as NativeAlerts | null;
  },
}));

let tapped: string | null = null;
const switchWallet = vi.fn(async (_id: string) => undefined);
const goHome = vi.fn();

const wallets = [{ id: 'w1' }, { id: 'w2' }] as unknown as ReturnType<typeof useLiveStore.getState>['wallets'];
const phase = (next: 'locked' | 'ready') => act(async () => useLiveStore.setState({ phase: next }));
const open = () => act(async () => void renderHook(() => useAlertTap(goHome)));

beforeEach(() => {
  tapped = null;
  native.alerts = {
    opened: vi.fn(async () => {
      const id = tapped;
      tapped = null;
      return id;
    }),
  };
  useLiveStore.setState({ phase: 'ready', wallets, switchWallet });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('A tap on a notice', () => {
  it('opens the app at its wallet, on the home screen', async () => {
    tapped = 'w2';
    await open();
    expect(goHome).toHaveBeenCalledTimes(1);
    expect(switchWallet.mock.calls).toEqual([['w2']]);
  });

  it('waits behind the lock, then turns to the wallet', async () => {
    useLiveStore.setState({ phase: 'locked' });
    tapped = 'w2';
    await open();
    expect(switchWallet).not.toHaveBeenCalled();
    expect(goHome).not.toHaveBeenCalled();
    await phase('ready');
    expect(switchWallet.mock.calls).toEqual([['w2']]);
    await phase('locked');
    await phase('ready');
    expect(switchWallet).toHaveBeenCalledTimes(1);
  });

  it('is heard when the app was already running and comes back in front', async () => {
    await open();
    expect(switchWallet).not.toHaveBeenCalled();
    tapped = 'w2';
    await act(async () => void window.dispatchEvent(new Event('satori-resume')));
    expect(switchWallet.mock.calls).toEqual([['w2']]);
  });

  it('leaves the app where it is for a wallet that is gone', async () => {
    tapped = 'w9';
    await open();
    expect(switchWallet).not.toHaveBeenCalled();
    expect(goHome).not.toHaveBeenCalled();
  });
});
