// The native side of the app (the iOS and Android shells): the ONLY module
// that imports Capacitor. It is reached through the `#platform-native` alias,
// which points here in a native build (`scripts/build.mjs --target=ios|android`) and at
// native.off.ts in every extension build, in `npm run dev` and in tests, so no
// Capacitor code can reach an extension package (vite.config.ts fails the build
// if it does, see nativeGuard).
//
// Keep this file thin: it adapts plugins to the small shapes in types.ts and
// decides nothing. What to store where is storage.ts's job.

import { Capacitor, CapacitorHttp, registerPlugin } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';
import { Haptics, ImpactStyle, NotificationType } from '@capacitor/haptics';
import { appName } from './shell';
import type {
  AlertsStatus,
  BiometricStore,
  NativeAlerts,
  BiometryKind,
  CameraRefusal,
  NativeCamera,
  NativeClipboard,
  NativeGetJson,
  NativeHaptic,
  NativeLaunch,
  NativeMagicKeys,
  MagicKeptAnswer,
  MagicKeysAnswer,
  NativeMagicRecords,
  NativePageTheme,
  NativePhoneData,
  NativePhoneLock,
  NativeSatoriKeys,
  NativeSatoriSection,
  SatoriSectionAnswer,
  SatoriSectionRequest,
  SatoriKeysEntry,
  SatoriSectionLoad,
  PermissionAnswer,
  PhoneDataPermissions,
  PhoneDataStatus,
  PhoneLockAnswer,
  NativeScanQr,
  NativeSecureWindow,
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
  keepWalletBiometric(options: { keys: string[] }): Promise<void>;
  removeAllBiometric(): Promise<void>;
  phoneLock(options: { reason: string }): Promise<{ outcome: PhoneLockAnswer }>;
}

const SecureVault = registerPlugin<SecureVaultPlugin>('SecureVault');

// A literal false in the iPhone build, so that what only Android has is left out of it (scripts/build.mjs checks).
export const isAndroid = !__IOS__ && Capacitor.getPlatform() === 'android';

/** iOS suspends the whole page in the background; Android keeps it running (liveStore.ts's poll). */
export const pageFreezesInBackground = !isAndroid;

/** The Keychain; on Android, sealed files. Holds the encrypted vault and nothing else. */
export const nativeSecureStore: StringStore = {
  get: async (key) => (await SecureVault.get({ key })).value,
  set: (key, value) => SecureVault.set({ key, value }),
  remove: (key) => SecureVault.remove({ key }),
  keys: async () => (await SecureVault.keys()).keys,
};

/** UserDefaults or SharedPreferences (through @capacitor/preferences): settings and caches, the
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

/** The Android app's test builds before 2026-12-23 read every answer from the gateway as text, a
 *  token's picture too, which no picture survives: what they kept of pictures is asked again
 *  (TOKEN_TRUST_RULE in liveStore.ts). */
export const picturesWereReadAsText = isAndroid;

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
  keepWallets: (keys) => SecureVault.keepWalletBiometric({ keys }),
  removeAll: () => SecureVault.removeAllBiometric(),
};

/** The phone's own lock, by which the Android app opens a wallet that has no password (services/phoneLock.ts),
 *  as Magic did. Not the iPhone's app, where such a wallet is given an app password first. */
export const nativePhoneLock: NativePhoneLock | null = isAndroid ? async (reason) => (await SecureVault.phoneLock({ reason })).outcome : null;

/** platforms/android/.../SecureWindowPlugin.kt: keeps a secret on the screen out of screenshots and recordings. Android only. */
const SecureWindow = /* @__PURE__ */ registerPlugin<{ set(options: { on: boolean }): Promise<void> }>('SecureWindow');
export const nativeSecureWindow: NativeSecureWindow | null = isAndroid ? (on) => SecureWindow.set({ on }) : null;

/** platforms/android/.../PageThemePlugin.kt: the status and navigation bars follow the page's theme. Android only. */
const PageTheme = /* @__PURE__ */ registerPlugin<{ set(theme: { dark: boolean; canvas: string }): Promise<void> }>('PageTheme');
export const nativePageTheme: NativePageTheme | null = isAndroid ? (theme) => void PageTheme.set(theme).catch(() => undefined) : null;

