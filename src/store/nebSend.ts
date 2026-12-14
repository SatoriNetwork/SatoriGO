// The NEB send path (docs/design/neb-engine.md sections 4, 5, 7, 8 and
// 11): plan, then broadcast. Fail closed: any doubt refuses the send with a
// message a user can act on. The wallet never sends while an earlier payment
// is unconfirmed, because an unconfirmed output cannot be spent (spec 6.4).
//
// `deps.account()` hands out a COPY of the signing account every time; this
// file zeroes each copy in a finally.

import {
  decodeNebAddress,
  NebAddressError,
  buildNebTx,
  verifyNebTx,
  NebBuildError,
  parseNeb,
  formatNeb,
  readNebAccount,
  loadNebSends,
  recordNebSend,
  settleNebSends,
  pendingNebSend,
  zeroNebAccount,
  NEB_MAX_INPUTS,
} from '../services/chain/neb';
import type { NebRpc, NebAccount, NebSignedTx, NebSendRecord, NebDestination } from '../services/chain/neb';

export interface NebSendInput {
  to: string;
  /** As typed. Ignored when `sweep` is true. */
  amount: string;
  sweep: boolean;
}

export interface NebSendPlan {
  signed: NebSignedTx;
  /** The recipient exactly as validated (trimmed). */
  to: string;
  amountNeb: string;
  feeNeb: string;
  /** Amount plus fee: what leaves the wallet. */
  totalNeb: string;
  /** Non-fatal notes the review shows. A reason the send cannot proceed is thrown. */
  warnings: string[];
}

export interface NebSendDeps {
  rpc: NebRpc;
  walletId: string;
  /** A COPY of the signing account; the caller of this function zeroes it (here: in a finally). */
  account: () => NebAccount;
}

export type NebSendErrorCode =
  | 'locked'
  | 'pending'
  | 'lock-state'
  | 'recipient'
  | 'pq-not-yet'
  | 'amount'
  | 'insufficient'
  | 'build'
  | 'network'
  | 'txid-mismatch';

export class NebSendError extends Error {
  readonly code: NebSendErrorCode;
  constructor(code: NebSendErrorCode, message: string) {
    super(message);
    this.name = 'NebSendError';
    this.code = code;
  }
}

export const NEB_PENDING_MESSAGE = 'Waiting for your last payment to confirm.';
export const NEB_PQ_NOT_YET_MESSAGE = 'The network does not accept this address type yet.';
export const NEB_LOCK_STATE_MESSAGE =
  'This address was locked or moved to another key type by other software, so this wallet can no longer spend from it. Nothing was sent.';
const NETWORK_DOWN_MESSAGE = 'Could not reach the NEB network. Nothing was sent. Try again in a moment.';
const MAYBE_SENT_MESSAGE =
  'The connection dropped while sending. Your payment may have gone out. It will show up in Activity or drop within the hour. Do not send it again yet.';

function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

function recipientMessage(err: unknown): string {
  const code = err instanceof NebAddressError ? err.code : null;
  switch (code) {
    case 'prefix':
      return 'That is not a NEB address. NEB addresses start with neb1.';
    case 'checksum':
      return 'This address has a typo: its checksum does not match. Check it and try again.';
    case 'length':
      return 'This address is the wrong length. Check that you copied all of it.';
    case 'case':
      return 'This address mixes upper and lower case letters. Copy it again as it was given to you.';
    default:
      return 'Enter a valid NEB address (it starts with neb1).';
  }
}

/** A rpc/gateway failure before anything was sent -> a user-facing error. */
function networkError(err: unknown): NebSendError {
  if (err instanceof NebSendError) return err;
  const kind = (err as { kind?: string } | null)?.kind;
  // A refusal the gateway or node wrote in words (wrong chain, bad answer) is
  // already plain; a transport failure gets the generic sentence.
  if ((kind === 'shape' || kind === 'rpc') && err instanceof Error && err.message) {
    return new NebSendError('network', err.message);
  }
  return new NebSendError('network', NETWORK_DOWN_MESSAGE);
}

