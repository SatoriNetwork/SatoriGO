// A WALLET WITH NO PASSWORD, IN THE ANDROID APP: THE PHONE'S OWN LOCK OPENS IT.
//
// Everywhere else such a wallet is made to take an app password before it opens
// (appPasswordRequired in liveWallet.ts): its vault is a seed under an empty
// passphrase, in the clear to anyone at that computer. On Android the vault lies in
// files sealed by a Keystore key (nativeSecureStore), and the app is an update of
// Magic, whose wallets opened by the phone's lock with nothing to type. So there
// the password is an offer, and "Not now" leaves the wallet behind the phone's lock:
// its fingerprint or face, or its PIN, pattern or password.
//
// One question an open session: asked at the first thing that reads a wallet with
// no password, forgotten at every lock. A phone with no lock at all has nothing to
// ask and opens at once, as Magic did.

import { nativePhoneLock } from '#platform-native';
import { appName } from '../platform/shell';
import { getStorage } from './storage';

/** True in the Android app alone. */
export const opensByPhoneLock = nativePhoneLock !== null;

/** What the phone said in this open session, once it let the wallet open. */
let session: 'passed' | 'none' | null = null;
/** Why the last ask kept the wallet shut. */
let refused: 'cancelled' | 'failed' | null = null;
/** The prompt on screen now: a second ask waits for its answer, the phone shows one prompt at a time. */
let asking: Promise<boolean> | null = null;

async function ask(lock: NonNullable<typeof nativePhoneLock>): Promise<boolean> {
  const answer = await lock(`Open ${appName()}`).catch(() => 'failed' as const);
  if (answer === 'passed' || answer === 'none') {
    session = answer;
    refused = null;
    return true;
  }
  refused = answer === 'cancelled' ? 'cancelled' : 'failed';
  return false;
}

/** May a wallet with no password open? Asks the phone's lock unless this session passed it already.
 *  False keeps the wallet shut; it can be asked again. Always true outside the Android app. */
export function passPhoneLock(): Promise<boolean> {
  // 'none' is asked again each time: the phone may have been given a lock since, and one with none
  // answers with nothing shown.
  if (!nativePhoneLock || session === 'passed') return Promise.resolve(true);
  asking ??= ask(nativePhoneLock).finally(() => {
    asking = null;
  });
  return asking;
}

/** Has the phone let a wallet with no password open in this session? Asks nothing: for what is done
 *  unasked. Always true outside the Android app. */
export function phoneLockPassed(): boolean {
  return !nativePhoneLock || session !== null;
}

/** Every lock ends the session: the next open asks again. */
export function forgetPhoneLock(): void {
  session = null;
  refused = null;
}

/** What to tell the person when the last ask kept the wallet shut, or null. */
export function phoneLockRefusal(): string | null {
  // Said first so that no other build carries the words below (scripts/build.mjs holds them to it).
  if (!opensByPhoneLock) return null;
  if (refused === 'cancelled') return `${appName()} asks your phone's lock first, and the check was closed. Try again.`;
  if (refused === 'failed') return `${appName()} asks your phone's lock first, and your phone could not check it just now. Wait a moment and try again.`;
  return null;
}

/** Is locking an idle wallet that has no password worth it? Not on a phone with no lock, where it
 *  would open again at a tap, and nowhere outside the Android app, where it opens with nothing typed. */
export function phoneLockGuards(): boolean {
  return opensByPhoneLock && session !== 'none';
}

const DECLINED = 'appPasswordOfferDeclined';

/** Was "Not now" said to the offer of an app password? Never where the password is required. */
export async function offerDeclined(): Promise<boolean> {
  return opensByPhoneLock && (await getStorage().get<boolean>(DECLINED)) === true;
}

/** The offer is to be made again, as to one never asked (magicWayBack.ts). */
export async function forgetDeclinedOffer(): Promise<void> {
  await getStorage().remove(DECLINED);
}

/** Keeps "Not now", so the next open does not offer again. Settings, Security still does. */
export async function declineOffer(): Promise<void> {
  await getStorage().set(DECLINED, true);
}
