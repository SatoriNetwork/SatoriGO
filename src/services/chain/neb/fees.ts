// NEB money rules: fee, dust, limits, NEB <-> base-unit text
// (design docs/design/neb-engine.md §4).
//
//   our fee  = max(10_000, size in bytes)       wallet FEE and node MIN_FEE_PER_BYTE
//   output   >= 522 base units                  node MIN_OUTPUT
//   change   < 1,000 base units goes to the fee neb-wallet DUST
//   fee      <= 1,000,000 base units (0.01 NEB) ours; refused, never clamped
//
// Amounts are bigint base units, never number. Text conversion goes through
// amounts.ts with 8 decimals, the one exact parser of every send path.

import { formatAmount, parseAmount } from '../amounts';

export const NEB_DECIMALS = 8;
export const NEB_BASE_PER_COIN = 100_000_000n;
export const NEB_WALLET_FEE = 10_000n;
export const NEB_MIN_FEE_PER_BYTE = 1n;
export const NEB_MIN_OUTPUT = 522n;
export const NEB_DUST = 1_000n;
export const NEB_MAX_FEE = 1_000_000n;
export const NEB_COINBASE_MATURITY = 100;
export const NEB_MAX_INPUTS = 255;
export const NEB_MAX_OUTPUTS = 255;
export const NEB_MAX_TX_BYTES = 100_000;
/** u64 on the wire. */
export const NEB_MAX_AMOUNT = (1n << 64n) - 1n;

export type NebFeeErrorCode = 'invalid' | 'below-relay' | 'fee-cap';

/** Thrown, never clamped: the transaction is not broadcast. */
export class NebFeeError extends Error {
  readonly code: NebFeeErrorCode;
  constructor(code: NebFeeErrorCode, message: string) {
    super(message);
    this.name = 'NebFeeError';
    this.code = code;
  }
}

function assertBytes(bytes: number): void {
  if (!Number.isSafeInteger(bytes) || bytes <= 0) throw new NebFeeError('invalid', 'neb: transaction size must be a positive integer');
}

/** max(10_000, bytes * 1). */
export function nebFeeForSize(bytes: number): bigint {
  assertBytes(bytes);
  const perByte = BigInt(bytes) * NEB_MIN_FEE_PER_BYTE;
  return perByte > NEB_WALLET_FEE ? perByte : NEB_WALLET_FEE;
}

/** Throws NebFeeError unless bytes * 1 <= fee <= NEB_MAX_FEE. A number fee is refused, not converted. */
export function assertNebFeeSane(fee: bigint, bytes: number): void {
  if (typeof fee !== 'bigint') throw new NebFeeError('invalid', 'Refusing to send: the fee for this transaction is not a valid amount.');
  assertBytes(bytes);
  if (fee > NEB_MAX_FEE) {
    throw new NebFeeError(
      'fee-cap',
      `Refusing to send: the network fee of ${formatNeb(fee)} NEB is above this wallet's cap of ${formatNeb(NEB_MAX_FEE)} NEB per transaction.`,
    );
  }
  if (fee < BigInt(bytes) * NEB_MIN_FEE_PER_BYTE) {
    throw new NebFeeError('below-relay', 'Refusing to send: the fee is below what the network relays (1 base unit per byte).');
  }
}

/** Base units to NEB text, exact, trailing zeros dropped: 150000000n is "1.5". */
export function formatNeb(base: bigint): string {
  return formatAmount(base, NEB_DECIMALS);
}

/** NEB text to base units, exact. Throws on more than 8 decimals, a sign, exponent notation, or anything not a number. */
export function parseNeb(text: string): bigint {
  const base = parseAmount(text, NEB_DECIMALS);
  if (base > NEB_MAX_AMOUNT) throw new Error('That is more NEB than can exist.');
  return base;
}
