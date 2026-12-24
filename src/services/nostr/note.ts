// The notes (NIP-01 events) this wallet writes on Nostr relays, and reads from them.
//
// An Evrmore or Ravencoin key is on Nostr's own curve: the 33-byte key in a script is, by its 32-byte
// x, its holder's name on the relays, and a note's signature proves that holder wrote it.
//
// What a note of these kinds says is always sealed (seal.ts) from its writer to one other key: there
// is no way here to sign one with its content in the clear. No key is kept: a note is signed with a
// key handed in for that one call.

import { schnorr } from '@noble/curves/secp256k1';
import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import { NostrError } from './errors';
import type { Kind } from './kinds';
import { conversationKey, decrypt, encrypt } from './seal';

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

/** A key of the open wallet, handed in for the one call and kept nowhere. */
export interface Mine {
  publicKey: Uint8Array;
  privateKey: Uint8Array;
}

/** DER at its longest, then the hash type: what a signature not yet made is counted as, to see that a note will take it. */
export const LONGEST_SIGNATURE = '00'.repeat(73);

const now = () => Math.floor(Date.now() / 1000);
const sizeOf = (note: Note) => utf8ToBytes(JSON.stringify(note)).length;
/** NIP-01: the hash of what the note says, and of who says it. */
const idOf = ({ pubkey, created_at, kind, tags, content }: Omit<Note, 'id' | 'sig'>) =>
  bytesToHex(sha256(utf8ToBytes(JSON.stringify([0, pubkey, created_at, kind, tags, content]))));
const writerOf = (secretKey: Uint8Array) => bytesToHex(schnorr.getPublicKey(secretKey));
const tagsNamed = (note: Note, name: string) => note.tags.filter((tag) => tag[0] === name);

/** A note with its id and signature; not made when over [MAX_NOTE_BYTES]. */
function signed(says: Pick<Note, 'created_at' | 'kind' | 'tags' | 'content'>, secretKey: Uint8Array): Note {
  const unsigned = { pubkey: writerOf(secretKey), ...says };
  const id = idOf(unsigned);
  const note = { id, ...unsigned, sig: bytesToHex(schnorr.sign(id, secretKey)) };
  if (sizeOf(note) > MAX_NOTE_BYTES) throw new NostrError('too-large');
  return note;
}

/** A key's name on the relays (64 hex), from the 33-byte key of a script (66 hex) or that name. */
export function nameOnRelays(publicKey: string): string {
  const name = /^(?:0[23])?([0-9a-f]{64})$/.exec(publicKey.toLowerCase())?.[1];
  if (!name) throw new Error('not a public key');
  return name;
}

const HEX_32 = /^[0-9a-f]{64}$/;
const HEX_64 = /^[0-9a-f]{128}$/;
const isHex = (value: unknown, shape: RegExp): value is string => typeof value === 'string' && shape.test(value);
const isWhole = (value: unknown): value is number => Number.isSafeInteger(value);
const isSeconds = (value: unknown): value is number => isWhole(value) && value >= 0;
const isTags = (value: unknown): value is string[][] =>
  Array.isArray(value) && value.every((tag) => Array.isArray(tag) && tag.every((part) => typeof part === 'string'));

/** A note from a relay, or null: not the shape of one, over [MAX_NOTE_BYTES], its id not its hash,
 *  or its signature not its writer's. Its time is not held against this phone's clock: a phone that is
 *  behind would lose every new note, and say nothing.
 *
 *  `passed` holds, by id, the notes of one read whose signature passed, and is added to: several relays give the
 *  same ones, and a signature costs time. A note that hashes to one of those ids says what that one says, and that
 *  one is given, with the signature that passed. Keep it for one read and no longer. */
export function readNote(value: unknown, passed?: Map<string, Note>): Note | null {
  try {
    // Each field is taken once: what is checked is what is returned.
    const { id, pubkey, created_at, kind, tags, content, sig } = value as Record<keyof Note, unknown>;
    if (!isHex(id, HEX_32) || !isHex(pubkey, HEX_32) || !isHex(sig, HEX_64)) return null;
    if (!isSeconds(created_at) || !isWhole(kind) || typeof content !== 'string' || !isTags(tags)) return null;
    const note = { id, pubkey, created_at, kind, tags, content, sig };
    // Size first: what is over it is neither hashed nor verified.
    if (sizeOf(note) > MAX_NOTE_BYTES) return null;
    if (idOf(note) !== id) return null;
    // Looked up only now: a relay can write any id on any text.
    const had = passed?.get(id);
    if (had) return had;
    if (!schnorr.verify(sig, id, pubkey)) return null;
    passed?.set(id, note);
    return note;
  } catch {
    // Junk of any shape is no note.
    return null;
  }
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
  /** The note's `created_at`, in seconds, when the caller has fixed it: used as it is. Left out: now. */
  at?: number;
}

/** The name (`d`) a record's note goes by on the relays, from the key its writer and its reader share: either of the two
 *  can make it, and nobody else. By kind too: a payment, a signature on it and a no to it go by one name, and none may
 *  replace another. */
export const recordName = (shared: Uint8Array, kind: Kind, name: string): string => bytesToHex(hmac(sha256, shared, utf8ToBytes(`d:${kind}:${name}`)));

/** The note that says `content` to `to`, signed by the holder of `secretKey`. */
export function sealNote(draft: Draft, secretKey: Uint8Array): Note {
  const { kind, name, content, at = now() } = draft;
  if (!isSeconds(at)) throw new Error('a note is dated in a whole number of seconds');
  // A text as long as a whole note fits in none, and seal.ts takes none so long.
  if (utf8ToBytes(content).length >= MAX_NOTE_BYTES) throw new NostrError('too-large');
  const to = nameOnRelays(draft.to);
  const key = conversationKey(secretKey, to);
  return signed({ created_at: at, kind, tags: [['d', recordName(key, kind, name)], ['p', to]], content: encrypt(content, key) }, secretKey);
}

/** The key `secretKey` shares with each other one, by its key or its name, worked out once: that costs more than all else
 *  in opening a note. They are secrets: make one for one read of notes and keep it no longer. */
export function sharedKeys(secretKey: Uint8Array): (other: string) => Uint8Array {
  const had = new Map<string, Uint8Array>();
  return (other) => {
    const name = nameOnRelays(other);
    let key = had.get(name);
    if (!key) had.set(name, (key = conversationKey(secretKey, name)));
    return key;
  };
}

/**
 * What opens notes for the holder of `secretKey`, as their writer or as the one they are to. It gives what a note says,
 * or null when it is neither's, or what it holds does not open. Takes notes that [readNote] has passed. Our name is
 * worked out once, and so are the keys it opens by, which it holds: make one for one read of notes too.
 */
export function noteOpener(secretKey: Uint8Array, shared = sharedKeys(secretKey)): (note: Note) => string | null {
  const mine = writerOf(secretKey);
  return (note) => {
    const to = tagsNamed(note, 'p');
    if (to.length !== 1) return null;
    const reader = to[0][1];
    // The other of the two: the one it is to when the note is mine, its writer when it is to me.
    const other = note.pubkey === mine ? reader : reader === mine ? note.pubkey : null;
    if (!other) return null;
    try {
      return decrypt(note.content, shared(other));
    } catch {
      return null;
    }
  };
}

/** What one note says, for the holder of `secretKey`. For many, [noteOpener]. */
export const openNote = (note: Note, secretKey: Uint8Array): string | null => noteOpener(secretKey)(note);
