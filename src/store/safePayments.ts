// One shared wallet (Safe) as its screen shows it, and what a person does with it: sign a payment, send one, take one
// in as text. The chain says what the wallet is (evm/safeChain.ts); Safe's service and a pasted text only bring
// payments and signatures (evm/safeService.ts, evm/safeShare.ts).
//
// Safe's service is asked when the screen opens, when the person asks again and before a new payment is signed, never on
// a timer. What this phone signed or took in is kept here until its number is used, so a service that is down loses
// nothing.
//
// Everything EVM is reached through loadEvmModules() (the build flag). The type-only imports are erased at compile time.

import { create } from 'zustand';
import { loadEvmModules } from '../services/chain/engine';
import { evmCodeIsContract } from '../services/recipientRisk';
import { getStorage } from '../services/storage';
import type { SafeTx, SafeTxMeaning } from '../services/chain/evm/safe';
import type { SafeState } from '../services/chain/evm/safeChain';
import type { SafeWaiting } from '../services/chain/evm/safeService';
import type { EvmRpcBatchResult, EvmRpcClient } from '../services/chain/evm/rpc';
import { evmProviderFor } from './evmBalances';
import { planEvmCall, type EvmCallPlan } from './evmCall';
import { loadEvmChainInfos, evmExplorerTxUrl, type EvmChainInfo } from './evmChains';
import { broadcastEvmPlan, EvmSendError, EvmUnansweredSendError, settleUnansweredEvmSend } from './evmSend';
import {
  activeFamily,
  followEvmBroadcast,
  liveEvmNonces,
  liveService,
  useLiveStore,
  walletEvmTokens,
} from './liveStore';
import { CHANGED, failureWords, FOLLOW_EVERY_MS, FOLLOW_FOR_MS, UNREAD, writeQueue } from './writeAndFollow';

export interface SafeRef {
  chainKey: string;
  address: string;
}

/** A token as this wallet knows it. A null symbol is a token it does not know: its address is shown, never a name. */
export interface SafeToken {
  address: string;
  symbol: string | null;
  /** Null when the token does not say. */
  decimals: number | null;
}

export interface SafeHolding {
  /** Null is the chain's coin. */
  token: SafeToken | null;
  amount: bigint;
}

export interface SafePayment {
  hash: string;
  tx: SafeTx;
  meaning: SafeTxMeaning;
  /** Signatures from anywhere, unproved: what sending and passing on start from. */
  candidates: string[];
  /** The owners the Safe would count now. */
  signed: string[];
  /** Signatures on the service's list that this phone cannot read: a contract owner's, for one. */
  unread: number;
  /** Signatures that read as no owner's. */
  strangers: number;
  onService: boolean;
  /** This phone has an owner's signature that the service's list lacks, the payment being on it or not. */
  unlisted: boolean;
  hashDiffers: boolean;
  sentTxid?: string;
  /** The line of text (or QR) that passes it on, with the signatures this phone checked. */
  share: string;
}

/** 'not-sent': the node would not take it and has no trace of it. 'no-trace': it has none FOLLOW_FOR_MS after it was
 *  sent, which is not to say it never will. Both have paid nothing and may be sent again. */
export type SafeSentKind = 'pending' | 'not-sent' | 'no-trace' | 'done' | 'payment-failed' | 'reverted' | 'number-used' | 'unclear';

/** The ends whose words say that nothing was paid: told only while the Safe's number is still free. */
const SAYS_UNPAID: readonly SafeSentKind[] = ['not-sent', 'no-trace', 'reverted'];

/** A payment sent from here, and how the chain says it went. */
export interface SafeSent {
  hash: string;
  tx: SafeTx;
  meaning: SafeTxMeaning;
  txid: string;
  explorerUrl: string;
  kind: SafeSentKind;
  /** Still pending FOLLOW_FOR_MS after it was sent: looked at again only on a refresh. */
  late: boolean;
  /** The node never answered the sending: it may have left, or not. */
  unsure: boolean;
}

/** What a confirm step was drawn from. Signing and sending refuse when the Safe or the account is no longer this. */
export interface SafeDraft {
  tx: SafeTx;
  /** What `tx` does, worked out from its own fields. */
  meaning: SafeTxMeaning;
  hash: string;
  account: string;
  seen: string;
}

export interface SafeSendQuote extends SafeDraft {
  plan: EvmCallPlan;
  /** The sender is an owner who has not signed: sending is their signature. */
  signsToo: boolean;
}

export type SafeDone =
  | {
      ok: true;
      hash: string;
      /** What to say beside it: why Safe's service does not have it, or that the page could not be read again. */
      note: string | null;
      /** The page could not be read again: it still shows things as they were before. */
      stale?: boolean;
    }
  /** `again`: nothing was signed, as the number was taken. This is the payment with the next one, to be shown. */
  | { ok: false; message: string; changed?: boolean; again?: SafeDraft };

export type SafeQuoted = { ok: true; quote: SafeSendQuote } | { ok: false; message: string };

interface SafeView {
  ref: SafeRef | null;
  chain: EvmChainInfo | null;
  loading: boolean;
  safe: SafeState | null;
  /** Why the shared wallet could not be read. */
  problem: string | null;
  holdings: SafeHolding[];
  /** False when a balance did not answer. */
  holdingsComplete: boolean;
  /** By lower-case address. */
  tokens: Record<string, SafeToken>;
  payments: SafePayment[];
  /** The waiting payments shown are all this phone knows of: only then has a new one a number. In memory only. */
  waitingRead: boolean;
  /** Why the list from Safe's service is not here. */
  serviceNote: string | null;
  leftOut: number;
  more: boolean;
  sent: SafeSent[];
}

