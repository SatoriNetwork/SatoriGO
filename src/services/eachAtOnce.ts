// The same work on many things with only a few of them out at once: what a server is asked a few at a time. And work the
// phone does itself on many things, with the page answering in between.

/** Runs `work` on each of `items`, started in their order, no more than `atOnce` out at a time. Done when all are.
 *  The first that fails fails the whole, and no more are started. */
export async function eachAtOnce<T>(items: Iterable<T>, atOnce: number, work: (item: T) => Promise<unknown>): Promise<void> {
  const queue = [...items];
  let failed = false;
  const next = async () => {
    while (!failed && queue.length) {
      try {
        await work(queue.shift()!);
      } catch (err) {
        failed = true;
        throw err;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(atOnce, queue.length) }, next));
}

/** How long the page may stand still at a stretch, in ms. */
const STRETCH = 30;

/** For work on many things one after another: awaited before each, it lets the page answer when the work has gone on for a
 *  moment since it last did. */
export function paced(): () => Promise<void> {
  let since = performance.now();
  return async () => {
    if (performance.now() - since < STRETCH) return;
    await new Promise((done) => setTimeout(done, 0));
    since = performance.now();
  };
}
