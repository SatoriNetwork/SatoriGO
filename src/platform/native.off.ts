// What `#platform-native` resolves to everywhere EXCEPT a native app build:
// the extension packages, `npm run dev` and the unit tests. It has the same
// exports as native.ts and no Capacitor import, so an extension bundle carries
// none of the native layer.
//
// Nothing here may ever run: every caller is behind `__NATIVE__`, which is a
// literal false in these builds. The stores throw rather than quietly act as
// empty ones, because "the vault store is empty" is a meaningful answer that
// this stub has no business giving.

import type {
  BiometricStore,
  NativeAlerts,
  NativeWorkerHttp,
  NativeCamera,
  NativeClipboard,
  NativeGetJson,
  NativeHaptic,
  NativeLaunch,
  NativeMagicKeys,
  NativeMagicRecords,
  NativePageTheme,
  NativePhoneData,
  NativePhoneLock,
  NativeSatoriPage,
  NativeScanQr,
  NativeSecureWindow,
  NativeShareFile,
  StringStore,
} from './types';

function absent(): never {
  throw new Error('The native platform layer is not part of this build.');
}

const off: StringStore = {
  get: async () => absent(),
  set: async () => absent(),
  remove: async () => absent(),
  keys: async () => absent(),
};

export const nativeSecureStore: StringStore = off;
export const nativePlainStore: StringStore = off;
export const nativeGetJson: NativeGetJson = async () => absent();
export const nativeBiometric: BiometricStore = {
  kind: async () => absent(),
  save: async () => absent(),
  has: async () => absent(),
  read: async () => absent(),
  keepWallets: async () => absent(),
  removeAll: async () => absent(),
};
export const nativeShareFile: NativeShareFile = async () => absent();
export const nativeClipboard: NativeClipboard = { copy: async () => absent(), clear: async () => absent() };
export const nativeScanQr: NativeScanQr = async () => absent();
export const nativeCamera: NativeCamera = { allowed: async () => absent(), openSettings: async () => absent() };
export const nativeHaptic: NativeHaptic = () => absent();
/** Outside the app there is no launch animation to wait for. */
export const nativeLaunch: NativeLaunch = { ready: () => undefined, settled: async () => undefined };
/** Magic is an Android app: there are no keys of its to move here. */
export const nativeMagicKeys: NativeMagicKeys | null = null;
export const nativeMagicRecords: NativeMagicRecords | null = null;
/** The location is sent by the Android app's own service. */
export const nativePhoneData: NativePhoneData | null = null;
export const nativeAlerts: NativeAlerts | null = null;
/** Only the Android app opens a wallet by the phone's own lock. */
export const nativePhoneLock: NativePhoneLock | null = null;
/** Only the Android app shows the Satori site with the wallet connected to it. */
export const nativeSatoriPage: NativeSatoriPage | null = null;
/** Only the Android app can keep its window out of screenshots. */
export const nativeSecureWindow: NativeSecureWindow | null = null;
export const nativePageTheme: NativePageTheme | null = null;
/** Outside the app every request is the page's own. */
export function installGatewayFetch(): void {}
/** Nor is it the Android app. */
export const isAndroid = false;
/** And a worker's are the worker's own. */
export const nativeWorkerHttp: NativeWorkerHttp | null = null;
/** Nothing is frozen outside the app: the page's own visibility is what it is. */
export const pageFreezesInBackground = false;
/** Only the Android app's early test builds did. */
export const picturesWereReadAsText = false;
