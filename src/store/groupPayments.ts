// One shared wallet on Evrmore (multisig, M of N) as its screen shows it: the payments that wait, a new one, a
// signature, a no, the sending, and what was sent. The list of shared wallets is store/groupList.ts.
//
// A payment is found in three places: what this phone keeps, what Magic kept (services/magicRecords.ts) and the
// relay. Whatever names one, it is what the engine reads from its own bytes and from the transactions it spends,
// read from the chain (chain/multisig.ts reviewProposal): amounts, fee and signatures are the engine's answer,
// never the record's own words. One the engine refuses is listed with the reason and can be neither signed nor sent.
//
// The relay takes anything from anyone and anyone can delete what it holds. So a new payment and every signature
// are on the phone before the relay is told, the relay's answer is searched for what was sent to it, and what it
// does not show is given again at the next open. A payment is never deleted here.
//
// How a payment ended is the chain's to say: sent when a transaction of its own bytes spent its coins, whoever
// signed that one; dead when another transaction did.

import { create } from 'zustand';
import { bytesToHex } from '@noble/hashes/utils';
import { getStorage } from '../services/storage';
import { feePolicyFor, type ChainId } from '../services/chain/chainParams';
import type { ElectrumClient, ElectrumHistoryItem } from '../services/chain/electrumTypes';
import { scriptToElectrumScripthash } from '../services/chain/keys';
import {
  finalTransaction,
  joinSignatures,
  proposalIdOf,
  proposeSpend,
  relayChain,
  reviewProposal,
  signProposal,
  spentCoins,
  type Group,
  type ProposalRecord,
  type Review,
} from '../services/chain/multisig';
import { ELECTRUM_METHODS } from '../services/chain/network';
import { p2shOutputScript, readP2shCoins, readP2shOutput, readP2shUtxos, txFromHex, type P2shUtxo } from '../services/chain/p2sh';
import {
  proposalsFor,
  publishProposal,
  rejectProposal,
  removeProposal,
  RelayError,
  type RelayProposal,
} from '../services/chain/satoriRelay';
import { serializeSignedTx } from '../services/chain/txBuilder';
import { CoinSendHeldError, isCleanBroadcastRejection, nodeReason, saysNoSuchTransaction, UnansweredCoinSendError } from '../services/chain/unansweredSend';
import { readMagicRecords } from '../services/magicRecords';
import type { GroupAccess, GroupBalance } from './groupList';
import { liveService } from './liveStore';

/** Between two looks for a payment the network never answered, and how long after its sending they go on. */
const FOLLOW_EVERY_MS = 3_000;
const FOLLOW_FOR_MS = 5 * 60_000;
/** The most payments only the relay names that are read at an open. */
export const RELAY_PAYMENTS_READ = 50;

/** What the payments need of the open wallet: the list's, and the keys to sign with. */
export interface GroupSigningAccess extends GroupAccess {
  keys: readonly { publicKey: Uint8Array; privateKey: Uint8Array }[];
}

export interface GroupRef {
  /** The list's row.group. */
  group: Group;
  /** The addresses of this person's shared wallets that can never be spent from (the list's `unpayable` rows). */
  neverPayInto: readonly string[];
}

/** `maybe-sent`: sent from here and the network never answered; five minutes on with no trace of it, it waits
 *  again. `dead`: another payment used its coins. */
export type GroupPaymentState = 'waiting' | 'maybe-sent' | 'sent' | 'dead';

export interface GroupPayment {
  id: string;
  /** What the engine read: what it pays, its fee and who signed. Null for one it refused. */
  review: Review | null;
  /** The engine's reason for one it refused (unreadableWords). */
  unreadable: string | null;
  onPhone: boolean;
  onRelay: boolean;
  inMagic: boolean;
  /** The relay showed all this phone holds of it. False while the relay could not be asked. */
  shared: boolean;
  /** Unproved, anyone can write these: the member it names as proposer, its note, its date, the members who said no. */
  proposer: string | null;
  description: string | null;
  createdAt: string;
  saidNo: string[];
  /** The key of this wallet that can still sign it; null when none is left, or nothing can be signed. */
  signer: string | null;
  state: GroupPaymentState;
  /** The transaction that paid it, or for a dead one the transaction that used its coins. */
  txid: string | null;
}

/** What a confirm step shows and what signing holds to: the reviewed bytes, and where they were reviewed. */
export interface GroupDraft {
  review: Review;
  /** The key of this wallet that signs. */
  member: string;
  wallet: string;
  chainId: ChainId;
}

