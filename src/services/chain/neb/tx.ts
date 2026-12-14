// NEB transaction format: parse, serialise, txid, sighash, payment size
// (design docs/design/neb-engine.md §3). Ported from scripts/research/neb.mjs,
// which was checked against 333 main-network transactions; do not re-derive.
//
//   H(tag, parts...) = BLAKE3(ascii(tag) || parts...)
//   varint  = 1 byte below 0xFD; 0xFD u16; 0xFE u32; 0xFF u64; shortest form only
//   tx      = version (u8 = 1) || n_in || input* || n_out || output*
//   input   = prev_txid (32) || prev_index (u32 LE) || witness_len || witness
//   output  = amount (u64 LE) || lock_type (u8) || lock_data (32)
//   txid    = H("txid", tx without witness_len and witness of every input)
//             (a coinbase commits to its witness too)
//   sighash = H("sighash", chain_id, txid, input_index (u32 LE),
//               amount (u64 LE), lock_type (u8), lock_data)   of the SPENT output
//
// txids are shown in the byte order they are hashed (no reversal).
//
// Amounts are bigint base units. Every malformed input throws NebTxError; the
// parser never guesses.

import { blake3 } from '@noble/hashes/blake3';
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from '@noble/hashes/utils';

export const NEB_CHAIN_ID_HEX = 'da2f5af7bb4c5e2bcc8d558b2f4f01d4c88557a943e6cff9cd035638fe9439ae';
/** The only transaction version this module reads or writes. */
export const NEB_TX_VERSION = 1;

export interface NebTxIn {
  prevTxid: Uint8Array;
  prevIndex: number;
  witness: Uint8Array;
}
export interface NebTxOut {
  amount: bigint;
  lockType: number;
  lockData: Uint8Array;
}
export interface NebTx {
  version: number;
  inputs: NebTxIn[];
  outputs: NebTxOut[];
}

export type NebTxErrorCode = 'truncated' | 'varint' | 'trailing' | 'version' | 'field';

export class NebTxError extends Error {
  readonly code: NebTxErrorCode;
  constructor(code: NebTxErrorCode, message: string) {
    super(message);
    this.name = 'NebTxError';
    this.code = code;
  }
}

const U64_MAX = (1n << 64n) - 1n;
const HEX64_RE = /^[0-9a-f]{64}$/;

/** H(tag, parts...): BLAKE3 over the ASCII tag then the parts, no separator. */
export function nebHash(tag: string, ...parts: Uint8Array[]): Uint8Array {
  return blake3(concatBytes(utf8ToBytes(tag), ...parts));
}

function u32le(n: number): Uint8Array {
  if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) throw new NebTxError('field', 'neb: u32 out of range');
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return b;
}

function u64le(n: bigint): Uint8Array {
  if (typeof n !== 'bigint' || n < 0n || n > U64_MAX) throw new NebTxError('field', 'neb: amount out of range');
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
}

/** Canonical (shortest) varint. */
export function nebVarint(n: number): Uint8Array {
  if (!Number.isSafeInteger(n) || n < 0) throw new NebTxError('field', 'neb: varint out of range');
  if (n < 0xfd) return Uint8Array.of(n);
  if (n <= 0xffff) return Uint8Array.of(0xfd, n & 0xff, n >>> 8);
  if (n <= 0xffffffff) return concatBytes(Uint8Array.of(0xfe), u32le(n));
  return concatBytes(Uint8Array.of(0xff), u64le(BigInt(n)));
}

function varintLength(n: number): number {
  return nebVarint(n).length;
}

/** Parse a raw transaction. Throws NebTxError on truncation, a non-canonical varint, bytes left over, or a version other than 1. */
export function parseNebTx(raw: Uint8Array): NebTx {
  if (!(raw instanceof Uint8Array)) throw new NebTxError('field', 'neb: raw transaction must be bytes');
  let o = 0;
  const take = (n: number): Uint8Array => {
    if (n < 0 || o + n > raw.length) throw new NebTxError('truncated', 'neb: transaction is truncated');
    const s = raw.subarray(o, o + n);
    o += n;
    return s;
  };
  const view = (n: number): DataView => new DataView(take(n).slice().buffer);
  const readVarint = (): number => {
    const first = take(1)[0];
    if (first < 0xfd) return first;
    if (first === 0xfd) {
      const v = view(2).getUint16(0, true);
      if (v < 0xfd) throw new NebTxError('varint', 'neb: non-canonical varint');
      return v;
    }
    if (first === 0xfe) {
      const v = view(4).getUint32(0, true);
      if (v <= 0xffff) throw new NebTxError('varint', 'neb: non-canonical varint');
      return v;
    }
    const v = view(8).getBigUint64(0, true);
    if (v <= 0xffffffffn) throw new NebTxError('varint', 'neb: non-canonical varint');
    // Any count this large cannot fit in the remaining bytes.
    throw new NebTxError('truncated', 'neb: transaction is truncated');
  };

  const version = take(1)[0];
  if (version !== NEB_TX_VERSION) throw new NebTxError('version', `neb: unknown transaction version ${version}`);
  const nIn = readVarint();
  const inputs: NebTxIn[] = [];
  for (let i = 0; i < nIn; i += 1) {
    const prevTxid = take(32).slice();
    const prevIndex = view(4).getUint32(0, true);
    const witness = take(readVarint()).slice();
    inputs.push({ prevTxid, prevIndex, witness });
  }
  const nOut = readVarint();
  const outputs: NebTxOut[] = [];
  for (let i = 0; i < nOut; i += 1) {
    const amount = view(8).getBigUint64(0, true);
    const lockType = take(1)[0];
    const lockData = take(32).slice();
    outputs.push({ amount, lockType, lockData });
  }
  if (o !== raw.length) throw new NebTxError('trailing', 'neb: bytes left over after the transaction');
  return { version, inputs, outputs };
}

