// Which files under public/ a build leaves out. vite copies public/ into every
// output, so a build removes again what it does not use.

// What only an extension uses: its content script and the two providers it
// puts into the pages a person visits.
const EXTENSION_FILES = ['content.js', 'inpage.js', 'inpage-evm.js'];

/** The files under public/ that a build for `target` does not use. */
export function unusedPublicFiles(target) {
  return target === 'android' || target === 'ios' ? [...EXTENSION_FILES] : [];
}
