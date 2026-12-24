// A tap on a notice opens the app at that wallet (platforms/android/.../alerts/), where the notice
// says in it, behind its lock: the wallet is turned to only once the app is open.

import { useEffect, useRef } from 'react';
import { nativeAlerts } from '#platform-native';
import { useLiveStore } from '../../store/liveStore';
import { backHeld } from '../../services/phoneGestures';

type Tapped = NonNullable<Awaited<ReturnType<NonNullable<typeof nativeAlerts>['opened']>>>;

export function useAlertTap(goTo: (to: Tapped['to']) => void): void {
  const phase = useLiveStore((s) => s.phase);
  // The wallet tapped for, until it is turned to. Not state: it is taken back at once, where a
  // state would still hold it while the switch, which writes the store first, is drawn.
  const tapped = useRef<Tapped | null>(null);
  const turn = useRef(() => {});
  turn.current = () => {
    const tap = tapped.current;
    const { phase: now, wallets, switchWallet } = useLiveStore.getState();
    if (tap === null || now !== 'ready') return;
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
    const ask = () =>
      void alerts.opened().then(
        (tap) => {
          if (!tap) return;
          tapped.current = tap;
          turn.current();
        },
        () => undefined,
      );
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

  // The lock is passed.
  useEffect(() => turn.current(), [phase]);
}
