// The Satori keys the wallet made for this phone's accounts, read through the Kotlin module SatoriKeys. React Native
// takes vault.native.js; this one is Node's (the tests), where there is no module: every read fails, as a failed read must
// (never "off"). Import it without the extension, or from index.js.
import { UNREAD } from './said.js';

const none = async () => {
  throw new Error(UNREAD);
};

export const vault = { accounts: none, read: none };

// The copied tests store their records whole (atrest.js, toRest with no key): there is no phone's database here.
export const wholeWithoutKey = true;
