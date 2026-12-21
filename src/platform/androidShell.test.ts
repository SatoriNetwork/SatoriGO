/**
 * The Android shell's own settings that no screen test can see: the app is dark whatever the
 * phone's theme is, so the system bars' icons must always be the light ones; and nothing of the
 * wallet shows while another thing is in front of it.
 */

import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

const activity = readFileSync(
  new URL('../../platforms/android/app/src/main/java/com/satori/wallet/MainActivity.java', import.meta.url),
  'utf8',
);

describe('Recents on Android', () => {
  // Opened over the app, Recents draws its live window, not a saved picture, and does not even
  // pause it: all the app is told is that it is no longer the top one.
  it('covers the wallet as soon as the app is no longer the one in front', () => {
    expect(activity).toMatch(/void onTopResumedActivityChanged\(boolean \w+\)/);
    expect(activity).toMatch(/cover\.setVisibility\(isTop \? View\.GONE : View\.VISIBLE\)/);
  });
});

describe('system bars on Android', () => {
  it('keeps the light icons on a phone set to the light theme (Capacitor, after start)', async () => {
    vi.stubEnv('SATORI_TARGET', 'android');
    const { default: config } = await import('../../capacitor.config');
    // DARK is Capacitor's name for "the content behind is dark": light icons.
    expect(config.plugins?.SystemBars?.style).toBe('DARK');
  });

  it('asks for the same from the first frame, and on Android 7-9 keeps the bar behind them clear', () => {
    expect(activity).toMatch(
      /EdgeToEdge\.enable\(this, SystemBarStyle\.dark\(Color\.TRANSPARENT\), SystemBarStyle\.dark\(Color\.TRANSPARENT\)\)/,
    );
  });
});
