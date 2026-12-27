// What the site draws as shapes: icons, the trend line, the Game's chart, a QR code and How Satori Works' pictures. Plain stand-ins until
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
        {dots.slice(1).map(([x2, y2], i) => {
          const [x1, y1] = dots[i];
          const long = Math.hypot(x2 - x1, y2 - y1) + THICK; // the round ends join the next
          return (
            <View key={i} testID="chart-segment" style={{
              position: 'absolute', left: (x1 + x2 - long) / 2, top: (y1 + y2 - THICK) / 2, width: long, height: THICK, borderRadius: THICK / 2,
              backgroundColor: c.accent, transform: [{ rotate: `${Math.atan2(y2 - y1, x2 - x1)}rad` }],
            }} />
          );
        })}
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
