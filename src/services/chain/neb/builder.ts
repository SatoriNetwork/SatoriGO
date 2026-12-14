// NEB payment builder: coin selection, signing, and the read-back check
// (design docs/design/neb-engine.md §3, §4, §8). Ported from
// scripts/research/neb.mjs buildTx.
//
// Selection: lock type 1 outputs of ONE key, largest first, ties by txid then
// index ascending (the official wallet's rule), iterated because each input
// adds 133 bytes and the fee is max(10_000, size). Change below NEB_DUST is
// folded into the fee; otherwise it goes back to the account's own type 1
// lock as the SECOND output, the payment being the first. Sweep (MAX) spends
// the 255 largest outputs into one output of total - fee, no change.
//
// The caller filters to spendable (confirmed, mature, not pending) before it
// calls; this module still refuses any utxo whose lock type is not 1.
//
// Fail closed: after signing, buildNebTx parses its own hex back and runs
// verifyNebTx (every signature, txid, fee, outputs). Any difference is
// NebBuildError('self-check') and nothing is returned to broadcast.

import { ed25519 } from '@noble/curves/ed25519';
import { blake3 } from '@noble/hashes/blake3';
import { bytesToHex, concatBytes, hexToBytes } from '@noble/hashes/utils';
import type { NebDestination } from './address';
import {
  NEB_DUST,
  NEB_MAX_AMOUNT,
  NEB_MAX_FEE,
  NEB_MAX_INPUTS,
  NEB_MAX_OUTPUTS,
  NEB_MAX_TX_BYTES,
  NEB_MIN_OUTPUT,
  NebFeeError,
  assertNebFeeSane,
  formatNeb,
  nebFeeForSize,
} from './fees';
import type { NebAccount } from './keys';
import {
  NEB_CHAIN_ID_HEX,
  isNebCoinbase,
  nebPaymentSize,
  nebSighash,
  nebTxidBytes,
  parseNebTx,
  serializeNebTx,
  type NebTx,
} from './tx';

export interface NebUtxo {
  txid: string;
  index: number;
  amount: bigint;
  lockType: number;
  height: number;
  coinbase: boolean;
}

export interface NebBuildArgs {
  account: NebAccount;
  utxos: readonly NebUtxo[];
  to: NebDestination;
  /** Ignored when `sweep` is true. */
  amount: bigint;
  sweep: boolean;
  chainIdHex?: string;
}

export interface NebSignedTx {
  hex: string;
  txid: string;
  fee: bigint;
  /** What the recipient receives (output 0). */
  amount: bigint;
  /** 0n when there is no change output. */
  change: bigint;
  inputs: NebUtxo[];
  sizeBytes: number;
}

export type NebBuildErrorCode = 'insufficient' | 'dust' | 'fee-cap' | 'too-many-inputs' | 'recipient' | 'amount' | 'self-check';

export class NebBuildError extends Error {
  readonly code: NebBuildErrorCode;
  constructor(code: NebBuildErrorCode, message: string) {
    super(message);
    this.name = 'NebBuildError';
    this.code = code;
  }
}

const HEX64_RE = /^[0-9a-f]{64}$/;

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

/** A malformed utxo is a caller bug or bad data from the network: refuse as 'self-check', sign nothing. */
function checkUtxos(utxos: readonly NebUtxo[]): void {
  const seen = new Set<string>();
  for (const u of utxos) {
    const bad = (why: string) => new NebBuildError('self-check', `Refusing to build: ${why}. Nothing was signed; refresh and try again.`);
    if (!u || typeof u.txid !== 'string' || !HEX64_RE.test(u.txid)) throw bad('a coin has a malformed transaction id');
    if (!Number.isInteger(u.index) || u.index < 0 || u.index > 0xffffffff) throw bad('a coin has a malformed output index');
    if (typeof u.amount !== 'bigint' || u.amount <= 0n || u.amount > NEB_MAX_AMOUNT) throw bad('a coin has an invalid amount');
    if (u.lockType !== 1) throw bad('a coin is not locked to a single Ed25519 key (lock type 1)');
    const key = `${u.txid}:${u.index}`;
    if (seen.has(key)) throw bad('the same coin was listed twice');
    seen.add(key);
  }
}

