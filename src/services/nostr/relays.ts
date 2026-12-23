// Several relays, written to and read from as one. Each is a stranger: it may be down, never answer,
// answer late, flood, or serve junk. Only notes that verify come out of a read, the newest of one
// writer under one `d`, and every call ends.

import type { Kind } from './kinds';
import type { Note } from './note';

/** Ours. Used with the network's own list, and alone when Central does not answer. */
export const BUILT_IN_RELAYS: readonly string[] = ['wss://relay.satorinet.io', 'wss://nostr.satorinet.io'];

/** Ours and the network's own list (Central's), only those a phone can open. Never throws. */
export async function relayList(): Promise<string[]> {
  throw new Error('not built yet');
}

export interface RelayOptions {
  /** In place of [relayList]. */
  relays?: readonly string[];
  /** How long a relay has to answer before it is left behind. */
  timeoutMs?: number;
}

/** Writes notes to every relay. Resolves when each note was taken by at least one. Throws a
 *  NostrError: `unreachable` when no relay answered for a note, `refused` when those that answered
 *  would not have it (one that has a newer note under the same name among them). */
export async function publish(notes: readonly Note[], options?: RelayOptions): Promise<void> {
  throw new Error(`not built yet: ${notes.length} ${options?.timeoutMs}`);
}

/** Which notes: of these kinds, to any of `to`, from any of `from` (both given: both hold). At least
 *  one of the two is given. Keys are 66 or 64 hex. Anyone can write to anyone: name in `from` the
 *  writers that are known, so that a stranger's notes cannot crowd theirs out. */
export interface Query {
  kinds: readonly Kind[];
  to?: readonly string[];
  from?: readonly string[];
}

/** The notes that verify, one per writer and `d` (the newest), newest first, without those their
 *  writer took back. Throws `unreachable` when no relay answered at all: an empty list means a relay
 *  answered, not that the note never was (a relay loses notes, or never had them). */
export async function readNotes(query: Query, options?: RelayOptions): Promise<Note[]> {
  throw new Error(`not built yet: ${query.kinds.length} ${options?.timeoutMs}`);
}

/** A note that waits for a key, without what it says. */
export interface Waiting {
  kind: Kind;
  /** Who wrote it: 64 hex, as [nameOnRelays] gives a script's key. */
  writer: string;
  /** Seconds. */
  at: number;
}

/** What waits for these keys (66 or 64 hex), read by public key alone, with no secret: for the page
 *  that only says that something waits. Throws as [readNotes]. */
export async function waitingFor(keys: readonly string[], options?: RelayOptions): Promise<Waiting[]> {
  throw new Error(`not built yet: ${keys.length} ${options?.timeoutMs}`);
}