interface SafePaymentsState extends SafeView {
  /** The sendings send() is at work on: the payment's hash, by chain, shared wallet and number. open() and close()
   *  leave it: it is of the phone, not of a screen. */
  underWay: Readonly<Record<string, string>>;
  open(ref: SafeRef): Promise<void>;
  /** A payment out of the Safe, numbered after those waiting. Null before the Safe and they are read, and for an
   *  address that is not one: mixed capitals that do not add up are a typo, never to be written over. */
  payment(token: string | null, to: string, amount: bigint): SafeTx | null;
  /** The transaction that only uses up number `nonce`. */
  rejection(nonce: bigint): SafeTx | null;
  /** What a confirm step for `tx` holds. Null with no Safe read or no account to sign. */
  draft(tx: SafeTx): SafeDraft | null;
  refresh(): Promise<void>;
  close(): void;
  take(text: string): Promise<SafeDone>;
  sign(draft: SafeDraft): Promise<SafeDone>;
  putOnList(hash: string): Promise<SafeDone>;
  quoteSend(hash: string): Promise<SafeQuoted>;
  send(quote: SafeSendQuote): Promise<SafeDone>;
  isContract(address: string): Promise<boolean>;
}

const EMPTY: SafeView = {
  ref: null,
  chain: null,
  loading: false,
  safe: null,
  problem: null,
  holdings: [],
  holdingsComplete: true,
  tokens: {},
  payments: [],
  waitingRead: false,
  serviceNote: null,
  leftOut: 0,
  more: false,
  sent: [],
};

// ---------------------------------------------------------------------------
// What the screen builds a confirm step from
// ---------------------------------------------------------------------------

/** The account that would sign and send: the open EVM account, or null. */
export function safeSigner(): string | null {
  return activeFamily() === 'evm' ? useLiveStore.getState().address || null : null;
}

export const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export const among = (owners: readonly string[], account: string | null) => !!account && owners.some((o) => sameAddress(o, account));

export const isSafeOwner = (safe: SafeState | null, address: string | null) => !!safe && among(safe.owners, address);

/** Everything about a Safe that a signer relies on, as one string. */
function seenOf(safe: SafeState): string {
  return JSON.stringify([
    safe.singleton,
    safe.owners,
    safe.threshold,
    safe.nonce.toString(),
    safe.modules,
    safe.guard,
    safe.foreignHandler,
  ]);
}

/** The number a new payment gets: the lowest one, from the chain's on, that no payment an owner has signed holds. A
 *  gap left by a payment someone took off the list is filled first: nothing after it can be sent before. */
export function nextSafeNonce(safe: SafeState, payments: readonly SafePayment[]): bigint {
  let nonce = safe.nonce;
  while (payments.some((p) => p.tx.nonce === nonce && p.signed.length)) nonce += 1n;
  return nonce;
}

const numberKey = (ref: SafeRef, nonce: bigint) => `${ref.chainKey}:${ref.address.toLowerCase()}:${nonce}`;

/** Why no sending of the payment `hash`, number `nonce`, may start: this phone has one with that number under way,
 *  kept or followed, this payment's or another's. Null when it has none. */
export function safeNumberTaken(
  { ref, underWay, payments, sent }: Pick<SafePaymentsState, 'ref' | 'underWay' | 'payments' | 'sent'>,
  hash: string,
  nonce: bigint,
): string | null {
  const going =
    (ref && underWay[numberKey(ref, nonce)]) ??
    payments.find((p) => p.tx.nonce === nonce && p.sentTxid)?.hash ??
    sent.find((s) => s.tx.nonce === nonce && s.kind === 'pending')?.hash;
  if (!going) return null;
  return going === hash
    ? 'This payment is already being sent.'
    : `Another payment with number ${nonce} is on its way. Wait until the network says how it ended.`;
}

// ---------------------------------------------------------------------------
// What this phone keeps
// ---------------------------------------------------------------------------

/** A sending of a payment from this phone that the chain has not yet told the end of. */
interface Sending {
  txid: string;
  /** The node never answered it. */
  unsure: boolean;
  /** The account it was sent from. */
  from: string;
  /** When, in ms. */
  at: number;
}

export interface Kept {
  /** The payment and its signatures as evm/safeShare.ts writes them: read back through the same strict reader. */
  share: string;
  sending?: Sending;
}

interface KeptPayment {
  tx: SafeTx;
  hash: string;
  signatures: string[];
  sending?: Sending;
}

function sendingOf(row: Kept): Sending | undefined {
  const s = row.sending;
  const whole = s && typeof s.txid === 'string' && typeof s.unsure === 'boolean' && typeof s.from === 'string' && typeof s.at === 'number';
  return whole ? { txid: s.txid, unsure: s.unsure, from: s.from, at: s.at } : undefined;
}

// A backup carries these rows: their key has its line in services/chain/backupRecords.ts.
export const keptKey = (ref: SafeRef) => `safePayments:${ref.chainKey}:${ref.address.toLowerCase()}`;

type Evm = NonNullable<Awaited<ReturnType<typeof loadEvmModules>>>;

async function readKept(evm: Evm, ref: SafeRef): Promise<KeptPayment[]> {
  const rows = await getStorage().get<Kept[]>(keptKey(ref));
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row) => {
    const read = typeof row?.share === 'string' ? evm.readSafeShare(row.share, { chainKey: ref.chainKey, safe: ref.address }) : null;
    if (!read?.ok) return [];
    return [{ tx: read.tx, hash: read.hash, signatures: read.signatures, sending: sendingOf(row) }];
  });
}

const inTurn = writeQueue();

function changeKept(evm: Evm, ref: SafeRef, change: (kept: KeptPayment[]) => KeptPayment[]): Promise<KeptPayment[]> {
  return inTurn(async () => {
    const next = change(await readKept(evm, ref));
    const rows: Kept[] = next.map((p) => ({
      share: evm.writeSafeShare(ref.chainKey, ref.address, p.tx, p.signatures),
      sending: p.sending,
    }));
    if (rows.length) await getStorage().set(keptKey(ref), rows);
    else await getStorage().remove(keptKey(ref));
    return next;
  });
}

