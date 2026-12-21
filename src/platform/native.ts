// The native side of the app (the iOS and Android shells): the ONLY module
// that imports Capacitor. It is reached through the `#platform-native` alias,
// which points here in a native build (`scripts/build.mjs --target=ios`) and at
// native.off.ts in every extension build, in `npm run dev` and in tests, so no
// Capacitor code can reach an extension package (vite.config.ts fails the build
// if it does, see nativeGuard).
//
// Keep this file thin: it adapts plugins to the small shapes in types.ts and
// decides nothing. What to store where is storage.ts's job.

import { Capacitor, CapacitorHttp, registerPlugin } from '@capacitor/core';
import { App } from '@capacitor/app';
import { Preferences } from '@capacitor/preferences';
import { Haptics, ImpactStyle, NotificationType } from '@capacitor/haptics';
import { appName } from './shell';
import { gatewayFetch } from './nativeFetch';
import type {
  BiometricStore,
  BiometryKind,
  NativeAppEvents,
  NativeClipboard,
  NativeGetJson,
  NativeHaptic,
  NativeLaunch,
  NativeMagicKeys,
  MagicKeysAnswer,
  NativePhoneData,
  PhoneDataPermissions,
  PhoneDataStatus,
  NativeScanQr,
  NativeShareFile,
  StringStore,
} from './types';

/** platforms/ios/App/App/SecureVaultPlugin.swift: generic-password items in
 *  the iOS Keychain, readable only while the device is unlocked and never
 *  copied off the device (no iCloud Keychain, no restore onto another phone).
 *  On Android, platforms/android/.../SecureVaultPlugin.kt: sealed files in the
 *  app's private folder, the key in the Android Keystore, off cloud backup. */
interface SecureVaultPlugin {
  get(options: { key: string }): Promise<{ value: string | null }>;
  set(options: { key: string; value: string }): Promise<void>;
  remove(options: { key: string }): Promise<void>;
  keys(): Promise<{ keys: string[] }>;
  biometry(): Promise<{ type: BiometryKind | 'none' }>;
  setBiometric(options: { key: string; value: string }): Promise<void>;
  hasBiometric(options: { key: string }): Promise<{ exists: boolean }>;
  getBiometric(options: { key: string; reason: string }): Promise<{ value: string | null; outcome?: 'cancelled' | 'failed' | 'gone' }>;
  removeAllBiometric(): Promise<void>;
}

const SecureVault = registerPlugin<SecureVaultPlugin>('SecureVault');

const isAndroid = Capacitor.getPlatform() === 'android';

/** iOS suspends the whole page in the background; Android keeps it running (liveStore.ts's poll). */
export const pageFreezesInBackground = !isAndroid;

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

/** Android reaches the gateway through the phone's own HTTP stack (nativeFetch.ts: the gateway
 *  does not list Android's web view origin). Not iOS, whose origin the gateway lists. Called once,
 *  before any request, with the gateway's URL. */
export function installGatewayFetch(gatewayUrl: string): void {
  if (!isAndroid || !gatewayUrl) return;
  const webFetch = window.fetch.bind(window);
  window.fetch = gatewayFetch(gatewayUrl, webFetch, async (req) => {
    const res = await CapacitorHttp.request({ ...req, responseType: 'text' });
    return { status: res.status, headers: res.headers, data: res.data as unknown };
  });
}

/** Android's Back and the app coming back on screen (@capacitor/app). The iOS app has neither
 *  event here, and its plugin is not in that project, so it is not called there. */
export const nativeAppEvents: NativeAppEvents = {
  onBack: (handler) => {
    if (isAndroid) void App.addListener('backButton', handler);
  },
  onResume: (handler) => {
    if (isAndroid) void App.addListener('resume', handler);
  },
  minimize: () => {
    if (isAndroid) void App.minimizeApp().catch(() => undefined);
  },
};

/** The Face ID (iPhone) or fingerprint and face (Android) items: the user's password, readable only after the phone's biometric. */
export const nativeBiometric: BiometricStore = {
  kind: async () => {
    const { type } = await SecureVault.biometry();
    return type === 'none' ? null : type;
  },
  save: (key, value) => SecureVault.setBiometric({ key, value }),
  has: async (key) => (await SecureVault.hasBiometric({ key })).exists,
  read: async (key, reason) => {
    const res = await SecureVault.getBiometric({ key, reason });
    return res.value !== null ? { value: res.value } : { value: null, outcome: res.outcome ?? 'gone' };
  },
  removeAll: () => SecureVault.removeAllBiometric(),
};

/** platforms/ios/App/App/FileSharePlugin.swift: a web view cannot download. */
const FileShare = registerPlugin<{ share(options: { fileName: string; text: string }): Promise<{ completed: boolean }> }>('FileShare');