/** Largest amount first; ties by txid then index ascending. Does not modify the argument. */
export function sortNebUtxos(utxos: readonly NebUtxo[]): NebUtxo[] {
  return [...utxos].sort((a, b) => {
    if (a.amount !== b.amount) return a.amount > b.amount ? -1 : 1;
    if (a.txid !== b.txid) return a.txid < b.txid ? -1 : 1;
    return a.index - b.index;
  });
}

function sum(utxos: readonly NebUtxo[]): bigint {
  return utxos.reduce((a, u) => a + u.amount, 0n);
}

function feeCap(fee: bigint): NebBuildError {
  return new NebBuildError(
    'fee-cap',
    `Refusing to send: the network fee of ${formatNeb(fee)} NEB is above this wallet's cap of ${formatNeb(NEB_MAX_FEE)} NEB per transaction.`,
  );
}

/**
 * Pick inputs for `amount` (or everything for a sweep). Returns the inputs in
 * signing order (largest first), the fee, the change (0n when folded or
 * sweeping) and the amount the recipient receives.
 */
export function selectNebInputs(
  utxos: readonly NebUtxo[],
  amount: bigint,
  sweep: boolean,
): { inputs: NebUtxo[]; fee: bigint; change: bigint; amount: bigint } {
  checkUtxos(utxos);
  const sorted = sortNebUtxos(utxos);

  if (sweep) {
    if (sorted.length === 0) throw new NebBuildError('insufficient', 'There is nothing to send: no spendable NEB.');
    const inputs = sorted.slice(0, NEB_MAX_INPUTS);
    const total = sum(inputs);
    const fee = nebFeeForSize(nebPaymentSize(inputs.length, 1));
    if (fee > NEB_MAX_FEE) throw feeCap(fee);
    const send = total - fee;
    if (send <= 0n) throw new NebBuildError('insufficient', `The balance does not cover the network fee of ${formatNeb(fee)} NEB.`);
    if (send < NEB_MIN_OUTPUT) {
      throw new NebBuildError('dust', `After the fee only ${formatNeb(send)} NEB is left; the network refuses payments below ${formatNeb(NEB_MIN_OUTPUT)} NEB.`);
    }
    if (send > NEB_MAX_AMOUNT) throw new NebBuildError('amount', 'The amount is out of range.');
    return { inputs, fee, change: 0n, amount: send };
  }

  if (typeof amount !== 'bigint' || amount <= 0n) throw new NebBuildError('amount', 'Enter an amount above zero.');
  if (amount > NEB_MAX_AMOUNT) throw new NebBuildError('amount', 'The amount is out of range.');
  if (amount < NEB_MIN_OUTPUT) {
    throw new NebBuildError('dust', `The amount is too small: the network refuses payments below ${formatNeb(NEB_MIN_OUTPUT)} NEB.`);
  }

  let total = 0n;
  for (let n = 1; n <= Math.min(sorted.length, NEB_MAX_INPUTS); n += 1) {
    total += sorted[n - 1].amount;
    const fee1 = nebFeeForSize(nebPaymentSize(n, 1));
    const fee2 = nebFeeForSize(nebPaymentSize(n, 2));
    if (total >= amount + fee2 + NEB_DUST) {
      if (fee2 > NEB_MAX_FEE) throw feeCap(fee2);
      return { inputs: sorted.slice(0, n), fee: fee2, change: total - amount - fee2, amount };
    }
    if (total >= amount + fee1) {
      // Change would be below NEB_DUST (or there is no room for a change
      // output at all): it goes to the fee, one output.
      const fee = total - amount;
      if (fee > NEB_MAX_FEE) throw feeCap(fee);
      return { inputs: sorted.slice(0, n), fee, change: 0n, amount };
    }
  }

  const all = sum(sorted);
  if (sorted.length > NEB_MAX_INPUTS) {
    const needAll = amount + nebFeeForSize(nebPaymentSize(sorted.length, 1));
    if (all >= needAll) {
      throw new NebBuildError(
        'too-many-inputs',
        `This payment needs more than ${NEB_MAX_INPUTS} of your coins, more than one transaction can carry. Send a smaller amount, or send MAX first to combine coins.`,
      );
    }
  }
  const need = amount + nebFeeForSize(nebPaymentSize(Math.max(1, Math.min(sorted.length, NEB_MAX_INPUTS)), 1));
  throw new NebBuildError('insufficient', `Not enough NEB: this payment needs ${formatNeb(need)} NEB with the fee, and ${formatNeb(all)} NEB is spendable.`);
}

