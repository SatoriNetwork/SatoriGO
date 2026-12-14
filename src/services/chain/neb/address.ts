// NEB addresses (design docs/design/neb-engine.md §3, §5).
//
//   type 1: bech32m("neb", lock_data)            62 characters   lock_data = BLAKE3(Ed25519 public key)
//   type 3: bech32m("neb", 0x03 || lock_data)    63 characters, starts neb1q   (post-quantum key lock)
//
// Lock type 2 (multisig) has no address. Decoding is bech32m ONLY: a string
// with a valid bech32 (BIP-173) checksum is refused, so a typo-tolerant or
// wrong-variant encoder cannot produce something we would pay.

import { bech32, bech32m } from '@scure/base';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';

export const NEB_ADDRESS_PREFIX = 'neb';
const MAX_LENGTH = 90;
const CHARSET_RE = /^[qpzry9x8gf2tvdw0s3jn54khce6mua7l]+$/;
const HEX64_RE = /^[0-9a-f]{64}$/;

export type NebLockType = 1 | 3;
export interface NebDestination {
  lockType: NebLockType;
  lockData: Uint8Array;
}

export type NebAddressErrorCode = 'prefix' | 'checksum' | 'length' | 'case' | 'format';

export class NebAddressError extends Error {
  readonly code: NebAddressErrorCode;
  constructor(code: NebAddressErrorCode, message: string) {
    super(message);
    this.name = 'NebAddressError';
    this.code = code;
  }
}

export function encodeNebAddress(lockData: Uint8Array, lockType: NebLockType = 1): string {
  if (!(lockData instanceof Uint8Array) || lockData.length !== 32) throw new NebAddressError('length', 'neb: lock data must be 32 bytes');
  let payload: Uint8Array;
  if (lockType === 1) payload = lockData;
  else if (lockType === 3) {
    payload = new Uint8Array(33);
    payload[0] = 3;
    payload.set(lockData, 1);
  } else throw new NebAddressError('format', 'neb: only lock types 1 and 3 have an address');
  return bech32m.encode(NEB_ADDRESS_PREFIX, bech32m.toWords(payload), MAX_LENGTH);
}

/** Address to { lockType, lockData }. Throws NebAddressError; never guesses. Surrounding whitespace is trimmed. */
export function decodeNebAddress(address: string): NebDestination {
  if (typeof address !== 'string') throw new NebAddressError('format', 'This is not a NEB address.');
  const text = address.trim();
  if (text === '') throw new NebAddressError('format', 'Enter a NEB address.');
  if (text.length > MAX_LENGTH) throw new NebAddressError('length', 'This address is too long to be a NEB address.');
  const lower = text.toLowerCase();
  if (text !== lower && text !== text.toUpperCase()) {
    throw new NebAddressError('case', 'This address mixes upper and lower case letters, so it is not valid.');
  }
  const sep = lower.lastIndexOf('1');
  if (sep < 1) throw new NebAddressError('format', 'This is not a NEB address.');
  if (lower.slice(0, sep) !== NEB_ADDRESS_PREFIX) throw new NebAddressError('prefix', 'This is not a NEB address: it must start with neb1.');
  const data = lower.slice(sep + 1);
  if (data.length < 6 || !CHARSET_RE.test(data)) throw new NebAddressError('format', 'This address has characters a NEB address cannot contain.');

  let words: number[];
  try {
    words = Array.from(bech32m.decode(lower as `${string}1${string}`, MAX_LENGTH).words);
  } catch {
    let isBech32 = false;
    try {
      bech32.decode(lower as `${string}1${string}`, MAX_LENGTH);
      isBech32 = true;
    } catch {
      /* not bech32 either */
    }
    throw new NebAddressError(
      'checksum',
      isBech32
        ? 'This address uses the older bech32 checksum, which NEB does not use. Check the address.'
        : 'This address has a typo: its checksum does not match. Check the address.',
    );
  }

  let payload: Uint8Array;
  try {
    payload = bech32m.fromWords(words);
  } catch {
    throw new NebAddressError('format', 'This is not a valid NEB address.');
  }
  if (payload.length === 32) return { lockType: 1, lockData: Uint8Array.from(payload) };
  if (payload.length === 33) {
    if (payload[0] !== 3) throw new NebAddressError('format', 'This NEB address is of a kind this wallet does not know.');
    return { lockType: 3, lockData: Uint8Array.from(payload.subarray(1)) };
  }
  throw new NebAddressError('length', 'This address has the wrong length for a NEB address.');
}

export function isValidNebAddress(address: string): boolean {
  try {
    decodeNebAddress(address);
    return true;
  } catch {
    return false;
  }
}

/** Display address of an output's lock; null for type 2 (multisig has no address), unknown types and malformed lock data. */
export function nebAddressOfLockHex(lockHex: string, lockType: number): string | null {
  if (typeof lockHex !== 'string') return null;
  const hex = lockHex.toLowerCase();
  if (!HEX64_RE.test(hex)) return null;
  if (lockType !== 1 && lockType !== 3) return null;
  return encodeNebAddress(hexToBytes(hex), lockType);
}

/** Lock data to 64 hex (convenience for callers that key by lock). */
export function nebLockHex(lockData: Uint8Array): string {
  return bytesToHex(lockData);
}
