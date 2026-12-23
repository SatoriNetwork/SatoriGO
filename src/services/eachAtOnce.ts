// The same work on many things with only a few of them out at once: what a server is asked a few at a time.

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
