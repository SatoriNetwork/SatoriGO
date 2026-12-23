import { useEffect, useRef, type FocusEvent } from 'react';
import { isNativeShell } from '../../platform/shell';

/** THE PHONE'S KEYBOARD covers the lower half of the screen. What this is spread on (a field and the line under
 *  it) is kept in view while typed in: at the focus, and again each time the page's room changes as the keys come
 *  up. In the extension it moves nothing. */
export function useTypedInView() {
  const typedIn = useRef<HTMLElement | null>(null);
  // Optional call: jsdom (unit tests) has no scrollIntoView.
  const show = () => typedIn.current?.scrollIntoView?.({ block: 'center' });
  useEffect(() => {
    // It reads a ref alone, so the first render's function serves for as long as the screen is up.
    const rooms = [window, window.visualViewport];
    rooms.forEach((room) => room?.addEventListener('resize', show));
    return () => rooms.forEach((room) => room?.removeEventListener('resize', show));
  }, []);
  return {
    onFocus: (e: FocusEvent<HTMLDivElement>) => {
      // The field's focus, never its eye's: scrolled then, the eye moves from under the finger and the press is lost.
      if (!(e.target instanceof HTMLInputElement)) return;
      typedIn.current = isNativeShell() ? e.currentTarget : null;
      show();
    },
    onBlur: () => {
      typedIn.current = null;
    },
  };
}