export interface GroupSpend {
  to: string;
  /** Left out for the coin. */
  asset?: string;
  amount: bigint | 'all';
  description?: string;
}

export type GroupDone =
  | {
      ok: true;
      id: string;
      /** Why the others do not see it yet, or that the network has not answered. */
      note: string | null;
    }
  | { ok: false; message: string; changed?: boolean };

export type GroupProposed = { ok: true; draft: GroupDraft } | { ok: false; message: string };

interface GroupPaymentsView {
  ref: GroupRef | null;
  loading: boolean;
  /** Why the chain could not be read: the payments are then as they last were. */
  problem: string | null;
  /** What the shared wallet holds; null until read. */
  holds: GroupBalance | null;
  payments: GroupPayment[];
  /** null until the relay was asked this time. Else `ok`, or why it gave nothing: the payments are then the
   *  phone's own, and are not all there may be. */
  relay: null | 'ok' | RelayError['kind'];
  /** Payments only the relay names, beyond the first RELAY_PAYMENTS_READ. */
  relayLeftOut: number;
  /** Magic's waiting payments on this chain that could not be read; they may be this shared wallet's. */
  magicUnread: number;
  /** The phone could not be asked for Magic's records. */
  magicFailed: boolean;
}

interface GroupPaymentsState extends GroupPaymentsView {
  /** `access` is the open wallet's. */
  open(ref: GroupRef, access?: () => Promise<GroupSigningAccess>): Promise<void>;
  refresh(): Promise<void>;
  close(): void;
  /** A new payment, read by the engine, for a confirm step. Nothing is kept or told until it is signed. */
  propose(spend: GroupSpend): Promise<GroupProposed>;
  /** What a confirm step for a waiting payment holds; null when this wallet has nothing left to sign on it. */
  draft(id: string): GroupDraft | null;
  /** Arm first (liveStore arm), as a send: it refuses otherwise, and disarms. */
  sign(draft: GroupDraft): Promise<GroupDone>;
  sayNo(id: string): Promise<GroupDone>;
  /** Arm first, as a send. Refused for one that is maybe sent, sent or dead. */
  send(id: string): Promise<GroupDone>;
}

const EMPTY: GroupPaymentsView = {
  ref: null,
  loading: false,
  problem: null,
  holds: null,
  payments: [],
  relay: null,
  relayLeftOut: 0,
  magicUnread: 0,
  magicFailed: false,
};

const UNREAD = 'The shared wallet could not be read from the network. Check your connection and try again.';
const NO_WALLET = 'Switch to an Evrmore wallet of yours first.';
const CHANGED = 'Something changed since this was drawn. Check it again.';
const NOT_ARMED = 'Confirm first.';
const NOT_MEMBER = 'This wallet is not a member of this shared wallet.';
const NEVER_PAY = 'This is a shared wallet of yours that can never pay out. Nothing sent to it could be spent again.';
const NOT_LANDED = 'The relay did not keep your signature, so the others do not see it yet. It is safe on this phone and is given again when you open this.';
const MAYBE_SENT = 'The network did not answer, so it is not known yet whether this was sent. It is looked for here, and it cannot be paid twice.';
const NOT_SHARED: Record<RelayError['kind'] | 'other', string> = {
  unreachable: 'The relay could not be reached, so the others do not see it yet. It is safe on this phone and is given again when you open this.',
  refused: 'The relay did not take it, so the others do not see it yet. It is safe on this phone and is given again when you open this.',
  answer: 'The relay did not answer as it should, so the others may not see it yet. It is safe on this phone and is given again when you open this.',
  other: 'The relay cannot be given this one, so the others do not see it.',
};

const NOT_WAITING: Record<Exclude<GroupPaymentState, 'waiting'>, string> = {
  dead: 'Another payment used its coins, so this one can no longer happen.',
  sent: 'This payment was already sent.',
  'maybe-sent': MAYBE_SENT,
};

const WHY_UNREADABLE: Record<string, string> = {
  'wrong-group': 'It is for another shared wallet.',
  'id-mismatch': 'What it pays was changed after it was made.',
  'input-verify-failed': 'It spends coins this shared wallet does not have.',
  unbalanced: 'What goes in and what comes out do not add up.',
  'fee-too-high': 'Its network fee is too high.',
};

/** Why a payment cannot be read, in plain words. */
export const unreadableWords = (why: string) => WHY_UNREADABLE[why] ?? 'This app cannot read what it does, so it cannot be signed here.';

