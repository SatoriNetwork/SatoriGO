import { useEffect, useRef, useState } from 'react';

/** How far the finger travels per point the indicator moves, the distance that
 *  refreshes on release, and the furthest it is drawn. */
const RESISTANCE = 0.5;
export const PULL_TRIGGER = 64;
const PULL_MAX = 96;
/** The spinner stays at least this long, so a fast answer still reads. */
const MIN_SPIN_MS = 600;

/** True when `from` or a scrolling box between it and `root` is scrolled down:
 *  then a downward drag scrolls that box back up and is not a pull. */
function scrolledAway(from: EventTarget | null, root: HTMLElement): boolean {
  let el = from instanceof Element ? from : null;
  while (el && el !== root.parentElement) {
    if (el instanceof HTMLElement && el.scrollTop > 0) return true;
    if (el === root) break;
    el = el.parentElement;
  }
  return false;
}

/**
 * Pull to refresh (the iOS app's Home): drag down from the top and let go past
 * PULL_TRIGGER to run `onRefresh`. `pull` is how far the indicator is drawn
 * (0 when idle), `refreshing` is true until `onRefresh` settles.
 */
export function usePullToRefresh(
  rootRef: React.RefObject<HTMLElement | null>,
  onRefresh: () => Promise<unknown>,
  enabled: boolean,
): { pull: number; refreshing: boolean } {
  const [pull, setPull] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const busy = useRef(false);
  const run = useRef(onRefresh);
  run.current = onRefresh;

  useEffect(() => {
    const root = rootRef.current;
    if (!enabled || !root) return;
    let startX = 0;
    let startY = 0;
    let state: 'idle' | 'maybe' | 'pulling' = 'idle';
    let distance = 0;

    const onStart = (e: TouchEvent) => {
      state = 'idle';
      if (busy.current || e.touches.length !== 1 || scrolledAway(e.target, root)) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      state = 'maybe';
    };
    const onMove = (e: TouchEvent) => {
      if (state === 'idle') return;
      const dx = e.touches[0].clientX - startX;
      const dy = e.touches[0].clientY - startY;
      if (state === 'maybe') {
        if (dy < -6 || Math.abs(dx) > Math.max(10, dy)) { state = 'idle'; return; }
        if (dy < 10) return;
        state = 'pulling';
      }
      e.preventDefault(); // the list does not bounce under the pull
      distance = Math.min(PULL_MAX, Math.max(0, dy * RESISTANCE));
      setPull(distance);
    };
    const onEnd = () => {
      if (state !== 'pulling') { state = 'idle'; return; }
      state = 'idle';
      if (distance < PULL_TRIGGER) { setPull(0); return; }
      busy.current = true;
      setRefreshing(true);
      setPull(PULL_TRIGGER * 0.75);
      const started = Date.now();
      void Promise.resolve()
        .then(() => run.current())
        .catch(() => undefined)
        .then(() => new Promise((r) => setTimeout(r, Math.max(0, MIN_SPIN_MS - (Date.now() - started)))))
        .then(() => {
          busy.current = false;
          setRefreshing(false);
          setPull(0);
        });
    };

    root.addEventListener('touchstart', onStart, { passive: true });
    root.addEventListener('touchmove', onMove, { passive: false });
    root.addEventListener('touchend', onEnd, { passive: true });
    root.addEventListener('touchcancel', onEnd, { passive: true });
    return () => {
      root.removeEventListener('touchstart', onStart);
      root.removeEventListener('touchmove', onMove);
      root.removeEventListener('touchend', onEnd);
      root.removeEventListener('touchcancel', onEnd);
    };
  }, [rootRef, enabled]);

  return { pull, refreshing };
}
