// A key is one 32-byte secp256k1 secret: its public key, its Base (EVM) address
// and the signatures it makes. The section is given its keys: nothing here makes
// words from one, or reads one that was typed.
import { secp256k1 } from '@noble/curves/secp256k1';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, utf8ToBytes, randomBytes } from '@noble/hashes/utils';

const N = secp256k1.CURVE.n;
const toBig = (b) => BigInt('0x' + (bytesToHex(b) || '0'));

/** A valid secret (32 bytes, 1 ≤ k < n), or a throw. */
export function checkKey(k) {
  if (!(k instanceof Uint8Array) || k.length !== 32) throw new Error('key must be 32 bytes');
  const n = toBig(k);
  if (n < 1n || n >= N) throw new Error('key out of secp256k1 range');
  return k;
}

/** 32 random bytes with 1 ≤ k < n. */
export function generateSecret() {
  for (;;) {
    const k = randomBytes(32);
    const n = toBig(k);
    if (n >= 1n && n < N) return k;
  }
}

/** The compressed public key, hex (66). */
export const publicKey = (secret) => bytesToHex(secp256k1.getPublicKey(checkKey(secret), true));

/**
 * The Base (EVM) address of a public key (hex, compressed or not), EIP-55
 * checksummed: satorilib's `ethAddress`, `Account.from_key(entropy)` on the
 * same secret.
 */
export function evmAddress(pubkeyHex) {
  const pub = secp256k1.ProjectivePoint.fromHex(String(pubkeyHex).toLowerCase()).toRawBytes(false);
  const hex = bytesToHex(keccak_256(pub.slice(1)).slice(-20));
  const sum = bytesToHex(keccak_256(utf8ToBytes(hex)));
  return '0x' + [...hex].map((c, i) => (parseInt(sum[i], 16) >= 8 ? c.toUpperCase() : c)).join('');
}

/** An ECDSA signature over a 32-byte digest (an EVM transaction hash), as viem's `sign`: RFC 6979, low-S. */
export function signDigest(secret, digest) {
  if (!(digest instanceof Uint8Array) || digest.length !== 32) throw new Error('digest must be 32 bytes');
  const { r, s, recovery } = secp256k1.sign(digest, checkKey(secret), { lowS: true });
  const h32 = (n) => `0x${n.toString(16).padStart(64, '0')}`;
  return { r: h32(r), s: h32(s), yParity: recovery, v: recovery ? 28n : 27n };
}
