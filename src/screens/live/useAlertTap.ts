// A tap on a notice opens the app at that wallet (platforms/android/.../alerts/), where the notice
// says in it, behind its lock: the wallet is turned to once the app's own lock is passed, at a
// wallet's lock or in an open one.

import { useEffect, useLayoutEffect, useRef } from 'react';
import { nativeAlerts } from '#platform-native';
import { useLiveStore } from '../../store/liveStore';
import { backHeld } from '../../services/phoneGestures';
import { holdsNotice } from '../../store/tappedNotice';
import { useWalletUnlockAtWork } from '../../store/unlockAtWork';

type Tapped = NonNullable<Awaited<ReturnType<NonNullable<typeof nativeAlerts>['opened']>>>;

export function useAlertTap(goTo: (to: Tapped['to']) => void): void {
  const phase = useLiveStore((s) => s.phase);
  // A wallet's Unlock is let finish before a tap turns away: it would end on the wallet turned to, or take it back.
  const unlocking = useWalletUnlockAtWork((s) => s.count > 0);
  // The wallet tapped for, until it is turned to. Not state: it is taken back at once, where a
  // state would still hold it while the switch, which writes the store first, is drawn.
  const tapped = useRef<Tapped | null>(null);
  const turn = useRef(() => {});
  turn.current = () => {
    const tap = tapped.current;
    if (tap === null || useWalletUnlockAtWork.getState().count > 0) return;
    const { phase: now, wallets, activeWalletId, switchWallet } = useLiveStore.getState();
    // Another wallet's password is never asked for the tapped one's page: its lock is turned from, as "Change"
    // does. Where its own lock stands the tap has arrived, so a wallet picked there afterwards stays.
    const atLock = now === 'locked' && activeWalletId !== null;
    if (now !== 'ready' && !atLock) return;
    tapped.current = null;
    // While Back is held (a payment is out) the tap changes nothing, then or later: a screen that leaves as the
    // answer lands loses the answer too.
    if (backHeld(document) || !wallets.some((w) => w.id === tap.walletId)) return;
    // Away from where it is, so that no screen of the wallet being left stays up over this one.
    goTo(tap.to);
    void switchWallet(tap.walletId);
  };

  useEffect(() => {
    if (!nativeAlerts) return;
    const alerts = nativeAlerts;
    let asked = Promise.resolve();
    const ask = () => {
      asked = alerts.opened().then(
        (tap) => {
          if (!tap) return;
          tapped.current = tap;
          turn.current();
        },
        () => undefined,
      );
    };
    holdsNotice(() => asked.then(() => tapped.current?.walletId));
    // A tap with the app in front, which no return follows. Listened for before the first ask, so that
    // none falls between the two.
    const stop = alerts.onTap(ask);
    ask();
    // The app was already there, behind another: the phone says it is in front again.
    window.addEventListener('satori-resume', ask);
    return () => {
      stop();
      window.removeEventListener('satori-resume', ask);
    };
  }, []);

  // A lock is passed, another comes up, or an Unlock ends: turned before it is painted.
  useLayoutEffect(() => turn.current(), [phase, unlocking]);
}
