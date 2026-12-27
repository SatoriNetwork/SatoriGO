// What the chain's part asks of the site's src/pwa/handoff.js, which shares work with a browser's service worker. The
// app has none (createBase's `sw` is null), so this is what the site's does where there are no Web Locks.

/** fn() at once: one JavaScript runtime sends the batch. */
export const withBatchLock = (fn) => fn();

/** No worker sent a batch of its own: nothing to take over. */
export const adopt = async () => false;
