/**
 * @vitest-environment jsdom
 *
 * The secure window (native.ts's nativeSecureWindow): the Android app's alone, told on or off.
 */

import { describe, expect, it, vi } from 'vitest';

let platform = 'android';
const set = vi.fn(async (_options: { on: boolean }) => undefined);

vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: () => platform },
  CapacitorHttp: {},
  registerPlugin: (name: string) => (name === 'SecureWindow' ? { set } : {}),
}));
vi.mock('@capacitor/preferences', () => ({ Preferences: {} }));
vi.mock('@capacitor/haptics', () => ({ Haptics: {}, ImpactStyle: {}, NotificationType: {} }));

/** native.ts reads which phone it is on once, as it loads. */
async function phone(name: 'android' | 'ios') {
  platform = name;
  vi.resetModules();
  return (await import('./native')).nativeSecureWindow;
}

describe('The secure window', () => {
  it("is Android's SecureWindow plugin, told on and off", async () => {
    const window = await phone('android');
    await window!(true);
    await window!(false);
    expect(set.mock.calls).toEqual([[{ on: true }], [{ on: false }]]);
  });

  it('is not there on the iPhone', async () => {
    expect(await phone('ios')).toBeNull();
  });
});
