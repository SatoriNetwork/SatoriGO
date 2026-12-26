// Two things about the app's Satori tab that others than its own screen read.
//
// Whether it is the screen in front: the tab's screen says so for as long as it is drawn (SatoriSite); what
// the page asks of the person is shown only then (SatoriPageHost): the page asks when it likes, and its
// script runs on when they have gone elsewhere in the app.
//
// Whether the site in it draws a bar of its own: the app's bottom bar (LiveNav) then stands aside on that
// tab, so there is one bar, and the site's has the way back. The shell tells it as the page stands
// (SatoriSite), and it is kept while the tab is left, so a return draws no bar it would at once take away.

import { useEffect, useSyncExternalStore } from 'react';

function flag() {
  let on = false;
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  };
  return {
    set(next: boolean) {
      on = next;
      for (const fn of [...listeners]) fn();
    },
    use: () => useSyncExternalStore(subscribe, () => on, () => on),
  };
}

const front = flag();
const siteBar = flag();

/** For the tab's screen: in front from the moment it is drawn until it goes. */
export function useStandsInFront(): void {
  useEffect(() => {
    front.set(true);
    return () => front.set(false);
  }, []);
}

export const useTabInFront = front.use;
export const setSiteBar = siteBar.set;
export const useSiteBar = siteBar.use;