const WHY_NOT_PROPOSED: Record<string, string> = {
  'invalid-address': 'This is not an address on this network.',
  'invalid-amount': 'Enter an amount above zero.',
  'amount-too-small': 'This amount is too small to send.',
  'insufficient-funds': 'The shared wallet does not hold enough for this payment and its network fee.',
  'insufficient-asset': 'The shared wallet does not hold that much.',
  'insufficient-evr-for-fee': 'The shared wallet does not hold enough EVR for the network fee.',
};

// ---------------------------------------------------------------------------
// What this phone keeps
// ---------------------------------------------------------------------------

/** How a sending from this phone went. */
interface Sent {
  txid: string;
  /** The network never answered it. */
  unsure: boolean;
  /** When it was sent. */
  at: number;
}

// A backup carries these rows: their key (nowFor) has its line in services/chain/backupRecords.ts.
export interface Kept {
  /** The reviewed bytes and the signatures that verified. Read by the engine again at every draw. */
  record: ProposalRecord;
  /** The keys of this wallet that said no to it here. */
  no?: string[];
  sent?: Sent;
}

async function readKept(key: string): Promise<Kept[]> {
  const rows = await getStorage().get<Kept[]>(key);
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row) => {
    if (!row || typeof row !== 'object' || typeof row.record?.id !== 'string') return [];
    const s = row.sent;
    const sent = s && typeof s.txid === 'string' && typeof s.unsure === 'boolean' ? { txid: s.txid, unsure: s.unsure, at: Number(s.at) || 0 } : undefined;
    const no = Array.isArray(row.no) ? row.no.filter((k) => typeof k === 'string') : undefined;
    return [{ record: row.record, no, sent }];
  });
}

// One write after another: each reads what the one before wrote.
let writing: Promise<unknown> = Promise.resolve();

function changeKept(key: string, change: (rows: Kept[]) => Kept[]): Promise<void> {
  const done = writing.then(async () => {
    const next = change(await readKept(key));
    if (next.length) await getStorage().set(key, next);
  });
  writing = done.catch(() => undefined);
  return done;
}

/** `rows` with this payment's record, and what else is new of it; added when it is not there. */
function keep(rows: Kept[], record: ProposalRecord, more: { no?: string; sent?: Sent } = {}): Kept[] {
  const was = rows.find((r) => r.record.id === record.id);
  const no = [...new Set([...(was?.no ?? []), ...(more.no ? [more.no] : [])])];
  const row: Kept = {
    // A no on another's record is not this phone's to keep.
    record: { ...record, rejectorPubkeys: [] },
    ...(no.length ? { no } : {}),
    ...(more.sent ?? was?.sent ? { sent: more.sent ?? was?.sent } : {}),
  };
  return was ? rows.map((r) => (r === was ? row : r)) : [...rows, row];
}

// ---------------------------------------------------------------------------
// The chain, as one draw reads it
// ---------------------------------------------------------------------------

/** The server did not answer, or not with what was asked: nothing is said about any payment. */
class ChainUnread extends Error {}

/** The wallet is locked, or is no Evrmore wallet of the person's. */
class NoWallet extends Error {}

/** `client`, each question put to it once. A transaction's bytes never change: those stay in `raws`. */
function onceEach(client: ElectrumClient, raws: Map<string, Promise<unknown>>): ElectrumClient {
  const answers = new Map<string, Promise<unknown>>();
  return {
    connect: () => client.connect(),
    close: () => undefined,
    isConnected: () => client.isConnected(),
    endpoint: () => client.endpoint(),
    request<T>(method: string, params: unknown[] = []): Promise<T> {
      const kept = method === ELECTRUM_METHODS.txGet ? raws : answers;
      const question = JSON.stringify([method, params]);
      let answer = kept.get(question);
      if (!answer) {
        answer = client.request(method, params);
        kept.set(question, answer);
        // What failed is asked again.
        answer.catch(() => kept.delete(question));
      }
      return answer as Promise<T>;
    },
  };
}

/** A transaction's bytes; null when the server answers that it knows no such transaction. A lookup that fails any
 *  other way says nothing. */
async function rawOf(chain: ElectrumClient, txid: string): Promise<string | null> {
  try {
    return await chain.request<string>(ELECTRUM_METHODS.txGet, [txid]);
  } catch (err) {
    if (saysNoSuchTransaction(err)) return null;
    throw new ChainUnread();
  }
}

// ---------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------

/** The wallet as it is now, and where the open shared wallet's rows are for it. */
interface Now {
  access: GroupSigningAccess;
  /** This wallet's first public key: what its rows are kept under. */
  wallet: string;
  chainId: ChainId;
  myKeys: string[];
  key: string;
  chain: ElectrumClient;
}

