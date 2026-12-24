// Whether the app's Satori tab is the screen in front. The tab's own screen says so for as long as it is
// drawn (SatoriSite); what the page asks of the person is shown only then (SatoriPageHost): the page
// asks when it likes, and its script runs on when they have gone elsewhere in the app.

import { useEffect, useSyncExternalStore } from 'react';

let front = false;
const listeners = new Set<() => void>();

function set(next: boolean) {
  front = next;
  for (const fn of [...listeners]) fn();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** For the tab's screen: in front from the moment it is drawn until it goes. */
export function useStandsInFront(): void {
  useEffect(() => {
    set(true);
    return () => set(false);
  }, []);
}

export function useTabInFront(): boolean {
  return useSyncExternalStore(subscribe, () => front);
}
