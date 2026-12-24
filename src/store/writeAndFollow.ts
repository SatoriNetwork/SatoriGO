// What the stores of shared wallets and payment channels have in common: how a stored list is read and changed, each
// write waiting for the one before, how a sent transaction is followed, and what a failure says.

import type { EvmRpcUnavailableError } from '../services/chain/evm/rpc';
import { getStorage } from '../services/storage';

type Queue = <T>(write: () => Promise<T>) => Promise<T>;

/** A queue of one store's writes, each begun when the one before has ended, so that it reads what that one wrote. */
export function writeQueue(): Queue {
  let writing: Promise<unknown> = Promise.resolve();
  return (write) => {
    const done = writing.then(write);
    writing = done.catch(() => undefined);
    return done;
  };
}

/** The rows of the list stored as `key` that `good` takes. Throws where the phone cannot read it: that is no empty list,
 *  and is not to be written over. */
export async function readStoredRows<T>(key: string, good: (row: T) => boolean): Promise<T[]> {
  const rows = await getStorage().get<T[]>(key);
  return Array.isArray(rows) ? rows.filter(good) : [];
}

/** Writes what `change` makes of the rows that `read` gives, in its turn. With none left nothing is written: `emptied` is
 *  done instead. */
export const changeStoredRows = <T>(inTurn: Queue, key: string, read: (key: string) => Promise<T[]>, change: (rows: T[]) => T[], emptied?: () => Promise<void>) =>
  inTurn(async () => {
    const next = change(await read(key));
    if (next.length) await getStorage().set(key, next);
    else await emptied?.();
  });

/** Every list stored as `kind`, a chain and a wallet's first public key, of any wallet and chain, for a reader with no
 *  wallet open (services/alerts). */
export async function storedLists<T>(kind: string, good: (row: T) => boolean) {
  const lists = (await getStorage().keys()).flatMap((key) => {
    const [head, chainId, firstKey] = key.split(':');
    return head === kind && firstKey ? [{ key, chainId, firstKey }] : [];
  });
  return Promise.all(lists.map(async ({ key, chainId, firstKey }) => ({ chainId, firstKey, rows: await readStoredRows(key, good) })));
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
