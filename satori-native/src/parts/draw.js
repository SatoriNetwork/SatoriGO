// What the site draws as shapes (its src/ui SVGs and style.css): icons, the trend line, the Game's and a model's charts,
// a QR code and How Satori Works' pictures, with react-native-svg. A series is one path however long it is.
import qrcode from 'qrcode-generator';
import { useState } from 'react';
import { PixelRatio, View } from 'react-native';
import Svg, { Circle, G, Line, Path, Rect } from 'react-native-svg';
import { sparkPath } from './format.js';
import { SATORI_MARK } from './satoriMark.js';
import { T } from './text.js';
import { useColors } from './style.js';

/** A round-ended outline, as the site's icons and pictures are stroked. */
const stroked = (color, width) => ({ fill: 'none', stroke: color, strokeWidth: width, strokeLinecap: 'round', strokeLinejoin: 'round' });

const dot = (cx, cy, r) => <Circle cx={cx} cy={cy} r={r} />;
const slab = (x, y, width, height, rx) => <Rect x={x} y={y} width={width} height={height} rx={rx} />;
const STAR = 'M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z';

// a block, as Home's Contract chip draws the chain, and a key, for the other special keys
const BLOCK = <><Path d="M12 2.5l8.5 4.75v9.5L12 21.5l-8.5-4.75v-9.5z" /><Path d="M3.5 7.25L12 12l8.5-4.75M12 12v9.5" /></>;
const KEY = <>{dot(8, 12, 4)}<Path d="M12 12h9M18 12v3M21 12v2" /></>;

