// The look of the site (its style.css), for the screens: the colours, light and dark, the state tones and the sizes of its
// phone width. rem there is 16 here.
import { useSyncExternalStore } from 'react';
import { useColorScheme } from 'react-native';
import { subscribe } from './reactive.js';
import { state } from './state.js';

export const LIGHT = {
  bg: '#f6f7f9', card: '#ffffff', text: '#1c2430', muted: '#677282', line: '#e3e7ed', btnLine: '#9ea8b6',
  accent: '#5863a2', accentSoft: '#eff1fc', onAccent: '#ffffff',
  ok: '#1f8a4c', okSoft: '#e4f4ea', streakShort: '#3d84d6', gameBlue: '#3d84d6', gameBlueSoft: '#e5effb',
  sky: '#a2cfae', skySoft: '#eaf1ec', skyInk: '#568061', skyOn: '#1c2430', vivid: '#0f8c2f', vividSoft: '#e5f4e5',
  warn: '#b26a00', warnSoft: '#fbf0dc', bad: '#b42318', badSoft: '#fbe6e4', idle: '#5b6b85', idleSoft: '#e7ebf2',
  cellOff: '#e3e7ed', live: '#a9b59a', liveGlow: 'rgba(122, 140, 102, 0.32)', liveTint: 'rgba(122, 140, 102, 0.08)',
};

export const DARK = {
  bg: '#12151b', card: '#232a35', text: '#e6e9ee', muted: '#959fae', line: '#363e4b', btnLine: '#6f7a8c',
  accent: '#9cb1ff', accentSoft: '#2d3e78', onAccent: '#10131a',
  ok: '#5fd08f', okSoft: '#173325', streakShort: '#7db4f2', gameBlue: '#7db4f2', gameBlueSoft: '#1a2e48',
  sky: '#b9edcb', skySoft: '#2a3a30', skyInk: '#b9edcb', skyOn: '#232a35', vivid: '#1ed964', vividSoft: '#10351a',
  warn: '#f0b45a', warnSoft: '#3a2c14', bad: '#ff8a80', badSoft: '#3d1c1a', idle: '#9aa8c2', idleSoft: '#2e3747',
  cellOff: '#363e4b', live: '#56634a', liveGlow: 'rgba(118, 138, 98, 0.30)', liveTint: 'rgba(118, 138, 98, 0.10)',
};

const chosen = () => state.theme;

/** Whether the section is dark: its own choice (state.theme), or the phone's for System. Drawn again when either changes. */
export function useIsDark() {
  const phone = useColorScheme();
  const theme = useSyncExternalStore(subscribe, chosen); // not useAppState: every word would be drawn again at any change
  return theme === 'system' ? phone === 'dark' : theme === 'dark';
}

/** The colours of the theme in use. */
export const useColors = () => (useIsDark() ? DARK : LIGHT);

/**
 * A health state's colours and icon (style.css [data-s], [data-tone]): `s` ok|idle|warn|bad, `tone`
 * idle|working|critical|warn|bad|off; the tone wins. → { tone, soft, ink, on, icon } (icon '' shows a plain disc)
 */
export function toneOf(c, { s, tone } = {}) {
  const of = (color, soft, icon, ink = color, on = c.card) => ({ tone: color, soft, icon, ink, on });
  switch (tone) {
    case 'idle': return of(c.sky, c.skySoft, 'check', c.skyInk, c.skyOn);
    case 'working': return of(c.ok, c.okSoft, 'dots');
    case 'critical': return of(c.vivid, c.vividSoft, 'dots');
    case 'warn': return of(c.warn, c.warnSoft, 'mark');
    case 'bad': return of(c.bad, c.badSoft, 'cross');
    case 'off': return of(c.idle, c.idleSoft, '');
  }
  if (s === 'ok') return of(c.ok, c.okSoft, 'check');
  if (s === 'warn') return of(c.warn, c.warnSoft, 'mark');
  if (s === 'bad') return of(c.bad, c.badSoft, 'cross');
  return of(c.idle, c.idleSoft, '');
}

export const MONO = 'monospace';
export const GUTTER = 16; // the page's sides
export const RADIUS = 14; // a card
export const TAP = 44; // the least a tap target is
export const SIZE = { text: 16, line: 24, small: 13.6, smallLine: 20, label: 12, h2: 21, big: 24 };
