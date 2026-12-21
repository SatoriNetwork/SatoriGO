import type { CapacitorConfig } from '@capacitor/cli';
import { KeyboardResize } from '@capacitor/keyboard';

// The native app shell for Satori (the iOS app; Android later): the app of the
// whole Satori ecosystem, with the Satori GO wallet inside it. The app is
// the SAME popup UI the extension ships, built by `npm run build:ios` into
// dist/ios (scripts/build.mjs --target=ios) and loaded from the app bundle by
// a WKWebView. Nothing is fetched from a server to run: there is no
// `server.url` here and there must never be one in a release build.
//
// The web view's origin is `capacitor://localhost`. The gateway
// (network.satorigo.app) has to allow that origin; see tasks/todo.md.
const config: CapacitorConfig = {
  appId: 'io.satorinet.go',
  appName: 'Satori',
  webDir: 'dist/ios',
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
  },
};

export default config;
