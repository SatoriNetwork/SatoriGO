/** Minimum password length enforced everywhere a wallet password is set or
 *  changed (create / import / private-key import / change-password). Keep every
 *  call site referencing THIS constant so the flows can never diverge. */
export const MIN_PASSWORD_LENGTH = 8;

export const MAX_LOGO_BYTES = 512 * 1024;

export function getAppVersion(): string {
  // The native app has no extension manifest: its version is package.json's,
  // baked in at build time (vite.config.ts), as it is for `npm run dev` and its
  // `?native` preview, which have no manifest either.
  if (__NATIVE__) return __APP_VERSION__;
  try {
    if (typeof chrome !== 'undefined' && chrome.runtime?.getManifest) {
      return chrome.runtime.getManifest().version;
    }
  } catch {
    // not running as an extension
  }
  return __APP_VERSION__;
}
