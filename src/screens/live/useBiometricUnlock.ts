// The lock screens' Face ID, fingerprint or face unlock (services/biometricUnlock.ts). Offered when
// a password is saved for `slot`; asks once by itself when the screen appears,
// and again whenever the user taps the button. `open` is the screen's own
// unlock with a password: the biometric only supplies the password.

import { useCallback, useEffect, useRef, useState } from 'react';
import { nativeLaunch } from '#platform-native';
import { appName } from '../../platform/shell';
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
  // What the phone had when the screen last offered it, to name it once the phone no longer has it.
  const lastKind = useRef<BiometryKind>('faceID');

  const run = useCallback(async () => {
    if (!slot) return;
    setBusy(true);
    setNote(null);
    const kindNow = await availableBiometry();
    const res = await readSavedPassword(slot, `Unlock ${appName()}`);
    let ok = false;
    if (res.password !== null) ok = await openRef.current(res.password);
    setBusy(false);
    if (ok || (res.password === null && res.outcome !== 'gone')) return;
    // The saved password is unreadable (faces changed) or no longer opens the
    // wallet: drop it, and say how to get it back.
    await forgetSavedPasswords();
    setKind(null);
    const label = biometryLabel(kindNow ?? lastKind.current);
    setNote(`${label} needs your password again. Unlock with it once to turn ${label} back on.`);
  }, [slot]);

  useEffect(() => {
    let live = true;
    let stopWaiting = () => {};
    if (!__NATIVE__ || !slot) {
      setKind(null);
      return;
    }
    void (async () => {
      // Not over the launch animation: the system prompt would cover the mark.
      await nativeLaunch.settled();
      const k = (await canUnlockWithBiometry(slot)) ? await availableBiometry() : null;
      if (!live) return;
      setKind(k);
      if (k) lastKind.current = k;
      if (!k || askedFor.current === slot) return;
      // Ask once the app is really on screen. A web view can still say
      // "hidden" just after the phone wakes, so the app's own resume signal
      // (CapacitorView.swift, MainActivity.java) counts too, and a hidden screen waits for one.
      const ask = () => {
        if (!live || askedFor.current === slot) return;
        askedFor.current = slot;
        void run();
      };
      if (document.visibilityState === 'visible') return ask();
      const onShown = () => {
        if (document.visibilityState === 'visible') ask();
      };
      window.addEventListener('satori-resume', ask, { once: true });
      document.addEventListener('visibilitychange', onShown);
      stopWaiting = () => {
        window.removeEventListener('satori-resume', ask);
        document.removeEventListener('visibilitychange', onShown);
      };
    })();
    return () => {
      live = false;
      stopWaiting();
    };
  }, [slot, run]);

  return { kind, busy, note, run };
}
