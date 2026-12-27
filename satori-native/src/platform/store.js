// What the site keeps in the browser, over the device's small store (../db/device.js): localStorage's three calls, set
// on globalThis for the copied files that read it, and the app's entries the site keeps in IndexedDB (wallets.js).
import { get, set } from '../db/device.js';

globalThis.localStorage = {
  getItem: (key) => get(key),
  setItem: (key, value) => set(key, String(value)),
  removeItem: (key) => set(key, null),
};

// Kept as JSON under a prefix of its own: plain values only, which all the app keeps there are.
const ENTRY = 'app:';

/** → the value kept for `key`; undefined with none */
export const appGet = async (key) => {
  const kept = get(ENTRY + key);
  return kept === null ? undefined : JSON.parse(kept);
};

/** Keep a copy of `value` for `key`; undefined removes. */
export const appPut = async (key, value) => set(ENTRY + key, JSON.stringify(value));
