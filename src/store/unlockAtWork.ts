// How many unlocks, with the app password or a recovery code, are at work. The way past a forgotten
// password is not pressed under one (BringAgainPastPassword.tsx).

import { create } from 'zustand';

export const useUnlockAtWork = create(() => ({ count: 0 }));

const add = (n: number) => useUnlockAtWork.setState((s) => ({ count: s.count + n }));

/** Counts one in; what it returns counts it out. */
export function unlockBegins(): () => void {
  add(1);
  return () => add(-1);
}
