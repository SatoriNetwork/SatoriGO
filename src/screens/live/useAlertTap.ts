// A tap on a notice of money received opens the app at that wallet (platforms/android/.../alerts/),
// behind its lock: the wallet is turned to only once the app is open.

import { useEffect, useRef } from 'react';
import { nativeAlerts } from '#platform-native';
import { useLiveStore } from '../../store/liveStore';
import { backHeld } from '../../services/phoneGestures';

export function useAlertTap(goHome: () => void): void {
  const phase = useLiveStore((s) => s.phase);
  // The wallet tapped for, until it is turned to. Not state: it is taken back at once, where a
  // state would still hold it while the switch, which writes the store first, is drawn.
  const tapped = useRef<string | null>(null);
  const turn = useRef(() => {});
  turn.current = () => {
    const id = tapped.current;
    const { phase: now, wallets, switchWallet } = useLiveStore.getState();
    if (id === null || now !== 'ready') return;
    tapped.current = null;
    // While Back is held (a payment is out) the tap changes nothing, then or later: a screen that leaves as the
    // answer lands loses the answer too.
    if (backHeld(document) || !wallets.some((w) => w.id === id)) return;
    // Home, so that no screen of the wallet being left stays up over this one.
    goHome();
    void switchWallet(id);
  };

  useEffect(() => {
    if (!nativeAlerts) return;
    const alerts = nativeAlerts;
    const ask = () =>
      void alerts.opened().then(
        (walletId) => {
          if (!walletId) return;
          tapped.current = walletId;
          turn.current();
        },
        () => undefined,
      );
    ask();
    // The app was already there, behind another: the phone says it is in front again.
    window.addEventListener('satori-resume', ask);
    return () => window.removeEventListener('satori-resume', ask);
  }, []);

  // The lock is passed.
  useEffect(() => turn.current(), [phase]);
}
