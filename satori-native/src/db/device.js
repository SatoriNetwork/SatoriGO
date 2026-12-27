// The device's small store: what the site keeps in localStorage (favourites, sort, the last Home) and in IndexedDB (the
// account list, the day's run). On the phone it is a database file of its own beside the database. get and set are
// synchronous and need no setup: the site's code reads these at start. The file is opened by the first of them, never as
// this loads. One that is damaged stays where it is, under its name, and a new file takes its place: what it kept is
// lost. Any other failure (a lock, a full disk) is that call's own, and the next one opens again. The import has no
// extension, so that React Native can take a device-storage.android.js in its place.
import { openStorage } from './device-storage';

// SQLite's words for a damaged file, and op-sqlite's for a value that is no longer text
const DAMAGED = /not a database|malformed|unsupported file format|value must be a string/i;
const FILES = 9; // as many as are tried

let storage = null;

function opened() {
  if (storage) return storage;
  for (let n = 1; ; n++) {
    const name = n === 1 ? 'satori-device.db' : `satori-device-${n}.db`;
    try {
      const file = openStorage(name);
      for (const key of file.getAllKeys()) file.getItemSync(key); // taken only when all of it reads
      return (storage = file);
    } catch (err) {
      if (n === FILES || !DAMAGED.test(err?.message)) throw err;
      console.warn(`[satori] ${name} is damaged: it is left as it is, and another file takes its place`, err);
    }
  }
}

/** → the string kept for `key`, or null */
export const get = (key) => opened().getItemSync(key) ?? null;

/** Keep `value` for `key`, as a string; null removes. */
export function set(key, value) {
  if (value == null) opened().removeItemSync(key);
  else opened().setItemSync(key, String(value));
}
