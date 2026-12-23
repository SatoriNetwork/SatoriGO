// NIP-44 version 2 (nostr-protocol/nips, 44.md): what is said between two keys, sealed so that only
// the two can open it. A note is sealed and opened through note.ts; these are its parts.
//
// A key of another is given as the 33-byte key of a script (66 hex) or its 32-byte x (64 hex): both
// name the same key on the relays.

/** The one key two keys share: mine with theirs is theirs with mine. */
export function conversationKey(secretKey: Uint8Array, theirKey: string): Uint8Array {
  throw new Error(`not built yet: ${secretKey.length} ${theirKey}`);
}

/** The NIP-44 payload of a text. `nonce` is 32 random bytes, given only to test the vectors. */
export function encrypt(plaintext: string, key: Uint8Array, nonce?: Uint8Array): string {
  throw new Error(`not built yet: ${plaintext.length} ${key.length} ${nonce?.length}`);
}

/** The text of a payload. Throws on one that was not made with this key, or was changed. */
export function decrypt(payload: string, key: Uint8Array): string {
  throw new Error(`not built yet: ${payload.length} ${key.length}`);
}
