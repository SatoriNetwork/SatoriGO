// What the section says when it cannot have an account's keys, or will not store them.
import { TURN_ON_AT } from '../parts/turnOn.js';

export const SATORI_OFF = 'Satori is off for this account. Turn it on in the wallet: Settings, then Satori.';
// Which account is not always known where it is thrown. With the phone's key lost, the wallet writes no entry until none
// is left (KeystoreKey.kt), so the way out is every account off first.
export const UNREAD = 'The Satori keys on this phone could not be read. Try again. If that keeps happening, turn Satori off '
  + `for every account in the wallet (${TURN_ON_AT}), and only then on again: the same keys come back.`;
export const UNSAVED = "This account's keys were not saved, as they would have been stored unprotected.";
