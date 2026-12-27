// Settings → Appearance (theme.js): System, Light or Dark, kept on this device and applied to the section: the colours it
// draws. The app's own scheme is never set: the wallet's screens would turn with it.
import { act, render, renderHook, screen } from '@testing-library/react-native';
import { Appearance, StyleSheet } from 'react-native';
import { THEMES, THEME_KEY, themeOf, setTheme } from './theme.js';
import { state } from './state.js';
import { DARK, LIGHT, useColors } from './style.js';
import { T } from './text.js';

const phone = require('react-native/Libraries/Utilities/useColorScheme').default;
let set;
beforeEach(() => { set = jest.spyOn(Appearance, 'setColorScheme'); });
afterEach(() => {
  expect(set).not.toHaveBeenCalled(); // whatever was chosen
  set.mockRestore();
  phone.mockReturnValue('light');
  state.theme = 'system';
});

const fakeStorage = () => {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m };
};
const blocked = { getItem() { throw new Error('SecurityError'); }, setItem() { throw new Error('SecurityError'); }, removeItem() { throw new Error('SecurityError'); } };
/** The colours the section draws, the phone's scheme being `scheme`. */
const drawn = async (scheme = 'light') => {
  phone.mockReturnValue(scheme);
  const { result } = await renderHook(() => useColors());
  return result.current;
};
/** The same, as a name. */
const name = (c) => (c === DARK ? 'dark' : c === LIGHT ? 'light' : 'neither');
/** actions.setTheme, as the site has it. */
const choose = async (t, storage) => { await act(async () => { state.theme = setTheme(t, { storage }); }); return state.theme; };
const applied = async () => [name(await drawn('light')), name(await drawn('dark'))];
test('Dark and Light are kept on this device and drawn by the section; System clears both', async () => {
  const storage = fakeStorage();
  expect(THEMES).toEqual(['system', 'light', 'dark']);
  expect(themeOf(storage)).toBe('system');
  await choose('dark', storage);
  expect([storage.m.get(THEME_KEY), themeOf(storage)]).toEqual(['dark', 'dark']);
  expect(await applied()).toEqual(['dark', 'dark']);
  await choose('light', storage);
  expect(storage.m.get(THEME_KEY)).toBe('light');
  expect(await applied()).toEqual(['light', 'light']);
  await choose('system', storage);
  expect([storage.m.has(THEME_KEY), themeOf(storage)]).toEqual([false, 'system']);
  expect(await applied()).toEqual(['light', 'dark']);
});

test('what is on the screen is drawn again when the choice changes, and on System when the phone turns', async () => {
  const ink = () => StyleSheet.flatten(screen.getByText('words').props.style).color;
  await render(<T>words</T>);
  expect(ink()).toBe(LIGHT.text);
  await choose('dark', fakeStorage());
  expect(ink()).toBe(DARK.text);
  await choose('system', fakeStorage());
  expect(ink()).toBe(LIGHT.text);
});

test('anything else is refused; a stored value that is not a theme is System', () => {
  const storage = fakeStorage();
  for (const t of ['blue', '', null, 'Dark']) expect(() => setTheme(t, { storage })).toThrow("'system', 'light' or 'dark'");
  expect(state.theme).toBe('system');
  storage.setItem(THEME_KEY, 'blue');
  expect(themeOf(storage)).toBe('system');
});

test('storage blocked: applied all the same, not kept; System when read', async () => {
  expect(await choose('dark', blocked)).toBe('dark');
  expect(await applied()).toEqual(['dark', 'dark']);
  expect(themeOf(blocked)).toBe('system');
  expect(themeOf(null)).toBe('system');
});

test('at start, the kept choice is read by the same key and drawn', async () => {
  const run = async (storage) => { await act(async () => { state.theme = themeOf(storage); }); return applied(); };
  const storage = fakeStorage();
  expect(await run(storage)).toEqual(['light', 'dark']);
  setTheme('dark', { storage });
  expect(await run(storage)).toEqual(['dark', 'dark']);
  storage.setItem(THEME_KEY, 'light');
  expect(await run(storage)).toEqual(['light', 'light']);
  storage.setItem(THEME_KEY, 'blue');
  expect(await run(storage)).toEqual(['light', 'dark']);
  expect(await run(blocked)).toEqual(['light', 'dark']); // no throw
});
