// What is new in one account: the state kept for it and a new reading in, what to
// tell and the new state out. No network and no clock. Every chain is read into
// one of two shapes: a list of payments (Electrum, Zcash, NEB), or balances with
// whatever list of payments the chain has (EVM, Bittensor). A shared wallet is
// read into ids: of the payments that wait for a signature (Safe), or of the
// members' signatures (multisig). So are the payment channels that pay a wallet:
// ids of their payers' notes. Each of those is also read for whether its money
// is to be claimed now.

/** Money one transaction gave the account, net of what it took from it, in base
 *  units. `asset` is '' for the chain's own coin. */
export interface Gain {
  asset: string;
  base: bigint;
  decimals: number;
}

export interface ReadTx {
  id: string;
  /** Block height; 0 while unconfirmed. */
  height: number;
  /** The account's addresses it was listed under. */
  addresses: string[];
  /** Empty: it gave the account nothing. Absent: not worked out. */
  gains?: Gain[];
  /** The outputs it spends (`txid:index`), where known: a transaction that
   *  spends one an earlier payment spent has replaced it (a raised fee). */
  spends?: string[];
}

export interface PaymentsReading {
  kind: 'payments';
  /** The chain's height as the answering server has it. */
  tip: number;
  /** The addresses whose list was read. */
  addresses: string[];
  txs: ReadTx[];
  /** An address could not be read this time, and may be later. */
  unread?: boolean;
  /** The status of each list read, worked out from that list: what a server
   *  holding it answers when asked whether the address changed. */
  status?: Record<string, string | null>;
  /** The addresses not read, their status being the one kept: nothing in their
   *  lists has changed. */
  same?: string[];
}

export interface Balance {
  asset: string;
  base: bigint;
  decimals: number;
}

export interface Incoming {
  id: string;
  asset: string;
  base: bigint;
  height: number;
  /** It came back in a transaction the person sent themselves (a swap, a
   *  claim): counted, never told. */
  own?: boolean;
}

export interface BalancesReading {
  kind: 'balances';
  block: number;
  /** Only the assets that answered. */
  balances: Balance[];
  /** Payments to the account, where a list was asked for and answered. */
  incoming?: Incoming[];
  /** The transactions the person sent that carried no coin. One of them may
   *  bring coin back inside a contract (a claim, a token swapped for coin),
   *  which no list names. */
  calls?: { id: string; height: number }[];
  /** How many runs a rise waits for the list to name it. 0 where nothing lists. */
  patience: number;
}

export interface WaitingReading {
  kind: 'waiting';
  /** Of the payments, signatures or channel notes, those there now: the ones not seen before (untold) are told. */
  ids: string[];
  /** Of `ids`, those that are marked seen and not told. */
  quiet?: string[];
}

export interface ClaimReading {
  kind: 'claim';
  /** From when a claim on the channel is due soon, by the coins seen now, in what its lock counts. */
  from: number;
  /** That time has come and there is money to claim. */
  due: boolean;
  /** The lock's last stretch has come, and `from` was before it: a claim told of till now is told of once more. */
  last: boolean;
  /** When the payer last wrote of the channel, by their clock, in seconds. Absent where no note was read. */
  note?: number;
  /** The phone's time, in seconds. */
  now: number;
}

export type Reading = PaymentsReading | BalancesReading | WaitingReading | ClaimReading;

export interface News {
  /** The same for the same money every time it is worked out. */
  ref: string;
  asset: string;
  base: bigint;
  decimals: number;
}

/** What a run has to tell: money that came, or news of a shared wallet's payment or of a channel, `ref` its id, or
 *  that a channel's money is to be claimed. */
export type Told = News | { ref: string; waits: true };

interface AssetState {
  bal: string;
  /** Told from the list since `bal` was taken. */
  told: string;
  waits: number;
  /** Listed payments at or below this block are old. */
  floor: number;
  /** What `bal` was before it last changed, until a second look shows the same
   *  balance as the last one. */
  was?: string;
}

