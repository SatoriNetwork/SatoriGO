// One shared wallet on Evrmore (multisig, M of N) as its screen shows it: the payments that wait, a new one, a
// signature, a no, the sending, and what was sent. The list of shared wallets is store/groupList.ts.
//
// A payment is found in three places: what this phone keeps, what Magic kept (services/magicRecords.ts) and the
// relays (services/nostr/groupRelay.ts). Whatever names one, it is what the engine reads from its own bytes and from the transactions it spends,
// read from the chain (chain/multisig.ts reviewProposal): amounts, fee and signatures are the engine's answer,
// never the record's own words. One the engine refuses is listed with the reason and can be neither signed nor sent.
//
// Relays lose notes, are down, or never had one. So a new payment and every signature are on the phone before the
// relays are told, and what of this wallet's own they do not show is told again at the next open. A note is its
// writer's alone: this phone tells the payment and what its own keys say of it, and each other member theirs. A
// payment is never deleted here.
//
// A payment may instead make an asset, or change one. What the asset is today is not in its bytes: while the payment
// waits the chain is asked, and one it would refuse can be neither signed nor sent (assetNow).
//
// How a payment ended is the chain's to say: sent when a transaction of its own bytes spent its coins, whoever
// signed that one; dead when another transaction did.

import { create } from 'zustand';
import { bytesToHex } from '@noble/hashes/utils';
import { getStorage } from '../services/storage';
import { formatAmount } from '../services/chain/amounts';
import { issueBurnSats, issueChainFor, issueProblem, IssueProblemError, ownerTokenSpent } from '../services/chain/assetIssue';
import {
  AssetLockedError,
  assetOnChain,
  FEE_TOO_HIGH,
  IPFS_UNREADABLE,
  issueOf,
  NotInABlockError,
  NothingToChangeError,
  whyNotNow,
  type AssetOnChain,
  type IssueRequest,
} from '../services/chain/assetIssuePlan';
import { feePolicyFor, type ChainId } from '../services/chain/chainParams';
import type { ElectrumClient, ElectrumHistoryItem } from '../services/chain/electrumTypes';
import { scriptToElectrumScripthash } from '../services/chain/keys';
import {
  finalTransaction,
  joinSignatures,
  proposalIdOf,
  proposeIssue,
  proposeSpend,
  relayChain,
  reviewFromChain,
  signProposal,
  waitsForKey,
  type Group,
  type ProposalRecord,
  type Review,
  type SpendRequest,
} from '../services/chain/multisig';
import type { ReadIssue } from '../services/chain/multisigIssue';
import { ELECTRUM_METHODS } from '../services/chain/network';
import { p2shOutputScript, readP2shCoins, readP2shUtxos, sumCoins, transactionOf, txFromHex, TXS_AT_ONCE, type P2shUtxo } from '../services/chain/p2sh';
import { CoinSendHeldError, isCleanBroadcastRejection, nodeReason, saysNoSuchTransaction, UnansweredCoinSendError } from '../services/chain/unansweredSend';
import { eachAtOnce } from '../services/eachAtOnce';
import { readMagicRecords } from '../services/magicRecords';
import { NostrError } from '../services/nostr/errors';
import { fits, proposalsFor, publishProposal } from '../services/nostr/groupRelay';
import { NO_WALLET, publicKeysOf, useGroupList, walletAccess, type GroupAccess, type GroupBalance } from './groupList';
import { liveService } from './liveStore';
import { FOLLOW_EVERY_MS, FOLLOW_FOR_MS, messageOf, writeQueue } from './writeAndFollow';

/** Of the payments only the relays name that can no longer happen, the most that are read at an open: the newest. */
export const RELAY_PAYMENTS_READ = 50;

export interface GroupRef {
  /** The list's row.group. */
  group: Group;
  /** The addresses of this person's shared wallets that can never be spent from (the list's `unpayable` rows). */
  neverPayInto: readonly string[];
}

/** `maybe-sent`: sent from here and the network never answered; five minutes on with no trace of it, it waits
 *  again. `dead`: another payment used its coins. */
export type GroupPaymentState = 'waiting' | 'maybe-sent' | 'sent' | 'dead';

/** The asset a payment makes or changes, as the chain stands. */
export interface GroupAsset {
  /** What the chain says of it; null when it said nothing. */
  onChain: AssetOnChain | null;
  /** Why it cannot be done now, in words for a person; null when it can. */
  whyNot: string | null;
}

