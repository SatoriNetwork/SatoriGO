// The filters a read asks relays by. In a file of its own so that the relays in memory, which tests put in place of
// relays.ts, ask by the same.

import type { Kind } from './kinds';
import { nameOnRelays } from './note';
import type { Filter } from './relay';

/** The most keys one filter names, and the most notes it asks for. */
const PART = 500;

/** The most notes one question names. Each is a filter of its own: many relays take ten to a question, ours 200. The
 *  answer to so many is far under what a call takes (8 MB, and a note is 64 KB at most). */
export const NAMED_AT_ONCE = 10;

/** One record's note: by its writer, and the name it goes by (`d`, note.ts recordName). */
export interface NamedNote {
  from: string;
  d: string;
}

/** Which notes: of these kinds, to any of `to`, from any of `from` (both given: both hold). At least
 *  one of the two is given. Keys are 66 or 64 hex. Anyone can write to anyone: name in `from` the
 *  writers that are known, so that a stranger's notes cannot crowd theirs out. */
export interface Query {
  kinds: readonly Kind[];
  to?: readonly string[];
  from?: readonly string[];
  /** In place of `from`: these notes, [NAMED_AT_ONCE] at most, all asked for in one question. */
  named?: readonly NamedNote[];
}

/** The keys' names on the relays, at most [PART] to a list; no list at all for no keys. */
function inParts(keys: readonly string[]): string[][] {
  const names = [...new Set(keys.map(nameOnRelays))];
  return Array.from({ length: Math.ceil(names.length / PART) }, (_, i) => names.slice(i * PART, (i + 1) * PART));
}

/** One filter a request, and those of `named` one request together; none when a list given is empty, which no note fits. */
export function filtersOf({ kinds, to, from, named }: Query): Filter[] {
  if (!to && !from) throw new Error('a read names who the notes are to, or who wrote them');
  // Its writer and its name in one filter each: one filter with the writers in one list and the names in another takes a
  // note of any of them under any name, and a relay looks at every `d` of a note while it keeps it by the first. So
  // only its own writer can put a note where one is looked for. A relay holds one of a name: more is not asked for.
  if (named) return named.map(({ from, d }) => ({ kinds, limit: 1, ...(to && { '#p': to.map(nameOnRelays) }), authors: [nameOnRelays(from)], '#d': [d] }));
  return (to ? inParts(to) : [undefined]).flatMap((readers) =>
    (from ? inParts(from) : [undefined]).map((writers) => ({
      kinds,
      limit: PART,
      ...(readers && { '#p': readers }),
      ...(writers && { authors: writers }),
    })),
  );
}
