// The NEB send record (the NEB engine design notes §7, "One send at a time").
// After a broadcast the wallet records the txid and the outpoints it spent;
// until that transaction is seen confirmed (its inputs are gone from
// getutxos) or NEB_SEND_PENDING_MS pass without it in the mempool, Send is
// blocked and the spent outpoints are never selected again.
//
// WHERE. The extension's key-value storage (services/storage.ts), key
// `neb:sends:<walletId>`. Public data only: txids, an address, amounts as
// decimal strings, outpoints, a time. Only the fields of NebSendRecord are
// ever written, whatever object a caller hands in, so no key material can
// reach storage through here. Capped at NEB_SEND_CAP records, newest first.
//
// Read-modify-write per wallet is serialised (the historyClient.ts pattern),
// so a settle and a new record at the same moment cannot drop each other.

import { getStorage } from '../../storage';

export interface NebSendRecord {
  txid: string;
  to: string;
  amount: string;
  fee: string;
  /** "txid:index" of every input. */
  spent: string[];
  /** ms since epoch: when it was broadcast. */
  at: number;
  status: 'pending' | 'confirmed' | 'dropped';
}

export const NEB_SEND_PENDING_MS = 60 * 60_000;
/** Records kept per wallet. */
export const NEB_SEND_CAP = 100;

const KEY_PREFIX = 'neb:sends:';
const TXID_RE = /^[0-9a-f]{64}$/;
const OUTPOINT_RE = /^[0-9a-f]{64}:[0-9]{1,10}$/;
const UINT_RE = /^[0-9]{1,20}$/;
const ADDRESS_RE = /^neb1[02-9ac-hj-np-z]{55,90}$/;
/** A payment has at most 255 inputs (spec 5.4). */
const MAX_SPENT = 255;

export function nebSendsKey(walletId: string): string {
  if (typeof walletId !== 'string' || walletId.length === 0 || walletId.length > 200) {
    throw new Error('NEB send log: invalid wallet id.');
  }
  return `${KEY_PREFIX}${walletId}`;
}

/** A record as this build writes it, or null: a shape it did not write is
 *  dropped, never guessed. Copies only the known fields. */
function cleanRecord(v: unknown): NebSendRecord | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.txid !== 'string' || !TXID_RE.test(o.txid)) return null;
  if (typeof o.to !== 'string' || !ADDRESS_RE.test(o.to)) return null;
  if (typeof o.amount !== 'string' || !UINT_RE.test(o.amount)) return null;
  if (typeof o.fee !== 'string' || !UINT_RE.test(o.fee)) return null;
  if (!Array.isArray(o.spent) || o.spent.length === 0 || o.spent.length > MAX_SPENT) return null;
  if (!o.spent.every((s) => typeof s === 'string' && OUTPOINT_RE.test(s))) return null;
  if (typeof o.at !== 'number' || !Number.isSafeInteger(o.at) || o.at < 0) return null;
  if (o.status !== 'pending' && o.status !== 'confirmed' && o.status !== 'dropped') return null;
  return {
    txid: o.txid,
    to: o.to,
    amount: o.amount,
    fee: o.fee,
    spent: [...new Set(o.spent as string[])],
    at: o.at,
    status: o.status,
  };
}

/** Newest first, one record per txid (the first one seen wins), capped. */
function normalize(records: readonly NebSendRecord[]): NebSendRecord[] {
  const byTxid = new Map<string, NebSendRecord>();
  for (const r of records) if (!byTxid.has(r.txid)) byTxid.set(r.txid, r);
  return [...byTxid.values()].sort((a, b) => b.at - a.at).slice(0, NEB_SEND_CAP);
}

/** The wallet's send records, newest first; [] when none or unreadable. */
export async function loadNebSends(walletId: string): Promise<NebSendRecord[]> {
  const key = nebSendsKey(walletId);
  try {
    const v = await getStorage().get<unknown>(key);
    if (!Array.isArray(v)) return [];
    const out: NebSendRecord[] = [];
    for (const item of v) {
      const r = cleanRecord(item);
      if (r) out.push(r);
    }
    return normalize(out);
  } catch {
    return [];
  }
}

async function save(walletId: string, records: readonly NebSendRecord[]): Promise<NebSendRecord[]> {
  const rows = normalize(records);
  await getStorage().set(nebSendsKey(walletId), rows);
  return rows;
}

const queues = new Map<string, Promise<unknown>>();

function serialized<T>(walletId: string, fn: () => Promise<T>): Promise<T> {
  const key = nebSendsKey(walletId);
  const prev = queues.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const tail = next.catch(() => undefined);
  queues.set(key, tail);
  void tail.then(() => {
    if (queues.get(key) === tail) queues.delete(key);
  });
  return next;
}

/** Add a record (replacing one with the same txid). Rejects a record this
 *  build would not read back, and a storage failure: the caller decides what
 *  a lost record means. Returns the records. */
export function recordNebSend(walletId: string, rec: NebSendRecord): Promise<NebSendRecord[]> {
  return serialized(walletId, async () => {
    const clean = cleanRecord(rec);
    if (!clean) throw new Error('NEB send log: the record is not valid.');
    const records = await loadNebSends(walletId);
    return save(walletId, [clean, ...records.filter((r) => r.txid !== clean.txid)]);
  });
}

/**
 * Settle the pending records against a fresh read:
 *   confirmed  none of its `spent` outpoints is in `liveOutpoints`;
 *   dropped    older than NEB_SEND_PENDING_MS, its txid not in `mempool`, and
 *              its outpoints still live.
 * Anything else stays pending. Writes only when something changed.
 */
export function settleNebSends(
  walletId: string,
  liveOutpoints: ReadonlySet<string>,
  mempool: ReadonlySet<string>,
  now: number = Date.now(),
): Promise<NebSendRecord[]> {
  return serialized(walletId, async () => {
    const records = await loadNebSends(walletId);
    let changed = false;
    const next = records.map((r): NebSendRecord => {
      if (r.status !== 'pending') return r;
      if (!r.spent.some((o) => liveOutpoints.has(o))) {
        changed = true;
        return { ...r, status: 'confirmed' };
      }
      if (now - r.at > NEB_SEND_PENDING_MS && !mempool.has(r.txid)) {
        changed = true;
        return { ...r, status: 'dropped' };
      }
      return r;
    });
    return changed ? save(walletId, next) : records;
  });
}

/** The newest record still 'pending', or null. */
export function pendingNebSend(records: readonly NebSendRecord[]): NebSendRecord | null {
  let best: NebSendRecord | null = null;
  for (const r of records) if (r.status === 'pending' && (!best || r.at > best.at)) best = r;
  return best;
}

/** Remove the wallet's records (with the wallet). Queued behind any write in
 *  flight, so a write cannot land after the delete and resurrect the key. */
export async function deleteNebSends(walletId: string, storage = getStorage()): Promise<void> {
  const key = nebSendsKey(walletId);
  await serialized(walletId, () => storage.remove(key));
}
