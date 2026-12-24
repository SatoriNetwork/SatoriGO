/**
 * @vitest-environment jsdom
 *
 * The page tells the Android shell its theme (nativePageTheme), which paints the status and
 * navigation bars by it: whether it is dark, and the canvas colour global.css gives it.
 */

import { readFileSync } from 'node:fs';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const tell = vi.hoisted(() => vi.fn());

vi.mock('#platform-native', async (original) => ({ ...(await original()), nativePageTheme: tell }));
vi.mock('./screens/live/LiveApp', () => ({ LiveApp: () => <p>the wallet</p> }));
vi.mock('./screens/satoriPage/SatoriPage', () => ({ SatoriPage: () => null }));

import { App } from './App';
import { DEFAULT_SETTINGS, type ThemeMode } from './services/settings';
import { useSettingsStore } from './store/settingsStore';

const DARK = { dark: true, canvas: '#0d0d0d' };
const LIGHT = { dark: false, canvas: '#f5f5f7' };

/** The phone's own theme, which the web view tells the page. */
let phoneDark = false;
const heard = new Set<() => void>();
const phoneTurns = (dark: boolean) => act(() => {
  phoneDark = dark;
  heard.forEach((listener) => listener());
});

const pick = (theme: ThemeMode) => act(() => useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS, theme } }));
const told = () => tell.mock.lastCall?.[0];

beforeAll(() => {
  const sheet = document.createElement('style');
  sheet.textContent = readFileSync('src/styles/global.css', 'utf8');
  document.head.append(sheet);
});

beforeEach(async () => {
  tell.mockClear();
  phoneDark = false;
  window.matchMedia = (query: string) =>
    ({
      get matches() {
        return query.includes('color-scheme') && phoneDark;
      },
      addEventListener: (_: string, listener: () => void) => query.includes('color-scheme') && heard.add(listener),
      removeEventListener: (_: string, listener: () => void) => heard.delete(listener),
    }) as unknown as MediaQueryList;
  render(<App />);
  await screen.findByText('the wallet');
});

afterEach(() => {
  cleanup();
  heard.clear();
});

describe("The page's theme, told to the Android shell", () => {
  it('is dark as the app starts, then whatever the person picks', () => {
    expect(tell.mock.calls[0]?.[0]).toEqual(DARK);
    pick('light');
    expect(told()).toEqual(LIGHT);
    pick('dark');
    expect(told()).toEqual(DARK);
  });

  it("is the phone's under System, and follows it as it changes with the app open", () => {
    pick('system');
    expect(told()).toEqual(LIGHT);
    phoneTurns(true);
    expect(told()).toEqual(DARK);
    phoneTurns(false);
    expect(told()).toEqual(LIGHT);
  });

  it("stays the person's pick when the phone changes, unless that is System", () => {
    pick('light');
    phoneTurns(true);
    expect(told()).toEqual(LIGHT);
  });
});