/** FileSharePlugin.swift, FileSavePlugin.kt: a web view cannot download. */
const FileShare = registerPlugin<{ share(options: { fileName: string; text: string }): Promise<{ completed: boolean; name?: string }> }>('FileShare');

export const nativeShareFile: NativeShareFile = async (fileName, text) => {
  const { completed, name } = await FileShare.share({ fileName, text });
  // Android may save it under another name than asked (FileSave.kt): only what it answers is true.
  return completed && { name: isAndroid ? (name ?? null) : fileName };
};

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

/** platforms/android/.../PermissionsPlugin.kt: what Android is asked to allow, and its Settings. Android only. */
const Permissions = registerPlugin<{
  checkPermissions(): Promise<PhoneDataPermissions & { camera: PermissionAnswer }>;
  requestPermissions(options: {
    permissions: string[];
    readBehind: boolean;
  }): Promise<PhoneDataPermissions & { camera: PermissionAnswer }>;
  openSettings(): Promise<void>;
}>('Permissions');

export const nativeCamera: NativeCamera = {
  allowed: async () => (await Permissions.checkPermissions()).camera === 'granted',
  openSettings: () => Permissions.openSettings(),
};

const cameraOff = (more: { camera?: CameraRefusal; where?: string }) =>
  Object.assign(new Error(`Camera access is off for ${appName()}.${more.where ?? ''}`), { camera: more.camera });

/** Asked here, not left to the scanner: refused there, Android's scanner shows words of its own that send the person to
 *  Settings whether or not Android would ask again. */
async function allowCamera(readBehind: boolean): Promise<void> {
  let { camera } = await Permissions.checkPermissions();
  if (camera !== 'granted') ({ camera } = await Permissions.requestPermissions({ permissions: ['camera'], readBehind }));
  if (camera !== 'granted') throw cameraOff({ camera: camera === 'denied' ? 'settings' : 'ask' });
}

