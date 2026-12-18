import type { CapacitorConfig } from '@capacitor/cli';
import { KeyboardResize } from '@capacitor/keyboard';

// The native app shell for Satori GO (the iOS app; Android later). The app is
// the SAME popup UI the extension ships, built by `npm run build:ios` into
// dist/ios (scripts/build.mjs --target=ios) and loaded from the app bundle by
// a WKWebView. Nothing is fetched from a server to run: there is no
// `server.url` here and there must never be one in a release build.
//
// The web view's origin is `capacitor://localhost`. The gateway
// (network.satorigo.app) has to allow that origin; see tasks/todo.md.
const config: CapacitorConfig = {
  appId: 'io.satorinet.go',
  appName: 'Satori GO',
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
      // The keyboard resizes the web view itself (the plugin's default, said
      // here because the layout depends on it): the page gets shorter, so a
      // pinned button stays above the keys. The strip behind the keyboard takes
      // the page's own colour instead of flashing white.
      resize: KeyboardResize.Native,
      autoBackdropColor: 'dom',
    },
  },
};

export default config;
