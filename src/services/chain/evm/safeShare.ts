// A shared wallet's payment and its signatures as one line of text, to copy or
// show as a QR code when Safe's service does not answer, or is not wanted.
//
// The text carries only what an owner signs, and the signatures. Whoever
// receives it works the hash out again, and the signatures are candidates until
// verifiedSignatures has judged them.
//
// It is bytes and not JSON, so that the QR stays small enough to scan:
// "satori-safe:1:" and then base64url of
//   chain id, Safe, to, value, length of data, data, operation, safeTxGas,
//   baseGas, gasPrice, gasToken, refundReceiver, nonce, how many signatures,
//   each signature (65 bytes).
// A number is one byte saying how long, then that many, big end first, the first
// never zero. The Safe and `to` are 20 bytes; gasToken and refundReceiver are
// written as numbers, being nearly always zero.

import { base64urlnopad } from '@scure/base';
import { bytesToHex, concatBytes, hexToBytes } from '@noble/hashes/utils';
import { evmChainByKey, evmChainById } from './chains';
import { isSameEvmAddress, toChecksumAddress } from './keys';
import { SAFE_CHAINS, safeTxHash, type SafeTx } from './safe';

export interface SafeProposal {
  tx: SafeTx;
  /** Worked out here, from `tx`, the chain and the Safe. */
  hash: string;
  /** Unproved: verifiedSignatures says whose each is, if an owner's at all. */
  signatures: string[];
}

/** Safe's own service takes no more on one payment. */
export const MAX_SIGNATURES = 50;
/** Nor more data than this. */
export const SAFE_MAX_DATA_BYTES = 128 * 1024;
/** Longer than the longest payment written this way. */
const MAX_TEXT = 200_000;

const PREFIX = 'satori-safe:';

/** 65 bytes over the hash (v 27/28) or the eth_sign way (31/32). */
const JUDGEABLE = /^0x[0-9a-f]{128}(1b|1c|1f|20)$/i;

/** Of values from anywhere, those verifiedSignatures can judge, each once. A
 *  contract owner's is not one. */
export function signatureCandidates(values: readonly unknown[]): string[] {
  const out = new Set<string>();
  for (const value of values) {
    if (out.size === MAX_SIGNATURES) break;
    if (typeof value === 'string' && JUDGEABLE.test(value)) out.add(value.toLowerCase());
  }
  return [...out];
}

/** The chain id of one of the wallet's chains that has Safe, or null. */
export function safeChainId(chainKey: string): number | null {
  if (!Object.prototype.hasOwnProperty.call(SAFE_CHAINS, chainKey)) return null;
  return evmChainByKey(chainKey)?.chainId ?? null;
}

function num(value: bigint): Uint8Array {
  if (value < 0n || value >> 256n) throw new Error('safe: not a uint256');
  let hex = value ? value.toString(16) : '';
  if (hex.length % 2) hex = `0${hex}`;
  return concatBytes(Uint8Array.of(hex.length / 2), hexToBytes(hex));
}

const address20 = (address: string) => hexToBytes(toChecksumAddress(address).slice(2));

/** Throws on a chain without Safe or a field that is no payment's: ours to get right. */
export function writeSafeShare(chainKey: string, safe: string, tx: SafeTx, signatures: readonly string[]): string {
  const chainId = safeChainId(chainKey);
  if (chainId === null) throw new Error('safe: no shared wallets on this chain');
  const data = hexToBytes(tx.data.slice(2));
  const carried = signatureCandidates(signatures);
  const bytes = concatBytes(
    num(BigInt(chainId)),
    address20(safe),
    address20(tx.to),
    num(tx.value),
    num(BigInt(data.length)),
    data,
    Uint8Array.of(tx.operation),
    num(tx.safeTxGas),
    num(tx.baseGas),
    num(tx.gasPrice),
    num(BigInt(toChecksumAddress(tx.gasToken))),
    num(BigInt(toChecksumAddress(tx.refundReceiver))),
    num(tx.nonce),
    Uint8Array.of(carried.length),
    ...carried.map((signature) => hexToBytes(signature.slice(2))),
  );
  return `${PREFIX}1:${base64urlnopad.encode(bytes)}`;
}

