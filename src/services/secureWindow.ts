// THE SCREENS THAT HOLD A SECRET ask the Android app for a secure window, which no screenshot or
// screen recording takes: a recovery phrase, a private key or the recovery code, shown or being
// typed. Each such screen holds it while it is there, and the last one to go lets it go. No other
// build has anything to ask (platform/native.ts).

import { useLayoutEffect, useState } from 'react';
import { nativeSecureWindow } from '#platform-native';
import type { NativeSecureWindow } from '../platform/types';

let holders = 0;
/** The shell's answer to "make it secure", while that is the last it was asked. */
let secured: Promise<void> | null = null;

function hold(set: NativeSecureWindow): Promise<void> {
  holders += 1;
  // A shell that cannot answer must not keep a person from their backup.
  secured ??= set(true).catch(() => undefined);
  return secured;
}

function release(set: NativeSecureWindow): void {
  holders -= 1;
  // The frame the screen was just taken out of is still shown: the window stays secure until the page
  // has drawn one without it, and longer if another such screen came meanwhile.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      if (holders > 0 || !secured) return;
      secured = null;
      void set(false).catch(() => undefined);
    }),
  );
}

/** Holds the window secure while `active`. True once it is: what shows a secret draws it only then. */
export function useSecureWindow(active = true): boolean {
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    const set = nativeSecureWindow;
    if (!set || !active) return;
    let gone = false;
    void hold(set).then(() => {
      if (!gone) setReady(true);
    });
    return () => {
      gone = true;
      setReady(false);
      release(set);
    };
  }, [active]);
  return !nativeSecureWindow || ready;
}
