// The oldest web view the Android app's code runs on, and the page a phone with an older one shows in the
// app's place. Without the two the screen stays dark, and a person may uninstall, which deletes their keys.

import { readFileSync } from 'node:fs';
import type { UserConfig } from 'vite';
import { afterEach, describe, expect, it, vi } from 'vitest';

/** The two configs as they stand for this phone's app. */
async function configsFor(phone: 'android' | 'ios') {
  vi.stubEnv('TARGET', phone);
  vi.stubEnv('SATORI_TARGET', phone);
  vi.resetModules();
  const shell = (await import('../../capacitor.config')).default;
  const build = ((await import('../../vite.config')).default as UserConfig).build!;
  return { shell, build };
}

afterEach(() => vi.unstubAllEnvs());

describe('a web view too old for the Android app', () => {
  it('is one older than the Chromium the app is built for', async () => {
    const { shell, build } = await configsFor('android');
    expect(build.target).toBe(`chrome${shell.android?.minWebViewVersion}`);
  });

  it('gets a page that says what to do, with no script and nothing fetched', async () => {
    const { shell } = await configsFor('android');
    expect(shell.server?.errorPath).toBe('cannot-open.html');
    const page = readFileSync(new URL('../../platforms/android/cannot-open.html', import.meta.url), 'utf8');
    for (const words of ['Nothing was deleted', 'Do not uninstall the app or clear its data', 'Play Store', 'Android System WebView', 'Chrome', '%VERSION%']) {
      expect(page).toContain(words);
    }
    expect(page).not.toMatch(/<script|<link|<img|https?:|url\(|@import/i);
  });

  it('changes nothing in the iPhone app', async () => {
    const { shell, build } = await configsFor('ios');
    expect(shell.server).toBeUndefined();
    expect(build.target).toBe('safari16');
  });
});