function checkDestination(to: NebDestination): void {
  if (!to || (to.lockType !== 1 && to.lockType !== 3) || !(to.lockData instanceof Uint8Array) || to.lockData.length !== 32) {
    throw new NebBuildError('recipient', 'This is not a valid NEB recipient.');
  }
}

function chainIdBytes(chainIdHex: string): Uint8Array {
  if (typeof chainIdHex !== 'string' || !HEX64_RE.test(chainIdHex)) throw new NebBuildError('self-check', 'neb: chain id must be 64 lowercase hex characters');
  return hexToBytes(chainIdHex);
}

/** Build and sign a payment, then verify it as a node would. Throws NebBuildError; never returns an unchecked transaction. */
export function buildNebTx(args: NebBuildArgs): NebSignedTx {
  const chainIdHex = args.chainIdHex ?? NEB_CHAIN_ID_HEX;
  const chainId = chainIdBytes(chainIdHex);
  checkDestination(args.to);
  checkUtxos(args.utxos);

  // The account must be internally consistent: a zeroed or mismatched account
  // would sign for a lock it does not own.
  const { account } = args;
  if (!account || !(account.secret instanceof Uint8Array) || account.secret.length !== 32) {
    throw new NebBuildError('self-check', 'The signing key is missing (is the wallet locked?).');
  }
  const pub = ed25519.getPublicKey(account.secret);
  const myLock = blake3(pub);
  if (
    !(account.publicKey instanceof Uint8Array) ||
    !equalBytes(pub, account.publicKey) ||
    !(account.lockData instanceof Uint8Array) ||
    !equalBytes(myLock, account.lockData) ||
    account.lockHex !== bytesToHex(myLock)
  ) {
    throw new NebBuildError('self-check', 'The signing key does not match this account (is the wallet locked?). Nothing was signed.');
  }

  const sel = selectNebInputs(args.utxos, args.amount, args.sweep);
  const outputs = [{ amount: sel.amount, lockType: args.to.lockType as number, lockData: Uint8Array.from(args.to.lockData) }];
  if (sel.change > 0n) outputs.push({ amount: sel.change, lockType: 1, lockData: Uint8Array.from(myLock) });
  if (outputs.length > NEB_MAX_OUTPUTS || sel.inputs.length > NEB_MAX_INPUTS) throw new NebBuildError('self-check', 'neb: too many inputs or outputs');
  if (sum(sel.inputs) !== sel.amount + sel.change + sel.fee) throw new NebBuildError('self-check', 'neb: builder invariant failed (inputs != outputs + fee)');

  const tx: NebTx = {
    version: 1,
    inputs: sel.inputs.map((u) => ({ prevTxid: hexToBytes(u.txid), prevIndex: u.index, witness: new Uint8Array(0) })),
    outputs,
  };
  const id = nebTxidBytes(tx);
  tx.inputs.forEach((input, i) => {
    const sig = ed25519.sign(nebSighash(chainId, id, i, sel.inputs[i].amount, 1, myLock), account.secret);
    input.witness = concatBytes(pub, sig);
  });
  const raw = serializeNebTx(tx, true);
  const sizeBytes = raw.length;
  const hex = bytesToHex(raw);
  const txid = bytesToHex(id);

  // Read-back: parse our own bytes and check everything a node would.
  try {
    if (sizeBytes !== nebPaymentSize(tx.inputs.length, outputs.length)) throw new Error('size differs from the fee estimate');
    assertNebFeeSane(sel.fee, sizeBytes);
    const check = verifyNebTx(
      hex,
      sel.inputs.map((u) => ({ amount: u.amount, lockType: 1, lockData: myLock })),
      chainIdHex,
    );
    if (check.txid !== txid) throw new Error('txid differs');
    if (check.fee !== sel.fee) throw new Error('fee differs');
    const back = parseNebTx(raw);
    if (back.outputs.length !== outputs.length) throw new Error('output count differs');
    back.outputs.forEach((o, i) => {
      if (o.amount !== outputs[i].amount || o.lockType !== outputs[i].lockType || !equalBytes(o.lockData, outputs[i].lockData)) {
        throw new Error(`output ${i} differs`);
      }
    });
    if (!equalBytes(back.outputs[0].lockData, args.to.lockData) || back.outputs[0].lockType !== args.to.lockType) throw new Error('recipient differs');
    if (back.outputs.length === 2 && (back.outputs[1].lockType !== 1 || !equalBytes(back.outputs[1].lockData, account.lockData))) {
      throw new Error('change does not go back to this account');
    }
  } catch (err) {
    if (err instanceof NebFeeError && err.code === 'fee-cap') throw new NebBuildError('fee-cap', err.message);
    const why = err instanceof Error ? err.message : String(err);
    throw new NebBuildError('self-check', `The built transaction failed its own check (${why}). Nothing was sent.`);
  }

  return { hex, txid, fee: sel.fee, amount: sel.amount, change: sel.change, inputs: sel.inputs, sizeBytes };
}

