// What the site draws as shapes: icons, the trend line, a QR code and How Satori Works' pictures. Plain stand-ins until
// react-native-svg is in the app (the QR code is a true one, drawn with views): only this file changes then.
import qrcode from 'qrcode-generator';
import { PixelRatio, View } from 'react-native';
import { T } from './text.js';
import { useColors } from './style.js';

const GLYPHS = {
  check: '✓', mark: '!', cross: '✕', dots: '⋯', clock: '◷',
  phone: '▯', server: '≣', tower: '((•))', block: '⬡', game: '✜', streams: '∿',
  star: '★', share: '↗', up: '↑', down: '↓', person: '☺',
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
