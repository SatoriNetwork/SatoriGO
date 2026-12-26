// Which files under public/ a build leaves out. vite copies public/ into every
// output, so a build removes again what it does not use.

// What only an extension uses: its content script and the two providers it
// puts into the pages a person visits.
const EXTENSION_FILES = ['content.js', 'inpage.js', 'inpage-evm.js'];
// What the Android app puts into the one page it shows in a web view of its
// own: the extension's EVM provider, a relay that stands where the content
// script stands, and what sets that page up in the app.
const ANDROID_PAGE_FILES = ['inpage-evm.js', 'satori-page-daily.js', 'satori-page-relay.js', 'satori-page-setup.js'];

/** The files under public/ that a build for `target` does not use. */
export function unusedPublicFiles(target) {
  const used = target === 'android' ? ANDROID_PAGE_FILES : target === 'ios' ? [] : EXTENSION_FILES;
  return [...new Set([...EXTENSION_FILES, ...ANDROID_PAGE_FILES])].filter((f) => !used.includes(f));
}
