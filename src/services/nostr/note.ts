// The notes (NIP-01 events) this wallet writes on Nostr relays, and reads from them.
//
// An Evrmore or Ravencoin key is on Nostr's own curve: the 33-byte key in a script is, by its 32-byte
// x, its holder's name on the relays, and a note's signature proves that holder wrote it.
//
// What a note of these kinds says is always sealed (seal.ts) from its writer to one other key: there
// is no way here to sign one with its content in the clear. No key is kept: a note is signed with a
// key handed in for that one call.

import type { Kind } from './kinds';

/** A signed event, as relays carry it. `pubkey` is its writer's name: 32 bytes, hex. */
export interface Note {
  id: string;
  pubkey: string;
  /** Seconds. */
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
  sig: string;
}

/** The most a note may take, as JSON in UTF-8: what our relays take. */
export const MAX_NOTE_BYTES = 65_536;

/** A key's name on the relays (64 hex), from the 33-byte key of a script (66 hex) or that name. */
export function nameOnRelays(publicKey: string): string {
  throw new Error(`not built yet: ${publicKey}`);
}

/** A note from a relay, or null: not the shape of one, over [MAX_NOTE_BYTES], its id not its hash,
 *  its signature not its writer's, or its time more than 15 minutes ahead. */
export function readNote(value: unknown): Note | null {
  throw new Error(`not built yet: ${typeof value}`);
}

export interface Draft {
  kind: Kind;
  /** What the record is, the same each time it is written again: a channel's address, a payment's
   *  id. A relay keeps the newest note of one writer under one name to one key. It does not stand
   *  on the note in the clear: the `d` tag is a hash that only writer and reader can make. So what
   *  the reader needs of it belongs in `content`. */
  name: string;
  /** Who it is for, and can open it: 66 or 64 hex. One note is for one key; for several members,
   *  seal one each. A writer that wants to read its own again seals one to itself. */
  to: string;
  /** The text to seal. A note over [MAX_NOTE_BYTES] is not made (`too-large`): about 40,000 bytes of
   *  text is the most. */
  content: string;
  /** The `created_at` of the note this replaces, when the caller has it: the new one is later, so
   *  that relays take it even from a phone whose clock is behind. */
  after?: number;
}

/** The note that says `content` to `to`, signed by the holder of `secretKey`. */
export function sealNote(draft: Draft, secretKey: Uint8Array): Note {
  throw new Error(`not built yet: ${draft.kind} ${secretKey.length}`);
}

/** What a note says, for the holder of `secretKey` as its writer or as the one it is to; null when it
 *  is neither's, or what it holds does not open. Takes a note that [readNote] has passed. */
export function openNote(note: Note, secretKey: Uint8Array): string | null {
  throw new Error(`not built yet: ${note.id} ${secretKey.length}`);
}

/** The note by which its writer takes `notes` back (NIP-09). Publish it: relays drop them, and reads
 *  here leave them out. Only the writer's own: another's cannot be taken back. */
export function deletionNote(notes: readonly Note[], secretKey: Uint8Array): Note {
  throw new Error(`not built yet: ${notes.length} ${secretKey.length}`);
}