/**
 * Re-parse `hex` and verify it as a node would for the inputs this wallet can
 * spend. `spent[i]` is the output input i spends (amount, lock type, lock
 * data), in input order. Returns the txid and fee (inputs - outputs).
 *
 * Every input must spend a lock type 1 output: a witness of exactly 96 bytes
 * (public key || signature), BLAKE3(public key) equal to the spent lock data,
 * and ed25519.verify(sig, sighash, pub, { zip215: false }) true.
 *
 * MULTISIG (lock type 2) and every other lock type are REFUSED, not skipped:
 * this check guards what the wallet broadcasts, and the wallet never spends a
 * multisig output, so an input it cannot verify is an error. A coinbase is
 * refused too. Throws NebBuildError('self-check') on any failure.
 */
export function verifyNebTx(
  hex: string,
  spent: readonly { amount: bigint; lockType: number; lockData: Uint8Array }[],
  chainIdHex: string = NEB_CHAIN_ID_HEX,
): { txid: string; fee: bigint } {
  const fail = (why: string) => new NebBuildError('self-check', `neb: transaction check failed: ${why}`);
  const chainId = chainIdBytes(chainIdHex);
  if (typeof hex !== 'string' || hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-f]+$/.test(hex)) throw fail('not lowercase hex');
  if (hex.length / 2 > NEB_MAX_TX_BYTES) throw fail('larger than the network allows');
  let tx: NebTx;
  try {
    tx = parseNebTx(hexToBytes(hex));
  } catch (err) {
    throw fail(err instanceof Error ? err.message : 'unparseable');
  }
  if (isNebCoinbase(tx)) throw fail('a coinbase cannot be verified here');
  if (tx.inputs.length === 0 || tx.outputs.length === 0) throw fail('no inputs or no outputs');
  if (tx.inputs.length > NEB_MAX_INPUTS || tx.outputs.length > NEB_MAX_OUTPUTS) throw fail('too many inputs or outputs');
  if (spent.length !== tx.inputs.length) throw fail('the spent outputs do not match the inputs');
  const outpoints = new Set<string>();
  for (const input of tx.inputs) {
    const key = `${bytesToHex(input.prevTxid)}:${input.prevIndex}`;
    if (outpoints.has(key)) throw fail('the same coin is spent twice');
    outpoints.add(key);
  }

  const id = nebTxidBytes(tx);
  let inSum = 0n;
  tx.inputs.forEach((input, i) => {
    const prev = spent[i];
    if (!prev || typeof prev.amount !== 'bigint' || prev.amount <= 0n || prev.amount > NEB_MAX_AMOUNT) throw fail(`input ${i}: invalid spent amount`);
    if (!(prev.lockData instanceof Uint8Array) || prev.lockData.length !== 32) throw fail(`input ${i}: invalid spent lock`);
    if (prev.lockType !== 1) throw fail(`input ${i}: spends lock type ${prev.lockType}, which this wallet does not verify`);
    if (input.witness.length !== 96) throw fail(`input ${i}: witness is not 96 bytes`);
    const pub = input.witness.subarray(0, 32);
    const sig = input.witness.subarray(32);
    if (!equalBytes(blake3(pub), prev.lockData)) throw fail(`input ${i}: the key does not own the spent lock`);
    const msg = nebSighash(chainId, id, i, prev.amount, prev.lockType, prev.lockData);
    let ok = false;
    try {
      ok = ed25519.verify(sig, msg, pub, { zip215: false });
    } catch {
      ok = false;
    }
    if (!ok) throw fail(`input ${i}: the signature does not verify`);
    inSum += prev.amount;
  });
  const outSum = tx.outputs.reduce((a, o) => a + o.amount, 0n);
  if (outSum > inSum) throw fail('outputs exceed inputs');
  return { txid: bytesToHex(id), fee: inSum - outSum };
}
