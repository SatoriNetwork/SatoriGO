// The device's small store: what the site keeps in localStorage (favourites, sort, the last Home). On the phone it is a
// database file of its own beside the database. get and set are synchronous and need no setup: the site's code reads
// these at start. The import has no extension, so that React Native can take a device-storage.android.js in its place.
import { openStorage } from './device-storage';

const storage = openStorage();

/** → the string kept for `key`, or null */
export const get = (key) => storage.getItemSync(key) ?? null;

/** Keep `value` for `key`, as a string; null removes. */
export function set(key, value) {
  if (value == null) storage.removeItemSync(key);
  else storage.setItemSync(key, String(value));
}
