// The phone apps' launch animation, drawn natively over the page, leaves once the page has said that a screen
// is drawn (`NativeLaunch`, platform/types.ts).

import { nativeLaunch } from '#platform-native';

/** Says it, once what was just rendered is on the screen: the second frame from now. */
export function readyOnceDrawn(): void {
  requestAnimationFrame(() => requestAnimationFrame(() => nativeLaunch.ready()));
}
