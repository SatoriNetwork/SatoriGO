// The filters a read asks relays by. In a file of its own so that the relays in memory, which tests put in place of
// relays.ts, ask by the same.

import type { Kind } from './kinds';
import { nameOnRelays } from './note';
import type { Filter } from './relay';

/** The most keys one filter names, and the most notes it asks for. */
const PART = 500;

/** Which notes: of these kinds, to any of `to`, from any of `from` (both given: both hold). At least
 *  one of the two is given. Keys are 66 or 64 hex. Anyone can write to anyone: name in `from` the
 *  writers that are known, so that a stranger's notes cannot crowd theirs out. */
export interface Query {
  kinds: readonly Kind[];
  to?: readonly string[];
  from?: readonly string[];
}

/** The keys' names on the relays, at most [PART] to a list; no list at all for no keys. */
function inParts(keys: readonly string[]): string[][] {
  const names = [...new Set(keys.map(nameOnRelays))];
  return Array.from({ length: Math.ceil(names.length / PART) }, (_, i) => names.slice(i * PART, (i + 1) * PART));
}

/** One filter a request; none when a list given is empty, which no note fits. */
export function filtersOf({ kinds, to, from }: Query): Filter[] {
  if (!to && !from) throw new Error('a read names who the notes are to, or who wrote them');
  return (to ? inParts(to) : [undefined]).flatMap((readers) =>
    (from ? inParts(from) : [undefined]).map((writers) => ({
      kinds,
      limit: PART,
      ...(readers && { '#p': readers }),
      ...(writers && { authors: writers }),
    })),
  );
}