// each icon's shapes in a 24 × 24 box, and how thick its line is where the site sets one for it
const ICONS = {
  check: [<Path d="M5 12.5l4.5 4.5L19 7.5" />, 3],
  mark: [<><Path d="M12 5.5v9" />{dot(12, 19, 0.8)}</>, 3],
  cross: [<Path d="M7 7l10 10M17 7L7 17" />, 3],
  dots: [null, 0],
  clock: [<>{dot(12, 12, 10)}<Path d="M12 7v5l3 2" /></>, 1.8],
  phone: [<>{slab(7, 2.5, 10, 19, 2)}<Path d="M11 18.5h2" /></>],
  server: [<>{slab(4, 3.5, 16, 7, 1.5)}{slab(4, 13.5, 16, 7, 1.5)}<Path d="M8 7h.01M8 17h.01" /></>],
  tower: [<><Path d="M12 10.5v10M8.5 20.5h7" />{dot(12, 9, 1.5)}<Path d="M8.5 5.5a5 5 0 0 0 0 7M15.5 5.5a5 5 0 0 1 0 7M6 3a8.5 8.5 0 0 0 0 12M18 3a8.5 8.5 0 0 1 0 12" /></>],
  block: [BLOCK],
  game: [<Path d="M7 7h10a5 5 0 0 1 4.9 6l-.6 3a2.5 2.5 0 0 1-4.3 1.2L15 15H9l-2 2.2A2.5 2.5 0 0 1 2.7 16l-.6-3A5 5 0 0 1 7 7z" />],
  streams: [<Path d="M3 17l5-6 4 4 8-9" />],
  star: [<Path d={STAR} />, 1.6],
  unstar: [<Path d={STAR} />, 1.6],
  share: [<>{dot(6, 12, 2.6)}{dot(18, 5.5, 2.6)}{dot(18, 18.5, 2.6)}<Path d="M8.3 10.8l7.4-4.1M8.3 13.2l7.4 4.1" /></>],
  newtab: [<Path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />, 2.2],
  rise: [<Path d="M6 18L18 6M9 6h9v9" />, 3.4],
  fall: [<Path d="M6 6l12 12M18 9v9H9" />, 3.4],
  // the bar's and its Menu's (the site's ui/view.js ICON and MENU_ICON), by page id; game and streams are above
  menu: [<Path d="M4 6h16M4 12h16M4 18h16" />],
  sort: [<Path d="M3.75 6h16.5M3.75 12h11.25M3.75 18h6" />, 2.7], // before Models' Sort
  home: [<Path d="M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" />],
  service: [<>{slab(4, 4, 16, 7, 1.5)}{slab(4, 13, 16, 7, 1.5)}<Path d="M8 7.5h.01M8 16.5h.01" /></>],
  contract: [BLOCK],
  models: [<><Path d="M2 8h6M2 12h6M2 16h6" />{slab(8, 5, 8, 14, 1.5)}<Path d="M16 12h6" /></>],
  market: [<Path d="M4 9l1.5-5h13L20 9M4 9h16M4 9a2.7 2.7 0 0 0 5.3 0 2.7 2.7 0 0 0 5.4 0 2.7 2.7 0 0 0 5.3 0M5.5 11.5V20h13v-8.5M10 20v-5h4v5" />],
  wallet: [<>{slab(3, 6, 18, 13, 2)}<Path d="M16 12h2" /></>],
  devfee: [<Path d="M3 12h7c3 0 4-6 8-6h3M10 12c3 0 4 6 8 6h3M18 3l3 3-3 3M18 15l3 3-3 3" />],
  admin: [<><Path d="M12 2.5l8 3v6c0 5-3.4 8.6-8 10-4.6-1.4-8-5-8-10v-6z" /><Path d="M8.5 12l2.5 2.5 4.5-5" /></>],
  split: [KEY], schedule: [KEY], publisher: [KEY], appoint: [KEY], wiring: [KEY],
  safe: [<>{slab(3, 4, 18, 16, 2)}{dot(12, 12, 3.5)}<Path d="M12 8.5v-1M15.5 12h1M7 20v1.5M17 20v1.5" /></>],
  settings: [<>{dot(12, 12, 3)}<Path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1" />{dot(12, 12, 6.5)}</>],
};

/** One of the site's icons by name, `size` across, in `color`. */
export function Icon({ name, size = 20, color, testID }) {
  const c = useColors();
  const ink = color ?? c.text;
  const [shapes, width = size >= 40 ? 1.6 : 2] = ICONS[name] ?? [];
  const paint = name === 'star' ? { ...stroked('#c99a06', width), fill: '#f5c518' }
    : name === 'unstar' ? { ...stroked(ink, width), fill: c.card } : stroked(ink, width);
  return (
    <View testID={testID ?? `icon-${name}`} style={{ width: size, height: size }}>
      <Svg width={size} height={size} viewBox="0 0 24 24">
        {name === 'dots' ? <G fill={ink}>{dot(5, 12, 2.3)}{dot(12, 12, 2.3)}{dot(19, 12, 2.3)}</G> : <G {...paint}>{shapes}</G>}
      </Svg>
    </View>
  );
}

/** A checklist's mark, 24 across (the site's ui/contract.js MARK): done, wrong, or waiting. */
export function CheckMark({ state }) {
  const c = useColors();
  const [name, disc, lines, d] = {
    ok: ['check', { fill: c.sky }, stroked(c.skyOn, 2.4), 'M7.5 12.5l3 3 6-6.5'],
    bad: ['cross', { fill: c.bad }, stroked(c.card, 2.4), 'M8.5 8.5l7 7M15.5 8.5l-7 7'],
    wait: ['clock', stroked(c.muted, 1.8), stroked(c.muted, 1.8), 'M12 7v5l3 2'],
  }[state];
  return (
    <View testID={`icon-${name}`} style={{ width: 24, height: 24 }}>
      <Svg width={24} height={24} viewBox="0 0 24 24">
        <Circle cx={12} cy={12} r={10} {...disc} />
        <Path d={d} {...lines} />
      </Svg>
    </View>
  );
}

/** The site's mark, beside its name. */
export function BrandMark({ size = 26, color }) {
  return (
    <View testID="brand-mark" importantForAccessibility="no-hide-descendants" style={{ width: size, height: size }}>
      <Svg width={size} height={size} viewBox="0 0 128 128"><Path d={SATORI_MARK} fill={color} /></Svg>
    </View>
  );
}

/** The chevron of what opens in place: down when shut, up when open. */
export function Chevron({ open }) {
  const c = useColors();
  return (
    <View testID={open ? 'chevron-up' : 'chevron-down'} importantForAccessibility="no-hide-descendants"
      style={{ width: 8, height: 8, marginHorizontal: 6, transform: [{ translateY: open ? 2 : -2 }, { rotate: open ? '225deg' : '45deg' }] }}>
      <Svg width={8} height={8}><Path d="M7 0V7H0" fill="none" stroke={c.muted} strokeWidth={2} /></Svg>
    </View>
  );
}

/** A trend line of `values` (nothing under two of them), stretched to its box as the site's. `width` a number or '100%'. */
export function Spark({ values = [], width = 70, height = 20, testID = 'spark' }) {
  const c = useColors();
  return (
    <View testID={testID} style={{ width, height }}>
      {values.length < 2 ? null : (
        <Svg width="100%" height="100%" viewBox="0 0 70 20" preserveAspectRatio="none">
          <Path d={sparkPath(values)} fill="none" stroke={c.accent} strokeWidth={1.5} />
        </Svg>
      )}
    </View>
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
  const line = w > 0 && h > 0 ? points.split(' ').filter(Boolean).map((p) => at(...p.split(',').map(Number)).join(' ')).join('L') : '';
  const marked = mark && w > 0 && h > 0 ? at(mark.x, mark.y) : null;
  return (
    <View testID={testID} style={style} {...touch} onLayout={(e) => {
      const { width, height } = e.nativeEvent.layout;
      setBox({ width, height });
      onWidth?.(width - 2 * CHART_PAD.x);
    }}>
      <View pointerEvents="none" importantForAccessibility="no-hide-descendants" style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0 }}>
        {line ? (
          <Svg width={box.width} height={box.height}>
            <Path testID="chart-line" d={`M${line}`} {...stroked(c.accent, THICK)} />
            {marked ? (
              <G testID="chart-mark">
                <Line x1={marked[0]} x2={marked[0]} y1={CHART_PAD.y} y2={CHART_PAD.y + h} stroke={c.muted} strokeWidth={1.5} />
                <Circle cx={marked[0]} cy={marked[1]} r={8} fill={c.accent} />
              </G>
            ) : null}
          </Svg>
        ) : null}
      </View>
    </View>
  );
}