/** `kept` with these signatures on the payment `hash`, added if it is not there. */
function withSignatures(kept: KeptPayment[], tx: SafeTx, hash: string, signatures: readonly string[]): KeptPayment[] {
  const at = kept.findIndex((p) => p.hash === hash);
  const before = at < 0 ? [] : kept[at].signatures;
  const row = { ...(at < 0 ? { tx, hash } : kept[at]), signatures: [...before, ...signatures] };
  return at < 0 ? [...kept, row] : kept.map((p, i) => (i === at ? row : p));
}

// ---------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------

/** The engine, once loaded, for what is built at a tap. */
let loaded: Evm | null = null;

/** Bumped by open() and close(): an answer for a screen that has gone changes nothing. */
let turn = 0;
/** Goes up at each read of the waiting payments for the open screen, and whenever there is more to read than is shown.
 *  A read draws only when neither has happened since it began. */
let reads = 0;
/** The service's list as last read, so what is taken in or signed can be shown without asking it again. */
let listed: SafeWaiting[] = [];
/** The one following of each transaction: one put off the list, or replaced, goes no further. */
const following = new Map<string, symbol>();
/** The least number each shared wallet's next transaction can have, by keptKey(): the highest a read gave, and one past
 *  a payment told as used. It only goes up, so a node that answers with an older number takes nothing back. Of this run
 *  of the app: nothing is stored. */
const floors = new Map<string, bigint>();

/** The floor of this shared wallet, raised to `nonce` when that is higher. */
function floorOf(ref: SafeRef, nonce = 0n): bigint {
  const key = keptKey(ref);
  const known = floors.get(key) ?? 0n;
  const floor = nonce > known ? nonce : known;
  floors.set(key, floor);
  return floor;
}

export const resetSafeFloorsForTests = () => floors.clear();

/** The number a new payment gets after `payments`. From the floor: the read after a payment was told as used may have
 *  failed. */
const newNumber = (ref: SafeRef, safe: SafeState, payments: readonly SafePayment[]) =>
  nextSafeNonce({ ...safe, nonce: floorOf(ref) }, payments);

/** The shared wallet as the chain has it, its number no lower than the floor. */
async function readSafe(evm: Evm, rpc: EvmRpcClient, ref: SafeRef) {
  const read = await evm.readSafe(rpc, ref.address);
  return typeof read === 'string' ? read : { ...read, nonce: floorOf(ref, read.nonce) };
}

export async function engine({ chainKey }: { chainKey: string }) {
  const evm = await loadEvmModules();
  const provider = await evmProviderFor(chainKey);
  if (!evm || !provider || provider.chain.key !== chainKey) throw new Error('This build of Satori GO cannot reach that network.');
  loaded = evm;
  return { evm, provider, rpc: provider.rpc };
}

const NOT_SAFE = {
  'no-contract': 'There is no shared wallet at this address on this network.',
  'not-a-safe': 'What is at this address is not a shared wallet this app knows.',
};
const NO_ACCOUNT = 'Switch to an Ethereum-type account of yours to sign or send.';
/** Said instead of CHANGED where the number of what was drawn has gone by: "check it again" could have it paid twice. */
const usedSince = (nonce: bigint) =>
  `Number ${nonce} was used in the meantime: the payment may already have been made. Check what the shared wallet holds before paying again.`;
const NOT_REREAD = 'This page could not be read again: refresh the shared wallet to see it.';
const NOT_SIGNED =
  'No owner of this shared wallet has signed this payment, so it was not added. It may have been changed on the way: ask for it again.';