export interface GroupPayment {
  id: string;
  /** What the engine read: what it pays, its fee and who signed. Null for one it refused. */
  review: Review | null;
  /** The engine's reason for one it refused (unreadableWords). */
  unreadable: string | null;
  /** Null for an ordinary payment, and once one no longer waits. */
  asset: GroupAsset | null;
  /** The relays showed it, and each signature and no of this wallet's own keys that the phone holds, in its own rows
   *  or the old version's. False while they could not be asked. */
  shared: boolean;
  /** Only the old version kept it on this phone, the relays did not show it, and another member proposed it: theirs
   *  alone to tell. */
  proposerTells: boolean;
  /** Unproved, anyone can write these: its note, and the members who said no. */
  description: string | null;
  saidNo: string[];
  /** The key of this wallet that can still sign it; null when none is left, or nothing can be signed, as of one that
   *  cannot be done now. */
  signer: string | null;
  /** It waits for this wallet's signature (waitsForKey). */
  waits: boolean;
  state: GroupPaymentState;
  /** The transaction that paid it, or for a dead one the transaction that used its coins. */
  txid: string | null;
}

/** What a confirm step shows and what signing holds to: the reviewed bytes, and where they were reviewed. */
export interface GroupDraft {
  review: Review;
  /** As a payment's. Its `whyNot` is null: of what cannot be done there is no draft. */
  asset: GroupAsset | null;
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

/** `ofName`: a new asset was stopped by what the chain says of its name, or the name could not be looked up. */
export type GroupProposed = { ok: true; draft: GroupDraft } | { ok: false; message: string; ofName?: true };

interface GroupPaymentsView {
  ref: GroupRef | null;
  loading: boolean;
  /** Why the chain could not be read: the payments are then as they last were. */
  problem: string | null;
  /** What the shared wallet holds; null until read. */
  holds: GroupBalance | null;
  payments: GroupPayment[];
  /** null until the relays were asked this time. `unreachable`: none answered, so the payments are the phone's own,
   *  and are not all there may be. `partial`: they did not all give all they hold, so a payment, or a signature on
   *  one, may be missing. */
  relay: null | 'ok' | 'partial' | 'unreachable';
  /** Payments only the relays name that can no longer happen, older than the RELAY_PAYMENTS_READ newest of those. */
  relayLeftOut: number;
  /** Magic's waiting payments on this chain that could not be read; they may be this shared wallet's. */
  magicUnread: number;
  /** The phone could not be asked for Magic's records, or a whole list of its payments here could not be read. */
  magicFailed: boolean;
}

interface GroupPaymentsState extends GroupPaymentsView {
  /** `access` is the open wallet's: what the list needs, and its keys sign. */
  open(ref: GroupRef, access?: () => Promise<GroupAccess>): Promise<void>;
  refresh(): Promise<void>;
  close(): void;
  /** A new payment, read by the engine, for a confirm step. Nothing is kept or told until it is signed. */
  propose(spend: GroupSpend): Promise<GroupProposed>;
  /** The same to make an asset, or change one. */
  proposeAsset(request: IssueRequest): Promise<GroupProposed>;
  /** What a confirm step for a waiting payment holds; null when this wallet has nothing left to sign on it. */
  draft(id: string): GroupDraft | null;
  /** Arm first (liveStore arm), as a send: it refuses otherwise, and disarms. */
  sign(draft: GroupDraft): Promise<GroupDone>;
  sayNo(id: string): Promise<GroupDone>;
  /** Arm first, as a send. Refused for one that is maybe sent, sent or dead, or cannot be done now. */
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
const CHANGED = 'Something changed since this was drawn. Check it again.';
const NOT_ARMED = 'Confirm first.';
const NOT_MEMBER = 'This wallet is not a member of this shared wallet.';
const NEVER_PAY = 'This is a shared wallet of yours that can never pay out. Nothing sent to it could be spent again.';
const MAYBE_SENT = 'The network did not answer, so it is not known yet whether this was sent. It is looked for here, and it cannot be paid twice.';
const NOT_SHARED: Record<'unreachable' | 'refused' | 'other', string> = {
  unreachable: 'The relays could not be reached, so the others do not see it yet. It is safe on this phone and is given again when you open this.',
  refused: 'The relays did not take it, so the others do not see it yet. It is safe on this phone and is given again when you open this.',
  other: 'The relays cannot be given this one, so the others do not see it.',
};

const NOT_WAITING: Record<Exclude<GroupPaymentState, 'waiting'>, string> = {
  dead: 'Another one used its coins, so this one can no longer happen.',
  sent: 'This was already sent.',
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
  'insufficient-evr-for-fee': 'The shared wallet does not hold enough EVR for the network fee. Send a little EVR to it first.',
};

const TOO_LARGE = 'This payment would gather too many small amounts to be told to the other members. Pay a smaller amount first.';
const LARGER_FIRST = 'Send larger amounts of EVR to the shared wallet first.';
const ASSET_TOO_LARGE = `This would gather too many small amounts of EVR to be told to the other members. ${LARGER_FIRST}`;

const notLookedUp = (name: string) => `${name} could not be looked up. Check your connection and try again.`;

/** Why the asset `name` cannot be made or changed, for a person: UNREAD for what is not known. */
function assetWords(err: unknown, name: string): string {
  if (err instanceof IssueProblemError) return err.message;
  if (err instanceof NotInABlockError) return `A change to ${name} is not in a block yet. Try again in about a minute.`;
  if (err instanceof AssetLockedError) return `${name} is fixed for good, so it cannot be changed.`;
  if (err instanceof NothingToChangeError) return `${name} is already like that, so there is nothing to change.`;
  const why = messageOf(err);
  if (why === 'name-taken') return `The name ${name} is already taken.`;
  if (why === 'unknown-asset' || why === 'asset-lookup-failed') return notLookedUp(name);
  if (why === 'ipfs-unreadable') return IPFS_UNREADABLE;
  return UNREAD;
}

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

const inTurn = writeQueue();

function changeKept(key: string, change: (rows: Kept[]) => Kept[]): Promise<void> {
  return inTurn(async () => {
    const next = change(await readKept(key));
    if (next.length) await getStorage().set(key, next);
  });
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

const questionOf = (method: string, params: unknown[]) => JSON.stringify([method, params]);

/** `client`, each question put to it once. A transaction's bytes never change: those stay in `raws`, once they hash
 *  to the txid asked for. */
function onceEach(client: ElectrumClient, raws: Map<string, Promise<unknown>>): ElectrumClient {
  const answers = new Map<string, Promise<unknown>>();
  return {
    connect: () => client.connect(),
    close: () => undefined,
    isConnected: () => client.isConnected(),
    endpoint: () => client.endpoint(),
    request<T>(method: string, params: unknown[] = []): Promise<T> {
      const kept = method === ELECTRUM_METHODS.txGet ? raws : answers;
      const question = questionOf(method, params);
      let answer = kept.get(question);
      if (!answer) {
        answer = client.request(method, params);
        kept.set(question, answer);
        // What failed is asked again, and so is an answer that is not the transaction asked for.
        const good = kept === raws ? answer.then((raw) => transactionOf(raw as string, params[0] as string)) : answer;
        good.catch(() => kept.delete(question));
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

/** A coin by its name: the transaction that made it, and which of its outputs. */
const coinKey = ({ txid, vout }: { txid: string; vout: number }) => `${txid}:${vout}`;

/** What is kept of a transaction of a shared wallet's history: the coins it spends, and the payment it is. Not its
 *  bytes: a year of large payouts is tens of MB. */
interface Spending {
  spends: string[];
  id: string | null;
}

/** By txid, while the page is open. */
const spendings = new Map<string, Promise<Spending>>();

/** What the transaction `txid` spends, asked of the server unless it has been read. Its bytes are taken from `raws`
 *  when they were asked for anyway, and are not put there. */
function spendingOf(client: ElectrumClient, raws: Map<string, Promise<unknown>>, txid: string): Promise<Spending> {
  let read = spendings.get(txid);
  if (!read) {
    const held = raws.get(questionOf(ELECTRUM_METHODS.txGet, [txid])) as Promise<string> | undefined;
    read = (held ?? client.request<string>(ELECTRUM_METHODS.txGet, [txid])).then((raw) => {
      const spends = transactionOf(raw, txid).inputs.map(coinKey);
      try {
        return { spends, id: proposalIdOf(raw) };
      } catch {
        return { spends, id: null };
      }
    });
    spendings.set(txid, read);
    read.catch(() => spendings.delete(txid));
  }
  return read;
}

// ---------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------

/** The wallet as it is now, and where the open shared wallet's rows are for it. */
interface Now {
  access: GroupAccess;
  /** This wallet's first public key: what its rows are kept under. */
  wallet: string;
  chainId: ChainId;
  myKeys: string[];
  key: string;
  chain: ElectrumClient;
  /** `acts` when `chain` had been asked nothing yet. */
  acts: number;
}

/** What the chain says of the asset `issue` makes or changes, and why that cannot be done now. A lookup that fails,
 *  or an answer that makes no sense, is this one's alone: it stops neither the draw nor another payment. */
async function assetNow(now: Now, issue: ReadIssue): Promise<GroupAsset> {
  try {
    const onChain = await assetOnChain(now.chain, issue.name);
    const why = whyNotNow(issueChainFor(now.access.net)!, issue, onChain);
    return { onChain, whyNot: why && assetWords(why, issue.name) };
  } catch {
    return { onChain: null, whyNot: notLookedUp(issue.name) };
  }
}

/** `p` once the shared wallet cannot be read: what the chain said of its asset is of an earlier reading, and is not
 *  gone by. An ordinary payment, and one that could not be done anyway, stay as they were. */
function unasked(p: GroupPayment): GroupPayment {
  const name = p.review?.issue?.name;
  if (!name || !p.asset || p.asset.whyNot) return p;
  return { ...p, asset: { onChain: null, whyNot: notLookedUp(name) }, signer: null, waits: false };
}

/** Bumped by open() and close(): an answer for a screen that has gone changes nothing. */
let turn = 0;
/** Goes up at each read of the payments, and at each thing done with one on this phone. A read is drawn only if
 *  neither has happened since it began (safePayments.ts). */
let reads = 0;
/** Goes up at each thing done: what the chain answered before it is asked again. */
let acts = 0;
let asked: () => Promise<GroupAccess> = walletAccess;
/** The wallet and chain the rows on screen were drawn for. */
let drawnFor: { wallet: string; chainId: ChainId } | null = null;
/** What the relays hold, as last read or told. */
let listed: ProposalRecord[] = [];
/** Magic's waiting payments of this shared wallet, as records. */
let magicHeld: ProposalRecord[] = [];
/** Who Magic's records say said no to each of its payments, the ended ones too. */
let magicNo = new Map<string, string[]>();
const raws = new Map<string, Promise<unknown>>();
const following = new Set<string>();

function forget() {
  drawnFor = null;
  listed = [];
  magicHeld = [];
  magicNo.clear();
  raws.clear();
  spendings.clear();
  following.clear();
}

const texts = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string').map((v) => v.toLowerCase()) : []);

/** `review` with no signature: what another copy's signatures are counted on. */
const blank = (review: Review): Review => ({
  ...review,
  record: { ...review.record, signatures: review.inputs.map(() => ({})) },
  signers: [],
  enough: false,
});

/** Whether `answer`, the relays' copy, is these bytes with a good signature of each of `signers`. */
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
    let myKeys: string[];
    try {
      myKeys = publicKeysOf(access);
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
      acts,
    };
  }

  /** The page open on the shared wallet at `address`: the one a thing was done on, or one opened since. Null when what
   *  is open is another's, or nothing. */
  const openOn = (address: string) => {
    const { ref } = get();
    return ref?.group.address === address ? ref : null;
  };

  /** A payment of the shared wallet at `address` was signed, sent, refused or given a no: what a read of its open page
   *  was told is old. readAfter() follows. */
  function acted(address: string) {
    if (!openOn(address)) return;
    acts++;
    reads++;
  }

  /** The one more read after a thing done, of the page open on that shared wallet now. What it read, if it could. */
  async function readAfter(address: string): Promise<GroupPayment[] | null> {
    const ref = openOn(address);
    if (!ref) return null;
    const mine = turn;
    try {
      return await gather(mine, await nowFor(ref), ref);
    } catch {
      // The wallet is locked, or is another kind by now: there is nothing to read for.
      return null;
    }
  }

  const sameWallet = (now: Now) => !!drawnFor && drawnFor.wallet === now.wallet && drawnFor.chainId === now.chainId;

  /** What the engine reads of `record`, the transactions it spends read from the chain. Throws the engine's
   *  reason, or ChainUnread. */
  const read = (now: Now, group: Group, record: unknown) =>
    reviewFromChain(group, record, (txid) => rawOf(now.chain, txid), now.access.net);

  /** The transaction that spent each of `coins`, and the payment it is, by the coin. The shared wallet's own history
   *  is walked once for all of them, a few transactions at a time, until each has its spender. */
  async function spendersOf(now: Now, group: Group, coins: readonly P2shUtxo[]) {
    const found = new Map<string, { txid: string; id: string | null }>();
    const sought = new Set(coins.map(coinKey));
    if (!sought.size) return found;
    const at = scriptToElectrumScripthash(p2shOutputScript(group.script));
    const history = await now.chain.request<ElectrumHistoryItem[]>(ELECTRUM_METHODS.getHistory, [at]);
    const heights = new Map(history.map((h) => [h.tx_hash, h.height]));
    // Nothing spends a coin before the block it is in. The newest first: the mempool, then back.
    const from = Math.min(
      ...coins.map((c) => {
        const made = heights.get(c.txid);
        return made === undefined ? 0 : made > 0 ? made : Infinity;
      }),
    );
    const newest = history
      .filter((h) => h.height <= 0 || h.height >= from)
      .sort((a, b) => (a.height <= 0 ? Infinity : a.height) - (b.height <= 0 ? Infinity : b.height))
      .reverse();
    await eachAtOnce(newest, TXS_AT_ONCE, async ({ tx_hash }) => {
      if (!sought.size) return;
      const { spends, id } = await spendingOf(now.access.client, raws, tx_hash);
      for (const coin of spends) if (sought.delete(coin)) found.set(coin, { txid: tx_hash, id });
    });
    return found;
  }

  /** One payment's copies, the phone's, Magic's and the relays', as the engine reads them: every signature of it is
   *  checked here. `gone` is a coin it spends that is not among `unspent`: with one, it can never be sent. */
  async function readingOf(
    now: Now,
    group: Group,
    id: string,
    copy: { kept?: Kept; magic?: ProposalRecord; relay?: ProposalRecord },
    unspent: ReadonlySet<string>,
  ) {
    const copies: Partial<ProposalRecord>[] = [copy.kept?.record, copy.magic, copy.relay].filter((c) => !!c).map((c) => c!);
    let review: Review | null = null;
    let unreadable: string | null = null;
    /** As the phone's own copies read: what is kept here and what the old version kept. */
    let held: Review | null = null;
    for (const record of copies) {
      try {
        // Another copy counts for its signatures only, and only when it is the same bytes.
        review = review ? joinSignatures(review, record) : await read(now, group, record);
        if (record !== copy.relay) held = review;
      } catch (err) {
        if (err instanceof ChainUnread) throw err;
        unreadable ??= messageOf(err);
      }
    }

    const relayNo = texts(copy.relay?.rejectorPubkeys);
    // Another member's signature or no that the relays do not show is not this phone's to give.
    const own = (key: string) => now.myKeys.includes(key);
    const myNo = [...(copy.kept?.no ?? []), ...(magicNo.get(id) ?? [])].filter(own);
    const mine = held?.signers.filter(own) ?? [];
    const shared = !!copy.relay && myNo.every((key) => relayNo.includes(key)) && (!held || shows(held, copy.relay, mine));
    // One only the old version kept may have been taken back by whoever proposed it, which their phone alone knows.
    const proposerTells = !copy.kept && !copy.relay && !own(copy.magic!.proposerPubkey.toLowerCase());
    const gone = review?.inputs.find((c) => !unspent.has(coinKey(c)));
    return { id, copy, first: copies[0], review, unreadable, shared, myNo, proposerTells, gone };
  }

  /** The payment as it is drawn. `spender` is what spent its gone coin, when the history names it. */
  async function rowOf(
    now: Now,
    group: Group,
    { id, copy, first, review, unreadable, shared, myNo, proposerTells }: Awaited<ReturnType<typeof readingOf>>,
    spender: { txid: string; id: string | null } | undefined,
  ): Promise<GroupPayment> {
    const said = [...myNo, ...texts(copy.magic?.rejectorPubkeys), ...texts(copy.relay?.rejectorPubkeys)];
    const sent = copy.kept?.sent;
    let state: GroupPaymentState = sent ? (sent.unsure ? 'maybe-sent' : 'sent') : 'waiting';
    let txid = sent?.txid ?? null;
    if (spender) {
      state = spender.id === id ? 'sent' : 'dead';
      txid = spender.txid;
    }

    // Asked only while it waits: once it is sent, its name is taken by the very asset it made.
    const asset = review?.issue && state === 'waiting' ? await assetNow(now, review.issue) : null;
    const open = state === 'waiting' && !asset?.whyNot;

    const { description } = first;
    const signers = review?.signers ?? [];
    return {
      id,
      review,
      unreadable: review ? null : (unreadable ?? 'unreadable'),
      asset,
      shared,
      proposerTells,
      description: typeof description === 'string' ? description : null,
      saidNo: group.pubkeys.filter((key) => said.includes(key)),
      signer: review && open ? (group.pubkeys.find((key) => now.myKeys.includes(key) && !signers.includes(key)) ?? null) : null,
      waits: !!review && open && waitsForKey(group, signers, said, now.myKeys) !== null,
      state,
      txid,
    };
  }

  /** Read every payment known now and draw them, unless a newer read has begun or something was done since this one
   *  did. Gives what it read, drawn or not; null when the screen has gone, or when the chain could not be read: then
   *  the rows stay as they were, but none of an asset can be signed or sent. */
  async function gather(mine: number, now: Now, ref: GroupRef): Promise<GroupPayment[] | null> {
    // One for a screen that has gone draws nothing, and does not count against the open screen's.
    const nth = turn === mine ? ++reads : 0;
    if (now.acts !== acts) now = { ...now, acts, chain: onceEach(now.access.client, raws) };
    const { group } = ref;
    try {
      const kept = await readKept(now.key);
      const copies = new Map<string, { kept?: Kept; magic?: ProposalRecord; relay?: ProposalRecord }>();
      for (const k of kept) copies.set(k.record.id, { kept: k });
      for (const m of magicHeld) copies.set(m.id, { ...copies.get(m.id), magic: m });
      // As they stand now: after the wait below they may be those of a page opened since.
      const named = listed;
      const { coins, leftOut: unread } = await readP2shCoins(now.chain, group.script, now.access.net);
      const holds: GroupBalance = { ...sumCoins(coins), leftOut: unread };
      // A payment can still happen while every coin it spends is listed there, one this wallet cannot read too. Such
      // a one is never left out, nor is what the phone holds. `named` is oldest first: of the rest the newest are read.
      const unspent = new Set([...coins, ...unread].map(coinKey));
      const gone = (r: ProposalRecord) => txFromHex(r.partialTxHex).inputs.some((c) => !unspent.has(coinKey(c)));
      const theirs = named.filter((r) => !copies.has(r.id) && gone(r));
      const older = new Set(theirs.slice(0, -RELAY_PAYMENTS_READ).map((r) => r.id));
      for (const r of named) if (!older.has(r.id)) copies.set(r.id, { ...copies.get(r.id), relay: r });
      const readings: Awaited<ReturnType<typeof readingOf>>[] = [];
      for (const [id, copy] of copies) {
        // A turn for the screen between two payments: without it nothing answers a tap while their signatures are
        // checked.
        if (readings.length) await new Promise((resolve) => setTimeout(resolve, 0));
        // A screen that has gone reads no further. A read that a newer one overtook finishes: what it read is acted on.
        if (turn !== mine) return null;
        readings.push(await readingOf(now, group, id, copy, unspent));
      }
      const spenders = await spendersOf(now, group, readings.flatMap((r) => r.gone ?? []));
      const payments: GroupPayment[] = [];
      for (const r of readings) payments.push(await rowOf(now, group, r, r.gone && spenders.get(coinKey(r.gone))));
      if (turn !== mine) return null;
      if (nth !== reads) return payments;
      drawnFor = { wallet: now.wallet, chainId: now.chainId };
      set({ payments, holds, problem: null, relayLeftOut: older.size });
      // The list and the wallet's page say what it holds by this later read, not by their own.
      useGroupList.getState().holdsNow(group.address, holds);
      // One the network never answered is looked for, across a restart too.
      for (const { record, sent } of kept) {
        if (sent?.unsure && payments.some((p) => p.id === record.id && p.state === 'maybe-sent')) follow(mine, now, ref, record.id, sent);
      }
      return payments;
    } catch {
      if (turn === mine && nth === reads) set(({ payments }) => ({ problem: UNREAD, payments: payments.map(unasked) }));
      return null;
    }
  }

  /** After a payment left it holds less. A server reads its mempool only every few seconds, so a list of coins
   *  asked at once may still have the spent ones: they are read again later, as the wallet's own Send reads its
   *  balance again, while this shared wallet's page is still open. */
  function readLater(mine: number, ref: GroupRef) {
    for (const ms of [4_000, 12_000]) {
      setTimeout(() => {
        if (turn === mine) void nowFor(ref).then((again) => gather(mine, again, ref), () => false);
      }, ms);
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
      if (turn !== mine) return;
      await gather(mine, { ...now, chain: onceEach(now.access.client, raws) }, ref);
      if (next) readLater(mine, ref);
    };
    void look();
  }

  /** Tell the relays a payment with all this phone holds of it. Null when they took it; else why not. */
  async function post(now: Now, review: Review, no: readonly string[]): Promise<string | null> {
    const { record } = review;
    try {
      await publishProposal(record, now.access.keys, no);
    } catch (err) {
      return NOT_SHARED[err instanceof NostrError && err.kind !== 'too-large' ? err.kind : 'other'];
    }
    // They have it now: it is shown so without asking them again.
    if (openOn(review.group.address)) {
      const was = listed.find((r) => r.id === record.id);
      const signatures = record.signatures.map((input, i) => ({ ...was?.signatures[i], ...input }));
      const rejectorPubkeys = [...new Set([...(was?.rejectorPubkeys ?? []), ...no])];
      listed = [...listed.filter((r) => r.id !== record.id), { ...record, signatures, rejectorPubkeys }];
    }
    return null;
  }

  /** What the phone holds and the relays did not show, told again: `read` is the read that found it, drawn or not. Of
   *  those who said no, only this wallet's own are written for (publishProposal). */
  async function shareAgain(mine: number, now: Now, ref: GroupRef, read: readonly GroupPayment[]) {
    let posted = false;
    for (const p of read) {
      if (turn !== mine) return;
      if (p.shared || p.proposerTells || !p.review || p.state !== 'waiting') continue;
      await post(now, p.review, p.saidNo);
      posted = true;
    }
    if (posted && turn === mine) await gather(mine, now, ref);
  }

  /** Magic's waiting payments of this shared wallet, as it listed them: not dismissed, not ended, and not taken back.
   *  A proposer takes one back by saying no to it, and on their other phone, or a new install, that no is all that
   *  says so. Of one that no longer waits, this wallet's no is all that is used. */
  async function fromMagic(mine: number, now: Now, ref: GroupRef) {
    try {
      const records = await readMagicRecords();
      if (turn !== mine) return;
      const blockchain = relayChain(now.access.net);
      const its = records.transactions.filter((t) => t.chainId === now.chainId && t.p2shAddress === ref.group.address);
      magicNo = new Map(its.map((t) => [t.id, texts(t.rejectorPubkeys)]));
      magicHeld = its
        .filter((t) => !t.dismissed && t.terminalAt === null && !texts(t.rejectorPubkeys).includes(t.proposerPubkey.toLowerCase()))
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
      const unread = records.unread.filter((u) => u.kind === 'transaction' && u.chainId === now.chainId);
      // With no name it is a whole list, of none, one or many payments: not counted as one.
      const named = unread.filter((u) => u.name !== null).length;
      set({ magicUnread: named, magicFailed: named < unread.length });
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
    // Asked at once, and not waited for: what the phone holds is drawn whatever the relays do.
    const asking = proposalsFor({ p2shAddress: ref.group.address, participantPubkeys: ref.group.pubkeys }, now.access.keys).catch(() => null);
    await fromMagic(mine, now, ref);
    if (turn !== mine) return;
    await gather(mine, now, ref);
    const answer = await asking;
    if (turn !== mine) return;
    if (answer) listed = answer.payments;
    set({ relay: !answer ? 'unreachable' : answer.whole ? 'ok' : 'partial' });
    const read = await gather(mine, now, ref);
    if (read && answer) await shareAgain(mine, now, ref, read);
    if (turn === mine) set({ loading: false });
  }

  /** A new payment, or a new asset or change of one, read by the engine, for a confirm step. `make` writes it from the
   *  shared wallet's coin (`from`), or says in words why there is none; `words` says what else stopped it. */
  async function proposed(
    make: (
      now: Now,
      ref: GroupRef,
      from: () => Promise<Omit<SpendRequest, 'to' | 'asset' | 'amount' | 'description'>>,
    ) => Promise<string | { message: string; ofName: true } | { record: ProposalRecord; asset: GroupAsset | null }>,
    words: (err: unknown) => string,
  ): Promise<GroupProposed> {
    const { ref } = get();
    if (!ref) return { ok: false, message: CHANGED };
    try {
      const now = await nowFor(ref);
      const { group } = ref;
      const { net } = now.access;
      const member = group.pubkeys.find((key) => now.myKeys.includes(key));
      if (!member) return { ok: false, message: NOT_MEMBER };
      const made = await make(now, ref, async () => ({
        group,
        coins: await readP2shUtxos(now.chain, group.script, net),
        satPerByte: feePolicyFor(net).defaultSatPerByte,
        proposerPubkey: member,
        createdAt: new Date(),
        net,
      }));
      if (typeof made === 'string') return { ok: false, message: made };
      if ('message' in made) return { ok: false, ...made };
      const { record, asset } = made;
      if (!fits(record)) return { ok: false, message: asset ? ASSET_TOO_LARGE : TOO_LARGE };
      // Its own maker's too: what the confirm step shows is what the engine reads back.
      return { ok: true, draft: { review: await read(now, group, record), asset, member, wallet: now.wallet, chainId: now.chainId } };
    } catch (err) {
      return { ok: false, message: words(err) };
    }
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
      asked = access ?? walletAccess;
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

    propose({ to, asset, amount, description }) {
      return proposed(
        async (now, ref, from) => {
          const target = to.trim();
          if (ref.neverPayInto.includes(target)) return NEVER_PAY;
          if (asset !== undefined && amount !== 'all') {
            // An asset moves in steps of its own, as the wallet's own send holds it to.
            const units = (await assetOnChain(now.chain, asset))?.units;
            if (units === undefined) return UNREAD;
            if (amount % 10n ** BigInt(8 - units) !== 0n) {
              return units ? `${asset} has ${units} decimal places at most.` : `${asset} moves in whole numbers only.`;
            }
          }
          const spend = { ...(await from()), to: target, asset, amount, description: description?.trim() || undefined };
          return { record: proposeSpend(spend), asset: null };
        },
        (err) => {
          const why = messageOf(err);
          return why.startsWith('fee-too-high') ? `${FEE_TOO_HIGH} Pay a smaller amount first.` : (WHY_NOT_PROPOSED[why] ?? UNREAD);
        },
      );
    },

    proposeAsset(request) {
      const { name } = request;
      return proposed(
        async (now, _ref, from) => {
          const chain = issueChainFor(now.access.net)!;
          const issue = await issueOf(now.chain, chain, request);
          // Said before the chain is asked for a new name: of one it does not take, the answer means nothing.
          const problem = issueProblem(chain, issue);
          if (problem) return problem;
          // And a name that is taken, before the owner token and the coin are looked for.
          const asset = await assetNow(now, issue);
          if (asset.whyNot) return { message: asset.whyNot, ofName: true };
          const base = await from();
          try {
            return { record: proposeIssue({ ...base, issue }), asset };
          } catch (err) {
            const why = messageOf(err);
            if (why === 'no-owner-token') {
              const token = ownerTokenSpent(issue)!;
              return `${token.slice(0, -1)} is not this shared wallet's to change: it does not hold ${token}, the token for that.`;
            }
            if (why === 'insufficient-evr-for-burn') {
              const burn = formatAmount(issueBurnSats(chain, issue), 8, { grouping: true });
              return `The shared wallet does not hold enough EVR. This destroys ${burn} EVR for good and pays a network fee on top.`;
            }
            if (why.startsWith('fee-too-high')) return `${FEE_TOO_HIGH} ${LARGER_FIRST}`;
            throw err;
          }
        },
        (err) => assetWords(err, name),
      );
    },

    draft(id) {
      const row = get().payments.find((p) => p.id === id);
      if (!row?.review || !row.signer || !drawnFor) return null;
      return { review: row.review, asset: row.asset, member: row.signer, ...drawnFor };
    },

    async sign(draft) {
      const svc = liveService();
      if (!svc.allowBroadcast) return refused(NOT_ARMED);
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
        if (row?.asset?.whyNot) return refused(row.asset.whyNot, true);
        // The record as it stands now: one that is no longer the reviewed bytes signs nothing. A new one is its own.
        const fresh = row ? (row.review?.record ?? null) : record;
        const signed = signProposal(draft.review, fresh, key.privateKey);
        // On the phone first: whatever the relays do, this payment and this signature are not lost.
        await changeKept(now.key, (rows) => keep(rows, signed.record));
        acted(ref.group.address);
        const note = await post(now, signed, []);
        await readAfter(ref.group.address);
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
      try {
        const now = await nowFor(ref);
        if (!sameWallet(now)) return refused(CHANGED, true);
        const member = ref.group.pubkeys.find((key) => now.myKeys.includes(key));
        if (!member) return refused(NOT_MEMBER);
        const { review } = row;
        await changeKept(now.key, (rows) => keep(rows, review.record, { no: member }));
        acted(ref.group.address);
        const note = await post(now, review, [member]);
        await readAfter(ref.group.address);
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
        if (row.asset?.whyNot) return refused(row.asset.whyNot);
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
            acted(ref.group.address);
            const after = (await readAfter(ref.group.address))?.find((p) => p.id === id);
            if (after?.state === 'sent') {
              // That read may not be the one drawn: the row does not wait for the one that is.
              if (openOn(ref.group.address)) set((s) => ({ payments: s.payments.map((p) => (p.id === id ? after : p)) }));
              return { ok: true, id, note: null };
            }
            // The node's reason alone: the server's own words for a refusal carry the whole transaction. None of it
            // where the chain says why the asset cannot be done: that stands on the page in plain words.
            const whyShown = !!after?.asset?.onChain && !!after.asset.whyNot;
            const reason = !whyShown && isCleanBroadcastRejection(err) ? nodeReason(err) : null;
            return refused(`The network did not take it, so nothing was sent.${reason ? ` The reason it gave: ${reason}` : ''}`);
          }
          // It left and nothing came back: kept as maybe sent and looked for, not offered again meanwhile.
          sent = { txid, unsure: true, at: Date.now() };
        } finally {
          // Whatever came of it, what the wallet had read of the asset may no longer be true (mintAsset.ts).
          if (review.issue) svc.forgetAssetMeta(review.issue.name);
        }
        // It has left. Nothing from here on may turn that into a failure.
        const state = sent.unsure ? 'maybe-sent' : 'sent';
        acted(ref.group.address);
        if (openOn(ref.group.address)) set((s) => ({ payments: s.payments.map((p) => (p.id === id ? { ...p, state, txid, asset: null, signer: null, waits: false } : p)) }));
        await changeKept(now.key, (rows) => keep(rows, review.record, { sent })).catch(() => undefined);
        // A read begun while that was written down did not find the mark.
        acted(ref.group.address);
        // Read again now, not waited for, whichever page of this shared wallet is open by now. A sending not answered
        // is looked for (a page opened since looks by its own read); one that was is read again later too.
        const open = openOn(ref.group.address);
        void readAfter(ref.group.address);
        if (!sent.unsure && open) readLater(turn, open);
        else if (sent.unsure && turn === mine) follow(mine, now, ref, id, sent);
        return { ok: true, id, note: sent.unsure ? MAYBE_SENT : null };
      } catch (err) {
        return failed(err);
      } finally {
        svc.allowBroadcast = false;
      }
    },
  };
});