/** The Dev Fee picture's curved lines (parts/devfeetree.js's paths, x of 0 to 100), under what stands on them. */
export function Curves({ d, width, color, thick, testID }) {
  let n = 0; // the numbers run x y x y
  const across = d.replace(/[\d.]+/g, (v) => (n++ % 2 ? v : String((Number(v) * width) / 100)));
  const height = Math.max(0, ...d.match(/[\d.]+/g)?.filter((_, i) => i % 2).map(Number) ?? []) + thick;
  return (
    <View pointerEvents="none" importantForAccessibility="no-hide-descendants" style={{ position: 'absolute', top: 0, left: 0, width }}>
      <Svg width={width} height={height}><Path testID={testID} d={across} {...stroked(color, thick)} /></Svg>
    </View>
  );
}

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

const Dot = ({ at, r, fill, ring, ringWidth = 2, testID }) => (at
  ? <Circle testID={testID} cx={at.x} cy={at.y} r={r} fill={fill} stroke={ring} strokeWidth={ringWidth} /> : null);

/**
 * A model's forecast chart, `chart` as parts/drill.js chartOf gives it: the history, the forecast dashed from its last
 * point, when it was made, the points, the range's top and bottom, the first time, the horizon and how far ahead each
 * forecast point is. `hot`: the point under a finger. Other props are the View's (the finger's, the width's).
 */
export function ForecastChart({ chart, hot, label, testID, ...touch }) {
  const c = useColors();
  const { w, h, pad, grid, now, last, points, yLabels, xLabels, endLabel, timeLabels } = chart;
  const end = points.at(-1);
  const rule = (x, color, name) => <Line testID={name} x1={x} x2={x} y1={pad.t} y2={h - pad.b} stroke={color} strokeWidth={1} />;
  return (
    <View testID={testID} accessible accessibilityRole="image" accessibilityLabel={label} {...touch} style={{ alignSelf: 'stretch', height: h }}>
      <View pointerEvents="none" importantForAccessibility="no-hide-descendants" style={{ width: w, height: h }}>
        <Svg width={w} height={h}>
          {grid.map((y) => <Line key={y} x1={pad.l} x2={w - pad.r} y1={y} y2={y} stroke={c.line} strokeWidth={1} />)}
          {now == null ? null : rule(now, c.line, 'chart-now')}
          {chart.line ? <Path testID="chart-history" d={chart.line} {...stroked(c.accent, 2)} /> : null}
          {chart.ahead ? <Path testID="chart-ahead" d={chart.ahead} {...stroked(c.accent, 2)} strokeDasharray="3 5" /> : null}
          {hot ? rule(hot.x, c.muted, 'chart-cross') : null}
          <Dot at={last} r={3.5} fill={c.accent} ring={c.card} />
          <Dot at={points.length > 1 ? points[0] : null} r={4} fill={c.card} ring={c.accent} />
          <Dot testID="model-endpoint" at={end} r={5.5} fill={c.accent} ring={c.card} ringWidth={2.5} />
          <Dot testID="chart-hot" at={hot} r={4.5} fill={c.text} ring={c.card} />
        </Svg>
        <View style={{ position: 'absolute', top: 0, left: 0, width: w, height: h }}>
        {yLabels.map((l, i) => <ChartWords key={i} x={pad.l} y={l.y}>{l.text}</ChartWords>)}
        {xLabels.map((l, i) => <ChartWords key={i} x={l.x} y={h - 1} anchor={i ? 'end' : 'start'}>{l.text}</ChartWords>)}
        {endLabel ? <ChartWords x={endLabel.x} y={endLabel.y} anchor="end" size={12} bold color={c.text}>{endLabel.text}</ChartWords> : null}
        {timeLabels.map((l, i) => <ChartWords key={i} testID="model-ahead" x={l.x} y={l.y} anchor={l.anchor} size={10.5}>{l.text}</ChartWords>)}
        </View>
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
  let dark = '';
  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      if (!qr.isDark(row, col)) continue;
      const from = col;
      while (col + 1 < n && qr.isDark(row, col + 1)) col++;
      const long = cell * (col - from + 1);
      dark += `M${cell * (from + QUIET)} ${cell * (row + QUIET)}h${long}v${cell}h${-long}z`;
    }
  }
  const side = cell * (n + 2 * QUIET);
  return (
    <View testID={testID} accessible accessibilityRole="image" accessibilityLabel={label}
      style={{ width: side, height: side, backgroundColor: '#ffffff', borderRadius: 8 }}>
      <Svg width={side} height={side}><Path d={dark} fill="#000000" /></Svg>
    </View>
  );
}