export type AccountState =
  | {
      kind: 'payments';
      tip: number;
      addresses: string[];
      seen: string[];
      /** The height of the last look, kept while `tip` is held back under it. */
      look?: number;
      /** The status of each address whose list was read whole, with nothing
       *  of that list left for later. Null: nothing was ever listed. */
      status?: Record<string, string | null>;
    }
  | { kind: 'balances'; block: number; floor: number; seen: string[]; assets: Record<string, AssetState> }
  | { kind: 'waiting'; seen: string[] }
  /** `from`: of the coins last seen on the channel. `told`: the time of the payer's latest note when its claim was
   *  told of, absent until it was. `toldLast`: it was last told of in the lock's last stretch. */
  | { kind: 'claim'; from: number; told?: number; toldLast?: true };

/** Blocks under the last look that an unseen payment is still new: a server can
 *  answer a few blocks behind the one asked before. */
export const MARGIN = 20;
/** Payments remembered beyond what the server lists now. */
const SEEN_CAP = 2000;
/** A node answering from this far back or less is behind, and is not believed. */
const BEHIND = 10_000;

/** Enough of a transaction id to tell it from every other one, to keep the state small. */
export const short = (txid: string) => txid.slice(0, 20);
const spentKey = (outpoint: string) => `i${outpoint.slice(0, 20)}${outpoint.slice(64)}`;
const isSpent = (key: string) => key.startsWith('i');
/** Inputs remembered of one payment. */
const SPENDS_KEPT = 20;
const rowKey = (row: { id: string; asset: string }) => `${row.id.toLowerCase()}:${row.asset}`;

/** `sameLists`: a list was not read again, so a payment not listed now may
 *  still be in that one. Only the inputs, which no list holds, are then cut. */
function remember(before: readonly string[], now: readonly string[], sameLists = false): string[] {
  const listed = new Set(now);
  const rest = before.filter((k) => !listed.has(k));
  if (!sameLists) return [...rest.slice(-SEEN_CAP), ...listed];
  let spare = rest.filter(isSpent).length - SEEN_CAP;
  return [...rest.filter((k) => !isSpent(k) || spare-- <= 0), ...listed];
}

/** Whether an address's list is the one already read: the status the server
 *  gives of it now is the one kept. Without a status from either, it is not. */
export function sameList(state: AccountState | undefined, address: string, status: unknown): boolean {
  if (state?.kind !== 'payments') return false;
  const known = state.status?.[address];
  return known !== undefined && known === status;
}

/** The statuses to keep. A list not read again keeps its own. A list read takes
 *  its new one unless a payment listed in it is still to be read (`held`):
 *  beside that one, a status would have the next run pass over the address. */
function statusesOf(state: AccountState | undefined, reading: PaymentsReading, held: ReadonlySet<string>) {
  const status: Record<string, string | null> = {};
  for (const a of reading.same ?? []) {
    const known = state?.kind === 'payments' ? state.status?.[a] : undefined;
    if (known !== undefined) status[a] = known;
  }
  for (const [a, now] of Object.entries(reading.status ?? {})) if (!held.has(a)) status[a] = now;
  return Object.keys(status).length ? { status } : {};
}

function newness(state: Extract<AccountState, { kind: 'payments' }>, reading: PaymentsReading) {
  const seen = new Set(state.seen);
  const known = new Set(state.addresses);
  // The lower of the two, so one answer with a height far too high hides nothing.
  const last = Math.min(state.tip, reading.tip);
  // An address first read now: whatever it held at the last look was there
  // before, wherever the account's own height is held back.
  const lastLook = Math.min(state.look ?? state.tip, reading.tip);
  return (tx: ReadTx) => {
    if (seen.has(short(tx.id))) return false;
    if (tx.height <= 0) return true;
    return tx.height > (tx.addresses.some((a) => known.has(a)) ? last - MARGIN : lastLook);
  };
}

/** The transactions whose detail the reader has to fetch. */
export function unknownTxids(state: AccountState | undefined, reading: PaymentsReading): string[] {
  if (state?.kind !== 'payments') return [];
  return reading.txs.filter(newness(state, reading)).map((t) => t.id);
}

/** Whether the balances moved, so that the list of payments is worth asking for. */
export function needsHistory(state: AccountState | undefined, reading: BalancesReading): boolean {
  if (state?.kind !== 'balances') return false;
  return reading.balances.some((b) => {
    const known = state.assets[b.asset];
    return known !== undefined && known.bal !== b.base.toString();
  });
}