function fromBuildError(err: unknown, spendableTotal: bigint): NebSendError {
  if (err instanceof NebBuildError) {
    switch (err.code) {
      case 'insufficient':
        return new NebSendError(
          'insufficient',
          spendableTotal > 0n
            ? `Not enough NEB for this amount plus the network fee. You can send up to ${formatNeb(spendableTotal)} NEB minus the fee, or use Max to send the rest.`
            : 'Not enough spendable NEB for this payment and the network fee.',
        );
      case 'dust':
        return new NebSendError('amount', 'That amount is too small for the network to relay. Send a little more.');
      case 'amount':
        return new NebSendError('amount', 'Enter an amount greater than 0.');
      case 'recipient':
        return new NebSendError('recipient', 'The network cannot accept this recipient address.');
      case 'fee-cap':
        return new NebSendError(
          'build',
          'The network fee for this payment would be unusually high, so it was not built. Try a smaller amount or send in two steps.',
        );
      case 'too-many-inputs':
        return new NebSendError(
          'build',
          'This payment would need more than 255 outputs. Send a smaller amount first, then the rest after it confirms.',
        );
      default:
        return new NebSendError('build', 'The payment failed its own safety check and was not sent.');
    }
  }
  return new NebSendError('build', 'The payment could not be built. Nothing was sent.');
}

function openAccount(deps: NebSendDeps): NebAccount {
  try {
    return deps.account();
  } catch {
    throw new NebSendError('locked', 'Unlock your wallet to send.');
  }
}

/**
 * Build a plan. Reads the network state fresh every time (info, lock state,
 * UTXOs, mempool) and settles the send log first, so an old unconfirmed send
 * cannot be missed.
 */
export async function buildNebSendPlan(deps: NebSendDeps, input: NebSendInput): Promise<NebSendPlan> {
  // 1. recipient
  const to = input.to.trim();
  let dest: NebDestination;
  try {
    dest = decodeNebAddress(to);
  } catch (err) {
    throw new NebSendError('recipient', recipientMessage(err));
  }
  if (dest.lockType !== 1 && dest.lockType !== 3) {
    throw new NebSendError('recipient', 'Enter a valid NEB address (it starts with neb1).');
  }

  // 2. network info (the chain id check lives inside rpc.info)
  let info;
  try {
    info = await deps.rpc.info();
  } catch (err) {
    throw networkError(err);
  }
  if (dest.lockType === 3 && !info.keylocks) {
    throw new NebSendError('pq-not-yet', NEB_PQ_NOT_YET_MESSAGE);
  }

  // The public lock of this wallet; the secret copy is zeroed at once.
  const probe = openAccount(deps);
  const lockHex = probe.lockHex;
  const ownLockData = probe.lockData.slice();
  zeroNebAccount(probe);

  // 3. lock state
  try {
    const lock = await deps.rpc.lockState(lockHex);
    if (lock.state !== 'open') throw new NebSendError('lock-state', NEB_LOCK_STATE_MESSAGE);
  } catch (err) {
    throw err instanceof NebSendError ? err : networkError(err);
  }

  // 4 + 5. fresh read, then the settled send log
  let snapshot;
  let records: NebSendRecord[];
  try {
    snapshot = await readNebAccount(deps.rpc, lockHex);
    const live = new Set<string>();
    for (const u of [...snapshot.spendable, ...snapshot.maturing]) live.add(`${u.txid}:${u.index}`);
    const mempool = new Set(await deps.rpc.mempool());
    records = await settleNebSends(deps.walletId, live, mempool);
  } catch (err) {
    throw networkError(err);
  }
  if (snapshot.lock.state !== 'open') throw new NebSendError('lock-state', NEB_LOCK_STATE_MESSAGE);
  if (pendingNebSend(records)) throw new NebSendError('pending', NEB_PENDING_MESSAGE);

  const reserved = new Set<string>();
  for (const r of records) if (r.status === 'pending') for (const o of r.spent) reserved.add(o);
  const utxos = snapshot.spendable.filter((u) => !reserved.has(`${u.txid}:${u.index}`));

  // 6. amount
  let amount = 0n;
  if (!input.sweep) {
    try {
      amount = parseNeb(input.amount.trim());
    } catch (err) {
      throw new NebSendError('amount', err instanceof Error && err.message ? err.message : 'Enter a valid amount.');
    }
    if (amount <= 0n) throw new NebSendError('amount', 'Enter an amount greater than 0.');
  }

  // 7. build and self-check, then zero the copy
  const account = openAccount(deps);
  let signed: NebSignedTx;
  try {
    signed = buildNebTx({ account, utxos, to: dest, amount, sweep: input.sweep });
  } catch (err) {
    throw fromBuildError(err, snapshot.spendableTotal);
  } finally {
    zeroNebAccount(account);
  }

  // 8. warnings
  const warnings: string[] = [];
  if (input.sweep && snapshot.spendable.length > NEB_MAX_INPUTS) {
    warnings.push(
      `One payment holds at most ${NEB_MAX_INPUTS} outputs. The rest of your balance stays in your wallet and can be sent after this payment confirms.`,
    );
  }
  if (snapshot.maturingTotal > 0n) {
    warnings.push(
      `${formatNeb(snapshot.maturingTotal)} NEB is still maturing (mining rewards) and is not included.`,
    );
  }
  if (dest.lockType === 1 && toHex(dest.lockData) === toHex(ownLockData)) {
    warnings.push('The recipient is this same wallet.');
  }

  return {
    signed,
    to,
    amountNeb: formatNeb(signed.amount),
    feeNeb: formatNeb(signed.fee),
    totalNeb: formatNeb(signed.amount + signed.fee),
    warnings,
  };
}

