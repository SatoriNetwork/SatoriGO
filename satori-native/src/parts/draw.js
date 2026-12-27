// What the site draws as shapes: icons, the trend line, the Game's and a model's charts, a QR code and How Satori Works' pictures. Plain stand-ins until
// react-native-svg is in the app (the QR code is a true one, drawn with views): only this file changes then.
import qrcode from 'qrcode-generator';
import { useState } from 'react';
import { PixelRatio, View } from 'react-native';
import { T } from './text.js';
import { useColors } from './style.js';

const GLYPHS = {
  check: '✓', mark: '!', cross: '✕', dots: '⋯', clock: '◷',
  phone: '▯', server: '≣', tower: '((•))', block: '⬡', game: '✜', streams: '∿',
  star: '★', unstar: '☆', share: '↗', up: '↑', down: '↓', rise: '↗', fall: '↘', person: '☺',
};

/** One of the site's icons by name, `size` across, in `color`. */
export function Icon({ name, size = 20, color, testID }) {
  const c = useColors();
  return (
    <T testID={testID ?? `icon-${name}`} color={color ?? c.text} center numberOfLines={1}
      style={{ fontSize: size * 0.85, lineHeight: size, minWidth: size, fontWeight: '900' }}>{GLYPHS[name] ?? ''}</T>
  );
}

/** The chevron of what opens in place: down when shut, up when open. */
export function Chevron({ open }) {
  const c = useColors();
  return (
    <View testID={open ? 'chevron-up' : 'chevron-down'} importantForAccessibility="no-hide-descendants" style={{
      width: 8, height: 8, marginHorizontal: 6, borderColor: c.muted, borderRightWidth: 2, borderBottomWidth: 2,
      transform: [{ translateY: open ? 2 : -2 }, { rotate: open ? '225deg' : '45deg' }],
    }} />
  );
}

const BARS = 24;

/** A trend line of `values` (nothing under two of them). `width` a number or '100%'. */
export function Spark({ values = [], width = 70, height = 20, testID = 'spark' }) {
  const c = useColors();
  if (values.length < 2) return <View testID={testID} style={{ width, height }} />;
  const step = Math.max(1, Math.ceil(values.length / BARS));
  const shown = values.filter((_, i) => i % step === 0 || i === values.length - 1);
  const lo = Math.min(...shown);
  const hi = Math.max(...shown);
  return (
    <View testID={testID} style={{ width, height, flexDirection: 'row', alignItems: 'flex-end', gap: 1 }}>
      {shown.map((v, i) => (
        <View key={i} style={{ flex: 1, backgroundColor: c.accent, height: hi === lo ? height / 2 : 2 + ((v - lo) / (hi - lo)) * (height - 4) }} />
      ))}
    </View>
  );
}

/** A straight stroke from [x, y] to [x, y], its round ends joining the next. */
function Segment({ from: [x1, y1], to: [x2, y2], thick, color, testID }) {
  const long = Math.hypot(x2 - x1, y2 - y1) + thick;
  return (
    <View testID={testID} style={{
      position: 'absolute', left: (x1 + x2 - long) / 2, top: (y1 + y2 - thick) / 2, width: long, height: thick, borderRadius: thick / 2,
      backgroundColor: color, transform: [{ rotate: `${Math.atan2(y2 - y1, x2 - x1)}rad` }],
    }} />
  );
}

export const CHART_PAD = { x: 14, y: 16 }; // inset by more than half the line: its round ends show
const THICK = 7.5;

/**
 * The Game's chart: `points` 'x,y x,y' in a 100 × 100 box (parts/gameflow.js linePoints), as thick as the site's;
 * `mark` { x, y } the point under a finger. `onWidth` is told the width the line has. Other props are the View's (the
 * finger's).
 */
export function LineChart({ points, mark, onWidth, testID, style, ...touch }) {
  const c = useColors();
  const [box, setBox] = useState({ width: 0, height: 0 });
  const w = box.width - 2 * CHART_PAD.x;
  const h = box.height - 2 * CHART_PAD.y;
  const at = (x, y) => [CHART_PAD.x + (x * w) / 100, CHART_PAD.y + (y * h) / 100];
  const dots = w > 0 && h > 0 ? points.split(' ').filter(Boolean).map((p) => at(...p.split(',').map(Number))) : [];
  const marked = mark && w > 0 && h > 0 ? at(mark.x, mark.y) : null;
  return (
    <View testID={testID} style={style} {...touch} onLayout={(e) => {
      const { width, height } = e.nativeEvent.layout;
      setBox({ width, height });
      onWidth?.(width - 2 * CHART_PAD.x);
    }}>
      <View pointerEvents="none" importantForAccessibility="no-hide-descendants" style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0 }}>
        {dots.slice(1).map((to, i) => <Segment key={i} testID="chart-segment" from={dots[i]} to={to} thick={THICK} color={c.accent} />)}
        {marked ? (
          <View testID="chart-mark">
            <View style={{ position: 'absolute', left: marked[0] - 0.75, top: CHART_PAD.y, width: 1.5, height: h, backgroundColor: c.muted }} />
            <View style={{ position: 'absolute', left: marked[0] - 8, top: marked[1] - 8, width: 16, height: 16, borderRadius: 8, backgroundColor: c.accent }} />
          </View>
        ) : null}
      </View>
    </View>
  );
}

