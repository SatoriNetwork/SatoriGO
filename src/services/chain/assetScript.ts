// Evrmore asset (OP_EVR_ASSET) scriptPubKey encoder/decoder.
//
// SAFETY-CRITICAL: this produces the scriptPubKey for SATORI asset transfers, so
// it must match the chain byte-for-byte. Every primitive here is pure-JS and
// CSP-safe (no Node APIs, no Buffer, no WASM, no eval) so it runs inside a
// Chrome MV3 service worker. Uint8Array is used throughout.
//
// Asset script layout (appended after a standard P2PKH scriptPubKey):
//   <P2PKH 25 bytes> OP_EVR_ASSET(0xc0) <pushlen> <blob...> OP_DROP(0x75)
// where <blob> = 4-byte marker + varfields, and <pushlen> is the length of the
// blob (up to and NOT including OP_DROP).
//
// Markers (the 4 ASCII bytes immediately after the push length) are the chain's
// 3-char asset-marker prefix + a kind letter. The prefix is chain-dependent:
//   Evrmore   'evr' -> "evrq" issue, "evrt" transfer, "evrr" reissue, "evro" owner.
//   Ravencoin 'rvn' -> "rvnq" issue, "rvnt" transfer, "rvnr" reissue, "rvno" owner.
// (Ravencoin markers verified against RavenProject/Ravencoin src/assets/assets.cpp
//  and a REAL on-chain transfer, see assetScript.test.ts.)
//
// Amounts are carried as bigint sats (uint64, 8 implied decimals) to avoid float
// rounding error on 8-decimal values.

import { concatBytes, hexToBytes, bytesToHex } from '@noble/hashes/utils';
import { p2pkhScript, addressToHash160 } from './keys';

export const OP_EVR_ASSET = 0xc0;
export const OP_DROP = 0x75;

/** The asset-marker family prefix. Evrmore = 'evr', Ravencoin = 'rvn'. */
export type AssetMarkerPrefix = 'evr' | 'rvn';

/** Default marker prefix, so pre-existing (Evrmore-only) callers/tests keep the
 *  exact same behavior without passing an argument. */
export const DEFAULT_MARKER_PREFIX: AssetMarkerPrefix = 'evr';

/** The 4-byte transfer marker string for a prefix, e.g. 'evr' -> "evrt". */
function transferMarker(prefix: AssetMarkerPrefix): string {
  return `${prefix}t`;
}

/** Map a prefix's four markers to their kinds (transfer/issue/reissue/owner). */
function markerToKind(prefix: AssetMarkerPrefix): Record<string, AssetTransfer['kind']> {
  return {
    [`${prefix}t`]: 'transfer',
    [`${prefix}q`]: 'issue',
    [`${prefix}r`]: 'reissue',
    [`${prefix}o`]: 'owner',
  };
}

const MAX_UINT64 = (1n << 64n) - 1n;

/** One whole unit of an asset, or of the coin. Amounts always carry 8 places. */
export const ASSET_SATS = 100_000_000n;
/** The most there can be of one asset, and the most one output can hold. */
export const MAX_ASSET_SATS = 21_000_000_000n * ASSET_SATS;

export interface AssetTransfer {
  kind: 'transfer' | 'issue' | 'reissue' | 'owner';
  name: string;
  /** amount in sats (integer, 8 implied decimals). */
  amount: bigint;
}

export interface DecodedAssetScript {
  p2pkhHash160: Uint8Array;
  transfer: AssetTransfer;
  /** Which marker family the on-chain script actually used (so callers can
   *  bind/reject by chain — e.g. verifyUtxo fails closed on a family mismatch). */
  markerPrefix: AssetMarkerPrefix;
}

// ---------------------------------------------------------------------------
// hex helpers (re-exported from @noble/hashes/utils for callers/tests)
// ---------------------------------------------------------------------------

export { hexToBytes, bytesToHex };

// ---------------------------------------------------------------------------
// internal encoding helpers
// ---------------------------------------------------------------------------

/** Encode a 4-char ASCII marker string as 4 bytes. */
function markerBytes(marker: string): Uint8Array {
  const out = new Uint8Array(4);
  for (let i = 0; i < 4; i++) {
    out[i] = marker.charCodeAt(i) & 0xff;
  }
  return out;
}

/** Encode an ASCII asset name as bytes, validating charset and length. */
function assetNameBytes(assetName: string): Uint8Array {
  if (typeof assetName !== 'string' || assetName.length < 1 || assetName.length > 31) {
    throw new Error(`asset name must be 1..31 chars, got length ${assetName?.length ?? 0}`);
  }
  const out = new Uint8Array(assetName.length);
  for (let i = 0; i < assetName.length; i++) {
    const code = assetName.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) {
      throw new Error(`asset name must be printable ASCII, got char code ${code} at ${i}`);
    }
    out[i] = code;
  }
  return out;
}