/** Did the request possibly reach the node? Only a clear refusal says no. */
function definitelyNotSent(err: unknown): boolean {
  const e = err as { kind?: string; status?: number; message?: string } | null;
  if (!e) return false;
  if (e.kind === 'rpc') {
    // "already known" style refusals mean the node HAS the transaction.
    return !/already|duplicate|known|in mempool|exists/i.test(e.message ?? '');
  }
  if (e.kind === 'http') {
    const s = e.status ?? 0;
    return s >= 400 && s < 500 && s !== 408;
  }
  return false;
}

/**
 * Check the plan once more, send it, and record it. Any failure BEFORE the
 * request leaves is "nothing was sent". A failure after it may have left is
 * recorded as pending and said so.
 */
export async function broadcastNebPlan(deps: NebSendDeps, plan: NebSendPlan): Promise<{ txid: string }> {
  // The chain id is checked inside rpc.info().
  try {
    await deps.rpc.info();
  } catch (err) {
    throw networkError(err);
  }

  // A double click, or a send started elsewhere: never two at once.
  let existing: NebSendRecord[];
  try {
    existing = await loadNebSends(deps.walletId);
  } catch {
    throw new NebSendError('build', 'Could not read the send record, so nothing was sent. Try again.');
  }
  if (pendingNebSend(existing)) throw new NebSendError('pending', NEB_PENDING_MESSAGE);

  // The self-check once more, over the exact bytes about to leave.
  const account = openAccount(deps);
  try {
    const spent = plan.signed.inputs.map((u) => ({ amount: u.amount, lockType: 1, lockData: account.lockData }));
    const checked = verifyNebTx(plan.signed.hex, spent);
    if (checked.txid !== plan.signed.txid || checked.fee !== plan.signed.fee) {
      throw new NebSendError('build', 'The payment failed its own safety check and was not sent.');
    }
  } catch (err) {
    throw err instanceof NebSendError
      ? err
      : new NebSendError('build', 'The payment failed its own safety check and was not sent.');
  } finally {
    zeroNebAccount(account);
  }

  const record: NebSendRecord = {
    txid: plan.signed.txid,
    to: plan.to,
    amount: plan.signed.amount.toString(),
    fee: plan.signed.fee.toString(),
    spent: plan.signed.inputs.map((u) => `${u.txid}:${u.index}`),
    at: Date.now(),
    status: 'pending',
  };
  const remember = async () => {
    try {
      await recordNebSend(deps.walletId, record);
    } catch {
      // The payment is out; a failed local write must not hide that.
    }
  };

  let returned: string;
  try {
    returned = await deps.rpc.send(plan.signed.hex);
  } catch (err) {
    if (definitelyNotSent(err)) {
      const text = err instanceof Error && err.message ? ` ${err.message}` : '';
      throw new NebSendError('build', `The network refused this payment.${text} Nothing was sent.`.replace(/\s+\./g, '.'));
    }
    await remember();
    throw new NebSendError('network', MAYBE_SENT_MESSAGE);
  }

  await remember();
  if (returned !== plan.signed.txid) {
    throw new NebSendError(
      'txid-mismatch',
      'The network answered with a different transaction id than expected. The payment went out; check Activity before doing anything else.',
    );
  }
  return { txid: returned };
}
