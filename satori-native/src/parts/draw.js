// What the site draws as shapes: icons and the trend line. Plain stand-ins until react-native-svg is in the app: only this
// file changes then.
import { View } from 'react-native';
import { T } from './text.js';
import { useColors } from './style.js';

const GLYPHS = {
  check: '✓', mark: '!', cross: '✕', dots: '⋯', clock: '◷',
  phone: '▯', server: '≣', tower: '((•))', block: '⬡', game: '✜', streams: '∿',
  star: '★', share: '↗', up: '↑', down: '↓',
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