/** Bumped by open() and close(): an answer for a screen that has gone changes nothing. */
let turn = 0;
let asked: () => Promise<GroupSigningAccess> = () => liveService().channelAccess();
/** The wallet and chain the rows on screen were drawn for. */
let drawnFor: { wallet: string; chainId: ChainId } | null = null;
/** The relay's list as last read. */
let listed: RelayProposal[] = [];
/** Magic's waiting payments of this shared wallet, as records. */
let magicHeld: ProposalRecord[] = [];
const raws = new Map<string, Promise<unknown>>();
const following = new Set<string>();

function forget() {
  drawnFor = null;
  listed = [];
  magicHeld = [];
  raws.clear();
  following.clear();
}

const NONE: ReadonlyMap<string, string> = new Map();
const messageOf = (err: unknown) => (err instanceof Error && err.message ? err.message : String(err));
const texts = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string').map((v) => v.toLowerCase()) : []);

/** `review` with no signature: what another copy's signatures are counted on. */
const blank = (review: Review): Review => ({
  ...review,
  record: { ...review.record, signatures: review.inputs.map(() => ({})) },
  signers: [],
  enough: false,
});

/** Whether `answer`, the relay's copy, is these bytes with a good signature of each of `signers`. */
function shows(review: Review, answer: unknown, signers: readonly string[]): boolean {
  try {
    const theirs = joinSignatures(blank(review), answer).signers;
    return signers.every((key) => theirs.includes(key));
  } catch {
    return false;
  }
}

