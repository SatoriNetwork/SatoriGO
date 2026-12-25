// The phone apps' launch animation, drawn natively over the page, leaves once the page has said that a screen
// is drawn (`NativeLaunch`, platform/types.ts).

import { nativeLaunch } from '#platform-native';
import { onceDrawn } from './onceDrawn';

/** Says it, once what was just rendered is on the screen. */
export function readyOnceDrawn(): void {
  onceDrawn(() => nativeLaunch.ready());
}
