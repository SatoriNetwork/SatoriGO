// The lock screens' Face ID unlock (services/biometricUnlock.ts). Offered when
// a password is saved for `slot`; asks once by itself when the screen appears,
// and again whenever the user taps the button. `open` is the screen's own
// unlock with a password: Face ID only supplies the password.

import { useCallback, useEffect, useRef, useState } from 'react';
import { launchSettled } from '../../components/LaunchMark';
import {
  availableBiometry,
  biometryLabel,
  canUnlockWithBiometry,
  forgetSavedPasswords,
  readSavedPassword,
  type BiometryKind,
} from '../../services/biometricUnlock';

export function useBiometricUnlock(slot: string | null, open: (password: string) => Promise<boolean>) {
  const [kind, setKind] = useState<BiometryKind | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const askedFor = useRef<string | null>(null);

  const run = useCallback(async () => {
    if (!slot) return;
    setBusy(true);
    setNote(null);
    const kindNow = await availableBiometry();
    const res = await readSavedPassword(slot, 'Unlock Satori GO');
    let ok = false;
    if (res.password !== null) ok = await openRef.current(res.password);
    setBusy(false);
    if (ok || (res.password === null && res.outcome !== 'gone')) return;
    // The saved password is unreadable (faces changed) or no longer opens the
    // wallet: drop it, and say how to get Face ID back.
    await forgetSavedPasswords();
    setKind(null);
    const label = kindNow ? biometryLabel(kindNow) : 'Face ID';
    setNote(`${label} needs your password again. Unlock with it once to turn ${label} back on.`);
  }, [slot]);

  useEffect(() => {
    let live = true;
    if (!__NATIVE__ || !slot) {
      setKind(null);
      return;
    }
    void (async () => {
      // Not over the launch animation: the system prompt would cover the mark.
      await launchSettled;
      const k = (await canUnlockWithBiometry(slot)) ? await availableBiometry() : null;
      if (!live) return;
      setKind(k);
      if (k && askedFor.current !== slot && document.visibilityState === 'visible') {
        askedFor.current = slot;
        void run();
      }
    })();
    return () => {
      live = false;
    };
  }, [slot, run]);

  return { kind, busy, note, run };
}
