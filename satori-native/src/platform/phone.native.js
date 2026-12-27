// What app.js takes from the phone: the database's files (db), the wallet's Satori keys (keys) and what a browser did for
// the site (platform). `reload` and the clipboard are the section's own Kotlin module's (SatoriFrame).
import { AppState, NativeModules, Share } from 'react-native';
import { openPhoneDb } from '../db/driver-phone.js';
import { openDb } from '../db/index.js';
import { restKey } from '../keys/atrest.js';
import { recordFromEntry } from '../keys/index.js';
import { vault } from '../keys/vault';
import { writeText } from '../parts/clipboard.js';

/** A wallet's database (wallets.js pathOf) → its file in the app's own folder. */
async function open(path) {
  try {
    return await openDb(openPhoneDb(path.replace('opfs://', '')));
  } catch (err) {
    if (!err.newer) err.dbFile = true; // app.js offers to set the file aside
    throw err;
  }
}

export const phone = () => ({
  db: { open },
  keys: { accounts: vault.accounts, read: vault.read, record: recordFromEntry, restKey },
  platform: {
    copy: writeText,
    share: ({ url }) => Share.share({ message: url }),
    reload: () => NativeModules.SatoriFrame.reload(),
    onWake(fn) {
      const s = AppState.addEventListener('change', (to) => to === 'active' && fn());
      return () => s.remove();
    },
  },
});