function advancePayments(state: AccountState | undefined, reading: PaymentsReading): { state: AccountState; news: News[] } {
  if (state?.kind !== 'payments') {
    return {
      state: {
        kind: 'payments',
        tip: reading.tip,
        addresses: [...reading.addresses],
        seen: reading.txs.map((t) => short(t.id)),
        ...statusesOf(state, reading, new Set()),
      },
      news: [],
    };
  }
  const isNew = newness(state, reading);
  const news: News[] = [];
  const done: string[] = [];
  const told = new Set(state.seen);
  // What was not read stays new until it is, as with a missing detail.
  let missed = reading.unread === true;
  /** The addresses a payment still to be read is listed under. */
  const held = new Set<string>();
  for (const tx of reading.txs) {
    if (isNew(tx)) {
      if (!tx.gains) {
        missed = true;
        for (const a of tx.addresses) held.add(a);
        continue;
      }
      const spends = (tx.spends ?? []).slice(0, SPENDS_KEPT).map(spentKey);
      if (!spends.some((k) => told.has(k))) {
        for (const g of tx.gains) if (g.base > 0n) news.push({ ref: `${tx.id}:${g.asset}`, ...g });
      }
      if (tx.gains.length) done.push(...spends);
    }
    done.push(short(tx.id));
  }
  return {
    state: {
      kind: 'payments',
      // Held back while something is missing, so that it stays new until read.
      tip: missed ? state.tip : reading.tip,
      ...(missed ? { look: reading.tip } : {}),
      addresses: [...new Set([...state.addresses, ...reading.addresses])],
      seen: remember(state.seen, done, (reading.same ?? []).length > 0),
      ...statusesOf(state, reading, held),
    },
    news,
  };
}

const fresh = (b: { base: bigint | string }, floor: number): AssetState => ({ bal: b.base.toString(), told: '0', waits: 0, floor });

function advanceBalances(state: AccountState | undefined, reading: BalancesReading): { state: AccountState; news: News[] } {
  const { block, balances, patience } = reading;
  if (state?.kind !== 'balances') {
    const assets = Object.fromEntries(balances.map((b) => [b.asset, fresh(b, block)]));
    return { state: { kind: 'balances', block, floor: block, seen: [], assets }, news: [] };
  }
  if (block < state.block && state.block - block < BEHIND) return { state, news: [] };

  const news: News[] = [];
  const seen = new Set(state.seen);
  const listed: string[] = [];
  const told: Record<string, bigint> = {};
  for (const row of reading.incoming ?? []) {
    const asset = balances.find((b) => b.asset === row.asset);
    // A row past the block the balances were read at waits for them.
    if (!asset || row.height > block) continue;
    const key = rowKey(row);
    listed.push(key);
    if (seen.has(key) || row.base <= 0n || row.height <= (state.assets[row.asset]?.floor ?? state.floor)) continue;
    seen.add(key);
    if (!row.own) news.push({ ref: rowKey(row), asset: row.asset, base: row.base, decimals: asset.decimals });
    told[row.asset] = (told[row.asset] ?? 0n) + row.base;
  }
  // An own call not seen before: the coin it brought back is no money received.
  let called = false;
  for (const call of reading.calls ?? []) {
    if (call.height > block) continue;
    const key = `${call.id.toLowerCase()}:call`;
    listed.push(key);
    called ||= !seen.has(key) && call.height > (state.assets['']?.floor ?? state.floor);
  }

  const assets = { ...state.assets };
  for (const b of balances) {
    const a = assets[b.asset];
    if (!a) {
      assets[b.asset] = fresh(b, block);
      continue;
    }
    const sinceBal = BigInt(a.told) + (told[b.asset] ?? 0n);
    const unnamed = b.base - BigInt(a.bal) - sinceBal;
    // `was` is for one short answer of a server, and is gone at the next look
    // that agrees: kept longer, that much money coming in again is never told.
    const moved = { ...fresh(b, a.floor), was: a.bal === b.base.toString() ? undefined : a.bal };
    if (unnamed <= 0n || b.base.toString() === a.was || (called && b.asset === '')) {
      // Named, spent, back to what it was before a short answer, or the
      // person's own doing: nothing to add.
      assets[b.asset] = moved;
    } else if (a.waits + 1 >= patience) {
      news.push({ ref: `${b.asset}:from:${a.bal}`, asset: b.asset, base: unnamed, decimals: b.decimals });
      // The list may still name it later: that row is now old.
      assets[b.asset] = { ...moved, floor: patience > 0 ? block : a.floor };
    } else {
      assets[b.asset] = { ...a, told: sinceBal.toString(), waits: a.waits + 1 };
    }
  }
  return { state: { kind: 'balances', block, floor: state.floor, seen: remember(state.seen, listed), assets }, news };
}