/** Encode a uint64 amount as 8 little-endian bytes. Validates range and > 0. */
function amountLE(amountSats: bigint): Uint8Array {
  if (typeof amountSats !== 'bigint') {
    throw new Error('amount must be a bigint');
  }
  if (amountSats <= 0n) {
    throw new Error(`amount must be > 0, got ${amountSats}`);
  }
  if (amountSats > MAX_UINT64) {
    throw new Error(`amount does not fit in uint64: ${amountSats}`);
  }
  const out = new Uint8Array(8);
  let v = amountSats;
  for (let i = 0; i < 8; i++) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

/** Decode 8 little-endian bytes at offset into a bigint. */
function readAmountLE(bytes: Uint8Array, offset: number): bigint {
  let v = 0n;
  for (let i = 7; i >= 0; i--) {
    v = (v << 8n) | BigInt(bytes[offset + i]);
  }
  return v;
}

/** Decode `len` bytes at offset into an ASCII string. */
function readAscii(bytes: Uint8Array, offset: number, len: number): string {
  let s = '';
  for (let i = 0; i < len; i++) {
    s += String.fromCharCode(bytes[offset + i]);
  }
  return s;
}

// ---------------------------------------------------------------------------
// encode
// ---------------------------------------------------------------------------

/**
 * Build a transfer_asset scriptPubKey from a raw 20-byte hash160.
 *
 * Layout:
 *   P2PKH(25) + 0xc0 + pushlen + <marker> + nameLen(1) + nameBytes + amount(8 LE) + 0x75
 * where <marker> is the chain's transfer marker ("evrt" for Evrmore, "rvnt" for
 * Ravencoin) and pushlen = 4 + 1 + name.length + 8 (blob length, excluding OP_DROP).
 * `markerPrefix` defaults to 'evr' so pre-existing callers keep byte-identical output.
 */
export function buildTransferAssetScriptFromHash160(
  hash160: Uint8Array,
  assetName: string,
  amountSats: bigint,
  markerPrefix: AssetMarkerPrefix = DEFAULT_MARKER_PREFIX,
): Uint8Array {
  if (!(hash160 instanceof Uint8Array) || hash160.length !== 20) {
    throw new Error(`hash160 must be 20 bytes, got ${hash160?.length ?? 'n/a'}`);
  }
  const name = assetNameBytes(assetName);
  const amount = amountLE(amountSats);

  const p2pkh = p2pkhScript(hash160);
  const marker = markerBytes(transferMarker(markerPrefix));

  // blob = marker(4) + nameLen(1) + name + amount(8)
  const pushlen = 4 + 1 + name.length + 8;
  if (pushlen > 0x4b) {
    // Direct single-byte push only. Transfers are always well under this, but be safe.
    throw new Error(`asset blob too long for a direct push: ${pushlen}`);
  }

  return concatBytes(
    p2pkh,
    Uint8Array.of(OP_EVR_ASSET, pushlen),
    marker,
    Uint8Array.of(name.length),
    name,
    amount,
    Uint8Array.of(OP_DROP),
  );
}

/**
 * Build a transfer_asset scriptPubKey for a base58check address (decodes to
 * hash160 first).
 */
export function buildTransferAssetScript(
  address: string,
  assetName: string,
  amountSats: bigint,
  markerPrefix: AssetMarkerPrefix = DEFAULT_MARKER_PREFIX,
): Uint8Array {
  const { hash } = addressToHash160(address);
  return buildTransferAssetScriptFromHash160(hash, assetName, amountSats, markerPrefix);
}

// ---------------------------------------------------------------------------
// decode
// ---------------------------------------------------------------------------

/** A count as the node writes one (CompactSize) at `at`: its value and where
 *  what it counts starts. Null where the node's reader throws: cut short, or not
 *  written the shortest way. */
function readCount(bytes: Uint8Array, at: number): { count: number; next: number } | null {
  const first = bytes[at];
  if (first === undefined) return null;
  if (first < 0xfd) return { count: first, next: at + 1 };
  const width = first === 0xfd ? 2 : first === 0xfe ? 4 : 8;
  if (at + 1 + width > bytes.length) return null;
  let count = 0;
  for (let i = width; i >= 1; i--) count = count * 256 + bytes[at + i];
  const least = width === 2 ? 0xfd : width === 4 ? 0x10000 : 0x100000000;
  return count < least ? null : { count, next: at + 1 + width };
}

/** Whether the node can read what may follow an amount: with 33 bytes or more
 *  left it reads a message, one byte and a counted text, which must be there. */
function messageReads(bytes: Uint8Array, at: number): boolean {
  if (bytes.length - at < 33) return true;
  const text = readCount(bytes, at + 1);
  return text !== null && text.next + text.count <= bytes.length;
}

/**
 * The asset the node reads in `script` behind a lock of `lockLength` bytes (25
 * for an ordinary address, 23 for a script address), or null where it reads
 * none. The caller says where the lock ends and checks whose it is.
 *
 * This is the node's own rule (script.cpp IsAssetScript, assets.cpp
 * ParseAssetScript), the same on Evrmore and Ravencoin but for the marker:
 *   - the asset opcode comes right after the lock;
 *   - the marker starts two bytes after the opcode, or three when the byte two
 *     after is not the marker's first letter. The node looks nowhere else, and
 *     does not read the byte or two between as a length;
 *   - the letter after the marker is the kind, and the name, the amount and what
 *     the kind adds are read from there to the end of the script. No closing byte
 *     is asked for, and bytes left over are not read.
 * The node's two least sizes (31 bytes, 39 for a new asset) are below what these
 * fields take, so they are not asked again.
 *
 * Of what the node refuses in a block, this refuses what would change the name
 * or the amount read: a field cut short, a count not written the shortest way,
 * an amount of nothing or over all there can be (a new asset or a transfer), and
 * a name with no letters. How a name is spelled is not judged here: the caller
 * holds it against the name it asked for.
 */
export function readAssetAfterLock(
  script: Uint8Array,
  lockLength: number,
  markerPrefix: AssetMarkerPrefix = DEFAULT_MARKER_PREFIX,
): AssetTransfer | null {
  if (script[lockLength] !== OP_EVR_ASSET) return null;
  const first = lockLength + 2;
  const markerAt = script[first] === markerPrefix.charCodeAt(0) ? first : first + 1;
  if (readAscii(script, markerAt, 3) !== markerPrefix) return null;
  const kind = markerToKind(markerPrefix)[markerPrefix + String.fromCharCode(script[markerAt + 3])];
  if (!kind) return null;

  const nameAt = readCount(script, markerAt + 4);
  if (!nameAt || nameAt.count < 1 || nameAt.next + nameAt.count > script.length) return null;
  const name = readAscii(script, nameAt.next, nameAt.count);
  // An owner token is its name alone. The chain counts it as exactly 1.
  if (kind === 'owner') return { kind, name, amount: ASSET_SATS };

  // The amount, then two bytes more for a reissue (units, reissuable) and three
  // for a new asset (those and whether it has a picture, which only then follows).
  const amountAt = nameAt.next + nameAt.count;
  const fixedEnd = amountAt + 8 + (kind === 'issue' ? 3 : kind === 'reissue' ? 2 : 0);
  if (fixedEnd > script.length) return null;
  if ((kind !== 'issue' || script[fixedEnd - 1] === 1) && !messageReads(script, fixedEnd)) return null;

  // The node reads the amount signed: one below nothing is, read here, over the most.
  const amount = readAmountLE(script, amountAt);
  const least = kind === 'reissue' ? 0n : 1n;
  const most = kind === 'reissue' ? MAX_ASSET_SATS - 1n : MAX_ASSET_SATS;
  if (amount < least || amount > most) return null;
  return { kind, name, amount };
}

/**
 * The asset an ordinary address (P2PKH) holds in `script`, as the node reads it
 * (readAssetAfterLock), for ONE marker family.
 *
 * `markerPrefix` scopes which family is accepted (defaults to 'evr' so existing
 * callers are unchanged). An asset script whose marker belongs to a DIFFERENT
 * family (e.g. an "evrt" script decoded with prefix 'rvn') returns null: this is
 * the fail-closed hook the send path relies on to reject a prevout from the
 * wrong chain. Returns { p2pkhHash160, transfer, markerPrefix } or null if
 * `script` is not an asset script of this family (e.g. a plain P2PKH output).
 */
export function decodeAssetScript(
  script: Uint8Array | string,
  markerPrefix: AssetMarkerPrefix = DEFAULT_MARKER_PREFIX,
): DecodedAssetScript | null {
  const bytes = typeof script === 'string' ? hexToBytes(script.trim()) : script;
  // Standard P2PKH lock: 76 a9 14 <20> 88 ac.
  if (bytes[0] !== 0x76 || bytes[1] !== 0xa9 || bytes[2] !== 0x14 || bytes[23] !== 0x88 || bytes[24] !== 0xac) {
    return null;
  }
  const transfer = readAssetAfterLock(bytes, 25, markerPrefix);
  return transfer && { p2pkhHash160: bytes.slice(3, 23), transfer, markerPrefix };
}
