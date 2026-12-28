// All words on screen: the site's body text and its classes (muted, small, error, accent, label, mono, big).
import { createContext, createElement, useContext } from 'react';
import { Text } from 'react-native';
import { MONO, SIZE, useColors } from './style.js';
import { HEADING_FONT } from '../shell/frame.js';

const Inside = createContext(false); // words within words keep the outer ones' colour and size

// As a browser draws the site's words: line breaks and runs of spaces are one space (a no-break space stays). Stream and
// pool names are strangers', and with line breaks of their own they could lay out lines that look like the app's.
const fold = (x) => (typeof x === 'string' ? x.replace(/[ \t\n\r\f\v\u2028\u2029]+/g, ' ') : x);

/** `pre`: words of the app's own that mean their line breaks (the site's white-space: pre-line). */
export function T({ muted, small, big, label, mono, error, accent, bold, center, num, color, pre, style, children, ...rest }) {
  const c = useColors();
  const inside = useContext(Inside);
  const look = [
    !inside && { color: c.text, fontSize: SIZE.text, lineHeight: SIZE.line },
    small && { fontSize: SIZE.small, lineHeight: SIZE.smallLine },
    big && { fontSize: SIZE.big, lineHeight: 32, fontWeight: '700', fontVariant: ['tabular-nums'] },
    label && { fontSize: SIZE.label, lineHeight: 18, letterSpacing: 0.72, textTransform: 'uppercase', color: c.muted },
    mono && { fontFamily: MONO, fontSize: small ? 12.8 : 14.4, lineHeight: small ? 19 : 22 },
    num && { fontVariant: ['tabular-nums'] },
    muted && { color: c.muted },
    accent && { color: c.accent },
    error && { color: c.bad },
    color && { color },
    bold && { fontWeight: '600' },
    center && { textAlign: 'center' },
    rest.accessibilityRole === 'link' && { textDecorationLine: 'underline' }, // as a browser draws the site's links
    style,
  ];
  const words = pre ? [children] : (Array.isArray(children) ? children : [children]).map(fold);
  return (
    <Inside.Provider value>
      {createElement(Text, { style: look, ...rest }, ...words)}
    </Inside.Provider>
  );
}

/** A heading: 2 (a card's, a page's) or 3. */
export function Heading({ level = 2, style, children, ...rest }) {
  const size = level === 2 ? { ...HEADING_FONT, fontSize: SIZE.h2, lineHeight: 28, marginBottom: 8 } : { fontSize: SIZE.text, fontWeight: '700' };
  return <T accessibilityRole="header" style={[size, style]} {...rest}>{children}</T>;
}

/**
 * A paragraph right under a card's title: the site's <p> stands its own font size under its <h2>, where the title alone
 * leaves 8.
 */
export const P = ({ small, style, ...rest }) => <T small={small} style={[{ marginTop: (small ? SIZE.small : SIZE.text) - 8 }, style]} {...rest} />;
P.below = ({ small }) => (small ? SIZE.small : SIZE.text); // what stands under one that ends a card (kit.js)
