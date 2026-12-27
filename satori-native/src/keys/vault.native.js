// The app's vault: the Kotlin module SatoriKeys, which only reads. Both calls answer with JSON text:
//   await vault.accounts()     // [{ address, name }]: the accounts Satori is on for
//   await vault.read(address)  // that account's entry, or null: Satori is off for it
// An entry: { v: 1, address, name, alias, nostr, link: { message, signature }, created }. A read that fails throws, and is
// never taken for "off" or for "no accounts".
import { NativeModules } from 'react-native';
import { UNREAD } from './said.js';

async function ask(call, ...args) {
  try {
    const text = await NativeModules.SatoriKeys[call](...args);
    return text === null ? null : JSON.parse(text);
  } catch (cause) {
    throw new Error(UNREAD, { cause });
  }
}

export const vault = {
  async accounts() {
    const list = await ask('accounts');
    if (!Array.isArray(list)) throw new Error(UNREAD);
    return list;
  },
  read: (address) => ask('read', address),
};

// Never on a phone: a record stored whole would put its secrets in the database, unsealed (atrest.js, toRest).
export const wholeWithoutKey = false;