/** Serialise; `withWitness` false gives the bytes the txid commits to (non-coinbase). */
export function serializeNebTx(tx: NebTx, withWitness = true): Uint8Array {
  if (!Number.isInteger(tx.version) || tx.version < 0 || tx.version > 0xff) throw new NebTxError('field', 'neb: bad version');
  const parts: Uint8Array[] = [Uint8Array.of(tx.version), nebVarint(tx.inputs.length)];
  for (const i of tx.inputs) {
    if (!(i.prevTxid instanceof Uint8Array) || i.prevTxid.length !== 32) throw new NebTxError('field', 'neb: prev txid must be 32 bytes');
    if (!(i.witness instanceof Uint8Array)) throw new NebTxError('field', 'neb: witness must be bytes');
    parts.push(i.prevTxid, u32le(i.prevIndex));
    if (withWitness) parts.push(nebVarint(i.witness.length), i.witness);
  }
  parts.push(nebVarint(tx.outputs.length));
  for (const out of tx.outputs) {
    if (!Number.isInteger(out.lockType) || out.lockType < 0 || out.lockType > 0xff) throw new NebTxError('field', 'neb: bad lock type');
    if (!(out.lockData instanceof Uint8Array) || out.lockData.length !== 32) throw new NebTxError('field', 'neb: lock data must be 32 bytes');
    parts.push(u64le(out.amount), Uint8Array.of(out.lockType), out.lockData);
  }
  return concatBytes(...parts);
}

/** One input spending outpoint 00..00:ffffffff. */
export function isNebCoinbase(tx: NebTx): boolean {
  return tx.inputs.length === 1 && tx.inputs[0].prevIndex === 0xffffffff && tx.inputs[0].prevTxid.every((b) => b === 0);
}

/** txid bytes, as hashed. */
export function nebTxidBytes(tx: NebTx): Uint8Array {
  return nebHash('txid', serializeNebTx(tx, isNebCoinbase(tx)));
}

/** txid hex, in the byte order it is hashed (no reversal). */
export function nebTxid(tx: NebTx): string {
  return bytesToHex(nebTxidBytes(tx));
}

/** The message an input's key signs; fields are those of the SPENT output. */
export function nebSighash(
  chainId: Uint8Array,
  txid: Uint8Array,
  inputIndex: number,
  amount: bigint,
  lockType: number,
  lockData: Uint8Array,
): Uint8Array {
  if (!(chainId instanceof Uint8Array) || chainId.length !== 32) throw new NebTxError('field', 'neb: chain id must be 32 bytes');
  if (!(txid instanceof Uint8Array) || txid.length !== 32) throw new NebTxError('field', 'neb: txid must be 32 bytes');
  if (!Number.isInteger(lockType) || lockType < 0 || lockType > 0xff) throw new NebTxError('field', 'neb: bad lock type');
  if (!(lockData instanceof Uint8Array) || lockData.length !== 32) throw new NebTxError('field', 'neb: lock data must be 32 bytes');
  return nebHash('sighash', chainId, txid, u32le(inputIndex), u64le(amount), Uint8Array.of(lockType), lockData);
}

/** Bytes of a wallet payment: every input a type 1 spend with a 96-byte witness. 1 in, 2 out = 218. */
export function nebPaymentSize(nIn: number, nOut: number): number {
  if (!Number.isSafeInteger(nIn) || nIn < 0 || !Number.isSafeInteger(nOut) || nOut < 0) {
    throw new NebTxError('field', 'neb: counts must be non-negative integers');
  }
  // 32 txid + 4 index + 1 witness length + 32 pubkey + 64 signature = 133
  // 8 amount + 1 lock type + 32 lock data = 41
  return 1 + varintLength(nIn) + 133 * nIn + varintLength(nOut) + 41 * nOut;
}

/** 64 lowercase-or-uppercase hex to 32 bytes; throws on anything else. */
export function nebHex32(text: string, what: string): Uint8Array {
  const t = typeof text === 'string' ? text.toLowerCase() : '';
  if (!HEX64_RE.test(t)) throw new NebTxError('field', `neb: ${what} must be 64 hex characters`);
  return hexToBytes(t);
}
