// What app.js takes from the phone: the database's files (db), the wallet's Satori keys (keys) and what a browser did for
// the site (platform). `reload` and the clipboard are the section's own Kotlin module's (SatoriFrame).
import { AppState, NativeModules, Share } from 'react-native';
import { restKey } from '../keys/atrest.js';
import { recordFromEntry } from '../keys/index.js';
import { vault } from '../keys/vault';
import { writeText } from '../parts/clipboard.js';

/** The database's package is not in this build yet: a start says so (app.js's `fatal`). */
async function open() {
  throw new Error('The Satori section has no database in this version of the app yet.');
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
