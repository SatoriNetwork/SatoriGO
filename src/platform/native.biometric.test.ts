/**
 * @vitest-environment jsdom
 *
 * Dropping the saved passwords of wallets that keep none (native.ts's `keepWallets`). A method the phone's
 * plugin does not have rejects, and the caller says nothing of it: the names must match on both sides.
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

const kept = vi.fn(async (_options: { keys: string[] }) => undefined);

vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: () => 'android' },
  CapacitorHttp: {},
  registerPlugin: (name: string) => (name === 'SecureVault' ? { keepWalletBiometric: kept } : {}),
}));
vi.mock('@capacitor/preferences', () => ({ Preferences: {} }));
vi.mock('@capacitor/haptics', () => ({ Haptics: {}, ImpactStyle: {}, NotificationType: {} }));

const ANDROID = 'platforms/android/app/src/main/java/com/satori/wallet/SecureVaultPlugin.kt';

describe('keepWallets', () => {
  it('hands the plugin the slots that stay', async () => {
    const { nativeBiometric } = await import('./native');
    await nativeBiometric.keepWallets(['wallet:a']);
    expect(kept.mock.calls).toEqual([[{ keys: ['wallet:a'] }]]);
  });

  // The iPhone's plugin has no such method: the call is rejected there, so nothing is shown and nothing deleted.
  it("is a method of Android's plugin by that name", () => {
    expect(readFileSync(ANDROID, 'utf8')).toMatch(/@PluginMethod\s+fun keepWalletBiometric\(/);
  });
});
