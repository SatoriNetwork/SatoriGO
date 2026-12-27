// The pieces both halves' screens repeat: buttons, cards and tiles.
import { Pressable, View } from 'react-native';
import { Heading, T } from './text.js';
import { RADIUS, TAP, useColors } from './style.js';

/**
 * A button. `kind`: '' (outline) | 'primary' | 'soft' | 'link'; `small`; `pressed` for one that stays chosen;
 * `icon` before the words; `children` in place of `label` when words need more than a string.
 */
export function Button({ label, onPress, kind = '', small, disabled, pressed, expanded, icon, children, style, testID }) {
  const c = useColors();
  const on = pressed === true;
  const box = kind === 'primary' ? { backgroundColor: c.accent, borderColor: c.accent }
    : kind === 'soft' ? { backgroundColor: c.accentSoft, borderColor: 'transparent' }
      : kind === 'link' ? { backgroundColor: 'transparent', borderColor: 'transparent', paddingHorizontal: 4 }
        : on ? { backgroundColor: c.accentSoft, borderColor: c.accent } : { backgroundColor: c.card, borderColor: c.btnLine };
  const ink = kind === 'primary' ? c.onAccent : kind === 'soft' || on ? c.accent : kind === 'link' ? c.muted : c.text;
  const words = [{ color: ink }, (kind === 'primary' || kind === 'soft' || on) && { fontWeight: '600' }];
  return (
    <Pressable testID={testID} accessibilityRole="button" onPress={onPress} disabled={!!disabled}
      accessibilityState={{ disabled: !!disabled, selected: pressed, expanded }}
      style={({ pressed: held }) => [{
        minHeight: TAP, paddingVertical: small ? 6 : 8, paddingHorizontal: small ? 12 : 16, borderRadius: 10, borderWidth: 1,
        flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, opacity: disabled ? 0.6 : held ? 0.8 : 1,
      }, box, style]}>
      {icon}
      {children ?? <T small={small || kind === 'link'} center style={words}>{label}</T>}
    </Pressable>
  );
}

/** A row of buttons, under what they act on. */
export const Actions = ({ children, style }) => <View style={[{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 16 }, style]}>{children}</View>;

/** A card. `title` is its heading; `right` sits across from it. */
export function Card({ title, right, children, style, testID }) {
  const c = useColors();
  return (
    <View testID={testID} style={[{ backgroundColor: c.card, borderColor: c.line, borderWidth: 1, borderRadius: RADIUS, padding: 14, marginBottom: 14 }, style]}>
      {right ? <CardHead title={title}>{right}</CardHead> : title ? <Heading>{title}</Heading> : null}
      {children}
    </View>
  );
}

/** A heading (or words) with what sits across from it. */
export function CardHead({ title, level = 2, children }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginBottom: 6 }}>
      {typeof title === 'string' ? <Heading level={level} style={{ marginBottom: 0, flexShrink: 1 }}>{title}</Heading> : title}
      {children}
    </View>
  );
}

/** Home's tile: a bold title, and `aside` (muted words, or a node) on the right of it. */
export function Tile({ title, aside, children, style, testID }) {
  const c = useColors();
  return (
    <View testID={testID} style={[{ backgroundColor: c.card, borderColor: c.line, borderWidth: 1, borderRadius: 16, padding: 14, marginBottom: 12 }, style]}>
      {title ? (
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, marginBottom: 10 }}>
          <T bold accessibilityRole="header" style={{ fontSize: 15.2 }}>{title}</T>
          {typeof aside === 'string' ? <T muted num style={{ fontSize: 13.1 }}>{aside}</T> : aside}
        </View>
      ) : null}
      {children}
    </View>
  );
}
