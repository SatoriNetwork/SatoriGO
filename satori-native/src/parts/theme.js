// Settings → Appearance: System (the default), Light or Dark, kept on this device (localStorage) and set on the app
// (React Native's Appearance, through ./appearance), so that every useColorScheme() answers it.
import { setColorScheme } from './appearance';

export const THEMES = ['system', 'light', 'dark'];
export const THEME_KEY = 'satori-theme';

const local = () => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null; // storage blocked
  }
};

/** This device's theme: 'system' unless Light or Dark was chosen. */
export function themeOf(storage = local()) {
  try {
    const t = storage?.getItem(THEME_KEY);
    return THEMES.includes(t) ? t : 'system';
  } catch {
    return 'system';
  }
}

/** The app's colours: the theme's, or the phone's own for System. Also said once at start, with themeOf(). */
export function applyTheme(theme, appearance = { setColorScheme }) {
  appearance.setColorScheme(theme === 'system' ? 'unspecified' : theme);
}

/** Choose 'system', 'light' or 'dark': kept on this device (when storage allows) and applied. → the theme */
export function setTheme(theme, { storage = local(), appearance } = {}) {
  if (!THEMES.includes(theme)) throw new Error("The theme is 'system', 'light' or 'dark'.");
  try {
    if (theme === 'system') storage?.removeItem(THEME_KEY);
    else storage?.setItem(THEME_KEY, theme);
  } catch { /* not kept: storage blocked; applied for this run */ }
  applyTheme(theme, appearance);
  return theme;
}