export const useGroupPayments = create<GroupPaymentsState>((set, get) => {
  /** The wallet now, for the shared wallet `ref`. Throws while it is locked, or not Evrmore's. */
  async function nowFor(ref: GroupRef): Promise<Now> {
    const access = await asked().catch(() => {
      throw new NoWallet();
    });
    const myKeys = access.keys.map((k) => bytesToHex(k.publicKey));
    try {
      relayChain(access.net);
      if (!myKeys.length) throw new Error('no keys');
    } catch {
      throw new NoWallet();
    }
    const { chainId } = access.net;
    return {
      access,
      wallet: myKeys[0],
      chainId,
      myKeys,
      key: `groupPayments:${chainId}:${myKeys[0]}:${ref.group.address}`,
      chain: onceEach(access.client, raws),
    };
  }

  const sameWallet = (now: Now) => !!drawnFor && drawnFor.wallet === now.wallet && drawnFor.chainId === now.chainId;

  /** What the engine reads of `record`, the transactions it spends read from the chain. Throws the engine's
   *  reason, or ChainUnread. */
  async function read(now: Now, group: Group, record: unknown): Promise<Review> {
    const { net } = now.access;
    try {
      return reviewProposal(group, record, NONE, net);
    } catch (err) {
      // Every other reason stands whatever the chain holds.
      if (messageOf(err) !== 'input-verify-failed') throw err;
    }
    const previous = new Map<string, string>();
    for (const { txid, vout } of txFromHex((record as ProposalRecord).partialTxHex).inputs) {
      const raw = await rawOf(now.chain, txid);
      if (raw === null) break;
      // The engine refuses a payment that spends what is no coin of this shared wallet, whatever else it spends:
      // nothing more of it is looked up, so a record of made-up inputs costs one lookup and not one each.
      try {
        readP2shOutput(raw, txid, vout, group.script, net);
      } catch {
        break;
      }
      previous.set(txid, raw);
    }
    return reviewProposal(group, record, previous, net);
  }

  /** The transaction that spent `coin`, looked for in the shared wallet's own history, and the payment it is. */
  async function spenderOf(now: Now, group: Group, coin: P2shUtxo): Promise<{ txid: string; id: string | null } | null> {
    const at = scriptToElectrumScripthash(p2shOutputScript(group.script));
    const history = await now.chain.request<ElectrumHistoryItem[]>(ELECTRUM_METHODS.getHistory, [at]);
    const made = history.find((h) => h.tx_hash === coin.txid)?.height;
    // Nothing spends a coin before the block it is in. The newest first: the mempool, then back.
    const after = history
      .filter((h) => h.tx_hash !== coin.txid && (made === undefined || h.height <= 0 || (made > 0 && h.height >= made)))
      .sort((a, b) => (a.height <= 0 ? Infinity : a.height) - (b.height <= 0 ? Infinity : b.height))
      .reverse();
    for (const { tx_hash } of after) {
      const raw = await now.chain.request<string>(ELECTRUM_METHODS.txGet, [tx_hash]);
      const tx = txFromHex(raw);
      if (serializeSignedTx(tx).txid !== tx_hash) throw new ChainUnread();
      if (!tx.inputs.some((input) => input.txid === coin.txid && input.vout === coin.vout)) continue;
      try {
        return { txid: tx_hash, id: proposalIdOf(raw) };
      } catch {
        return { txid: tx_hash, id: null };
      }
    }
    return null;
  }

  /** One payment from every copy of it: the phone's, Magic's, the relay's. */
  async function rowOf(now: Now, group: Group, id: string, copy: { kept?: Kept; magic?: ProposalRecord; relay?: RelayProposal }): Promise<GroupPayment> {
    const copies: Partial<ProposalRecord>[] = [copy.kept?.record, copy.magic, copy.relay].filter((c) => !!c).map((c) => c!);
    let review: Review | null = null;
    let unreadable: string | null = null;
    let onPhone: Review | null = null;
    for (const record of copies) {
      try {
        // Another copy counts for its signatures only, and only when it is the same bytes.
        review = review ? joinSignatures(review, record) : await read(now, group, record);
        if (record === copy.kept?.record) onPhone = review;
      } catch (err) {
        if (err instanceof ChainUnread) throw err;
        unreadable ??= messageOf(err);
      }
    }

    const myNo = copy.kept?.no ?? [];
    const relayNo = texts(copy.relay?.rejectorPubkeys);
    const said = [...myNo, ...texts(copy.magic?.rejectorPubkeys), ...relayNo];
    const shared = !copy.relay
      ? false
      : !copy.kept || (!!onPhone && shows(onPhone, copy.relay, onPhone.signers) && myNo.every((key) => relayNo.includes(key)));

    const sent = copy.kept?.sent;
    let state: GroupPaymentState = sent ? (sent.unsure ? 'maybe-sent' : 'sent') : 'waiting';
    let txid = sent?.txid ?? null;
    if (review) {
      const gone = await spentCoins(now.chain, review);
      const spender = gone.length ? await spenderOf(now, group, gone[0]) : null;
      if (spender) {
        state = spender.id === id ? 'sent' : 'dead';
        txid = spender.txid;
      }
    }

    const { proposerPubkey, description, createdAt } = copies[0];
    const proposer = typeof proposerPubkey === 'string' ? proposerPubkey.toLowerCase() : '';
    const signers = review?.signers ?? [];
    return {
      id,
      review,
      unreadable: review ? null : (unreadable ?? 'unreadable'),
      onPhone: !!copy.kept,
      onRelay: !!copy.relay,
      inMagic: !!copy.magic,
      shared,
      proposer: group.pubkeys.includes(proposer) ? proposer : null,
      description: typeof description === 'string' ? description : null,
      createdAt: typeof createdAt === 'string' ? createdAt : '',
      saidNo: group.pubkeys.filter((key) => said.includes(key)),
      signer: review && state === 'waiting' ? (group.pubkeys.find((key) => now.myKeys.includes(key) && !signers.includes(key)) ?? null) : null,
      state,
      txid,
    };
  }

  /** Draw every payment known now. False when the chain could not be read: the rows stay as they were. */
  async function gather(mine: number, now: Now, ref: GroupRef): Promise<boolean> {
    const { group } = ref;
    try {
      const kept = await readKept(now.key);
      const copies = new Map<string, { kept?: Kept; magic?: ProposalRecord; relay?: RelayProposal }>();
      for (const k of kept) copies.set(k.record.id, { kept: k });
      for (const m of magicHeld) copies.set(m.id, { ...copies.get(m.id), magic: m });
      let leftOut = 0;
      let fromRelay = 0;
      for (const r of listed) {
        if (r.p2shAddress !== group.address) continue;
        // What the phone holds is never among those left out.
        if (!copies.has(r.id) && ++fromRelay > RELAY_PAYMENTS_READ) leftOut++;
        else copies.set(r.id, { ...copies.get(r.id), relay: r });
      }

      const { coins, leftOut: unread } = await readP2shCoins(now.chain, group.script, now.access.net);
      const holds: GroupBalance = { coin: 0n, assets: {}, leftOut: unread };
      for (const c of coins) {
        if (c.assetName) holds.assets[c.assetName] = (holds.assets[c.assetName] ?? 0n) + c.valueSats;
        else holds.coin += c.valueSats;
      }
      const payments: GroupPayment[] = [];
      for (const [id, copy] of copies) payments.push(await rowOf(now, group, id, copy));
      if (turn !== mine) return false;
      drawnFor = { wallet: now.wallet, chainId: now.chainId };
      set({ payments, holds, problem: null, relayLeftOut: leftOut });
      // One the network never answered is looked for, across a restart too.
      for (const { record, sent } of kept) {
        if (sent?.unsure && payments.some((p) => p.id === record.id && p.state === 'maybe-sent')) follow(mine, now, ref, record.id, sent);
      }
      return true;
    } catch {
      if (turn === mine) set({ problem: UNREAD });
      return false;
    }
  }

  /** Look for a sending the network never answered, by its txid, until it is seen or FOLLOW_FOR_MS after it was
   *  sent. With no trace of it then, it ends as not sent and waits again. */
  function follow(mine: number, now: Now, ref: GroupRef, id: string, sent: Sent) {
    const { txid, at } = sent;
    if (following.has(txid)) return;
    following.add(txid);
    const look = async () => {
      if (turn !== mine) return;
      const overdue = Date.now() - at >= FOLLOW_FOR_MS;
      let end: Sent | null | undefined;
      try {
        if (proposalIdOf(await now.access.client.request<string>(ELECTRUM_METHODS.txGet, [txid])) === id) end = { ...sent, unsure: false };
      } catch (err) {
        // The server knows no such transaction this long after. It may land yet, and may be sent again all the
        // same: its coins are what keep a payment from paying twice. A lookup that failed settles nothing.
        if (overdue && saysNoSuchTransaction(err)) end = null;
      }
      if (end === undefined) {
        // Late: no more looks by itself, and a refresh follows it again.
        if (overdue) following.delete(txid);
        else setTimeout(() => void look(), FOLLOW_EVERY_MS);
        return;
      }
      const next = end ?? undefined;
      await changeKept(now.key, (rows) => rows.map((r) => (r.record.id === id && r.sent?.txid === txid ? { ...r, sent: next } : r))).catch(() => undefined);
      following.delete(txid);
      if (turn === mine) await gather(mine, { ...now, chain: onceEach(now.access.client, raws) }, ref);
    };
    void look();
  }

  /** Give the relay a payment with all this phone holds of it. Null when its answer shows it; else why not. */
  async function post(mine: number, review: Review, no: readonly string[]): Promise<string | null> {
    try {
      const { record } = review;
      let answer = await publishProposal(record);
      if (!shows(review, answer, review.signers)) {
        // The relay keeps the first signature posted under a key, and the last body under an id: either holds
        // ours out. Anyone can delete, so it is taken off and given whole, with only the signatures that verify.
        let good = review;
        try {
          good = joinSignatures(review, answer);
        } catch {
          // Another body: nothing of it counts.
        }
        await removeProposal(record.id);
        answer = await publishProposal(good.record);
        if (!shows(review, answer, review.signers)) return NOT_LANDED;
      }
      for (const key of no) if (!answer.rejectorPubkeys.includes(key)) answer = await rejectProposal(record.id, key);
      const merged = answer;
      if (turn === mine) listed = [...listed.filter((r) => r.id !== merged.id), merged];
      return null;
    } catch (err) {
      return NOT_SHARED[err instanceof RelayError ? err.kind : 'other'];
    }
  }

  /** What the phone holds and the relay did not show, given again. */
  async function shareAgain(mine: number, now: Now, ref: GroupRef) {
    const kept = await readKept(now.key);
    let posted = false;
    for (const p of get().payments) {
      if (turn !== mine) return;
      if (!p.onPhone || p.shared || !p.review || p.state !== 'waiting') continue;
      await post(mine, p.review, kept.find((k) => k.record.id === p.id)?.no ?? []);
      posted = true;
    }
    if (posted && turn === mine) await gather(mine, now, ref);
  }

  /** Magic's waiting payments of this shared wallet, as it listed them: not dismissed, not ended. */
  async function fromMagic(mine: number, now: Now, ref: GroupRef) {
    try {
      const records = await readMagicRecords();
      if (turn !== mine) return;
      const blockchain = relayChain(now.access.net);
      magicHeld = records.transactions
        .filter((t) => t.chainId === now.chainId && t.p2shAddress === ref.group.address && !t.dismissed && t.terminalAt === null)
        .map(({ id, p2shAddress, partialTxHex, proposerPubkey, description, signatures, threshold, createdAt, rejectorPubkeys }) => ({
          id,
          p2shAddress,
          blockchain,
          partialTxHex,
          proposerPubkey,
          description,
          signatures,
          threshold,
          createdAt,
          rejectorPubkeys,
          participantPubkeys: [],
        }));
      const unread = records.unread.filter((u) => u.kind === 'transaction' && (u.chainId === now.chainId || u.chain === blockchain));
      set({ magicUnread: unread.length, magicFailed: false });
    } catch {
      if (turn === mine) set({ magicFailed: true });
    }
  }

  async function load(ref: GroupRef, mine: number) {
    set({ loading: true });
    let now: Now;
    try {
      now = await nowFor(ref);
    } catch {
      if (turn === mine) set({ loading: false, problem: NO_WALLET });
      return;
    }
    if (turn !== mine) return;
    // Asked at once, and not waited for: what the phone holds is drawn whatever the relay does.
    const asking = proposalsFor(now.myKeys).then(
      (records) => ({ ok: true as const, records }),
      (err: unknown) => ({ ok: false as const, why: err instanceof RelayError ? err.kind : ('answer' as const) }),
    );
    await fromMagic(mine, now, ref);
    if (turn !== mine) return;
    await gather(mine, now, ref);
    const answer = await asking;
    if (turn !== mine) return;
    if (answer.ok) listed = answer.records;
    set({ relay: answer.ok ? 'ok' : answer.why });
    const drawn = await gather(mine, now, ref);
    if (drawn && answer.ok) await shareAgain(mine, now, ref);
    if (turn === mine) set({ loading: false });
  }

  const refused = (message: string, changed?: boolean): GroupDone => ({ ok: false, message, ...(changed ? { changed } : {}) });
  /** Why nothing was done, for a person: words of this store, never a code of the engine's or the wallet's. */
  const failed = (err: unknown): GroupDone => {
    if (err instanceof NoWallet) return refused(NO_WALLET);
    const why = messageOf(err);
    return why === 'proposal-changed' || why === 'not-a-member' ? refused(CHANGED, true) : refused(UNREAD);
  };

  return {
    ...EMPTY,

    async open(ref, access) {
      const mine = ++turn;
      forget();
      asked = access ?? (() => liveService().channelAccess());
      set({ ...EMPTY, ref });
      await load(ref, mine);
    },

    async refresh() {
      const { ref, loading } = get();
      if (ref && !loading) await load(ref, turn);
    },

    close() {
      turn++;
      forget();
      set(EMPTY);
    },

    async propose({ to, asset, amount, description }) {
      const { ref } = get();
      if (!ref) return { ok: false, message: CHANGED };
      try {
        const now = await nowFor(ref);
        const { group } = ref;
        const { net } = now.access;
        const member = group.pubkeys.find((key) => now.myKeys.includes(key));
        if (!member) return { ok: false, message: NOT_MEMBER };
        const target = to.trim();
        if (ref.neverPayInto.includes(target)) return { ok: false, message: NEVER_PAY };
        if (asset !== undefined && amount !== 'all') {
          // An asset moves in steps of its own, as the wallet's own send holds it to.
          const meta = await now.chain.request<{ divisions?: unknown }>(ELECTRUM_METHODS.assetGetMeta, [asset]);
          const divisions = meta?.divisions;
          if (typeof divisions !== 'number' || !Number.isInteger(divisions) || divisions < 0 || divisions > 8) return { ok: false, message: UNREAD };
          if (amount % 10n ** BigInt(8 - divisions) !== 0n) {
            return { ok: false, message: divisions ? `${asset} has ${divisions} decimal places at most.` : `${asset} moves in whole numbers only.` };
          }
        }
        const record = proposeSpend({
          group,
          coins: await readP2shUtxos(now.chain, group.script, net),
          to: target,
          asset,
          amount,
          satPerByte: feePolicyFor(net).defaultSatPerByte,
          proposerPubkey: member,
          description: description?.trim() || undefined,
          createdAt: new Date(),
          net,
        });
        // Its own maker's too: what the confirm step shows is what the engine reads back.
        return { ok: true, draft: { review: await read(now, group, record), member, wallet: now.wallet, chainId: now.chainId } };
      } catch (err) {
        return { ok: false, message: WHY_NOT_PROPOSED[messageOf(err)] ?? UNREAD };
      }
    },

    draft(id) {
      const row = get().payments.find((p) => p.id === id);
      if (!row?.review || !row.signer || !drawnFor) return null;
      return { review: row.review, member: row.signer, ...drawnFor };
    },

    async sign(draft) {
      const svc = liveService();
      if (!svc.allowBroadcast) return refused(NOT_ARMED);
      const mine = turn;
      try {
        const { ref, payments } = get();
        const { record } = draft.review;
        // Only for the shared wallet, the wallet and the chain it was reviewed on.
        if (!ref || ref.group.address !== draft.review.group.address) return refused(CHANGED, true);
        const now = await nowFor(ref);
        const key = now.access.keys.find((k) => bytesToHex(k.publicKey) === draft.member);
        if (!key || now.wallet !== draft.wallet || now.chainId !== draft.chainId || draft.review.net.chainId !== now.chainId) {
          return refused(CHANGED, true);
        }
        const row = payments.find((p) => p.id === record.id);
        if (row && row.state !== 'waiting') return refused(CHANGED, true);
        // The record as it stands now: one that is no longer the reviewed bytes signs nothing. A new one is its own.
        const fresh = row ? (row.review?.record ?? null) : record;
        const signed = signProposal(draft.review, fresh, key.privateKey);
        // On the phone first: whatever the relay does, this payment and this signature are not lost.
        await changeKept(now.key, (rows) => keep(rows, signed.record));
        const note = await post(mine, signed, []);
        if (turn === mine) await gather(mine, now, ref);
        return { ok: true, id: record.id, note };
      } catch (err) {
        return failed(err);
      } finally {
        svc.allowBroadcast = false;
      }
    },

    async sayNo(id) {
      const { ref, payments } = get();
      const row = payments.find((p) => p.id === id);
      if (!ref || !row) return refused(CHANGED, true);
      if (!row.review) return refused(unreadableWords(row.unreadable ?? ''));
      const mine = turn;
      try {
        const now = await nowFor(ref);
        if (!sameWallet(now)) return refused(CHANGED, true);
        const member = ref.group.pubkeys.find((key) => now.myKeys.includes(key));
        if (!member) return refused(NOT_MEMBER);
        const { review } = row;
        await changeKept(now.key, (rows) => keep(rows, review.record, { no: member }));
        const note = await post(mine, review, [member]);
        if (turn === mine) await gather(mine, now, ref);
        return { ok: true, id, note };
      } catch (err) {
        return failed(err);
      }
    },

    async send(id) {
      const svc = liveService();
      if (!svc.allowBroadcast) return refused(NOT_ARMED);
      const mine = turn;
      try {
        const { ref, payments } = get();
        const row = payments.find((p) => p.id === id);
        if (!ref || !row?.review) return refused(CHANGED, true);
        if (row.state !== 'waiting') return refused(NOT_WAITING[row.state]);
        const now = await nowFor(ref);
        if (!sameWallet(now)) return refused(CHANGED, true);
        const { review } = row;
        if (!review.enough) {
          return refused(`${review.signers.length} of ${review.group.threshold} members have signed. More have to sign before it can be sent.`);
        }
        const { rawHex, txid } = finalTransaction(review);
        let sent: Sent;
        try {
          await svc.broadcast(rawHex, txid);
          sent = { txid, unsure: false, at: Date.now() };
        } catch (err) {
          if (!(err instanceof UnansweredCoinSendError)) {
            // The wallet's own words for a send it holds back are passed on as they are.
            if (err instanceof CoinSendHeldError) return refused(err.message);
            // The network said no. Another member may have sent it first: then it left, and is not told as failed.
            const again = await nowFor(ref);
            if (turn === mine && (await gather(mine, again, ref)) && get().payments.some((p) => p.id === id && p.state === 'sent')) {
              return { ok: true, id, note: null };
            }
            // The node's reason alone: the server's own words for a refusal carry the whole transaction.
            const reason = isCleanBroadcastRejection(err) ? ` ${nodeReason(err)}` : '';
            return refused(`The network did not take it, so nothing was sent.${reason}`);
          }
          // It left and nothing came back: kept as maybe sent and looked for, not offered again meanwhile.
          sent = { txid, unsure: true, at: Date.now() };
        }
        // It has left. Nothing from here on may turn that into a failure.
        const state = sent.unsure ? 'maybe-sent' : 'sent';
        if (turn === mine) set((s) => ({ payments: s.payments.map((p) => (p.id === id ? { ...p, state, txid, signer: null } : p)) }));
        await changeKept(now.key, (rows) => keep(rows, review.record, { sent })).catch(() => undefined);
        if (turn === mine && sent.unsure) follow(mine, now, ref, id, sent);
        return { ok: true, id, note: sent.unsure ? MAYBE_SENT : null };
      } catch (err) {
        return failed(err);
      } finally {
        svc.allowBroadcast = false;
      }
    },
  };
});
