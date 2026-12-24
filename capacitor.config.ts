import type { CapacitorConfig } from '@capacitor/cli';
import { KeyboardResize } from '@capacitor/keyboard';
import chromium from './platforms/chromium-floor.json';

// The native app shell for Satori (the iOS and Android apps): the app of the
// whole Satori ecosystem, with the Satori GO wallet inside it. The app is
// the SAME popup UI the extension ships, built by `npm run build:ios` or
// `npm run build:android` into dist/<target> (scripts/build.mjs --target=...)
// and loaded from the app bundle by the phone's web view. Nothing is fetched
// from a server to run: there is no `server.url` here and there must never be
// one in a release build.
//
// One config serves both phones, and the Capacitor CLI reads it per command:
// SATORI_TARGET=android picks the Android side (`npm run sync:android`), and
// without it every command is the iOS one it always was.
//
// The iOS web view's origin is `capacitor://localhost` and Android's is
// `https://localhost` (a secure context, which crypto.subtle needs). The
// gateway (network.satorigo.app) allows both. The Android app reaches it
// through the phone's own HTTP stack (src/platform/nativeFetch.ts).
const target = process.env.SATORI_TARGET === 'android' ? 'android' : 'ios';

const config: CapacitorConfig = {
  // The Android application id (com.satori.wallet, the Play listing Magic
  // owns) is set in platforms/android/app/build.gradle; this is the package
  // of its code. The test build installs beside Magic as com.satori.wallet.test.
  appId: target === 'android' ? 'com.satori.wallet' : 'io.satorinet.go',
  appName: 'Satori',
  webDir: `dist/${target}`,
  android: {
    path: 'platforms/android',
    // The wallet's dark canvas, so no white flash shows before first paint.
    backgroundColor: '#0d0d0d',
    // The Chromium the app is built for (vite.config.ts). A phone with an older web view cannot run its
    // code, and shows `server.errorPath` below instead. Huawei's own web view counts by its own numbers
    // and is left at Capacitor's floor.
    minWebViewVersion: chromium.version,
    // A debug build would otherwise write every plugin call whole into the phone's log, and the
    // page's console with it: the password kept for the fingerprint, a request with its token and
    // body, the answer. chrome://inspect still shows the console.
    loggingBehavior: 'none',
  },
  // platforms/android/cannot-open.html, which scripts/build.mjs puts in the build. Android's alone.
  ...(target === 'android' ? { server: { errorPath: 'cannot-open.html' } } : {}),
  ios: {
    // The Xcode project sits with the other per-target files.
    path: 'platforms/ios',
    // The page itself never scrolls or bounces; inner lists scroll on their
    // own, exactly as in the popup.
    scrollEnabled: false,
    // The UI handles the safe areas itself (env(safe-area-inset-*) in
    // global.css), so the web view must not add insets of its own.
    contentInset: 'never',
    // The wallet's dark canvas, so no white flash shows before first paint.
    backgroundColor: '#0d0d0d',
  },
  plugins: {
    Keyboard: {
      // The web view keeps its size: the app makes room for the keys itself,
      // in step with them (WalletViewController.keyboardWillChange and
      // `--keyboard` in global.css). The plugin's own resize (`native`) moved
      // the page only after the keys were up, and sometimes moved it back.
      resize: KeyboardResize.None,
      autoBackdropColor: 'dom',
    },
    // Android's status and navigation bars start with light icons (DARK: what is behind them is
    // dark): the window is dark until the page says its theme, and MainActivity paints the bars by
    // that from then on. Capacitor would otherwise follow the phone, and put near-black icons on
    // the dark window of a phone in its light theme.
    // Android also keeps no cookies: the cookie plugin would make itself the jar of the app's own
    // HTTP, loaded or not asked for, and the servers it reaches could follow one phone by them.
    ...(target === 'android' ? { SystemBars: { style: 'DARK' }, CapacitorCookies: { disabled: true } } : {}),
  },
};

export default config;
