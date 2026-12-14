// NEB keys (design docs/design/neb-engine.md §2, §8).
//
//   seed64  = BIP39 PBKDF2(mnemonic, passphrase)
//   secret  = SLIP-0010 Ed25519 at m/44'/5129538'/account'/0'/0' (all hardened)
//   public  = Ed25519 public key of the secret (RFC 8032 §5.1.5)
//   lock    = BLAKE3(public key)                  lock type 1
//   address = bech32m("neb", lock)
//
// The derived 32 bytes ARE the Ed25519 seed, which is exactly what the
// official neb-wallet calls a secret (64 hex). Checked 2026-12-14 against the
// official wallet for the public test phrase.
//
// THE PATH CAN NEVER CHANGE AFTER RELEASE: it decides users' addresses. Coin
// type 5129538 = 0x4E4542 ("NEB"), unregistered, used by nothing else in the
// wallet.
//
// SAFETY: a NebAccount owns a COPY of its secret; zeroNebAccount() fills it
// with 0. Intermediate SLIP-0010 buffers are wiped before returning. Never log
// a secret.

import { blake3 } from '@noble/hashes/blake3';
import { hmac } from '@noble/hashes/hmac';
import { sha512 } from '@noble/hashes/sha2';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils';
import { ed25519 } from '@noble/curves/ed25519';
import { mnemonicToSeed, validateMnemonic } from '../keys';
import { encodeNebAddress } from './address';

export const NEB_COIN_TYPE = 5129538;
const HARDENED = 0x80000000;

export interface NebAccount {
  /** 32-byte Ed25519 seed. Owned by this object; zeroed by zeroNebAccount. */
  secret: Uint8Array;
  publicKey: Uint8Array;
  /** BLAKE3(publicKey): the type 1 lock data. Public. */
  lockData: Uint8Array;
  lockHex: string;
  address: string;
}

export type NebKeyErrorCode = 'format' | 'length';

export class NebKeyError extends Error {
  readonly code: NebKeyErrorCode;
  constructor(code: NebKeyErrorCode, message: string) {
    super(message);
    this.name = 'NebKeyError';
    this.code = code;
  }
}

/** The derivation path, unhardened indexes (slip10Ed25519 hardens every step). */
export function nebPath(account = 0): number[] {
  assertAccount(account);
  return [44, NEB_COIN_TYPE, account, 0, 0];
}

function assertAccount(account: number): void {
  if (!Number.isInteger(account) || account < 0 || account >= HARDENED) throw new Error('neb: account must be an integer 0 .. 2^31-1');
}

/**
 * SLIP-0010 Ed25519 private key at `path`. Ed25519 has hardened derivation
 * only: every index is hardened (an index already >= 2^31 is taken as is).
 * Returns a fresh 32-byte array; `seed` is not modified.
 */
export function slip10Ed25519(seed: Uint8Array, path: readonly number[]): Uint8Array {
  if (!(seed instanceof Uint8Array) || seed.length < 16 || seed.length > 64) throw new Error('neb: seed must be 16 to 64 bytes');
  for (const index of path) {
    if (!Number.isInteger(index) || index < 0 || index > 0xffffffff) throw new Error('neb: path index out of range');
  }
  let I = hmac(sha512, utf8ToBytes('ed25519 seed'), seed);
  try {
    for (const index of path) {
      const data = new Uint8Array(37);
      data.set(I.subarray(0, 32), 1);
      new DataView(data.buffer).setUint32(33, (index | HARDENED) >>> 0, false);
      const next = hmac(sha512, I.subarray(32), data);
      data.fill(0);
      I.fill(0);
      I = next;
    }
    return I.slice(0, 32);
  } finally {
    I.fill(0);
  }
}

/** The account's secret from a 64-byte BIP39 seed: m/44'/5129538'/account'/0'/0'. */
export function nebSecretFromSeed(seed64: Uint8Array, account = 0): Uint8Array {
  return slip10Ed25519(seed64, nebPath(account));
}

/** The account's secret from a phrase. The intermediate seed is zeroed. */
export async function nebSecretFromMnemonic(mnemonic: string, passphrase = '', account = 0): Promise<Uint8Array> {
  assertAccount(account);
  if (typeof mnemonic !== 'string' || !validateMnemonic(mnemonic)) throw new NebKeyError('format', 'neb: invalid recovery phrase');
  const seed = await mnemonicToSeed(mnemonic, passphrase);
  try {
    return nebSecretFromSeed(seed, account);
  } finally {
    seed.fill(0);
  }
}

/** Account from a 32-byte secret. The secret is COPIED; the caller still owns (and zeroes) its own buffer. */
export function nebAccountFromSecret(secret: Uint8Array): NebAccount {
  if (!(secret instanceof Uint8Array) || secret.length !== 32) throw new NebKeyError('length', 'neb: a NEB secret is 32 bytes');
  const own = Uint8Array.from(secret);
  const publicKey = ed25519.getPublicKey(own);
  const lockData = blake3(publicKey);
  return { secret: own, publicKey, lockData, lockHex: bytesToHex(lockData), address: encodeNebAddress(lockData, 1) };
}

/** The official wallet's secret format: exactly 64 hex characters (either case), surrounding whitespace trimmed. */
export function parseNebSecretHex(text: string): Uint8Array {
  if (typeof text !== 'string') throw new NebKeyError('format', 'A NEB secret is 64 hexadecimal characters.');
  const t = text.trim();
  if (!/^[0-9a-fA-F]*$/.test(t)) throw new NebKeyError('format', 'A NEB secret is 64 hexadecimal characters (0-9, a-f).');
  if (t.length !== 64) throw new NebKeyError('length', `A NEB secret is 64 hexadecimal characters; this has ${t.length}.`);
  return hexToBytes(t.toLowerCase());
}

export function nebSecretToHex(secret: Uint8Array): string {
  if (!(secret instanceof Uint8Array) || secret.length !== 32) throw new NebKeyError('length', 'neb: a NEB secret is 32 bytes');
  return bytesToHex(secret);
}

/** Fills the secret with 0. Idempotent. Public fields are left as they are. */
export function zeroNebAccount(account: NebAccount): void {
  account.secret.fill(0);
}
