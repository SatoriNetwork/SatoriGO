// Settings → Appearance: System (the default), Light or Dark, kept on this device (localStorage). The section draws it
// itself (style.js useColors, from state.theme): nothing is set on the app, whose other screens are the wallet's.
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

/** Choose 'system', 'light' or 'dark': kept on this device when storage allows. → the theme, which the caller puts in
 * state.theme (actions.setTheme) */
export function setTheme(theme, { storage = local() } = {}) {
  if (!THEMES.includes(theme)) throw new Error("The theme is 'system', 'light' or 'dark'.");
  try {
    if (theme === 'system') storage?.removeItem(THEME_KEY);
    else storage?.setItem(THEME_KEY, theme);
  } catch { /* not kept: storage blocked; drawn for this run */ }
  return theme;
}
