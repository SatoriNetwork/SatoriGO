// The pieces both halves' screens repeat: buttons, cards, tiles, choices, folds, notices, checklists and fields.
import { useContext, useState } from 'react';
import { Pressable, Switch, TextInput, View } from 'react-native';
import { CheckMark, Chevron } from './draw.js';
import { ShownContext } from '../shell/frame.js';
import { Heading, T } from './text.js';
import { RADIUS, SIZE, TAP, useColors } from './style.js';

/**
 * A button. `kind`: '' (outline) | 'primary' | 'soft' | 'link'; `small`; `pressed` for one that stays chosen;
 * `icon` before the words; `children` in place of `label` when words need more than a string; `role` 'link' for one
 * that leaves the app; `needs` the values of the fields the site marks required: off while one of them is empty, where
 * a browser would refuse to send the form.
 */
export function Button({ label, onPress, kind = '', small, disabled, needs, pressed, expanded, icon, children, style, testID, role = 'button' }) {
  const c = useColors();
  const off = !!disabled || !!needs?.some((value) => !value);
  const on = pressed === true;
  const box = kind === 'primary' ? { backgroundColor: c.accent, borderColor: c.accent }
    : kind === 'soft' ? { backgroundColor: c.accentSoft, borderColor: 'transparent' }
      : kind === 'link' ? { backgroundColor: 'transparent', borderColor: 'transparent', paddingHorizontal: 4 }
        : on ? { backgroundColor: c.accentSoft, borderColor: c.accent } : { backgroundColor: c.card, borderColor: c.btnLine };
  const ink = kind === 'primary' ? c.onAccent : kind === 'soft' || on ? c.accent : kind === 'link' ? c.muted : c.text;
  const words = [{ color: ink, flexShrink: 1 }, (kind === 'primary' || kind === 'soft' || on) && { fontWeight: '600' }];
  return (
    <Pressable testID={testID} accessibilityRole={role} accessibilityLabel={icon ? label : undefined} onPress={onPress} disabled={off}
      accessibilityState={{ disabled: off, selected: pressed, expanded }}
      style={({ pressed: held }) => [{
        minHeight: TAP, paddingVertical: small ? 6 : 8, paddingHorizontal: small ? 12 : 16, borderRadius: 10, borderWidth: 1,
        flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, opacity: off ? 0.6 : held ? 0.8 : 1,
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

/** The segmented control: `options` [{ value, label, n?, testID? }], the one that equals `value` pressed. */
export function Segmented({ options, value, onChange, disabled, testID, style }) {
  return (
    <View testID={testID} style={[{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10, marginBottom: 8 }, style]}>
      {options.map((o) => (
        <Button key={o.value} testID={o.testID} pressed={o.value === value} disabled={disabled} onPress={() => onChange(o.value)}
          label={o.label}>
          {o.n === undefined ? undefined : <SegmentWords on={o.value === value} label={o.label} n={o.n} />}
        </Button>
      ))}
    </View>
  );
}

function SegmentWords({ on, label, n }) {
  const c = useColors();
  return (
    <T center bold={on} color={on ? c.accent : c.text}>
      {label}
      <T muted num style={{ fontWeight: '500' }}>{` ${n}`}</T>
    </T>
  );
}

/**
 * What opens in place (the site's <details>): the `summary` line with its chevron, the rest under it once open. `muted`
 * follows the summary in grey. `kind` 'card' or 'tile' draws the box around it. It keeps its own state unless `open` is
 * given; `onToggle(open)` hears every tap. Once opened, what is in it stays while shut, so what was typed is kept; a
 * shut one's content is off the page: not the one shown (Back, a section asked for).
 */
export function Fold({ summary, muted, kind = '', open, defaultOpen = false, onToggle, children, style, testID }) {
  const [own, setOwn] = useState(defaultOpen);
  const shown = open ?? own;
  const [opened, setOpened] = useState(shown);
  if (shown && !opened) setOpened(true);
  const onPage = useContext(ShownContext);
  const toggle = () => {
    setOwn(!shown);
    onToggle?.(!shown);
  };
  const body = (
    <>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: shown }} onPress={toggle}
        style={{ minHeight: TAP, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, ...(kind === 'tile' && { marginVertical: -10 }) }}>
        {typeof summary === 'string' || muted ? (
          <T bold={!!kind} muted={!kind} style={[{ flexShrink: 1 }, kind === 'tile' && { fontSize: 15.2 }]}>
            {summary}
            {muted ? <T muted style={{ fontWeight: '400' }}>{` ${muted}`}</T> : null}
          </T>
        ) : summary}
        <Chevron open={shown} />
      </Pressable>
      {opened ? (
        <View style={[kind === 'tile' && { marginTop: 10 }, !shown && { display: 'none' }]}>
          <ShownContext.Provider value={onPage && shown}>{children}</ShownContext.Provider>
        </View>
      ) : null}
    </>
  );
  if (kind === 'card') return <Card testID={testID} style={[{ paddingVertical: 8 }, style]}>{body}</Card>;
  if (kind === 'tile') return <Tile testID={testID} style={style}>{body}</Tile>;
  return <View testID={testID} style={style}>{body}</View>;
}

/** What a row of a list opens under itself, boxed (the site's .detail). */
export function Detail({ children, testID }) {
  const c = useColors();
  return <View testID={testID} style={{ padding: 12, marginBottom: 10, borderRadius: 12, backgroundColor: c.bg }}>{children}</View>;
}

/** A line that tells something over the page, `action` { label, onPress } at its end. */
export function Notice({ children, action, style, testID }) {
  const c = useColors();
  return (
    <View testID={testID} accessibilityLiveRegion="polite" style={[{
      flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10,
      backgroundColor: c.accentSoft, borderColor: c.line, borderWidth: 1, borderRadius: RADIUS, paddingVertical: 8, paddingHorizontal: 12, marginBottom: 14,
    }, style]}>
      {typeof children === 'string' ? <T style={{ flexShrink: 1 }}>{children}</T> : children}
      {action ? <Button small label={action.label} onPress={action.onPress} /> : null}
    </View>
  );
}

/** A small pill. `kind` '' | 'on' | 'warn', or 'chip' / 'chipOff' (a model's name in a table). */
export function Badge({ children, kind = '', style, testID }) {
  const c = useColors();
  const [back, ink, edge] = {
    '': [c.bg, c.muted, c.line], on: [c.accentSoft, c.accent, 'transparent'], warn: [c.warnSoft, c.warn, 'transparent'],
    chip: [c.accentSoft, c.accent, 'transparent'], chipOff: [c.idleSoft, c.idle, 'transparent'],
  }[kind];
  return (
    <View testID={testID} style={[{ alignSelf: 'flex-start', backgroundColor: back, borderColor: edge, borderWidth: 1, borderRadius: 99, paddingHorizontal: 8, paddingVertical: 1 }, style]}>
      <T color={ink} bold style={{ fontSize: 12, lineHeight: 18 }}>{children}</T>
    </View>
  );
}

/**
 * A checklist: `items` [{ id, state: 'ok'|'bad'|'wait', text, fix? }], `fix` a node under its words. Each is found as
 * `${itemTestID}-${id}`.
 */
export function Checks({ items, testID = 'chip-checks', itemTestID = 'chip-check' }) {
  return (
    <View testID={testID} style={{ gap: 10, marginTop: 4 }}>
      {items.map((it) => {
        const state = ['ok', 'bad'].includes(it.state) ? it.state : 'wait';
        return (
          <View key={it.id} testID={`${itemTestID}-${it.id}`} style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
            <CheckMark state={state} />
            <View style={{ flex: 1, gap: 8, alignItems: 'flex-start', paddingTop: 2 }}>
              <T>{it.text}</T>
              {it.fix}
            </View>
          </View>
        );
      })}
    </View>
  );
}

/** A switch in the section's colours, its thumb too: unset, the thumb is the app theme's own blue. */
export function Toggle(props) {
  const c = useColors();
  return <Switch trackColor={{ true: c.accent, false: c.line }} thumbColor={props.value ? c.onAccent : c.muted} {...props} />;
}

/** A text field under its `label`, `top` below what is above it. Addresses and URLs are typed into it, so nothing is capitalized or corrected. */
export function Field({ label, style, top = 12, ...input }) {
  const c = useColors();
  return (
    <View style={{ marginTop: top }}>
      {label ? <T muted style={{ fontSize: 14.4 }}>{label}</T> : null}
      <TextInput accessibilityLabel={label} placeholderTextColor={c.muted} autoCapitalize="none" autoCorrect={false}
        style={[{ minHeight: TAP, marginTop: 4, color: c.text, backgroundColor: c.bg, borderColor: c.line, borderWidth: 1, borderRadius: 10, paddingVertical: 9, paddingHorizontal: 12, fontSize: SIZE.text }, style]}
        {...input} />
    </View>
  );
}

/** A long value in mono on its own ground (an address, a key), which a press and hold can select. */
export function CodeBlock({ children, center, testID }) {
  const c = useColors();
  return (
    <View style={{ marginTop: 8, paddingVertical: 8, paddingHorizontal: 10, backgroundColor: c.bg, borderRadius: 8 }}>
      <T testID={testID} mono small selectable center={center}>{children}</T>
    </View>
  );
}
