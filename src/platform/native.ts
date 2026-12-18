// The native side of the app (the iOS shell; Android later): the ONLY module
// that imports Capacitor. It is reached through the `#platform-native` alias,
// which points here in a native build (`scripts/build.mjs --target=ios`) and at
// native.off.ts in every extension build, in `npm run dev` and in tests, so no
// Capacitor code can reach an extension package (vite.config.ts fails the build
// if it does, see nativeGuard).
//
// Keep this file thin: it adapts plugins to the small shapes in types.ts and
// decides nothing. What to store where is storage.ts's job.

import { CapacitorHttp, registerPlugin } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';
import type { NativeGetJson, StringStore } from './types';

/** platforms/ios/App/App/SecureVaultPlugin.swift: generic-password items in
 *  the iOS Keychain, readable only while the device is unlocked and never
 *  copied off the device (no iCloud Keychain, no restore onto another phone). */
interface SecureVaultPlugin {
  get(options: { key: string }): Promise<{ value: string | null }>;
  set(options: { key: string; value: string }): Promise<void>;
  remove(options: { key: string }): Promise<void>;
  keys(): Promise<{ keys: string[] }>;
}

const SecureVault = registerPlugin<SecureVaultPlugin>('SecureVault');

/** The Keychain. Holds the encrypted vault and nothing else. */
export const nativeSecureStore: StringStore = {
  get: async (key) => (await SecureVault.get({ key })).value,
  set: (key, value) => SecureVault.set({ key, value }),
  remove: (key) => SecureVault.remove({ key }),
  keys: async () => (await SecureVault.keys()).keys,
};

/** UserDefaults (through @capacitor/preferences): settings and caches, the
 *  things that are not secret and that chrome.storage.local holds in the
 *  extension. */
export const nativePlainStore: StringStore = {
  get: async (key) => (await Preferences.get({ key })).value,
  set: (key, value) => Preferences.set({ key, value }),
  remove: (key) => Preferences.remove({ key }),
  keys: async () => (await Preferences.keys()).keys,
};

/** For the few hosts that send no CORS headers (satorinet.io/api): the
 *  extension reaches them through host_permissions, the app through native
 *  HTTP. Only GET, only JSON, and only where a caller asks for it; every other
 *  request stays an ordinary fetch. */
export const nativeGetJson: NativeGetJson = async (url, timeoutMs) => {
  const res = await CapacitorHttp.get({
    url,
    headers: { accept: 'application/json' },
    connectTimeout: timeoutMs,
    readTimeout: timeoutMs,
  });
  return { status: res.status, data: res.data as unknown };
};