/** Of the waiting payments `ids`, those not told or seen before: only they have to be read. */
export function untold(state: AccountState | undefined, ids: readonly string[]): string[] {
  if (state?.kind !== 'waiting') return [...ids];
  const seen = new Set(state.seen);
  return ids.filter((id) => !seen.has(short(id)));
}

function advanceWaiting(state: AccountState | undefined, reading: WaitingReading): { state: AccountState; news: Told[] } {
  const ids = reading.ids.map(short);
  if (state?.kind !== 'waiting') return { state: { kind: 'waiting', seen: ids }, news: [] };
  const quiet = new Set(reading.quiet);
  const news: Told[] = untold(state, reading.ids).filter((ref) => !quiet.has(ref)).map((ref) => ({ ref, waits: true }));
  return { state: { kind: 'waiting', seen: remember(state.seen, ids) }, news };
}

/** A channel's claim is told once, once more when its lock's last stretch comes after that, and again when its payer
 *  has written since: of more, paid after it. What is told in the last stretch has the ref `last`. */
function advanceClaim(state: AccountState | undefined, { from, due, last, note, now }: ClaimReading): { state: AccountState; news: Told[] } {
  let { told, toldLast } = state?.kind === 'claim' ? state : ({} as { told?: number; toldLast?: true });
  const tell = due && (told === undefined || (note ?? 0) > told || (last && !toldLast));
  if (tell) {
    // Never back: the relays may answer now with an older note than the one gone by before.
    told = Math.max(told ?? 0, note ?? now);
    toldLast = last || undefined;
  }
  return {
    state: { kind: 'claim', from, ...(told === undefined ? {} : { told }), ...(toldLast ? { toldLast } : {}) },
    news: tell ? [{ ref: last ? 'last' : 'claim', waits: true }] : [],
  };
}

export function advance(state: AccountState | undefined, reading: PaymentsReading | BalancesReading): { state: AccountState; news: News[] };
export function advance(state: AccountState | undefined, reading: Reading): { state: AccountState; news: Told[] };
export function advance(state: AccountState | undefined, reading: Reading): { state: AccountState; news: Told[] } {
  if (reading.kind === 'waiting') return advanceWaiting(state, reading);
  if (reading.kind === 'claim') return advanceClaim(state, reading);
  return reading.kind === 'payments' ? advancePayments(state, reading) : advanceBalances(state, reading);
}

/** What the open app has shown the person of one account, as the shell keeps it. */
export interface Shown {
  /** The payments that were on the screen. */
  txids?: string[];
  /** The balances that were on the screen, in base units, and the block they
   *  were read at. */
  block?: number;
  balances?: { asset: string; base: string }[];
}

/** What the open app has shown the person: it is noted and never told. Every run
 *  is handed the same one until the app writes another, so applied again, or
 *  after a look newer than it, it changes nothing. What of it cannot be read is
 *  left out. With no state yet there is nothing to note, as the first look tells
 *  nothing. */
export function markSeen(state: AccountState | undefined, shown: Shown | undefined): AccountState | undefined {
  // Nothing of a claim is shown by a screen.
  if (!state || state.kind === 'claim' || !shown || typeof shown !== 'object') return state;
  if (state.kind !== 'balances') {
    const txids = Array.isArray(shown.txids) ? shown.txids.filter((t) => typeof t === 'string') : [];
    return { ...state, seen: remember(state.seen, [...state.seen, ...txids.map(short)]) };
  }
  // Balances older than the last look would bring back a rise told since; with
  // no block they cannot be placed.
  const { block, balances } = shown;
  if (typeof block !== 'number' || !Number.isSafeInteger(block) || block < state.block || !Array.isArray(balances)) return state;
  const assets = { ...state.assets };
  for (const b of balances) {
    if (typeof b?.asset === 'string' && typeof b.base === 'string' && /^\d+$/.test(b.base)) assets[b.asset] = fresh(b, block);
  }
  return { ...state, block, assets };
}
