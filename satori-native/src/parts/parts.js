// Pieces the screens share: the site's ui/parts.js, as components. Left out: the passphrase prompt and its error (the
// section has no passphrase of its own), and the word list and backup panel (it shows no key's secret).
import { memo } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { NEED_ALIAS_GAS } from '../neuron/base.js';
import { Icon } from './draw.js';
import { Actions, Button } from './kit.js';
import { useAppState } from './state.js';
import { T } from './text.js';
import { SIZE, toneOf, useColors } from './style.js';

/**
 * A row of a long list, drawn again only when what it is given says something else, so a tick does not draw a hundred
 * rows anew. It is given plain values made for it, never an object of the state, which may change in place; its
 * actions don't count.
 */
export const steady = (Row) => memo(Row, (was, is) => JSON.stringify(was) === JSON.stringify(is));

/** A muted line under what it is about. */
export const Note = ({ children, testID }) => <T testID={testID} muted small style={{ marginTop: 8 }}>{children}</T>;

/** What went wrong, under what it is about. */
export const Alert = ({ children, testID }) => <T testID={testID} error small accessibilityRole="alert" style={{ marginTop: 8 }}>{children}</T>;

Note.below = Alert.below = () => SIZE.small; // paragraphs both, as P

export function Spin({ testID }) {
  const c = useColors();
  return <ActivityIndicator testID={testID} size="small" color={c.accent} />;
}

/** Copy, "Copied" for a moment after; `what` names this copy in state.copied. */
export function CopyButton({ a, what, value, testID }) {
  const { copied } = useAppState();
  return <Button small testID={testID} label={copied === what ? 'Copied' : 'Copy'} onPress={() => a.copy(what, value)} />;
}

/** What is said, taking the row, with `side` (its button) at the row's right end. */
export const Beside = ({ side, style, children }) => (
  <View style={[{ flexDirection: 'row', alignItems: 'center', gap: 12 }, style]}>
    <View style={{ flex: 1 }}>{children}</View>
    {side}
  </View>
);

/** Facts, a label over its value. */
export const Facts = ({ children, style }) => <View style={[{ marginTop: 12 }, style]}>{children}</View>;

export function Fact({ label, test, children }) {
  return (
    <View style={{ marginBottom: 6 }}>
      <T label>{label}</T>
      {typeof children === 'string' || typeof children === 'number' ? <T testID={test} num>{children}</T> : <View testID={test}>{children}</View>}
    </View>
  );
}

/** One of a key's identifiers, with Copy ("Copied" for a moment after). */
export function IdRow({ kind, value, test, a }) {
  return (
    <View style={{ paddingVertical: 4 }}>
      <T label>{kind}</T>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <T testID={test} mono style={{ flex: 1, fontSize: 13.6, lineHeight: 20 }}>{value}</T>
        <CopyButton a={a} what={test} value={value} />
      </View>
    </View>
  );
}

/** The toggle for predictions to the Satori Service. */
export function ServicePause({ a, test }) {
  const s = useAppState();
  const paused = !!s.central.paused;
  return (
    <Actions>
      <Button small testID={test} disabled={s.screen !== 'home'} onPress={() => a.setServicePaused(!paused)}
        label={paused ? 'Resume predictions to the Satori Service' : 'Pause predictions to the Satori Service'} />
    </Actions>
  );
}

/** Preload now, beside "you must preload some gas", while that is the error. */
export function PreloadNow({ a }) {
  const { baseError } = useAppState();
  return baseError === NEED_ALIAS_GAS ? <Actions><Button kind="primary" testID="preload-now" label="Preload now" onPress={a.preloadNow} /></Actions> : null;
}

/** A health state's mark: a colored disc with its icon (`s`, `tone` as toneOf). */
export function Mark({ s, tone, size = 18 }) {
  const c = useColors();
  const look = toneOf(c, { s, tone });
  return (
    <View testID={`mark-${tone ?? s}`} style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: look.tone, alignItems: 'center', justifyContent: 'center' }}>
      {look.icon ? <Icon name={look.icon} size={size * 0.6} color={look.on} /> : null}
    </View>
  );
}
