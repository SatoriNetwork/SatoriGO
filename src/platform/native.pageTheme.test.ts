/**
 * @vitest-environment jsdom
 *
 * The page's theme told to the shell (native.ts's nativePageTheme): the Android app's alone.
 */

import { describe, expect, it, vi } from 'vitest';

let platform = 'android';
const set = vi.fn(async (_theme: { dark: boolean; canvas: string }) => undefined);

vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: () => platform },
  CapacitorHttp: {},
  registerPlugin: (name: string) => (name === 'PageTheme' ? { set } : {}),
}));
vi.mock('@capacitor/preferences', () => ({ Preferences: {} }));
vi.mock('@capacitor/haptics', () => ({ Haptics: {}, ImpactStyle: {}, NotificationType: {} }));

/** native.ts reads which phone it is on once, as it loads. */
async function phone(name: 'android' | 'ios') {
  platform = name;
  vi.resetModules();
  return (await import('./native')).nativePageTheme;
}

describe("The page's theme, told to the shell", () => {
  it("is Android's PageTheme plugin, and a shell that cannot take it fails nothing", async () => {
    const tell = await phone('android');
    tell!({ dark: false, canvas: '#f5f5f7' });
    set.mockRejectedValueOnce(new Error('no such plugin'));
    tell!({ dark: true, canvas: '#0d0d0d' });
    expect(set.mock.calls).toEqual([[{ dark: false, canvas: '#f5f5f7' }], [{ dark: true, canvas: '#0d0d0d' }]]);
    await new Promise((done) => setTimeout(done));
  });

  it('is not there on the iPhone', async () => {
    expect(await phone('ios')).toBeNull();
  });
});
