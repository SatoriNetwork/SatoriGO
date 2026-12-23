// NIP-44 version 2 (nostr-protocol/nips, 44.md): what is said between two keys, sealed so that only
// the two can open it. A note is sealed and opened through note.ts; these are its parts.
//
// A key of another is given as the 33-byte key of a script (66 hex) or its 32-byte x (64 hex): both
// name the same key on the relays.

import { chacha20 } from '@noble/ciphers/chacha';
import { equalBytes } from '@noble/curves/abstract/utils';
import { secp256k1 } from '@noble/curves/secp256k1';
import { expand, extract } from '@noble/hashes/hkdf';
import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import { concatBytes, randomBytes, utf8ToBytes } from '@noble/hashes/utils';
import { base64 } from '@scure/base';

const VERSION = 2;

// The standard lets each user of it set its own most. Ours is what its 2-byte length can say, more
// than any note here holds, so its 6-byte length is never written, and a payload with one is refused.
const MAX_TEXT_BYTES = 65_535;
/** Version, nonce, the longest padded text, MAC, in base64. */
const MAX_PAYLOAD_CHARS = 4 * Math.ceil((1 + 32 + 2 + 65_536 + 32) / 3);

/** The one key two keys share: mine with theirs is theirs with mine. */
export function conversationKey(secretKey: Uint8Array, theirKey: string): Uint8Array {
  // An x alone is the point with even y (BIP340). Either y gives the shared point the same x.
  const point = theirKey.length === 64 ? `02${theirKey}` : theirKey;
  const sharedX = secp256k1.getSharedSecret(secretKey, point).subarray(1);
  return extract(sha256, sharedX, 'nip44-v2');
}

/** The keys of one payload, from the conversation key and the payload's nonce. */
export function messageKeys(key: Uint8Array, nonce: Uint8Array) {
  if (key.length !== 32) throw new Error('nip44: invalid conversation key length');
  if (nonce.length !== 32) throw new Error('nip44: invalid nonce length');
  const keys = expand(sha256, key, nonce, 76);
  return { chachaKey: keys.subarray(0, 32), chachaNonce: keys.subarray(32, 44), hmacKey: keys.subarray(44, 76) };
}

/** The length a text of `length` bytes is padded to. */
export function calcPaddedLen(length: number): number {
  if (length <= 32) return 32;
  const nextPower = 1 << (Math.floor(Math.log2(length - 1)) + 1);
  const chunk = nextPower <= 256 ? 32 : nextPower / 8;
  return chunk * (Math.floor((length - 1) / chunk) + 1);
}

/** Its length in 2 bytes, the text, then zeros. */
function pad(plaintext: string): Uint8Array {
  const text = utf8ToBytes(plaintext);
  if (text.length < 1 || text.length > MAX_TEXT_BYTES) throw new Error('nip44: invalid plaintext length');
  const padded = new Uint8Array(2 + calcPaddedLen(text.length));
  padded.set([text.length >> 8, text.length & 0xff]);
  padded.set(text, 2);
  return padded;
}

function unpad(padded: Uint8Array): string {
  const length = (padded[0] << 8) | padded[1];
  const text = padded.subarray(2, 2 + length);
  if (length === 0 || text.length !== length || padded.length !== 2 + calcPaddedLen(length)) {
    throw new Error('nip44: invalid padding');
  }
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(text);
}

function decodePayload(payload: string) {
  // '#' is kept for a later encoding that is not base64.
  if (payload.length === 0 || payload[0] === '#') throw new Error('nip44: unknown version');
  if (payload.length < 132 || payload.length > MAX_PAYLOAD_CHARS) throw new Error('nip44: invalid payload size');
  const data = base64.decode(payload);
  if (data.length < 99) throw new Error('nip44: invalid data size');
  if (data[0] !== VERSION) throw new Error(`nip44: unknown version ${data[0]}`);
  return { nonce: data.subarray(1, 33), sealed: data.subarray(33, -32), mac: data.subarray(-32) };
}

const macOf = (hmacKey: Uint8Array, nonce: Uint8Array, sealed: Uint8Array) => hmac(sha256, hmacKey, concatBytes(nonce, sealed));

/** The NIP-44 payload of a text. `nonce` is 32 random bytes, given only to test the vectors. */
export function encrypt(plaintext: string, key: Uint8Array, nonce: Uint8Array = randomBytes(32)): string {
  const { chachaKey, chachaNonce, hmacKey } = messageKeys(key, nonce);
  const sealed = chacha20(chachaKey, chachaNonce, pad(plaintext));
  return base64.encode(concatBytes(Uint8Array.of(VERSION), nonce, sealed, macOf(hmacKey, nonce, sealed)));
}

/** The text of a payload. Throws on one that was not made with this key, or was changed. */
export function decrypt(payload: string, key: Uint8Array): string {
  const { nonce, sealed, mac } = decodePayload(payload);
  const { chachaKey, chachaNonce, hmacKey } = messageKeys(key, nonce);
  if (!equalBytes(macOf(hmacKey, nonce, sealed), mac)) throw new Error('nip44: invalid MAC');
  return unpad(chacha20(chachaKey, chachaNonce, sealed));
}