export const nativeScanQr: NativeScanQr = async (
  instructions = 'Point the camera at the QR code of an address',
  { readBehind = false } = {},
) => {
  if (isAndroid) await allowCamera(readBehind);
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
    // The iPhone's own refusal: on Android the camera was allowed before the scanner opened.
    if (code.endsWith('0007')) throw cameraOff({ where: ` Turn it on in Settings, ${appName()}, Camera.` });
    throw new Error('The scanner could not read a code. Try again, or paste the address.');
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
const MagicKeys = /* @__PURE__ */ registerPlugin<{ read(options: { again: boolean }): Promise<MagicKeysAnswer>; kept(): Promise<MagicKeptAnswer>; finish(): Promise<void> }>('MagicKeys');
export const nativeMagicKeys: NativeMagicKeys | null = isAndroid ? { read: (again = false) => MagicKeys.read({ again }), kept: () => MagicKeys.kept(), finish: () => MagicKeys.finish() } : null;

/** platforms/android/.../MagicRecordsPlugin.kt: what Magic kept of channels and multisigs. Android only. */
const MagicRecords = /* @__PURE__ */ registerPlugin<NativeMagicRecords>('MagicRecords');
export const nativeMagicRecords: NativeMagicRecords | null = isAndroid ? { read: () => MagicRecords.read() } : null;

/** platforms/android/.../alerts/AlertsPlugin.kt: money received, told while the app is closed. Android only. */
const WalletAlerts = /* @__PURE__ */ registerPlugin<{
  set(options: { on: boolean }): Promise<AlertsStatus>;
  status(): Promise<AlertsStatus>;
  watch(options: { json: string; keys: string[] }): Promise<void>;
  watching(): Promise<{ json: string | null }>;
  shown(options: { key: string; json: string }): Promise<void>;
  opened(): Promise<{ walletId: string | null; to: string | null }>;
  addListener(name: 'tap', listener: () => void): Promise<{ remove(): Promise<void> }>;
}>('WalletAlerts');
export const nativeAlerts: NativeAlerts | null = isAndroid
  ? {
      set: (on) => WalletAlerts.set({ on }),
      status: () => WalletAlerts.status(),
      ask: async () => {
        const { notifications } = await Permissions.checkPermissions();
        if (notifications !== 'prompt' && notifications !== 'prompt-with-rationale') return;
        // The switch's screen holds nothing of the wallet.
        await Permissions.requestPermissions({ permissions: ['notifications'], readBehind: true });
      },
      openSettings: () => Permissions.openSettings(),
      watch: (json, keys) => WalletAlerts.watch({ json, keys }),
      watching: async () => (await WalletAlerts.watching()).json,
      shown: (key, json) => WalletAlerts.shown({ key, json }),
      opened: async () => {
        const { walletId, to } = await WalletAlerts.opened();
        return walletId ? { walletId, ...(to === 'channels' || to === 'groups' ? { to } : {}) } : null;
      },
      onTap: (listener) => {
        const handle = WalletAlerts.addListener('tap', listener);
        return () => void handle.then((h) => h.remove());
      },
    }
  : null;

/** platforms/android/.../phonedata/PhoneDataPlugin.kt: the location, sent to the person's neuron. Android only. */
const PhoneData = /* @__PURE__ */ registerPlugin<{
  hostOf(options: { code: string }): Promise<{ host: string }>;
  pair(options: { code: string }): Promise<PhoneDataStatus>;
  start(): Promise<PhoneDataStatus>;
  stop(): Promise<PhoneDataStatus>;
  forget(): Promise<PhoneDataStatus>;
  status(): Promise<PhoneDataStatus>;
}>('PhoneData');
export const nativePhoneData: NativePhoneData | null = isAndroid
  ? {
      hostOf: async (code) => (await PhoneData.hostOf({ code })).host,
      pair: (code) => PhoneData.pair({ code }),
      start: () => PhoneData.start(),
      stop: () => PhoneData.stop(),
      forget: () => PhoneData.forget(),
      status: () => PhoneData.status(),
      permissions: () => Permissions.checkPermissions(),
      // Phone data's screens hold nothing of the wallet.
      request: (permission) => Permissions.requestPermissions({ permissions: [permission], readBehind: true }),
      openSettings: () => Permissions.openSettings(),
    }
  : null;

/** platforms/android/.../satorinative/SatoriSectionPlugin.kt. */
const SatoriSection = /* @__PURE__ */ registerPlugin<{
  show(options: { top: number; edge: number; dark: boolean }): Promise<void>;
  hide(): Promise<void>;
  cover(options: { on: boolean }): Promise<void>;
  reload(): Promise<void>;
  answer(answer: SatoriSectionAnswer): Promise<void>;
  addListener(name: string, listener: (event: never) => void): Promise<{ remove(): Promise<void> }>;
}>('SatoriSection');

/** One event of the plugin's, until the way back is called. */
function sectionHeard<T>(name: string, listener: (event: T) => void): () => void {
  const handle = SatoriSection.addListener(name, listener);
  return () => void handle.then((h) => h.remove());
}

export const nativeSatoriSection: NativeSatoriSection | null = isAndroid
  ? {
      show: (place) => void SatoriSection.show(place),
      hide: () => void SatoriSection.hide(),
      cover: (on) => SatoriSection.cover({ on }),
      onLoad: (listener) => sectionHeard<{ state: SatoriSectionLoad }>('load', (e) => listener(e.state)),
      onWallet: (listener) => sectionHeard('wallet', () => listener()),
      reload: () => void SatoriSection.reload(),
      onRequest: (listener) => sectionHeard<SatoriSectionRequest>('request', listener),
      onRequestDropped: (listener) => sectionHeard<{ id: number }>('requestDropped', (e) => listener(e.id)),
      answer: (answer) => SatoriSection.answer(answer),
    }
  : null;

/** platforms/android/.../satorinative/SatoriKeysPlugin.kt. */
const SatoriKeys = /* @__PURE__ */ registerPlugin<{
  list(): Promise<{ addresses: string[] }>;
  put(entry: SatoriKeysEntry): Promise<void>;
  rename(options: { address: string; name: string }): Promise<void>;
  remove(options: { address: string }): Promise<void>;
  link(options: { address: string }): Promise<{ message: string }>;
  relink(options: { address: string; message: string; signature: string }): Promise<void>;
}>('SatoriKeys');

export const nativeSatoriKeys: NativeSatoriKeys | null = isAndroid
  ? {
      list: async () => (await SatoriKeys.list()).addresses,
      put: (entry) => SatoriKeys.put(entry),
      rename: (address, name) => SatoriKeys.rename({ address, name }),
      remove: (address) => SatoriKeys.remove({ address }),
      link: async (address) => (await SatoriKeys.link({ address })).message,
      relink: (address, link) => SatoriKeys.relink({ address, ...link }),
    }
  : null;
