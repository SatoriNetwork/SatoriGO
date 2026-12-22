/**
 * @vitest-environment jsdom
 *
 * The one camera rule, where every scan passes (native.ts's nativeScanQr): on Android the app asks
 * for the camera itself, and a no is told as one the app can ask about again or one only Android's
 * Settings can undo. The iPhone's scanner asks and answers for itself, as it did.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PermissionAnswer } from './types';

const calls: string[] = [];
let platform = 'android';
let camera: PermissionAnswer = 'prompt';
let answer: PermissionAnswer = 'granted';
const requested = vi.fn();
let scanner: () => Promise<{ ScanResult: string }>;

const plugins: Record<string, unknown> = {
  Permissions: {
    checkPermissions: async () => ({ camera }),
    requestPermissions: async (options: unknown) => {
      requested(options);
      calls.push('ask');
      camera = answer;
      return { camera };
    },
    openSettings: async () => void calls.push('settings'),
  },
  CapacitorBarcodeScanner: {
    scanBarcode: async () => {
      calls.push('scanner');
      return scanner();
    },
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
  return import('./native');
}

const refusal = async (scan: Promise<unknown>) =>
  scan.then(
    () => {
      throw new Error('scanned');
    },
    (err: Error & { camera?: string; cameraDenied?: boolean }) => err,
  );

beforeEach(() => {
  calls.length = 0;
  requested.mockClear();
  camera = 'prompt';
  answer = 'granted';
  scanner = async () => ({ ScanResult: 'code' });
});

describe('a scan on Android', () => {
  it('asks for the camera before the scanner opens, with the wallet covered under the prompt', async () => {
    const { nativeScanQr } = await phone('android');
    expect(await nativeScanQr()).toBe('code');
    expect(calls).toEqual(['ask', 'scanner']);
    expect(requested).toHaveBeenCalledWith({ permissions: ['camera'], readBehind: false });
  });

  it('leaves the cover off only for a screen that says so', async () => {
    const { nativeScanQr } = await phone('android');
    await nativeScanQr('Point here', { readBehind: true });
    expect(requested).toHaveBeenCalledWith({ permissions: ['camera'], readBehind: true });
  });

  it('asks nothing where the camera is allowed', async () => {
    camera = 'granted';
    const { nativeScanQr } = await phone('android');
    await nativeScanQr();
    expect(calls).toEqual(['scanner']);
  });

  it.each([
    ['prompt', 'ask'],
    ['prompt-with-rationale', 'ask'],
    ['denied', 'settings'],
  ] as const)('never opens the scanner without it (%s)', async (said, left) => {
    answer = said;
    const { nativeScanQr } = await phone('android');
    const err = await refusal(nativeScanQr());
    expect(err.camera).toBe(left);
    expect(err.cameraDenied).toBe(true);
    expect(calls).toEqual(['ask']);
  });

  it('says whether the camera is allowed without asking, and opens Settings', async () => {
    const { nativeCamera } = await phone('android');
    expect(await nativeCamera.allowed()).toBe(false);
    camera = 'granted';
    expect(await nativeCamera.allowed()).toBe(true);
    await nativeCamera.openSettings();
    expect(calls).toEqual(['settings']);
  });
});

describe('a scan on the iPhone', () => {
  it('goes straight to the scanner, which asks for itself', async () => {
    const { nativeScanQr } = await phone('ios');
    expect(await nativeScanQr()).toBe('code');
    expect(calls).toEqual(['scanner']);
  });

  it('says where to turn the camera on, as before', async () => {
    scanner = async () => Promise.reject({ code: 'OS-PLUG-BARC-0007' });
    const { nativeScanQr } = await phone('ios');
    const err = await refusal(nativeScanQr());
    expect(err.message).toMatch(/^Camera access is off for .+\. Turn it on in Settings, .+, Camera\.$/);
    expect(err.cameraDenied).toBe(true);
    expect(err.camera).toBeUndefined();
  });

  it('answers null for a scanner closed by the person', async () => {
    scanner = async () => Promise.reject({ code: 'OS-PLUG-BARC-0006' });
    const { nativeScanQr } = await phone('ios');
    expect(await nativeScanQr()).toBeNull();
  });
});