export const useSafePayments = create<SafePaymentsState>((set, get) => {
  /** This phone knows of more than is shown, till the waiting payments are read again. */
  const unread = () => {
    reads++;
    set({ waitingRead: false });
  };

  /** The waiting payments: the service's and this phone's, each once, without those whose number is used. Drawn, and
   *  given back whether drawn or not. */
  async function gather(evm: Evm, ref: SafeRef, safe: SafeState, mine: number): Promise<SafePayment[]> {
    // One for a screen that has gone draws nothing, and does not count against the open screen's.
    const nth = turn === mine ? ++reads : 0;
    const { rpc } = await engine(ref);
    // The floor, not `safe`'s number: a payment may have been told as used since `safe` was read.
    const free = floorOf(ref);
    // One sent from here is kept, though its number is used, until its end is told.
    const kept = await changeKept(evm, ref, (rows) => rows.filter((p) => p.tx.nonce >= free || p.sending));
    const all = new Map<string, Omit<SafePayment, 'signed' | 'strangers' | 'unlisted' | 'meaning' | 'share'>>();
    const onList = new Map<string, readonly string[]>();
    for (const w of listed) {
      if (w.tx.nonce < free) continue;
      all.set(w.hash, { hash: w.hash, tx: w.tx, candidates: w.signatures, unread: w.unread, onService: true, hashDiffers: w.hashDiffers });
      onList.set(w.hash, w.signatures);
    }
    for (const k of kept) {
      if (k.tx.nonce < free) continue;
      const theirs = all.get(k.hash);
      all.set(k.hash, {
        hash: k.hash,
        tx: k.tx,
        candidates: [...new Set([...(theirs?.candidates ?? []), ...k.signatures])],
        unread: theirs?.unread ?? 0,
        onService: !!theirs,
        hashDiffers: !!theirs?.hashDiffers,
      });
    }
    const judged = [];
    for (const p of all.values()) {
      // Checking signatures is the processor's work alone: the screen draws between one payment's and the next's.
      if (judged.length) await new Promise((resolve) => setTimeout(resolve, 0));
      judged.push({ p, theirs: evm.judgeSignatures(p.hash, p.candidates, safe.owners) });
    }
    const counted = await evm.withApprovals(rpc, safe, judged.map(({ p, theirs }) => ({ hash: p.hash, signed: theirs.signed })));
    const payments: SafePayment[] = judged.map(({ p, theirs }, i) => {
      const signed = counted[i].map((s) => s.owner);
      const share = evm.writeSafeShare(ref.chainKey, safe.address, p.tx, theirs.signed.map((s) => s.signature));
      // By owner and not by the bytes, as one owner can have two good signatures: the list's come first in
      // `candidates` and one an owner is kept, so only an owner it has none of is left with another's bytes.
      const listedOnes = onList.get(p.hash) ?? [];
      const unlisted = theirs.signed.some((s) => !listedOnes.includes(s.signature));
      return { ...p, signed, strangers: theirs.strangers, unlisted, share, meaning: evm.describeSafeTx(safe.address, p.tx) };
    });
    const cancels = (p: SafePayment) => Number(p.meaning.kind === 'cancel');
    payments.sort((a, b) => (a.tx.nonce === b.tx.nonce ? cancels(a) - cancels(b) : a.tx.nonce < b.tx.nonce ? -1 : 1));
    // What is drawn as being sent is what is kept now, not before the node was asked who signed.
    const now = await readKept(evm, ref);
    const sentTxid = (hash: string) => now.find((k) => k.hash === hash)?.sending?.txid;
    // Held to the floor as it is now: a payment told as paid while this was read is not drawn as waiting.
    if (turn === mine && nth === reads) set({ payments: payments.filter((p) => p.tx.nonce >= floorOf(ref)).map((p) => ({ ...p, sentTxid: sentTxid(p.hash) })), waitingRead: true });
    return payments;
  }

  /** What the Safe holds: its coin, the tokens this wallet lists, and those a waiting payment names. */
  async function holdings(ref: SafeRef, safe: SafeState, chain: EvmChainInfo, mine: number) {
    const { evm, rpc } = await engine(ref);
    const walletId = useLiveStore.getState().activeWalletId;
    const listedTokens = walletId ? await walletEvmTokens(walletId, ref.chainKey) : [];
    const tokens: Record<string, SafeToken> = {};
    for (const t of [...chain.defaultTokens, ...listedTokens]) {
      tokens[t.address.toLowerCase()] ??= { address: t.address, symbol: t.symbol ?? null, decimals: t.decimals ?? null };
    }
    for (const p of get().payments) {
      const named = p.meaning.kind === 'token' || (p.meaning.kind === 'unsupported' && p.meaning.why === 'approve') ? p.meaning.token : null;
      if (named) tokens[named.toLowerCase()] ??= { address: named, symbol: null, decimals: null };
    }
    const list = Object.values(tokens);
    const calls = [
      { method: 'eth_getBalance', params: [safe.address, 'latest'] as unknown[] },
      ...list.map((t) => ({ method: 'eth_call', params: [{ to: t.address, data: evm.encodeBalanceOf(safe.address) }, 'latest'] })),
      ...list.filter((t) => t.decimals === null).map((t) => ({ method: 'eth_call', params: [{ to: t.address, data: evm.encodeDecimals() }, 'latest'] })),
    ];
    const answers: EvmRpcBatchResult[] = [];
    for (let i = 0; i < calls.length; i += 10) answers.push(...(await rpc.batch(calls.slice(i, i + 10))));
    const read = <T,>(i: number, decode: (result: string) => T): T | null => {
      const a = answers[i];
      try {
        return a?.ok ? decode(a.result as string) : null;
      } catch {
        return null;
      }
    };
    let next = 1 + list.length;
    for (const t of list) if (t.decimals === null) t.decimals = read(next++, evm.decodeUint8);
    const coin = read(0, (r) => BigInt(r));
    let complete = coin !== null;
    const held: SafeHolding[] = coin === null ? [] : [{ token: null, amount: coin }];
    list.forEach((token, i) => {
      const amount = read(i + 1, evm.decodeUint256);
      if (amount === null) complete = false;
      else if (amount > 0n) held.push({ token, amount });
    });
    if (turn === mine) set({ tokens, holdings: held, holdingsComplete: complete });
  }

  /** The Safe read again from the chain and everything that rests on it; null when it could not be read. */
  async function fromChain(ref: SafeRef, mine: number): Promise<SafeState | null> {
    try {
      const { evm, rpc } = await engine(ref);
      const read = await readSafe(evm, rpc, ref);
      if (turn !== mine) return null;
      if (typeof read === 'string') {
        set({ safe: null, problem: NOT_SAFE[read] });
        return null;
      }
      set({ safe: read, problem: null });
      await gather(evm, ref, read, mine);
      await holdings(ref, read, get().chain!, mine);
      // What was sent from here is followed, across a restart too, until the chain has said how it went. Read only
      // now: a sending the node refused during the waits above is no longer kept.
      const kept = await readKept(evm, ref);
      if (turn !== mine) return null;
      for (const p of kept) if (p.sending) follow(evm, ref, p, p.sending, mine);
      // The Safe is past the number of one told as unpaid, or left with no end since: one look, as for one sent long
      // ago, which asks for its receipt and then the number.
      for (const s of get().sent) {
        if (read.nonce > s.tx.nonce && (s.kind === 'pending' || SAYS_UNPAID.includes(s.kind))) {
          follow(evm, ref, s, { txid: s.txid, unsure: s.unsure, from: '', at: 0 }, mine);
        }
      }
      return read;
    } catch {
      if (turn === mine) set({ problem: UNREAD });
      return null;
    }
  }

  /** Look for how a sending ended until the chain says, and tell it in `sent`. */
  function follow(evm: Evm, ref: SafeRef, payment: { hash: string; tx: SafeTx }, sending: Sending, mine: number) {
    const { hash, tx } = payment;
    const { txid, from, at } = sending;
    let { unsure } = sending;
    if (following.has(txid)) return;
    const own = Symbol();
    following.set(txid, own);
    const stopped = () => turn !== mine || following.get(txid) !== own;
    /** The node would not take it again and has no trace of it. */
    let refused = false;
    const overdue = () => Date.now() - at >= FOLLOW_FOR_MS;
    const tell = (kind: SafeSentKind, late: boolean) => {
      const explorerUrl = evmExplorerTxUrl(get().chain!, txid);
      const row: SafeSent = { hash, tx, meaning: evm.describeSafeTx(ref.address, tx), txid, explorerUrl, kind, late, unsure };
      if (kind === 'done' || kind === 'payment-failed' || kind === 'number-used') floorOf(ref, tx.nonce + 1n);
      // A payment sent again: what its earlier sending said goes.
      set((s) => ({ sent: [...s.sent.filter((x) => x.hash !== hash), row] }));
    };
    const keep = (next: Sending | undefined) =>
      changeKept(evm, ref, (rows) => rows.map((p) => (p.sending?.txid === txid ? { ...p, sending: next } : p)));
    const look = async () => {
      if (stopped()) return;
      let kind: SafeSentKind = 'pending';
      try {
        const { rpc, provider } = await engine(ref);
        // Its answer was lost: the wallet's own rule (evmSend.ts) says what became of it, before a receipt is looked for.
        const fate = unsure ? await settleUnansweredEvmSend(provider, from, txid) : null;
        refused ||= fate === 'not-sent';
        if (fate !== 'unknown') {
          if (fate === 'sent') {
            unsure = false;
            await keep({ ...sending, unsure });
          }
          const outcome = await evm.safeExecOutcome(rpc, txid, ref.address, tx);
          kind = outcome.kind === 'reverted' && outcome.numberUsed ? 'number-used' : outcome.kind;
          // Refused, or not heard of this long after: the Safe's number is read with the node's trace of it, so that
          // nothing is called unpaid on the node's word alone. With no trace and the number free it may land yet, and
          // may be sent again all the same: the number is what keeps it from paying twice.
          const lost = kind === 'pending' && (refused || overdue()) ? await evm.safeExecLost(rpc, txid, ref.address, tx) : null;
          if (lost) kind = lost === 'no-trace' && refused ? 'not-sent' : lost;
        }
      } catch {
        // An unreachable node is no reason to stop looking.
      }
      if (stopped()) return;
      // The Safe as last read is past this number: an older answer does not say that nothing was paid.
      if (SAYS_UNPAID.includes(kind) && (get().safe?.nonce ?? 0n) > tx.nonce) kind = 'pending';
      const late = kind === 'pending' && overdue();
      tell(kind, late);
      if (kind === 'pending') {
        // Late: no more looks by itself, and a refresh follows it again.
        if (late) following.delete(txid);
        else setTimeout(() => void look(), FOLLOW_EVERY_MS);
        return;
      }
      // The sending is over, however it went: it may be sent again only if its number is still free.
      await keep(undefined);
      // Sent again, the same transaction has the same hash.
      if (following.get(txid) === own) following.delete(txid);
      await fromChain(ref, mine);
    };
    tell('pending', overdue());
    void look();
  }

  /** The node plainly refused what was kept when it was signed: nothing left. A row with no signature was only there
   *  for it. */
  async function takeBack(evm: Evm, ref: SafeRef, txid: string) {
    await changeKept(evm, ref, (rows) =>
      rows.flatMap((p) => (p.sending?.txid !== txid ? [p] : p.signatures.length ? [{ ...p, sending: undefined }] : [])),
    ).catch(() => undefined);
    // A screen opened again meanwhile has it, and may be following it: not any more.
    following.delete(txid);
    set((s) => ({
      sent: s.sent.filter((x) => x.txid !== txid || x.kind !== 'pending'),
      payments: s.payments.map((p) => (p.sentTxid === txid ? { ...p, sentTxid: undefined } : p)),
    }));
  }

  async function load(ref: SafeRef, mine: number) {
    set({ loading: true });
    const chain = get().chain ?? (await loadEvmChainInfos()).find((c) => c.key === ref.chainKey) ?? null;
    if (turn !== mine) return;
    if (!chain) {
      set({ loading: false, problem: 'Shared wallets are not on this network.' });
      return;
    }
    set({ chain });
    const evm = await loadEvmModules();
    const answer = evm ? await evm.waitingOnSafe(ref.chainKey, ref.address) : null;
    if (turn !== mine) return;
    if (answer?.ok) {
      listed = answer.waiting;
      unread();
      set({ serviceNote: null, leftOut: answer.leftOut, more: answer.more });
    } else {
      set({ serviceNote: answer?.message ?? null });
    }
    await fromChain(ref, mine);
    if (turn === mine) set({ loading: false });
  }

  /** The Safe as the chain has it now, held to what a step was drawn from. */
  async function asDrawn(ref: SafeRef, draft: SafeDraft, mine: number): Promise<{ safe: SafeState } | SafeDone & { ok: false }> {
    const account = safeSigner();
    if (!account) return { ok: false, message: NO_ACCOUNT };
    if (!sameAddress(account, draft.account)) return { ok: false, message: CHANGED, changed: true };
    const { evm, rpc } = await engine(ref);
    const safe = await readSafe(evm, rpc, ref);
    if (typeof safe === 'string') return { ok: false, message: NOT_SAFE[safe] };
    if (seenOf(safe) !== draft.seen || evm.safeTxHash(rpc.chain.chainId, safe.address, draft.tx) !== draft.hash) {
      await fromChain(ref, mine);
      return { ok: false, message: safe.nonce > draft.tx.nonce ? usedSince(draft.tx.nonce) : CHANGED, changed: true };
    }
    return { safe };
  }

  /** The call that sends `tx`, or why there is none. prepareSafeExec reads the shared wallet itself, so what it says
   *  of the number is held to the floor too. */
  async function prepare(evm: Evm, rpc: EvmRpcClient, ref: SafeRef, tx: SafeTx, candidates: string[], sender: string, mine: number) {
    const ready = await evm.prepareSafeExec(rpc, ref.address, tx, candidates, sender);
    const floor = floorOf(ref);
    if (tx.nonce < floor) return whyNotSent({ why: 'number-used' }, tx);
    if (!('why' in ready)) return ready;
    // No sending is offered until enough have signed, so what it was offered from is older than the chain: one more is
    // needed now, or an owner was removed.
    if (ready.why === 'too-few') {
      await fromChain(ref, mine);
      return CHANGED;
    }
    // An old number from the node: no payment is waiting to go before this one.
    return ready.why === 'earlier-first' && tx.nonce === floor ? UNREAD : whyNotSent(ready, tx);
  }

  const failed = (err: unknown): { ok: false; message: string } => ({
    ok: false,
    message: failureWords(err, loaded, get().chain?.displayName),
  });

  /** Put a signed payment on Safe's list. Null when it is there, or why not. */
  async function post(evm: Evm, ref: SafeRef, tx: SafeTx, signatures: readonly string[], onService: boolean): Promise<string | null> {
    const add = async (from: number) => {
      for (const signature of signatures.slice(from)) {
        const got = await evm.addSafeSignature(ref.chainKey, ref.address, tx, signature);
        if (!got.ok && got.why !== 'already') return got;
      }
      return null;
    };
    const propose = async () => {
      const got = await evm.proposeSafeTx(ref.chainKey, ref.address, tx, signatures[0]);
      if (got.ok) return add(1);
      return got.why === 'already' ? add(0) : got;
    };
    let problem = onService ? await add(0) : await propose();
    if (problem?.why === 'missing') problem = await propose();
    return problem?.message ?? null;
  }

  /** The service's list once more, for the open screen: before a new payment is signed, and after posting, so that the
   *  payment shows as on it. False when the service did not answer. */
  async function relist(evm: Evm, ref: SafeRef, mine: number): Promise<boolean> {
    const answer = await evm.waitingOnSafe(ref.chainKey, ref.address);
    if (turn !== mine || !answer.ok) return answer.ok;
    listed = answer.waiting;
    unread();
    set({ serviceNote: null, leftOut: answer.leftOut, more: answer.more });
    return true;
  }

  /** Before a new payment is signed. Its number is from the page as last read, another owner may have made a payment
   *  since, and of two with one number only one can ever be paid. So the list is asked once more, and where it has one
   *  an owner signed on that number nothing is signed: the payment is given back with the next free number, to be looked
   *  at and signed as that. Null when it may be signed as it is. */
  async function takenSince(
    evm: Evm,
    ref: SafeRef,
    safe: SafeState,
    draft: SafeDraft,
    mine: number,
  ): Promise<(SafeDone & { ok: false }) | null> {
    // Safe's service not answering holds nothing back.
    if (!(await relist(evm, ref, mine))) return null;
    // What this read found, not what the page shows: another read under way may keep this one from being drawn. Where
    // they cannot all be read it throws: the number is not known to be free, and sign() says why.
    const waiting = await gather(evm, ref, safe, mine);
    // Nothing is signed for a screen that has gone.
    if (turn !== mine) return { ok: false, message: CHANGED };
    const { nonce } = draft.tx;
    const holders = waiting.filter((p) => p.tx.nonce === nonce && p.signed.length);
    // One of them with this one's hash is this very payment, made by another owner too: the signature is one more on it.
    if (!holders.length || holders.some((p) => p.hash === draft.hash)) return null;
    const next = newNumber(ref, safe, waiting);
    const again = get().draft({ ...draft.tx, nonce: next });
    if (!again) return { ok: false, message: CHANGED, changed: true };
    const message = `Another owner made payment number ${nonce} in the meantime. This one is number ${next} now: check it and sign.`;
    return { ok: false, again, message };
  }

  /** The answer for what was signed, added or put on the list. It is done by now: a page that cannot be read again
   *  after it is told beside that, and is never its failure. */
  async function done(mine: number, hash: string, note: string | null, readAgain: () => Promise<void>): Promise<SafeDone> {
    // What is kept now is not all shown until it is read again.
    if (turn === mine) unread();
    try {
      await readAgain();
      return { ok: true, hash, note };
    } catch {
      return { ok: true, hash, note: note ? `${note} ${NOT_REREAD}` : NOT_REREAD, stale: true };
    }
  }

  return {
    ...EMPTY,
    underWay: {},

    payment(token, to, amount) {
      const { ref, safe, payments, waitingRead } = get();
      if (!ref || !safe || !waitingRead || !loaded || !loaded.isEvmAddress(to)) return null;
      const nonce = newNumber(ref, safe, payments);
      return token ? loaded.safeTokenPayment(token, to, amount, nonce) : loaded.safePayment(to, amount, nonce);
    },

    rejection(nonce) {
      const { safe } = get();
      return safe && loaded ? loaded.safeRejection(safe.address, nonce) : null;
    },

    draft(tx) {
      const { safe, chain } = get();
      const account = safeSigner();
      if (!safe || !chain || !loaded || !account) return null;
      const hash = loaded.safeTxHash(chain.chainId, safe.address, tx);
      return { tx, meaning: loaded.describeSafeTx(safe.address, tx), hash, account, seen: seenOf(safe) };
    },

    async open(ref) {
      const mine = ++turn;
      listed = [];
      following.clear();
      set({ ...EMPTY, ref });
      await load(ref, mine);
    },

    async refresh() {
      const { ref, loading } = get();
      if (ref && !loading) await load(ref, turn);
    },

    close() {
      turn++;
      set(EMPTY);
    },

    async take(text) {
      const { ref, safe, chain } = get();
      if (!ref || !safe || !chain) return { ok: false, message: 'Wait for the shared wallet to be read first.' };
      const mine = turn;
      try {
        const { evm, rpc } = await engine(ref);
        const read = evm.readSafeShare(text.trim(), { chainKey: ref.chainKey, safe: ref.address });
        if (!read.ok) return { ok: false, message: read.message };
        if (read.tx.nonce < floorOf(ref)) {
          return { ok: false, message: `Payment number ${read.tx.nonce} is already used, so this one can no longer happen.` };
        }
        // Anyone can write a text, and one changed on the way carries signatures of something else. Kept, it would
        // wait here to be signed until its number is used, and it cannot be put away.
        const theirs = evm.verifiedSignatures(read.hash, read.signatures, safe.owners);
        const counted = await evm.withApprovals(rpc, safe, [{ hash: read.hash, signed: theirs }]).catch(() => null);
        if (!counted) return { ok: false, message: UNREAD };
        if (!counted[0].length) return { ok: false, message: NOT_SIGNED };
        // Only owners' are kept, one each: a payment holds no more than 50, and a text padded with others' would leave
        // no room for the signatures still to come.
        const owners = theirs.map((s) => s.signature);
        await changeKept(evm, ref, (rows) => withSignatures(rows, read.tx, read.hash, owners));
        return done(mine, read.hash, null, async () => {
          await gather(evm, ref, safe, mine);
          await holdings(ref, safe, chain, mine);
        });
      } catch (err) {
        return failed(err);
      }
    },

    async sign(draft) {
      const { ref } = get();
      if (!ref) return { ok: false, message: CHANGED };
      const mine = turn;
      try {
        const drawn = await asDrawn(ref, draft, mine);
        if (!('safe' in drawn)) return drawn;
        const { safe } = drawn;
        const { evm, rpc } = await engine(ref);
        if (!safe.version) return { ok: false, message: 'This app does not sign for this kind of shared wallet.' };
        if (!isSafeOwner(safe, draft.account)) return { ok: false, message: 'This account is not an owner.' };
        const { kind } = evm.describeSafeTx(safe.address, draft.tx);
        if (kind === 'unsupported') return { ok: false, message: 'This cannot be signed here.' };
        // A new one alone: a signature on one that waits keeps its number, and a rejection shares one on purpose.
        if (kind !== 'cancel' && !get().payments.some((p) => p.hash === draft.hash)) {
          const taken = await takenSince(evm, ref, safe, draft, mine);
          if (taken) return taken;
        }
        const signed = liveService().signTypedDataEvm(evm.safeTxTypedData(rpc.chain.chainId, safe.address, draft.tx));
        const by = evm.recoverSafeSigner(draft.hash, signed.signature);
        if (!by || !sameAddress(by, draft.account)) return { ok: false, message: CHANGED, changed: true };
        // Kept first: whatever the service does, this signature is not lost.
        const kept = await changeKept(evm, ref, (rows) => withSignatures(rows, draft.tx, draft.hash, [signed.signature]));
        const onService = get().payments.some((p) => p.hash === draft.hash && p.onService);
        // Only owners' go to the service, each owner's once, the one just made first: whoever proposes must be one.
        const known = [signed.signature, ...(onService ? [] : kept.find((p) => p.hash === draft.hash)!.signatures)];
        const signatures = evm.verifiedSignatures(draft.hash, known, safe.owners).map((s) => s.signature);
        const note = await post(evm, ref, draft.tx, signatures, onService);
        return done(mine, draft.hash, note, async () => {
          if (note === null) await relist(evm, ref, mine);
          await gather(evm, ref, safe, mine);
        });
      } catch (err) {
        return failed(err);
      }
    },

    async putOnList(hash) {
      const { ref, safe, payments } = get();
      const payment = payments.find((p) => p.hash === hash);
      if (!ref || !safe || !payment) return { ok: false, message: CHANGED };
      const mine = turn;
      try {
        const { evm } = await engine(ref);
        const signatures = evm.verifiedSignatures(hash, payment.candidates, safe.owners).map((s) => s.signature);
        if (!signatures.length) return { ok: false, message: CHANGED };
        const note = await post(evm, ref, payment.tx, signatures, payment.onService);
        if (note !== null) return { ok: false, message: note };
        return done(mine, hash, null, async () => {
          await relist(evm, ref, mine);
          await gather(evm, ref, safe, mine);
        });
      } catch (err) {
        return failed(err);
      }
    },

    async quoteSend(hash) {
      const { ref, chain, payments } = get();
      const payment = payments.find((p) => p.hash === hash);
      const account = safeSigner();
      if (!ref || !chain || !payment) return { ok: false, message: CHANGED };
      if (!account) return { ok: false, message: NO_ACCOUNT };
      const taken = safeNumberTaken(get(), hash, payment.tx.nonce);
      if (taken) return { ok: false, message: taken };
      const mine = turn;
      try {
        const { evm, rpc, provider } = await engine(ref);
        const ready = await prepare(evm, rpc, ref, payment.tx, payment.candidates, account, mine);
        if (typeof ready === 'string') return { ok: false, message: ready };
        const balance = BigInt(await rpc.call<string>('eth_getBalance', [account, 'latest']));
        const plan = await planEvmCall({
          provider,
          chain,
          from: account,
          nativeBalanceBase: balance,
          input: { to: ready.to, data: ready.data, value: ready.value, description: 'Send a shared wallet payment' },
        }).catch((err: unknown) => {
          // The estimate is asked before the dry run and may refuse first: read as the dry run's refusal is.
          const cause = err instanceof EvmSendError ? err.cause : null;
          const reverted = cause instanceof evm.EvmFeeQuoteError && cause.reason === 'estimate-reverted';
          const refusal = reverted ? evm.safeRefusal(ready.safe, cause.detail ?? '') : null;
          if (!refusal) throw err;
          return refusal;
        });
        if ('why' in plan) return { ok: false, message: refusalWords(plan) };
        const refused = await evm.trySafeExec(rpc, account, ready, plan.unsigned.gasLimit);
        if (refused) return { ok: false, message: refusalWords(refused) };
        const signsToo = isSafeOwner(ready.safe, account) && !payment.signed.some((o) => sameAddress(o, account));
        const meaning = evm.describeSafeTx(ready.safe.address, payment.tx);
        return { ok: true, quote: { tx: payment.tx, meaning, hash, account, seen: seenOf(ready.safe), plan, signsToo } };
      } catch (err) {
        return failed(err);
      }
    },

    async send(quote) {
      const { ref, chain, payments } = get();
      const payment = payments.find((p) => p.hash === quote.hash);
      if (!ref || !chain || !payment) return { ok: false, message: CHANGED, changed: true };
      const taken = safeNumberTaken(get(), quote.hash, quote.tx.nonce);
      if (taken) return { ok: false, message: taken };
      // Until it is signed nothing on the phone says it is being sent: its number is held here, taken with nothing
      // awaited since it was looked at, and given back however this ends.
      const number = numberKey(ref, quote.tx.nonce);
      set((s) => ({ underWay: { ...s.underWay, [number]: quote.hash } }));
      const mine = turn;
      try {
        const drawn = await asDrawn(ref, quote, mine);
        if (!('safe' in drawn)) return drawn;
        const { evm, rpc, provider } = await engine(ref);
        const ready = await prepare(evm, rpc, ref, quote.tx, payment.candidates, quote.account, mine);
        if (typeof ready === 'string') return { ok: false, message: ready, changed: ready === CHANGED || undefined };
        // The signatures that go may have changed (an owner signed meanwhile): the fee was quoted for these bytes.
        if (evm.toHexData(ready.data) !== evm.toHexData(quote.plan.data)) return { ok: false, message: CHANGED, changed: true };
        const refused = await evm.trySafeExec(rpc, quote.account, ready, quote.plan.unsigned.gasLimit);
        if (refused) return { ok: false, message: refusalWords(refused) };
        const keepSending = (sending: Sending) =>
          changeKept(evm, ref, (rows) =>
            withSignatures(rows, quote.tx, quote.hash, []).map((p) => (p.hash === quote.hash ? { ...p, sending } : p)),
          ).catch(() => undefined);
        /** What is kept from the signature on: the node has not answered yet. */
        let signed: Sending | undefined;
        let sending: Sending;
        try {
          const { txid } = await broadcastEvmPlan({
            provider,
            plan: quote.plan,
            nonces: liveEvmNonces(evm),
            sign: (request) => {
              const tx = liveService().signEvmTransaction(request);
              signed = { txid: tx.hash, unsure: true, from: quote.account, at: Date.now() };
              // Its writing starts here, before the node is given the bytes, and is not waited for.
              void keepSending(signed);
              return tx;
            },
            // The person pressed Send on a priced and tried payment: that is the arming act.
            allowBroadcast: true,
          });
          sending = { txid, unsure: false, from: quote.account, at: signed?.at ?? Date.now() };
        } catch (err) {
          if (err instanceof EvmSendError && err.code === 'broadcast-failed') {
            if (signed) await takeBack(evm, ref, signed.txid);
            throw err;
          }
          // Signed and not plainly refused, or an earlier press's that is still unanswered: it may have left. It is
          // followed as sent, and never offered again until the chain says.
          const earlier =
            err instanceof EvmUnansweredSendError ? { txid: err.txid, unsure: true, from: quote.account, at: Date.now() } : undefined;
          const left = signed ?? earlier;
          if (!left) throw err;
          sending = left;
        }
        // It has left. Nothing from here on may turn that into a failure.
        set((s) => ({ payments: s.payments.map((p) => (p.hash === quote.hash ? { ...p, sentTxid: sending.txid } : p)) }));
        // Kept before it is followed, so that the end of the following is what is kept last.
        await keepSending(sending);
        // Whatever screen is on this shared wallet by now follows it, from what is known now: one opened again while
        // it left began before the node had answered. One not yet read follows it when it is.
        const open = get().ref;
        if (open && keptKey(open) === keptKey(ref) && get().chain) {
          following.delete(sending.txid);
          follow(evm, ref, quote, sending, turn);
        }
        followEvmBroadcast(ref.chainKey, sending.txid);
        return { ok: true, hash: quote.hash, note: null };
      } catch (err) {
        return failed(err);
      } finally {
        set((s) => ({ underWay: Object.fromEntries(Object.entries(s.underWay).filter(([key]) => key !== number)) }));
      }
    },

    async isContract(address) {
      const { ref } = get();
      if (!ref) return false;
      try {
        const { rpc } = await engine(ref);
        return evmCodeIsContract(await rpc.call<string>('eth_getCode', [address, 'latest']));
      } catch {
        return false;
      }
    },
  };
});

function whyNotSent(problem: { why: string }, tx: SafeTx): string {
  switch (problem.why) {
    case 'number-used':
      return `Payment number ${tx.nonce} is already used, so this one can no longer happen.`;
    case 'earlier-first':
      return `The payment before number ${tx.nonce} has to be sent or rejected first.`;
    case 'not-enough':
      return 'The shared wallet does not hold enough for this payment.';
    case 'not-signable':
      return 'This app does not send for this kind of shared wallet.';
    case 'unsupported':
      return 'This cannot be sent from here.';
    default:
      return UNREAD;
  }
}

function refusalWords(refused: { why: string; code?: string | null }): string {
  return refused.why === 'payment-fails'
    ? 'The payment itself would fail, so nothing was sent.'
    : `The shared wallet would not accept this, so nothing was sent${refused.code ? ` (${refused.code})` : ''}.`;
}