/** `d`'s cubics, each 'M x y C x y x y x y', as points in a box `width` across: its x runs 0 to 100, its y in px. */
const cubicsOf = (d, width) => d.split('M').filter(Boolean).map((run) => {
  const [x0, y0, x1, y1, x2, y2, x3, y3] = run.split(/[C ]+/).filter(Boolean).map(Number);
  return Array.from({ length: 17 }, (_, i) => {
    const t = i / 16;
    const u = 1 - t;
    const mix = (a, b, c, e) => u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * e;
    return [(mix(x0, x1, x2, x3) * width) / 100, mix(y0, y1, y2, y3)];
  });
});

/** The Dev Fee picture's curved lines (parts/devfeetree.js's paths), under what stands on them. */
export function Curves({ d, width, color, thick, testID }) {
  return (
    <View pointerEvents="none" importantForAccessibility="no-hide-descendants" style={{ position: 'absolute', top: 0, left: 0, width }}>
      {cubicsOf(d, width).flatMap((points, i) => points.slice(1).map((to, j) => (
        <Segment key={`${i}-${j}`} testID={testID} from={points[j]} to={to} thick={thick} color={color} />
      )))}
    </View>
  );
}

/** The strokes of a path as parts/drill.js writes them ('M x y L x y …'; a new M breaks the line): [[from, to], …]. */
const strokesOf = (d) => d.split('M').filter(Boolean).flatMap((run) => {
  const points = run.split('L').map((p) => p.trim().split(/\s+/).map(Number));
  return points.slice(1).map((to, i) => [points[i], to]);
});

/** A stroke as dashes, 3 on and 5 off. */
const dashesOf = ([[x1, y1], [x2, y2]]) => {
  const long = Math.hypot(x2 - x1, y2 - y1);
  const at = (d) => [x1 + ((x2 - x1) * d) / long, y1 + ((y2 - y1) * d) / long];
  return Array.from({ length: Math.ceil(long / 8) }, (_, i) => [at(i * 8), at(Math.min(i * 8 + 3, long))]);
};

/** Words in a chart: `y` is their baseline, `x` their left, middle or right end (`anchor`). */
function ChartWords({ x, y, anchor = 'start', size = 11, bold, color, children, testID }) {
  const c = useColors();
  const WIDE = 120;
  const left = anchor === 'end' ? x - WIDE : anchor === 'middle' ? x - WIDE / 2 : x;
  return (
    <T testID={testID} num numberOfLines={1} color={color ?? c.muted}
      style={{ position: 'absolute', left, top: y - size, width: WIDE, fontSize: size, lineHeight: size * 1.25,
        fontWeight: bold ? '600' : '400', textAlign: anchor === 'end' ? 'right' : anchor === 'middle' ? 'center' : 'left' }}>
      {children}
    </T>
  );
}

function Dot({ at, r, fill, ring, ringWidth = 2, testID }) {
  return at ? (
    <View testID={testID} style={{ position: 'absolute', left: at.x - r, top: at.y - r, width: 2 * r, height: 2 * r, borderRadius: r,
      backgroundColor: fill, borderWidth: ringWidth, borderColor: ring }} />
  ) : null;
}

/**
 * A model's forecast chart, `chart` as parts/drill.js chartOf gives it: the history, the forecast dashed from its last
 * point, when it was made, the points, the range's top and bottom, the first time, the horizon and how far ahead each
 * forecast point is. `hot`: the point under a finger. Other props are the View's (the finger's, the width's).
 */