// How Satori Works' pictures (the site's ui/how.js), in its own numbers.
const phone = (x, y, width, height, speaker, c, rx = 4) => <><Rect x={x} y={y} width={width} height={height} rx={rx} fill={c.card} /><Path d={speaker} /></>;

/** A phone with its model on the screen, `left` its left edge. */
function Open({ left, c }) {
  return (
    <>
      {phone(left, 14, 44, 92, `M${left + 17} 97h10`, c, 8)}
      <Path d={`M${left + 12} 42l20 10-14 16zM${left + 12} 42l6 26`} stroke={c.accent} strokeWidth={1.5} />
      <G fill={c.accent} stroke="none"><Circle cx={left + 12} cy={42} r={3.5} /><Circle cx={left + 32} cy={52} r={3.5} /><Circle cx={left + 18} cy={68} r={3.5} /></G>
    </>
  );
}

/** An arrowhead at the end of a line from `from` to `to` (the site's marker). */
const Head = ({ from: [x1, y1], to: [x2, y2], color }) => (
  <Path d="M2 1.5l6 3.5-6 3.5" stroke={color} strokeWidth={2} transform={`translate(${x2} ${y2}) rotate(${(Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI}) scale(1.1) translate(-8 -5)`} />
);

const PICTURES = {
  app: [120, (c) => (
    <>
      <G stroke={c.muted}>
        <Path d="M8 26l9-6 9 9 9-8 9 8 9-5 9 2C100 23 112 44 138 44" />
        <Path d="M8 60l9 6 9-9 9 7 9-8 9 6 9-2C100 60 112 60 138 60" />
        <Path d="M8 94l9-7 9 8 9-9 9 7 9-4 9 3C100 97 112 76 138 76" />
      </G>
      <G stroke={c.accent} strokeDasharray="6 5"><Path d="M182 44C210 44 222 26 296 26" /><Path d="M182 60H296" /><Path d="M182 76C210 76 222 94 296 94" /></G>
      <Path d="M292 20l8 6-8 6M292 54l8 6-8 6M292 88l8 6-8 6" stroke={c.accent} />
      <Open left={138} c={c} />
    </>
  )],
  network: [130, (c) => (
    <>
      <Path d="M60 35L160 22L260 35L260 95L160 108L60 95ZM60 35L260 95M260 35L60 95M160 22L160 108M60 35L160 108M260 35L160 108M60 95L160 22M260 95L160 22" stroke={c.accent} strokeDasharray="6 5" />
      {phone(49, 17, 22, 36, 'M57 48h6', c)}{phone(149, 4, 22, 36, 'M157 35h6', c)}{phone(249, 17, 22, 36, 'M257 48h6', c)}
      {phone(49, 77, 22, 36, 'M57 108h6', c)}{phone(149, 90, 22, 36, 'M157 121h6', c)}{phone(249, 77, 22, 36, 'M257 108h6', c)}
    </>
  )],
  contract: [130, (c) => (
    <>
      {[[68, 36, 116, 53], [68, 94, 116, 77], [252, 36, 204, 53], [252, 94, 204, 77]].map(([x1, y1, x2, y2]) => (
        <G key={`${x1} ${y1}`}><Path d={`M${x1} ${y1}L${x2} ${y2}`} stroke={c.accent} strokeDasharray="6 5" /><Head from={[x1, y1]} to={[x2, y2]} color={c.accent} /></G>
      ))}
      <Path d="M160 22l36 20v42l-36 20-36-20V42z" fill={c.card} />
      <Path d="M124 42l36 20 36-20M160 62v42" fill={c.card} />
      {phone(40, 14, 22, 38, 'M48 47h6', c)}{phone(40, 76, 22, 38, 'M48 109h6', c)}{phone(258, 14, 22, 38, 'M266 47h6', c)}{phone(258, 76, 22, 38, 'M266 109h6', c)}
      <G fill={c.sky} stroke={c.skyInk} strokeWidth={1.5}>
        <Circle cx={51} cy={31} r={5.5} /><Circle cx={51} cy={93} r={5.5} /><Circle cx={269} cy={31} r={5.5} /><Circle cx={269} cy={93} r={5.5} />
      </G>
    </>
  )],
  sharing: [120, (c) => (
    <>
      <Circle cx={64} cy={40} r={16} /><Path d="M34 104a30 30 0 0 1 60 0" />
      <Circle cx={256} cy={40} r={16} /><Path d="M226 104a30 30 0 0 1 60 0" />
      <Path d="M104 64H130M190 64H216" stroke={c.accent} strokeDasharray="6 5" />
      <Path d="M208 58l8 6-8 6" stroke={c.accent} />
      <G stroke={c.accent}><Circle cx={146} cy={64} r={8} /><Circle cx={178} cy={42} r={8} /><Circle cx={178} cy={86} r={8} /><Path d="M153 60l18-14M153 68l18 14" /></G>
    </>
  )],
  daily: [120, (c) => (
    <>
      <Open left={48} c={c} />
      {/* the Game's pad, the bar's icon, big; its lines as thick as the rest */}
      <G transform="translate(197 4) scale(4.4)" strokeWidth={0.5}>
        <Path d="M7 7h10a5 5 0 0 1 4.9 6l-.6 3a2.5 2.5 0 0 1-4.3 1.2L15 15H9l-2 2.2A2.5 2.5 0 0 1 2.7 16l-.6-3A5 5 0 0 1 7 7z" fill={c.card} />
        <Path d="M7.5 9.5v4M5.5 11.5h4" />
        <G fill={c.accent} stroke="none"><Circle cx={16} cy={10.6} r={0.85} /><Circle cx={18} cy={12.6} r={0.85} /></G>
      </G>
    </>
  )],
};

