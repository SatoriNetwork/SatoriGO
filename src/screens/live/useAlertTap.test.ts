/**
 * @vitest-environment jsdom
 *
 * A tap on a notice of money received, with a stand-in for the phone.
 */

import { useState } from 'react';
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
let to: 'channels' | undefined;
const switchWallet = vi.fn(async (_id: string) => undefined);
const goHome = vi.fn();
// The phone's word that a notice was just tapped, to whoever listens.
let justTapped: (() => void) | null = null;

const wallets = [{ id: 'w1' }, { id: 'w2' }] as unknown as ReturnType<typeof useLiveStore.getState>['wallets'];
const phase = (next: 'locked' | 'ready') => act(async () => useLiveStore.setState({ phase: next }));
const open = () => act(async () => void renderHook(() => useAlertTap(goHome)));

beforeEach(() => {
  tapped = null;
  to = undefined;
  native.alerts = {
    opened: vi.fn(async () => {
      const id = tapped;
      tapped = null;
      return id ? { walletId: id, to } : null;
    }),
    onTap: (listener: () => void) => {
      justTapped = listener;
      return () => {
        justTapped = null;
      };
    },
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

  it("of a channel to claim goes to that wallet's payment channels, behind the lock like any other", async () => {
    useLiveStore.setState({ phase: 'locked' });
    tapped = 'w2';
    to = 'channels';
    await open();
    expect(goHome).not.toHaveBeenCalled();
    await phase('ready');
    expect(goHome.mock.calls).toEqual([['channels']]);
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

  // The shade pulled over the app never takes it from the front, so no return to it follows the tap.
  it('is heard while the app is in front, where no return follows', async () => {
    await open();
    tapped = 'w2';
    await act(async () => justTapped?.());
    expect(goHome).toHaveBeenCalledTimes(1);
    expect(switchWallet.mock.calls).toEqual([['w2']]);
  });

  it('is turned to once where a return comes too', async () => {
    await open();
    tapped = 'w2';
    await act(async () => {
      justTapped?.();
      window.dispatchEvent(new Event('satori-resume'));
    });
    expect(goHome).toHaveBeenCalledTimes(1);
    expect(switchWallet.mock.calls).toEqual([['w2']]);
  });

  it('leaves the app where it is for a wallet that is gone', async () => {
    tapped = 'w9';
    await open();
    expect(switchWallet).not.toHaveBeenCalled();
    expect(goHome).not.toHaveBeenCalled();
  });

  it('changes nothing while a payment is out, and is not kept for when the answer is in', async () => {
    await open();
    // A sending screen's Back, as long as its payment is unanswered. jsdom lays nothing out.
    const held = document.body.appendChild(document.createElement('button'));
    held.setAttribute('aria-label', 'Back');
    held.disabled = true;
    const boxes = vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
    tapped = 'w2';
    await act(async () => void window.dispatchEvent(new Event('satori-resume')));
    boxes.mockRestore();
    held.remove();
    await phase('locked');
    await phase('ready');
    expect(goHome).not.toHaveBeenCalled();
    expect(switchWallet).not.toHaveBeenCalled();
  });

  // As in the app: going home draws the screen again, with a new way home each time, and the
  // switch writes the store at once, which is drawn ahead of anything the tap itself set.
  it('turns to the wallet once where the switch is drawn before the tap is put away', async () => {
    tapped = 'w2';
    switchWallet.mockImplementation(async (id: string) => {
      useLiveStore.setState({ switchingTo: { id, name: '', address: '' } });
      return undefined;
    });
    let homes = 0;
    await act(
      async () =>
        void renderHook(() => {
          const [, draw] = useState({});
          useLiveStore((s) => s.switchingTo);
          useAlertTap(() => {
            homes++;
            draw({});
          });
        }),
    );
    expect(homes).toBe(1);
    expect(switchWallet.mock.calls).toEqual([['w2']]);
  });
});