export function ForecastChart({ chart, hot, label, testID, ...touch }) {
  const c = useColors();
  const { w, h, pad, grid, now, last, points, yLabels, xLabels, endLabel, timeLabels } = chart;
  const end = points.at(-1);
  const rule = (x, color, name) => <View testID={name} style={{ position: 'absolute', left: x - 0.5, top: pad.t, width: 1, height: h - pad.t - pad.b, backgroundColor: color }} />;
  return (
    <View testID={testID} accessible accessibilityRole="image" accessibilityLabel={label} {...touch} style={{ alignSelf: 'stretch', height: h }}>
      <View pointerEvents="none" importantForAccessibility="no-hide-descendants" style={{ width: w, height: h }}>
        {grid.map((y) => <View key={y} style={{ position: 'absolute', left: pad.l, top: y - 0.5, width: w - pad.l - pad.r, height: 1, backgroundColor: c.line }} />)}
        {now == null ? null : rule(now, c.line, 'chart-now')}
        {strokesOf(chart.line).map(([from, to], i) => <Segment key={i} testID="chart-history" from={from} to={to} thick={2} color={c.accent} />)}
        {strokesOf(chart.ahead).flatMap(dashesOf).map(([from, to], i) => <Segment key={i} testID="chart-ahead" from={from} to={to} thick={2} color={c.accent} />)}
        {hot ? rule(hot.x, c.muted, 'chart-cross') : null}
        <Dot at={last} r={3.5} fill={c.accent} ring={c.card} />
        <Dot at={points.length > 1 ? points[0] : null} r={4} fill={c.card} ring={c.accent} />
        <Dot testID="model-endpoint" at={end} r={5.5} fill={c.accent} ring={c.card} ringWidth={2.5} />
        <Dot testID="chart-hot" at={hot} r={4.5} fill={c.text} ring={c.card} />
        {yLabels.map((l, i) => <ChartWords key={i} x={pad.l} y={l.y}>{l.text}</ChartWords>)}
        {xLabels.map((l, i) => <ChartWords key={i} x={l.x} y={h - 1} anchor={i ? 'end' : 'start'}>{l.text}</ChartWords>)}
        {endLabel ? <ChartWords x={endLabel.x} y={endLabel.y} anchor="end" size={12} bold color={c.text}>{endLabel.text}</ChartWords> : null}
        {timeLabels.map((l, i) => <ChartWords key={i} testID="model-ahead" x={l.x} y={l.y} anchor={l.anchor} size={10.5}>{l.text}</ChartWords>)}
      </View>
    </View>
  );
}

const QUIET = 2; // the white cells around the code, as the site's

/** A QR code of `text`, about `size` across, black on white in either theme (a camera reads it). */
export function Qr({ text, size = 180, label = `QR code of ${text}`, testID = 'qr' }) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const cell = PixelRatio.roundToNearestPixel(size / (n + 2 * QUIET)); // whole pixels: no seams between rows
  const runs = [];
  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      if (!qr.isDark(row, col)) continue;
      const from = col;
      while (col + 1 < n && qr.isDark(row, col + 1)) col++;
      runs.push({ row, from, long: col - from + 1 });
    }
  }
  const side = cell * (n + 2 * QUIET);
  return (
    <View testID={testID} accessible accessibilityRole="image" accessibilityLabel={label}
      style={{ width: side, height: side, backgroundColor: '#ffffff', borderRadius: 8 }}>
      {runs.map((r) => (
        <View key={`${r.row}-${r.from}`} testID="qr-run" style={{
          position: 'absolute', backgroundColor: '#000000', height: cell, width: cell * r.long,
          top: cell * (r.row + QUIET), left: cell * (r.from + QUIET),
        }} />
      ))}
    </View>
  );
}

// How Satori Works' pictures as rows of icons; `>` an arrow, `<` one back
const PICTURES = {
  app: [['streams', '>', 'phone', '>', 'streams']],
  network: [['phone', 'phone', 'phone'], ['phone', 'phone', 'phone']],
  contract: [['phone', '>', 'block', '<', 'phone']],
  sharing: [['person', '>', 'share', '>', 'person']],
  daily: [['phone', 'game']],
};

/** One of How Satori Works' pictures, said as `label`. */
export function Picture({ name, label }) {
  const c = useColors();
  return (
    <View testID={`picture-${name}`} accessible accessibilityRole="image" accessibilityLabel={label} style={{ alignItems: 'center', gap: 10, marginTop: 18, marginBottom: 6 }}>
      {(PICTURES[name] ?? []).map((row, i) => (
        <View key={i} style={{ flexDirection: 'row', alignItems: 'center', gap: 22 }}>
          {row.map((what, j) => (what === '>' || what === '<'
            ? <T key={j} color={c.accent}>{what === '>' ? '→' : '←'}</T>
            : <Icon key={j} name={what} size={40} />))}
        </View>
      ))}
    </View>
  );
}

/** Two lines of values on one scale (the track record's outcomes and what was predicted for each), a dot a value. */
export function TwoLines({ first, second, height = 80, label, testID }) {
  const c = useColors();
  const all = [...first, ...second];
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  const dot = (v, color) => (
    <View style={{ position: 'absolute', alignSelf: 'center', width: 4, height: 4, borderRadius: 2, backgroundColor: color,
      bottom: hi === lo ? height / 2 - 2 : ((v - lo) / (hi - lo)) * (height - 4) }} />
  );
  return (
    <View testID={testID} accessible accessibilityRole="image" accessibilityLabel={label} style={{ height, flexDirection: 'row' }}>
      {first.map((v, i) => <View key={i} style={{ flex: 1 }}>{dot(v, c.text)}{dot(second[i], c.accent)}</View>)}
    </View>
  );
}
