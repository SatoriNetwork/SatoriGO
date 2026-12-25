// The lock screens' Face ID, fingerprint or face unlock (services/biometricUnlock.ts). Offered when
// a password is saved for `slot`; asks once by itself when the screen appears,
// and again whenever the user taps the button. `open` is the screen's own
// unlock with a password: the biometric only supplies the password. The saved
// passwords are deleted only when that one is no use any more: the phone says it
// can never be read, or it is refused as the password. A tap the phone cannot
// answer deletes nothing and says what to do.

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
import { useLiveStore, WRONG_PASSWORD } from '../../store/liveStore';

/** What a screen's unlock made of a password: 'wrong' only where the password itself was refused. */
export type Opened = 'opened' | 'wrong' | 'failed';

/** For a screen that unlocks through the store, whose answer is false for a failure of any kind. */
export async function storeOpened(unlocked: Promise<boolean>): Promise<Opened> {
  if (await unlocked) return 'opened';
  return useLiveStore.getState().error === WRONG_PASSWORD ? 'wrong' : 'failed';
}

export function useBiometricUnlock(slot: string | null, open: (password: string) => Promise<Opened>) {
  const [kind, setKind] = useState<BiometryKind | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const askedFor = useRef<string | null>(null);
  // False once the screen that asks has left, as one does that a tapped notice turns from.
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  // What the phone had when the screen last offered it, to name it once the phone no longer has it.
  const lastKind = useRef<BiometryKind>('faceID');

  const attempt = useCallback(async (tapped: boolean) => {
    if (!slot) return;
    setBusy(true);
    setNote(null);
    const kindNow = await availableBiometry();
    const res = await readSavedPassword(slot, `Unlock ${appName()}`);
    // Whatever else kept the wallet shut may be over at the next try. A password read for a screen that has left
    // is not tried: it would be tried on another wallet.
    const spent =
      res.password === null ? res.outcome === 'gone' : here.current && (await openRef.current(res.password)) === 'wrong';
    setBusy(false);
    const label = biometryLabel(kindNow ?? lastKind.current);
    // "failed" may be a key store silent for a moment, or one that will not answer again: only turning it off and on
    // makes a new one, so a tap is told that. The ask the screen makes by itself says nothing.
    if (tapped && res.password === null && res.outcome === 'failed') {
      setNote(`${label} did not work. Unlock with your password. If this keeps happening, turn ${label} off and on again in Settings, Security.`);
    }
    if (!spent) return;
    // The saved password is unreadable (faces changed) or no longer opens the
    // wallet: drop it, and say how to get it back.
    await forgetSavedPasswords();
    setKind(null);
    setNote(`${label} needs your password again. Unlock with it once to turn ${label} back on.`);
  }, [slot]);
  const run = useCallback(() => attempt(true), [attempt]);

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
        void attempt(false);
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
  }, [slot, attempt]);

  return { kind, busy, note, run };
}
