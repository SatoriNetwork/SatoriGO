// A tap on a notice of money received opens the app at that wallet (platforms/android/.../alerts/),
// behind its lock: the wallet is turned to only once the app is open.

import { useEffect, useState } from 'react';
import { nativeAlerts } from '#platform-native';
import { useLiveStore } from '../../store/liveStore';

export function useAlertTap(goHome: () => void): void {
  const phase = useLiveStore((s) => s.phase);
  const [tapped, setTapped] = useState<string | null>(null);

  useEffect(() => {
    if (!nativeAlerts) return;
    const alerts = nativeAlerts;
    const ask = () =>
      void alerts.opened().then(
        (walletId) => walletId && setTapped(walletId),
        () => undefined,
      );
    ask();
    // The app was already there, behind another: the phone says it is in front again.
    window.addEventListener('satori-resume', ask);
    return () => window.removeEventListener('satori-resume', ask);
  }, []);

  useEffect(() => {
    if (tapped === null || phase !== 'ready') return;
    setTapped(null);
    const { wallets, switchWallet } = useLiveStore.getState();
    if (!wallets.some((w) => w.id === tapped)) return;
    // Home, so that no screen of the wallet being left stays up over this one.
    goHome();
    void switchWallet(tapped);
  }, [tapped, phase, goHome]);
}
