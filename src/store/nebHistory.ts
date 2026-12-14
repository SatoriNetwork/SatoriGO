// The store's history read path for a NEB account (docs/design/neb-engine.md
// section 6 and 11). The rows come from the gateway's indexer through the
// gateway; balance and sending never depend on it.

import { formatNeb, nebAddressOfLockHex } from '../services/chain/neb';
import type { NebHistoryEntry } from '../services/chain/neb';
import type { LiveTransaction } from '../services/chain/electrumProvider';
import { nebRpcClient, nebLockHexOfWallet } from './nebBalances';

export const NEB_HISTORY_CATCHING_UP = 'History is catching up. Your balance is up to date.';
export const NEB_HISTORY_UNAVAILABLE = 'History is unavailable right now. Your balance is up to date.';

/** bigint base units -> whole-NEB number via the exact decimal string (display only). */
function toWholeNeb(base: bigint): number {
  const neg = base < 0n;
  const n = parseFloat(formatNeb(neg ? -base : base));
  return neg ? -n : n;
}

function addressOf(item: { lock: string; lockType: number } | undefined): string {
  if (!item) return '';
  try {
    return nebAddressOfLockHex(item.lock, item.lockType) ?? '';
  } catch {
    return '';
  }
}

/** The indexer's `time` is unix seconds; a LiveTransaction wants milliseconds. */
function toMs(time: number): number {
  return time < 1e12 ? time * 1000 : time;
}

export function toLiveTransaction(entry: NebHistoryEntry, ownLockHex: string, pending: boolean): LiveTransaction {
  const isSend = entry.sent > 0n;
  const fee = entry.fee ?? 0n;
  let counterparty = '';
  let amount: bigint;
  if (isSend) {
    amount = entry.sent - entry.received - fee;
    if (amount < 0n) amount = 0n;
    const list = entry.to?.list ?? [];
    // Change comes back to us: name the first recipient that is not this wallet.
    counterparty = addressOf(list.find((o) => o.lock !== ownLockHex) ?? list[0]);
  } else {
    amount = entry.received;
    // A mining reward has no sender; the counterparty stays empty (LiveTransaction has no coinbase flag).
    counterparty = entry.coinbase ? '' : addressOf(entry.from?.list[0]);
  }
  const confirmed = !pending && entry.height !== null;
  return {
    txid: entry.txid,
    asset: 'NEB',
    direction: isSend ? 'out' : 'in',
    amount: toWholeNeb(amount),
    feeEvr: isSend ? toWholeNeb(fee) : 0,
    status: confirmed ? 'confirmed' : 'pending',
    blockHeight: confirmed && entry.height !== null ? entry.height : undefined,
    timestamp: toMs(entry.time),
    counterparty,
  };
}

/**
 * Activity rows for `walletId`: pending first, then the indexer's entries as
 * they come (newest first). Never throws: 503 means the indexer is catching
 * up, anything else that it is unavailable; both answer no rows.
 */
export async function refreshNebHistory(walletId: string): Promise<{ rows: LiveTransaction[]; error: string | null }> {
  const lockHex = nebLockHexOfWallet(walletId);
  if (!lockHex) return { rows: [], error: NEB_HISTORY_UNAVAILABLE };
  try {
    const page = await nebRpcClient().history(lockHex, { limit: 100 });
    const rows = [
      ...page.pending.map((e) => toLiveTransaction(e, lockHex, true)),
      ...page.entries.map((e) => toLiveTransaction(e, lockHex, false)),
    ];
    return { rows, error: null };
  } catch (err) {
    const status = (err as { status?: number } | null)?.status;
    return { rows: [], error: status === 503 ? NEB_HISTORY_CATCHING_UP : NEB_HISTORY_UNAVAILABLE };
  }
}
