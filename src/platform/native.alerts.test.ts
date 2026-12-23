/**
 * @vitest-environment jsdom
 *
 * What the alerts' switch asks of Android (native.ts's nativeAlerts): the notification prompt, only
 * where Android still shows one, and the app's page in the phone's Settings.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PermissionAnswer } from './types';

let platform = 'android';
let notifications: PermissionAnswer = 'prompt';
const requested = vi.fn();
const opened = vi.fn();

const plugins: Record<string, unknown> = {
  Permissions: {
    checkPermissions: async () => ({ notifications }),
    requestPermissions: async (options: unknown) => {
      requested(options);
      return { notifications };
    },
    openSettings: async () => void opened(),
  },
};

vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: () => platform },
  CapacitorHttp: {},
  registerPlugin: (name: string) => plugins[name] ?? {},
}));
vi.mock('@capacitor/preferences', () => ({ Preferences: {} }));
vi.mock('@capacitor/haptics', () => ({ Haptics: {}, ImpactStyle: {}, NotificationType: {} }));

/** native.ts reads which phone it is on once, as it loads. */
async function phone(name: 'android' | 'ios') {
  platform = name;
  vi.resetModules();
  return (await import('./native')).nativeAlerts;
}

beforeEach(() => {
  requested.mockClear();
  opened.mockClear();
});

describe('The alerts and Android\'s notifications', () => {
  it.each(['prompt', 'prompt-with-rationale'] as const)('asks where Android still asks (%s), our words read behind its prompt', async (state) => {
    notifications = state;
    await (await phone('android'))!.ask();
    expect(requested.mock.calls).toEqual([[{ permissions: ['notifications'], readBehind: true }]]);
  });

  it.each(['granted', 'denied'] as const)('asks nothing where there is nothing to ask (%s)', async (state) => {
    notifications = state;
    await (await phone('android'))!.ask();
    expect(requested).not.toHaveBeenCalled();
  });

  it('opens the app\'s page in the phone\'s Settings', async () => {
    await (await phone('android'))!.openSettings();
    expect(opened).toHaveBeenCalledTimes(1);
  });

  it('are not there on an iPhone', async () => {
    expect(await phone('ios')).toBeNull();
  });
});
