// The note by which its writer takes notes back (NIP-09), for the tests of the relays and of what stands in for
// them: the app takes none back.

import { schnorr } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import type { Note } from '../services/nostr/note';

export const DELETION = 5;

/** The note by which its writer takes `notes` back. Publish it: the relays that take it drop them, and every other
 *  note of their names dated no later than it, and take none of those again. One of such a name dated after it is
 *  taken: in the deletion's own second it is not. Only the writer's own: another's cannot be taken back. */
export function deletionNote(notes: readonly Note[], secretKey: Uint8Array): Note {
  const pubkey = bytesToHex(schnorr.getPublicKey(secretKey));
  if (notes.some((note) => note.pubkey !== pubkey)) throw new Error('only its writer can take a note back');
  const tags = notes.flatMap((note) => [
    ['a', `${note.kind}:${pubkey}:${note.tags.find((tag) => tag[0] === 'd')?.[1] ?? ''}`],
    ['e', note.id],
  ]);
  // No earlier than what it takes back: by its `a` tag a relay drops only what is not later (NIP-09).
  const created_at = Math.max(Math.floor(Date.now() / 1000), ...notes.map((note) => note.created_at));
  const id = bytesToHex(sha256(utf8ToBytes(JSON.stringify([0, pubkey, created_at, DELETION, tags, '']))));
  return { id, pubkey, created_at, kind: DELETION, tags, content: '', sig: bytesToHex(schnorr.sign(id, secretKey)) };
}
