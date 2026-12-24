// What the stores of shared wallets have in common: how one write to storage waits for the one before, how a sent
// transaction is followed, and what a failure says.

import type { EvmRpcUnavailableError } from '../services/chain/evm/rpc';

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

export const UNREAD = 'The shared wallet could not be read from the network. Check your connection and try again.';
export const CHANGED = 'Something changed since this was drawn. Check it again.';

/** What a person is told of a failure. A node that did not answer is said in plain words: the node client's own words
 *  for it carry its servers' addresses. `evm` is the engine as the store has loaded it, null before it has. */
export function failureWords(
  err: unknown,
  evm: { EvmRpcUnavailableError: typeof EvmRpcUnavailableError } | null,
  network: string | undefined,
): string {
  if (evm && err instanceof evm.EvmRpcUnavailableError) {
    return `${network ?? 'The network'} could not be reached. Check your connection and try again.`;
  }
  return messageOf(err);
}
