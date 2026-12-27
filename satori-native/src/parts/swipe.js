// The Game's swipe and flick (the site's ui/game.js), with its numbers. The stream (or the whole screen, toward the
// submit screen) follows the finger sideways; let go past 60 px, or flicked fast past 25 px, and it goes on (left) or
// back (right); else it springs back. The distance is where the finger lifts, not its last move.
const SWIPE_PX = 60;
const FLICK_PX = 25;
const FLICK_PX_PER_MS = 0.3;
export const FLICK_MS = 100; // the finger's speed is over its last moments
const CHART_FLICK_PX = 40;
const CHART_FLICK_PX_PER_MS = 0.5;

/** The finger's recent { x, t }, with where it is now. */
export const trailed = (trail, x, t) => [...trail.filter((p) => t - p.t <= FLICK_MS), { x, t }];

/** Whether it left fast, the way `dx` goes, `px` or more at `perMs` or more. */
function flicked(dx, trail, px, perMs) {
  const [a, b] = [trail[0], trail.at(-1)];
  const speed = a && b && b.t > a.t ? (b.x - a.x) / (b.t - a.t) : 0;
  return Math.abs(dx) >= px && Math.abs(speed) >= perMs && Math.sign(speed) === Math.sign(dx);
}

/**
 * A finger lifted off the chart: 1 (on), -1 (back) or 0. A reading finger moves slowly, so it takes a real flick.
 */
export function chartFlick(dx, dy, trail) {
  if (!(Math.abs(dx) > Math.abs(dy) * 1.2 && flicked(dx, trail, CHART_FLICK_PX, CHART_FLICK_PX_PER_MS))) return 0;
  return dx < 0 ? 1 : -1;
}

/**
 * A View's responder props for the swipe. `busy()`: a slide runs, a new swipe is left alone; `can(dir)`: there is
 * something that way; `drag(dx)`: move with the finger; `go(dir, from)`: on (1) or back (-1), from where it was left;
 * `settle(dx)`: spring back. A drag takes the touch from what it started on, so it is never a tap too.
 */
export function swipeProps({ busy, can, drag, go, settle }) {
  let start = null;
  let trail = [];
  let dx = 0;
  const from = (e) => [e.nativeEvent.pageX - start.x, e.nativeEvent.pageY - start.y];
  const follow = (e) => {
    const [x] = from(e);
    trail = trailed(trail, x, e.nativeEvent.timestamp);
    dx = can(x < 0 ? 1 : -1) ? x : x * 0.25; // nothing that way: it gives a little
    drag(dx);
  };
  return {
    onStartShouldSetResponderCapture: (e) => {
      const { pageX: x, pageY: y, timestamp: t } = e.nativeEvent;
      start = busy() ? null : { x, y };
      trail = [{ x: 0, t }];
      dx = 0;
      return false;
    },
    onMoveShouldSetResponderCapture: (e) => {
      if (!start) return false;
      const [x, y] = from(e);
      return Math.abs(x) > 8 && Math.abs(x) > Math.abs(y) * 1.2;
    },
    onResponderGrant: () => true, // the page does not scroll under it
    onResponderTerminationRequest: () => false,
    onResponderMove: (e) => start && follow(e),
    onResponderRelease: (e) => {
      if (!start) return;
      follow(e);
      start = null;
      const far = Math.abs(dx) >= SWIPE_PX || flicked(dx, trail, FLICK_PX, FLICK_PX_PER_MS);
      const dir = far && dx < 0 && can(1) ? 1 : far && dx > 0 && can(-1) ? -1 : 0;
      if (dir) go(dir, dx);
      else settle(dx);
    },
    onResponderTerminate: () => {
      start = null;
      settle(dx);
    },
  };
}
