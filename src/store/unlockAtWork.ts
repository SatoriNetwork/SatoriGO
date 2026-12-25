// How many unlocks are at work. With the app password or a recovery code: the way past a forgotten password is not
// pressed under one (BringAgainPastPassword.tsx). Of a wallet: a tapped notice waits for it (useAlertTap.ts).

import { create } from 'zustand';

function atWork() {
  const use = create(() => ({ count: 0 }));
  const add = (n: number) => use.setState((s) => ({ count: s.count + n }));
  /** Counts one in; what it returns counts it out. */
  const begins = (): (() => void) => {
    add(1);
    return () => add(-1);
  };
  return [use, begins] as const;
}

export const [useUnlockAtWork, unlockBegins] = atWork();
export const [useWalletUnlockAtWork, walletUnlockBegins] = atWork();
