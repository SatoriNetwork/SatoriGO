/** Autofocus the search only where a keyboard is already in hand. On a phone
 *  (coarse pointer) focusing it would throw the on-screen keyboard over the
 *  very list the user opened to look at. Never in the app: it is a phone
 *  whatever pointer it reports. Guarded: jsdom and a non-DOM context may have
 *  no matchMedia at all. */
export function prefersSearchAutofocus(): boolean {
  if (__NATIVE__) return false;
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
  return !window.matchMedia('(pointer: coarse)').matches;
}
