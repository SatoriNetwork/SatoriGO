// scrypt holds the page for as long as it runs, measured on a computer at half a second, and at 3 s with it
// slowed to a sixth of its speed: the turn it says it gives the page (@noble/hashes, nextTick) is an empty
// function, so what was set just before, a spinner or a button greyed, is not drawn until it ends. Every
// password key is derived here, after that draw.

import { scryptAsync } from '@noble/hashes/scrypt';
import { onceDrawn } from '../onceDrawn';

// The timers as they were when this file was loaded: a test's stopped clock, put on later, holds nothing up.
const realSetTimeout = setTimeout;
const realClearTimeout = clearTimeout;

/** The most a draw is waited for. A page that draws has done so in a few tens of ms; one that says it is
 *  visible and gives no frame must still open its wallet. */
const MOST_MS = 250;

/** Once what the page shows is drawn, or at once where nothing will be: no page, or a hidden one. */
function drawn(): Promise<void> {
  if (typeof document === 'undefined' || document.visibilityState !== 'visible') return Promise.resolve();
  return new Promise((done) => {
    const go = () => {
      realClearTimeout(limit);
      document.removeEventListener('visibilitychange', go);
      done();
    };
    const limit = realSetTimeout(go, MOST_MS);
    // The page was visible: a change is the app being put away.
    document.addEventListener('visibilitychange', go);
    onceDrawn(go);
  });
}

/** scryptAsync, begun once the page has drawn what it shows meanwhile. The bytes stay the caller's to zero. */
export async function scryptDrawn(...args: Parameters<typeof scryptAsync>): ReturnType<typeof scryptAsync> {
  await drawn();
  return scryptAsync(...args);
}
