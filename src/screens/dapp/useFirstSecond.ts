// The first second of a yes. The Satori tab's approval is drawn when the site asks, which can be under a
// finger already on its way down: its yes takes no press until it has been on the screen this long, as
// long as Firefox holds the buttons of its own dialogs.

import { useEffect, useState } from 'react';

const HELD_MS = 1000;

/**
 * May the yes be pressed? `screen` names what the person is looking at, null while nothing of it is shown
 * to them (loading, behind the lock, off its tab). The second starts anew with each name, and again when
 * the app comes back to the front. With no `held` there is no wait.
 */
export function useFirstSecond(held: boolean, screen: string | null): boolean {
  const [over, setOver] = useState<string | null>(null);
  useEffect(() => {
    if (!held || !screen) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const start = () => {
      clearTimeout(timer);
      setOver(null);
      if (document.visibilityState !== 'hidden') timer = setTimeout(() => setOver(screen), HELD_MS);
    };
    start();
    document.addEventListener('visibilitychange', start);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', start);
      setOver(null);
    };
  }, [held, screen]);
  return !held || (screen !== null && over === screen);
}
