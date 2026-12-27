// Settings → Appearance (theme.js): System, Light or Dark, kept on this device and set on the app.
import { THEMES, THEME_KEY, themeOf, setTheme, applyTheme } from './theme.js';

const fakeStorage = () => {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m };
};
const blocked = { getItem() { throw new Error('SecurityError'); }, setItem() { throw new Error('SecurityError'); }, removeItem() { throw new Error('SecurityError'); } };
const fakeAppearance = () => {
  const said = [];
  return { setColorScheme: (s) => said.push(s), said, now: () => said.at(-1) };
};

test('Dark and Light are kept on this device and set on the app; System clears both', () => {
  const storage = fakeStorage();
  const appearance = fakeAppearance();
  expect(THEMES).toEqual(['system', 'light', 'dark']);
  expect(themeOf(storage)).toBe('system');
  expect(setTheme('dark', { storage, appearance })).toBe('dark');
  expect([storage.m.get(THEME_KEY), appearance.now(), themeOf(storage)]).toEqual(['dark', 'dark', 'dark']);
  setTheme('light', { storage, appearance });
  expect([storage.m.get(THEME_KEY), appearance.now()]).toEqual(['light', 'light']);
  setTheme('system', { storage, appearance });
  expect([storage.m.has(THEME_KEY), appearance.now(), themeOf(storage)]).toEqual([false, 'unspecified', 'system']);
});

test("the app's colours follow the forced theme, and the phone's again on System", () => {
  const appearance = fakeAppearance();
  applyTheme('dark', appearance);
  applyTheme('light', appearance);
  applyTheme('system', appearance);
  expect(appearance.said).toEqual(['dark', 'light', 'unspecified']);
});

test('anything else is refused; a stored value that is not a theme is System', () => {
  const storage = fakeStorage();
  for (const t of ['blue', '', null, 'Dark']) expect(() => setTheme(t, { storage, appearance: fakeAppearance() })).toThrow("'system', 'light' or 'dark'");
  storage.setItem(THEME_KEY, 'blue');
  expect(themeOf(storage)).toBe('system');
});

test('storage blocked: applied all the same, not kept; System when read', () => {
  const appearance = fakeAppearance();
  expect(setTheme('dark', { storage: blocked, appearance })).toBe('dark');
  expect(appearance.now()).toBe('dark');
  expect(themeOf(blocked)).toBe('system');
  expect(themeOf(null)).toBe('system');
});

test("at start, the kept choice is read by the same key and applied", () => {
  const run = (storage) => { const appearance = fakeAppearance(); applyTheme(themeOf(storage), appearance); return appearance.now(); };
  const storage = fakeStorage();
  expect(run(storage)).toBe('unspecified');
  setTheme('dark', { storage, appearance: fakeAppearance() });
  expect(run(storage)).toBe('dark');
  storage.setItem(THEME_KEY, 'light');
  expect(run(storage)).toBe('light');
  storage.setItem(THEME_KEY, 'blue');
  expect(run(storage)).toBe('unspecified');
  expect(run(blocked)).toBe('unspecified'); // no throw
});
