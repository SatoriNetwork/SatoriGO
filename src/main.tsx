import React from 'react';
import ReactDOM from 'react-dom/client';
import './styles/fonts.css'; // bundled Inter + Sora (latin + latin-ext only), see the file
import { App } from './App';
import { ScreenBoundary } from './components/ScreenBoundary';
import { installGatewayFetch, isAndroid } from '#platform-native';
import { useLiveStore } from './store/liveStore';
import { installBackButton, installReturnClosesKeyboard, installSwipeBack } from './services/phoneGestures';
import { GATEWAY_URL } from './services/gateway';
import { readyOnceDrawn } from './services/launchReady';
import { isDetachedWindow } from './services/detachWindow';
import { isSidePanelWindow } from './services/sidePanel';
import { appName } from './platform/shell';
import './styles/global.css';

// Stamped before first paint: global.css keys the detached-window canvas
// sizing off this marker, so a resizable window gets a full, grounded
// background while the toolbar popup keeps its fixed 400x600 rules untouched.
if (isDetachedWindow()) {
  document.documentElement.dataset.detached = 'true';
}
// Side panel (index.html?panel=1, services/sidePanel.ts): the canvas follows
// the panel's own width and height instead of the popup's fixed 400x600.
if (isSidePanelWindow()) {
  document.documentElement.dataset.panel = 'true';
}

// The native app (either phone): the canvas follows the phone's screen and
// keeps clear of its safe areas, see `:root[data-native]` in global.css.
//
// `?native` on the DEV server previews that layout in a desktop browser, where
// there is no phone and so no safe area: `?native=59,34` gives the top and
// bottom insets by hand (an iPhone with a Dynamic Island). It is a layout
// preview only, storage and everything else stay the dev build's, and
// `import.meta.env.DEV` is false in every build, so none of it ships.
const nativePreview = import.meta.env.DEV ? new URLSearchParams(window.location.search).get('native') : null;
if (__NATIVE__ || nativePreview !== null) {
  document.documentElement.dataset.native = 'true';
  document.title = appName();
  if (nativePreview) {
    const [top, bottom] = nativePreview.split(',').map((n) => Number.parseInt(n, 10));
    if (Number.isFinite(top)) document.documentElement.style.setProperty('--safe-top', `${top}px`);
    if (Number.isFinite(bottom)) document.documentElement.style.setProperty('--safe-bottom', `${bottom}px`);
  }
  // iOS only applies :active styles (the pressed state of every button) while
  // SOME touchstart listener exists; an empty one is the standard way to ask.
  document.addEventListener('touchstart', () => {}, { passive: true });
}

// On a phone Return closes the keyboard and a swipe from the left edge goes
// back, and on Android the Back button does (services/phoneGestures.ts).
if (__NATIVE__) {
  installReturnClosesKeyboard(document);
  installSwipeBack(document);
  // Android only (nothing on iOS asks or needs it): Back, and the way to the gateway, which
  // Android's origin cannot take as a browser (platform/nativeFetch.ts).
  installBackButton(document, window);
  installGatewayFetch(GATEWAY_URL);
}

// The app opens on the Satori mark being brushed, drawn natively
// (LaunchView.swift); it leaves once the wallet has drawn its first screen, or
// before that the Android app's move of the old version's wallets has (LiveMagicImport).
if (__NATIVE__) {
  if (useLiveStore.getState().phase !== 'boot') readyOnceDrawn();
  else {
    const stop = useLiveStore.subscribe((s) => {
      if (s.phase === 'boot') return;
      stop();
      readyOnceDrawn();
    });
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {isAndroid ? (
      <ScreenBoundary>
        <App />
      </ScreenBoundary>
    ) : (
      <App />
    )}
  </React.StrictMode>,
);
