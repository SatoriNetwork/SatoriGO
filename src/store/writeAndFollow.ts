// What the stores of shared wallets have in common: how one write to storage waits for the one before, how a sent
// transaction is followed, and what a failure says.

/** A queue of one store's writes, each begun when the one before has ended, so that it reads what that one wrote. */
export function writeQueue(): <T>(write: () => Promise<T>) => Promise<T> {
  let writing: Promise<unknown> = Promise.resolve();
  return (write) => {
    const done = writing.then(write);
    writing = done.catch(() => undefined);
    return done;
  };
}

/** How often a sent transaction is looked at, and for how long after it was sent. */
export const FOLLOW_EVERY_MS = 3_000;
export const FOLLOW_FOR_MS = 5 * 60_000;

export const messageOf = (err: unknown) => (err instanceof Error && err.message ? err.message : String(err));
