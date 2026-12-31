// What app.js takes from the phone: the database's files (db), the wallet's Satori keys (keys) and what a browser did for
// the site (platform). `reload` and the clipboard are the section's own Kotlin module's (SatoriFrame).
import { AppState, DeviceEventEmitter, NativeModules, Share } from 'react-native';
import { openOpfsDb } from '../db/opfs.js';
import { restKey } from '../keys/atrest.js';
import { recordFromEntry } from '../keys/index.js';
import { vault } from '../keys/vault';
import { writeText } from '../parts/clipboard.js';
import { walletProvider } from '../shell/walletProvider.js';

/** The day's job's answer (dailytask.js), to the Kotlin that started the task: resolves once it has taken it. */
export const sayDaily = (text) => NativeModules.SatoriDaily.said(text);

export const phone = () => ({
  db: { open: openOpfsDb },
  provider: walletProvider,
  keys: { accounts: vault.accounts, read: vault.read, record: recordFromEntry, restKey },
  platform: {
    version: __SATORI_VERSION__, // android-<package version>+<the build's commit>: babel.config.js writes it
    copy: writeText,
    share: ({ url }) => Share.share({ message: url }),
    reload: () => NativeModules.SatoriFrame.reload(),
    // this phone's push id and the last starts' times, for the Satori Service's ring (ring.js)
    ring: { phone: (answered) => NativeModules.SatoriDaily.phone(answered), told: (text) => NativeModules.SatoriDaily.told(text) },
    // Android's prompt for notifications, where the section is on screen and the app has no leave yet (DailyNotice.kt)
    askNotices: () => NativeModules.SatoriDaily.askNotices(),
    // the next run's alarm is set by it (daily/Daily.kt)
    nextStart: (next, left) => sayDaily(JSON.stringify({ next, left })),
    onWake(fn) {
      const back = AppState.addEventListener('change', (to) => to === 'active' && fn());
      // SatoriNativeView.kt: the view shown again, as after the wallet's question, which leaves the app in front
      const shown = DeviceEventEmitter.addListener('satoriShown', fn);
      return () => {
        back.remove();
        shown.remove();
      };
    },
  },
});
