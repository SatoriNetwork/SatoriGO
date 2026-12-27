// For jest only: what the parts import from the logic's files, which are not here yet. Each test names the ones it
// stands in for; a stand-in goes when its file arrives.
const UP = 1;
const DOWN = 2;
const seen = {};
const orientationOf = (display) => {
  const tp = display?.tickPrice;
  if (!tp) return { isTick: false, inverted: false, unitLabel: '' };
  const inverted = 10 ** (tp.decimals0 - tp.decimals1) < 1;
  return { isTick: true, inverted, unitLabel: inverted ? `${tp.symbol0} per ${tp.symbol1}` : `${tp.symbol1} per ${tp.symbol0}` };
};
const directionToChain = (d, o) => (o.inverted ? { [UP]: DOWN, [DOWN]: UP, up: 'down', down: 'up' }[d] ?? d : d);

export const util = { shortHash: (h) => (h ? `${h.slice(0, 6)}…${h.slice(-4)}` : '') };
export const health = {
  skipText: (c) => {
    const why = (c?.dropped ?? []).map((g) => `${g.named ? 'Sentiment stream' : 'stream'} ${g.streamId}: no new value since the last prediction`);
    return why.length ? `${c.skipped} (${why.join('; ')})` : c?.skipped ?? '';
  },
};
export const play = { playerOf: (staked) => (staked === 'alias' ? 'alias' : 'wallet') };
export const chain = { UP, DOWN };
export const satori = {
  catalogMatch: (s, q) => {
    const text = `${s.stream_name} ${s.name} ${s.description} ${s.tags.join(' ')}`.toLowerCase();
    return q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => text.includes(w));
  },
};
export const orientation = {
  orientationOf,
  displayValueOf: (tick, display) => {
    const tp = display?.tickPrice;
    if (!tp || !Number.isFinite(tick)) return null;
    const native = 1.0001 ** tick * 10 ** (tp.decimals0 - tp.decimals1);
    if (!Number.isFinite(native) || native <= 0) return null;
    const shown = orientationOf(display).inverted ? 1 / native : native;
    return Number.isFinite(shown) ? shown : null;
  },
  directionToChain,
  directionToDisplay: directionToChain,
  orientationFor: (id) => orientationOf(seen[id] ? { tickPrice: seen[id] } : null),
  rememberOrientation: (id, display) => { if (display?.tickPrice) seen[id] = display.tickPrice; },
};