/** Every read is checked: a short, padded or lying text throws. */
function reader(bytes: Uint8Array) {
  let at = 0;
  const take = (length: number) => {
    if (length > bytes.length - at) throw new Error('safe: cut off');
    at += length;
    return bytes.subarray(at - length, at);
  };
  const byte = () => take(1)[0];
  const number = () => {
    const length = byte();
    const part = take(length);
    if (length > 32 || (length && part[0] === 0)) throw new Error('safe: not a number');
    return length ? BigInt(`0x${bytesToHex(part)}`) : 0n;
  };
  const address = () => toChecksumAddress(`0x${bytesToHex(take(20))}`);
  const smallAddress = () => {
    const value = number();
    if (value >> 160n) throw new Error('safe: not an address');
    return toChecksumAddress(`0x${value.toString(16).padStart(40, '0')}`);
  };
  return { take, byte, number, address, smallAddress, left: () => bytes.length - at };
}

function parse(bytes: Uint8Array): { chainId: bigint; safe: string; tx: SafeTx; signatures: string[] } {
  const r = reader(bytes);
  const chainId = r.number();
  const safe = r.address();
  const to = r.address();
  const value = r.number();
  const dataLength = r.number();
  if (dataLength > BigInt(SAFE_MAX_DATA_BYTES)) throw new Error('safe: too much data');
  const data = `0x${bytesToHex(r.take(Number(dataLength)))}`;
  const operation = r.byte();
  if (operation !== 0 && operation !== 1) throw new Error('safe: no such operation');
  // In the order they are written.
  const tx: SafeTx = {
    to,
    value,
    data,
    operation,
    safeTxGas: r.number(),
    baseGas: r.number(),
    gasPrice: r.number(),
    gasToken: r.smallAddress(),
    refundReceiver: r.smallAddress(),
    nonce: r.number(),
  };
  const count = r.byte();
  if (count > MAX_SIGNATURES || r.left() !== count * 65) throw new Error('safe: signatures do not add up');
  const signatures = Array.from({ length: count }, () => `0x${bytesToHex(r.take(65))}`);
  return { chainId, safe, tx, signatures: signatureCandidates(signatures) };
}

export type SafeShareWhy = 'not-ours' | 'newer' | 'broken' | 'network' | 'other-safe';

const SAYS: Record<SafeShareWhy, string> = {
  'not-ours': 'This is not a shared wallet payment.',
  newer: 'This was made by a newer version of the app. Update the app to read it.',
  broken: 'This text is cut off or damaged. Copy it again.',
  network: 'Shared wallets are not on the network this names.',
  'other-safe': 'This payment is for another shared wallet.',
};

export type SafeShareRead =
  | ({ ok: true; chainKey: string; safe: string } & SafeProposal)
  | { ok: false; why: SafeShareWhy; message: string; named?: { chainKey: string; safe: string } };

const refused = (why: SafeShareWhy, named?: { chainKey: string; safe: string }): SafeShareRead => ({
  ok: false,
  why,
  message: SAYS[why],
  named,
});

/**
 * Read a pasted or scanned text. With `open`, only a payment of that Safe on
 * that chain is taken. Without it, `chainKey` and `safe` are what the text says:
 * the caller reads that Safe from the chain before believing there is one.
 */
export function readSafeShare(text: string, open?: { chainKey: string; safe: string }): SafeShareRead {
  if (text.length > MAX_TEXT) return refused('broken');
  const head = /^satori-safe:(\d+):(.*)$/.exec(text.replace(/\s+/g, ''));
  if (!head) return refused('not-ours');
  if (head[1] !== '1') return refused('newer');
  try {
    const { chainId, safe, tx, signatures } = parse(base64urlnopad.decode(head[2]));
    const chainKey = evmChainById(Number(chainId))?.key;
    if (!chainKey || safeChainId(chainKey) === null) return refused('network');
    if (open && (open.chainKey !== chainKey || !isSameEvmAddress(open.safe, safe))) {
      return refused('other-safe', { chainKey, safe });
    }
    return { ok: true, chainKey, safe, tx, signatures, hash: safeTxHash(Number(chainId), safe, tx) };
  } catch {
    return refused('broken');
  }
}
