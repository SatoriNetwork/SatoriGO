/**
 * @vitest-environment jsdom
 *
 * The phone's own lock (native.ts's nativePhoneLock): the Android app's alone. On the iPhone there is
 * none to ask, so a wallet with no password is still given an app password first.
 */

import { describe, expect, it, vi } from 'vitest';

let platform = 'android';
const asked = vi.fn(async (_options: { reason: string }) => ({ outcome: 'cancelled' }));

vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: () => platform },
  CapacitorHttp: {},
  registerPlugin: (name: string) => (name === 'SecureVault' ? { phoneLock: asked } : {}),
}));
vi.mock('@capacitor/preferences', () => ({ Preferences: {} }));
vi.mock('@capacitor/haptics', () => ({ Haptics: {}, ImpactStyle: {}, NotificationType: {} }));

/** native.ts reads which phone it is on once, as it loads. */
async function phone(name: 'android' | 'ios') {
  platform = name;
  vi.resetModules();
  return (await import('./native')).nativePhoneLock;
}

describe("The phone's own lock", () => {
  it('is asked on Android, with the words its prompt shows, and answers what the phone said', async () => {
    const lock = await phone('android');
    expect(await lock!('Open Satori')).toBe('cancelled');
    expect(asked.mock.calls).toEqual([[{ reason: 'Open Satori' }]]);
  });

  it('is not there on the iPhone', async () => {
    expect(await phone('ios')).toBeNull();
  });
});
