// The Game's swipe and flick (the site's ui/game.js), with its numbers: what counts, and what the finger moves meanwhile.
import { chartFlick, swipeProps } from './swipe.js';

const ev = (x, y = 0, t = 0) => ({ nativeEvent: { pageX: 200 + x, pageY: 300 + y, timestamp: 1000 + t } });
const hands = (o = {}) => {
  const got = { drag: [], done: [], back: [] };
  const props = swipeProps({
    busy: () => !!o.busy, can: (dir) => (dir > 0 ? o.next ?? true : o.back ?? true),
    drag: (dx) => got.drag.push(dx), go: (dir, from) => got.done.push([dir, from]), settle: (dx) => got.back.push(dx),
  });
  return { props, got };
};
/** A finger down at 0,0, then through [x, y, t] points, lifted at the last; false: the swipe never took it. */
const swipe = (props, points) => {
  props.onStartShouldSetResponderCapture(ev(0));
  let held = false;
  for (const [x, y, t] of points) {
    if (!held && props.onMoveShouldSetResponderCapture(ev(x, y, t))) held = props.onResponderGrant(ev(x, y, t)) !== undefined;
    if (held) props.onResponderMove(ev(x, y, t));
  }
  if (held) props.onResponderRelease(ev(...points.at(-1)));
  return held;
};

test('past 60 px, however slowly: left goes on, right goes back, from where the finger left it', () => {
  const on = hands();
  swipe(on.props, [[-30, 0, 400], [-61, 0, 900]]);
  expect(on.got.done).toEqual([[1, -61]]);
  const back = hands();
  swipe(back.props, [[30, 0, 400], [60, 0, 900]]);
  expect(back.got.done).toEqual([[-1, 60]]);
});

test('short of 60 px and slow: it springs back', () => {
  const { props, got } = hands();
  swipe(props, [[-30, 0, 400], [-59, 0, 900]]);
  expect(got.done).toEqual([]);
  expect(got.back).toEqual([-59]);
});

test('a flick: 25 px at 0.3 px/ms over its last 100 ms', () => {
  const quick = hands();
  swipe(quick.props, [[-10, 0, 20], [-26, 0, 60]]);
  expect(quick.got.done).toEqual([[1, -26]]);
  const short = hands();
  swipe(short.props, [[-10, 0, 20], [-24, 0, 60]]);
  expect(short.got.done).toEqual([]);
  const slowAtTheEnd = hands(); // fast at first, then nearly still
  swipe(slowAtTheEnd.props, [[-30, 0, 20], [-31, 0, 300], [-32, 0, 390]]);
  expect(slowAtTheEnd.got.done).toEqual([]);
});

test('only sideways takes it: more than 8 px, and more across than up or down', () => {
  const up = hands();
  expect(swipe(up.props, [[10, 40, 50]])).toBe(false);
  const nudge = hands();
  expect(swipe(nudge.props, [[8, 0, 50]])).toBe(false);
  expect(nudge.got.drag).toEqual([]);
});

test('the drag follows the finger; nothing that way gives a quarter and returns', () => {
  const { props, got } = hands({ back: false });
  swipe(props, [[40, 0, 100], [80, 0, 500]]);
  expect(got.drag).toEqual([10, 20, 20]); // the lift counts too
  expect(got.done).toEqual([]);
  expect(got.back).toEqual([20]);
});

test('during a slide a new swipe is left alone', () => {
  const { props, got } = hands({ busy: true });
  expect(swipe(props, [[-90, 0, 100]])).toBe(false);
  expect(got.done).toEqual([]);
});

test('the screen under it does not scroll or steal it; one taken away springs back', () => {
  const { props, got } = hands();
  expect(props.onResponderTerminationRequest()).toBe(false);
  props.onStartShouldSetResponderCapture(ev(0));
  expect(props.onMoveShouldSetResponderCapture(ev(-40, 0, 50))).toBe(true);
  expect(props.onResponderGrant(ev(-40, 0, 50))).toBe(true); // blocks the native scroll
  props.onResponderMove(ev(-40, 0, 50));
  props.onResponderTerminate(ev(-40, 0, 60));
  expect(got.back).toEqual([-40]);
  expect(got.done).toEqual([]);
});

test('across the chart it takes a real flick: 40 px, 0.5 px/ms, sideways', () => {
  const trail = (x0, x1, ms) => [{ x: x0, t: 0 }, { x: x1, t: ms }];
  expect(chartFlick(-40, 0, trail(0, -40, 80))).toBe(1);
  expect(chartFlick(40, 0, trail(0, 40, 80))).toBe(-1);
  expect(chartFlick(-39, 0, trail(0, -39, 50))).toBe(0);
  expect(chartFlick(-60, 0, trail(0, -60, 200))).toBe(0); // a reading finger moves slowly
  expect(chartFlick(-60, 60, trail(0, -60, 80))).toBe(0);
  expect(chartFlick(60, 0, trail(0, -60, 80))).toBe(0); // the last of it the other way
});
