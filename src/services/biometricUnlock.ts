// Face ID unlock in the iOS app (Touch ID on older phones), fingerprint or face
// unlock in the Android app. Opt in, from Settings > Security. Once on, the next
// unlock with a password saves that password where only the phone's biometric
// can read it (SecureVaultPlugin.swift, SecureVaultPlugin.kt), and the lock
// screen offers it from then on. The vault, its encryption
// and the unlock itself do not change: the biometric only types the password.
//
// A password is saved per SLOT, named after what it opens: 'app' for the app
// password, 'wallet:<id>' for a wallet that still has its own. Every saved
// password is deleted when the feature is turned off, when any password
// changes and when the wallet is reset, and all of them again when one no
// longer opens its slot (the next unlock with a password saves it afresh).
// A wallet's own goes, alone, once the wallet is removed or moved to the app
// password (forgetLeftPasswords): left behind, it keeps Android from making a
// new key pair when the old one is gone (BiometricKey.kt).
//
// Outside the app (`__NATIVE__` false) everything here answers "not available"
// and does nothing.

import { nativeBiometric } from '#platform-native';
import type { BiometryKind } from '../platform/types';
import { getStorage } from './storage';

const ENABLED_KEY = 'biometricUnlock';

export type { BiometryKind };

const LABELS: Record<BiometryKind, string> = {
  faceID: 'Face ID',
  touchID: 'Touch ID',
  opticID: 'Optic ID',
  fingerprint: 'Fingerprint',
  face: 'Face unlock',
  biometrics: 'Biometrics',
};

export function biometryLabel(kind: BiometryKind): string {
  return LABELS[kind];
}

const IN_WORDS: Record<BiometryKind, string> = {
  faceID: 'Face ID',
  touchID: 'Touch ID',
  opticID: 'Optic ID',
  fingerprint: 'your fingerprint',
  face: 'your face',
  biometrics: 'your fingerprint or face',
};

/** What the phone reads, as a sentence says it: "without your fingerprint or face". */
export function biometryInWords(kind: BiometryKind): string {
  return IN_WORDS[kind];
}

/** The slot a password belongs to. */
export function passwordSlot(target: 'app' | { walletId: string }): string {
  return target === 'app' ? 'app' : `wallet:${target.walletId}`;
}

/** The enrolled biometry, or null (not the app, none enrolled, no passcode). */
export async function availableBiometry(): Promise<BiometryKind | null> {
  if (!__NATIVE__) return null;
  try {
    return await nativeBiometric.kind();
  } catch {
    return null;
  }
}

export async function biometricUnlockEnabled(): Promise<boolean> {
  if (!__NATIVE__) return false;
  return (await getStorage().get<boolean>(ENABLED_KEY)) === true;
}

export async function setBiometricUnlockEnabled(on: boolean): Promise<void> {
  if (!__NATIVE__) return;
  // Both ways start clean: the iPhone's Keychain keeps items through an app delete and
  // reinstall, so turning it on must not bring back a password saved before.
  await forgetSavedPasswords();
  await getStorage().set(ENABLED_KEY, on);
}

/** After a password opened `slot`: save it, when the feature is on. Never throws. */
export async function savePasswordFor(slot: string, password: string): Promise<void> {
  if (!password) return;
  try {
    if (!(await biometricUnlockEnabled()) || !(await availableBiometry())) return;
    await nativeBiometric.save(slot, password);
  } catch {
    // The biometric stays unavailable for this slot; the password still works.
  }
}

/** Whether the lock screen should offer the biometric for `slot`. Shows no prompt. */
export async function canUnlockWithBiometry(slot: string): Promise<boolean> {
  try {
    return (await biometricUnlockEnabled()) && !!(await availableBiometry()) && (await nativeBiometric.has(slot));
  } catch {
    return false;
  }
}

/** Shows the biometric prompt and answers the saved password, or why not. */
export async function readSavedPassword(
  slot: string,
  reason: string,
): Promise<{ password: string } | { password: null; outcome: 'cancelled' | 'failed' | 'gone' }> {
  try {
    const res = await nativeBiometric.read(slot, reason);
    return res.value !== null ? { password: res.value } : { password: null, outcome: res.outcome };
  } catch {
    return { password: null, outcome: 'failed' };
  }
}

/** Deletes the saved passwords of wallets that have none of their own among `wallets`, the whole wallet list:
 *  gone, moved to the app password, or with no password. The app's and every other wallet's stay. A list with no
 *  wallet is also what a record that answered nothing gives, so it drops none, unless `emptied`: a removal took
 *  the last wallet. Never throws. */
export async function forgetLeftPasswords(
  wallets: readonly { id: string; passwordless: boolean; appProtected?: boolean }[],
  emptied = false,
): Promise<void> {
  if (!__NATIVE__ || (wallets.length === 0 && !emptied)) return;
  try {
    const own = wallets.filter((w) => !w.passwordless && !w.appProtected);
    await nativeBiometric.keepWallets(own.map((w) => passwordSlot({ walletId: w.id })));
  } catch {
    // They stay until the next time the list is read.
  }
}

/** Deletes every saved password (the feature's setting stays as it is). Never throws. */
export async function forgetSavedPasswords(): Promise<void> {
  if (!__NATIVE__) return;
  try {
    await nativeBiometric.removeAll();
  } catch {
    // Nothing more to do: the next unlock with a password replaces what is there.
  }
}