/** One of How Satori Works' pictures, said as `label`. */
export function Picture({ name, label }) {
  const c = useColors();
  const [tall, shapes] = PICTURES[name];
  return (
    <View testID={`picture-${name}`} accessible accessibilityRole="image" accessibilityLabel={label}
      style={{ alignSelf: 'center', width: '100%', maxWidth: 360, aspectRatio: 320 / tall, marginTop: 18, marginBottom: 6 }}>
      <Svg width="100%" height="100%" viewBox={`0 0 320 ${tall}`}>
        <G {...stroked(c.text, 2.2)}>{shapes(c)}</G>
      </Svg>
    </View>
  );
}

/** The key under a chart of two lines: a short line before each one's word, then `caption`. */
export function ChartKey({ caption }) {
  const c = useColors();
  const key = (word, color, dash) => (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <View testID={`key-${word.toLowerCase()}`}>
        <Svg width={18} height={2}><Path d="M0 1H18" stroke={color} strokeWidth={2} strokeDasharray={dash} /></Svg>
      </View>
      <T muted small>{word}</T>
    </View>
  );
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 14, rowGap: 4 }}>
      {key('Actual', c.text)}
      {key('Predicted', c.accent, '5 4')}
      <T muted small>{caption}</T>
    </View>
  );
}

/** Two lines of values on one scale (the track record's outcomes and what was predicted for each), the second dashed. */
export function TwoLines({ first, second, height = 96, label, testID }) {
  const c = useColors();
  const [width, setWidth] = useState(0);
  const all = [...first, ...second];
  const range = [Math.min(...all), Math.max(...all)];
  const line = (values, color, dash) => (
    <Path d={sparkPath(values, width, height, range)} fill="none" stroke={color} strokeWidth={1.75} strokeLinejoin="round" strokeDasharray={dash} />
  );
  return (
    <View testID={testID} accessible accessibilityRole="image" accessibilityLabel={label} style={{ height }}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      {width ? <Svg width={width} height={height}>{line(first, c.text)}{line(second, c.accent, '5 4')}</Svg> : null}
    </View>
  );
}