export const nativeShareFile: NativeShareFile = async (fileName, text) => (await FileShare.share({ fileName, text })).completed;

const WalletClipboard = registerPlugin<{
  copy(options: { text: string; clearAfterSeconds: number }): Promise<void>;
  clear(): Promise<void>;
}>('WalletClipboard');

export const nativeClipboard: NativeClipboard = {
  copy: (text, clearAfterSeconds) => WalletClipboard.copy({ text, clearAfterSeconds }),
  clear: () => WalletClipboard.clear(),
};

/** @capacitor/barcode-scanner's native side, registered here by name rather
 *  than through its JS wrapper, which would bring a web QR library (html5-qrcode)
 *  into the app for nothing. The arguments are the ones its Swift side requires
 *  (OSBARCScanParameters): hint 0 is QR code, camera 1 the back one,
 *  orientation 1 portrait. */
const BarcodeScanner = registerPlugin<{
  scanBarcode(options: {
    hint: number;
    scanInstructions: string;
    scanButton: boolean;
    scanText: string;
    cameraDirection: number;
    scanOrientation: number;
  }): Promise<{ ScanResult: string }>;
}>('CapacitorBarcodeScanner');

export const nativeScanQr: NativeScanQr = async (instructions = 'Point the camera at the QR code of an address') => {
  try {
    const res = await BarcodeScanner.scanBarcode({
      hint: 0,
      scanInstructions: instructions,
      scanButton: false,
      scanText: ' ',
      cameraDirection: 1,
      scanOrientation: 1,
    });
    return res.ScanResult;
  } catch (err) {
    // The same two codes on both phones (OS-PLUG-BARC-0006 and -0007).
    const code = (err as { code?: string }).code ?? '';
    if (code.endsWith('0006')) return null; // closed by the user
    const cameraDenied = code.endsWith('0007');
    throw Object.assign(
      new Error(
        cameraDenied
          ? isAndroid
            ? `Camera access is off for ${appName()}. Turn it on in the phone's Settings, under Apps, ${appName()}, Permissions.`
            : `Camera access is off for ${appName()}. Turn it on in Settings, ${appName()}, Camera.`
          : 'The scanner could not read a code. Try again, or paste the address.',
      ),
      { cameraDenied },
    );
  }
};

export const nativeHaptic: NativeHaptic = (kind) => {
  const done =
    kind === 'tap'
      ? Haptics.impact({ style: ImpactStyle.Light })
      : Haptics.notification({ type: kind === 'success' ? NotificationType.Success : NotificationType.Error });
  done.catch(() => undefined);
};

/** platforms/ios/App/App/LaunchView.swift. Neither call may fail the page. */
const Launch = registerPlugin<{ ready(): Promise<void>; settled(): Promise<void> }>('Launch');
export const nativeLaunch: NativeLaunch = {
  ready: () => void Launch.ready().catch(() => undefined),
  settled: () => Launch.settled().catch(() => undefined),
};

/** platforms/android/.../MagicKeysPlugin.kt: Magic's keys, for the Android app, which is an update of Magic. Nowhere else. */
const MagicKeys = registerPlugin<{ read(): Promise<MagicKeysAnswer>; finish(): Promise<void> }>('MagicKeys');
export const nativeMagicKeys: NativeMagicKeys | null = isAndroid ? { read: () => MagicKeys.read(), finish: () => MagicKeys.finish() } : null;

/** platforms/android/.../phonedata/PhoneDataPlugin.kt: the location, sent to the person's neuron. Android only. */
const PhoneData = registerPlugin<{
  pair(options: { code: string }): Promise<PhoneDataStatus>;
  start(): Promise<PhoneDataStatus>;
  stop(): Promise<PhoneDataStatus>;
  forget(): Promise<PhoneDataStatus>;
  status(): Promise<PhoneDataStatus>;
  checkPermissions(): Promise<PhoneDataPermissions>;
  requestPermissions(options: { permissions: (keyof PhoneDataPermissions)[] }): Promise<PhoneDataPermissions>;
  openSettings(): Promise<void>;
}>('PhoneData');
export const nativePhoneData: NativePhoneData | null = isAndroid
  ? {
      pair: (code) => PhoneData.pair({ code }),
      start: () => PhoneData.start(),
      stop: () => PhoneData.stop(),
      forget: () => PhoneData.forget(),
      status: () => PhoneData.status(),
      permissions: () => PhoneData.checkPermissions(),
      request: (permission) => PhoneData.requestPermissions({ permissions: [permission] }),
      openSettings: () => PhoneData.openSettings(),
    }
  : null;
