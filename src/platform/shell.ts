// Which shell the UI runs in, as one decision: the phone app (and the dev
// server's `?native` preview of it, see main.tsx) or a browser extension.
//
// `__NATIVE__` alone is not enough for anything a preview has to show: it is false
// in `npm run dev`, so the `?native` preview would show the extension's
// version of every screen. The preview marks `<html data-native>` (main.tsx);
// this reads that mark, only where `import.meta.env.DEV` is true, so no build
// carries the check and an extension build folds to a literal false.
//
// No Capacitor import here: this module is safe in every build.

export function isNativeShell(): boolean {
  // No document: a worker, which is never the preview.
  return __NATIVE__ || (import.meta.env.DEV && typeof document !== 'undefined' && document.documentElement.dataset.native === 'true');
}

/** What the product calls itself where it names the app: "Satori" in the phone
 *  app, which carries the whole Satori ecosystem (Satori GO is the wallet in
 *  it), and "Satori GO" in the browser extension, which is only the wallet. */
export function appName(): string {
  return isNativeShell() ? 'Satori' : 'Satori GO';
}

/** Words that differ because the app is on a phone and the extension in a browser on a computer:
 *  each shell's own (appWords.test.ts holds every screen to it). */
export function inApp(app: string, extension: string): string {
  return isNativeShell() ? app : extension;
}
