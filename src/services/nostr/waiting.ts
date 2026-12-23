// What waits, of the notes read for some keys: told from what stands in the clear, with no secret. In a file of its
// own so that the relays in memory, which tests put in place of relays.ts, keep the same rule.

import type { Kind } from './kinds';
import { nameOnRelays, type Note } from './note';

/** A note that waits for a key, without what it says. */
export interface Waiting {
  kind: Kind;
  /** Who wrote it: 64 hex, as [nameOnRelays] gives a script's key. */
  writer: string;
  /** Seconds. */
  at: number;
  /** Its `d` tag: the same each time its writer writes this thing to this key again. A stranger may
   *  write one of any length, or none (`''`). */
  d: string;
}

/** The things among `notes`, newest first, that wait for `keys` (66 or 64 hex): each told once, by its
 *  newest note, one thing being of one kind, from one writer, under one `d`. What these keys wrote
 *  themselves does not wait. */
export function waitingFrom(notes: readonly Note[], keys: readonly string[]): Waiting[] {
  const mine = new Set(keys.map(nameOnRelays));
  const things = new Map<string, Waiting>();
  // Newest first: the first of a thing is the one told.
  for (const { kind, pubkey, created_at, tags } of notes) {
    const d = tags.find(([name]) => name === 'd')?.[1] ?? '';
    const thing = `${kind}:${pubkey}:${d}`;
    if (!mine.has(pubkey) && !things.has(thing)) things.set(thing, { kind: kind as Kind, writer: pubkey, at: created_at, d });
  }
  return [...things.values()];
}
