// Payment channels as the wallet keeps and uses them, between the engine (services/chain/channel.ts)
// and the screens: open and fund, pay, be paid, claim, take back after the lock.
//
// The phone keeps one row a channel, under the wallet and the chain it belongs to, and nothing between
// two calls but those rows: a restart goes on from them. What a channel holds is the chain's word and
// what a payment pays is the engine's. The relays, Magic's records and a backup bring scripts, payments,
// each checked by the engine before it counts, and that no more can be paid on one. Nothing here deletes a row.
//
// What moves or promises money is reviewed first: a quote gives a draft, and the act takes that draft, on the wallet and
// chain it was drawn on, armed as a send is (the screen asks the password and arms, as LiveSend does).

import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { buildTransferAssetScriptFromHash160 } from '../services/chain/assetScript';
import {
  NotEnoughError,
  assetStep,
  bestCommitment,
  bestOf,
  buildClaim,
  buildFunding,
  buildReclaim,
  channelScript,
  checkSignatures,
  claimDeadline,
  isSameCommitment,
  keepCommitments,
  maturedCoins,
  nextReclaim,
  passesAfterAsset,
  quoteCommitment,
  readChannelScript,
  readCommitment,
  signCommitment,
  timeoutLength,
  timeoutOfDays,
  timeoutOfMinutes,
  weigh,
  type Amounts,
  type Best,
  type Channel,
  type ChannelCoin,
  type ChannelTerms,
  type Commitment,
  type Short,
  type Weighed,
} from '../services/chain/channel';
import { chainClock, claimSoonFrom, type Tip } from '../services/chain/channelClock';
import type { ChainId, ChainNetwork } from '../services/chain/chainParams';
import { electrumListUnspent } from '../services/chain/electrumClient';
import type { ElectrumClient } from '../services/chain/electrumTypes';
import { addressToElectrumScripthash, addressToHash160, type DerivedKey } from '../services/chain/keys';
import { BroadcastGatedError, type LiveWalletService } from '../services/chain/liveWallet';
import { ELECTRUM_METHODS } from '../services/chain/network';
import { holdsAssets, p2shAddress, readP2shCoins, sumCoins, txFromHex } from '../services/chain/p2sh';
import { DUST_THRESHOLD_SATS, type SignableUtxo } from '../services/chain/txBuilder';
import { CoinSendHeldError, isCleanBroadcastRejection, nodeReason } from '../services/chain/unansweredSend';
import { verifyInputAmounts } from '../services/chain/verifyUtxo';
import { eachAtOnce, paced } from '../services/eachAtOnce';
import { readMagicRecords, type MagicChannel } from '../services/magicRecords';
import { fits, paymentsFor, publishPayment, type ChannelSaid, type PaidFrom } from '../services/nostr/channelRelay';
import { counted } from '../services/nostr/heard';
import { NostrError } from '../services/nostr/errors';
import { getStorage } from '../services/storage';
import { liveService } from './liveStore';
import { otherWallets, type MagicNotShown } from './oldVersion';
import { readStoredRows, storedLists, writeQueue } from './writeAndFollow';

/** The chains a channel can be on. */
export const CHANNEL_CHAINS: readonly ChainId[] = ['evrmore-mainnet', 'evrmore-testnet', 'ravencoin-mainnet'];
/** Of the channels somebody opened to this wallet and the person has not kept, how many are shown, and how many more at a tap. */
export const STRANGERS_PAGE = 50;
/** Of those not shown, how many are looked up on the chain in one look: once of those the notes have news of, and once
 *  of those with nothing in them. */
const STRANGERS_AT_ONCE = 50;
/** How many channels are read from the chain at once, as of shared wallets (groupList.ts). Each has four requests out
 *  at most, for its coins (p2sh.ts) and then for the headers of their blocks (channelClock.ts). */
const READ_AT_ONCE = 4;
/** How long one that is not kept is waited for, in ms: whoever opened it can put thousands of coins in, each asked for by itself. */
const STRANGER_READ_MS = 20_000;
/** Of the payments on one that is not kept, how many stay on the phone beside the newest, of the coin and of each asset. */
const PAYMENTS_KEPT = 10;
/** What the channels that are not kept take together in a stored list, in bytes (its text is plain ASCII). Anyone can open
 *  one and sign the largest payments on it, 600 KB a channel, and the list is one value, the person's own channels in it,
 *  read and written whole each time and loaded as the app starts. This is about 2,000 ordinary ones, with a coin
 *  and a payment: 900 bytes each. */
const STRANGERS_ROOM = 2_000_000;
/** Relays refuse a note dated further ahead of their clock than about this, in seconds. */
const FAR_AHEAD = 15 * 60;
/** How far back the note of a script alone is dated, in seconds: before any payment whose lock can still run (388
 *  days at most), so that it takes the place of none on any relay; relays refuse what is three years old. */
const SCRIPT_AGE = 2 * 365 * 86_400;
/** How long a list, or a funding that is out, waits for the relays to take a note. */
const TELL_WAIT_MS = 3000;

/** The lock of a new channel in days: the least and the most the script can say, and what a form starts on. */
export const LOCK_DAYS = { least: 1, most: 388, usual: 90 } as const;
/** What is said of a number of days outside it: under the form's field as it is typed, and by the store. */
export const LOCK_RANGE = `The lock can be ${LOCK_DAYS.least} to ${LOCK_DAYS.most} days.`;

// ---------------------------------------------------------------------------
// What the phone keeps
// ---------------------------------------------------------------------------

/** A coin of the channel as last read. Storage keeps text, so an amount is written in digits. */
interface KeptCoin {
  txid: string;
  vout: number;
  value: string;
  asset?: string;
  /** Absent until it is in a block. */
  height?: number;
  /** Where its lock counts from: the block's height, or for a lock in time the median time of the
   *  block before it. */
  since?: number;
  /** The chain no longer lists it. */
  spent?: true;
}

export interface Row {
  /** The redeem script, hex: the channel itself. */
  script: string;
  /** Which of the wallet's keys is the script's, where it is not the first. */
  key?: string;
  hidden: boolean;
  /** Only a relay spoke of it, and the person has not kept it. Without this it is their own, as is every row written
   *  before there was a mark. It counts where this wallet is the one who is paid: a payer's row is theirs always. */
  unkept?: true;
  createdAt: string;
  /** Newest first. The payer's: the last one signed here on each set of coins, and what the relays, a
   *  record or a file brought since. The receiver's: what the engine's keepCommitments returns. */
  commitments: Commitment[];
  /** Every coin ever read on its address, spent ones too. */
  coins: KeptCoin[];
  /** Of one that is not kept: the turn it was last looked up in and no coin was seen in it, there being none or the chain
   *  not having answered. Later ones are higher. */
  looked?: number;
  /** How many outputs the chain last listed on its address that the wallet does not read. */
  leftOut?: number;
  /** The step of each asset it has held, as the server last said (the engine's AssetSteps, in digits). */
  steps?: Record<string, string>;
  /** The payer's: the relays are not known to have its best payment. It counts as given all the same. */
  unpublished?: true;
  /** The payer's: the time, in seconds, of the last payment given to the relays for this channel. They
   *  keep the newest by its time, so the next is dated after it, whatever the phone's clock says. */
  lastNote?: number;
  /** The payer's: no further payment is signed on it. */
  noMore?: true;
}

// By the chain and the wallet's first public key, as the shared wallets are kept (groupList.ts), and
// not by the wallet's id, which is made anew with every import: a payer's channel is written nowhere
// but here, and the same words brought in again, on this phone or from a backup on another, must
// find it. The backup file reads this name (services/chain/backupRecords.ts): it stays as it is.
const rowsKey = (chainId: string, firstKey: string) => `channels:${chainId}:${firstKey}`;

const readRows = (key: string) => readStoredRows<Row>(key, () => true);

/** Every list the phone keeps, of any wallet and chain, for a reader with no wallet open (services/alerts): what the
 *  person has not kept is in none, so nothing is looked for or told of it. */
export const keptChannelLists = () => storedLists<Row>('channels', (r) => typeof r?.script === 'string' && !r.unkept);

// One write after another, each over what the one before wrote. `change` alters the rows it is given
// and they are written when it returns; when it throws, nothing is.
const inTurn = writeQueue();
/** Which read the coins of each row are of (Read.asked), by the list's name and the script. In memory alone: no read
 *  outlives the app. */
let lastRead = new Map<string, number>();

function changeRows<T>(key: string, change: (rows: Row[]) => T): Promise<T> {
  return inTurn(async () => {
    const rows = await readRows(key);
    const had = new Map(lastRead);
    try {
      const result = change(rows);
      await getStorage().set(key, rows);
      return result;
    } catch (e) {
      lastRead = had;
      throw e;
    }
  });
}

// ---------------------------------------------------------------------------
// Answers
// ---------------------------------------------------------------------------

export interface Failed {
  ok: false;
  /** For the person, in plain words. */
  message: string;
  /** What it was drawn from is no longer so: draw it again. */
  changed?: boolean;
  /** There is not enough: of what, and how much, where that is known. */
  short?: Short;
}

export type Quoted<T> = { ok: true; draft: T } | Failed;

export type Done = { ok: true; txid: string } | Failed;

const no = (message: string, changed?: boolean): Failed => ({ ok: false, message, ...(changed ? { changed } : {}) });

const NOT_OPEN = 'Open and unlock a wallet on Evrmore or Ravencoin first.';
const NOT_ARMED = 'Confirm it first.';
const OTHER_WALLET = 'This was drawn for another wallet or network. Draw it again.';
const NO_CHANNEL = 'This wallet has no such channel.';
const NOT_PAYER = 'Only the one who pays into this channel can do that.';
const NOT_RECEIVER = 'Only the one who is paid from this channel can do that.';
const NOTHING_TO_CLAIM = 'There is no payment to claim on this channel.';
const NOT_YET = 'The lock has not ended yet.';
const NOT_WORTH_IT = 'What can be taken back now is worth less than the fee of taking it back.';
const EMPTY = 'There is no money in this channel.';
const NOT_SENT = 'It could not be sent. Try again.';
const CHAIN_UNREAD = 'The network did not answer. Try again.';
const CHAIN_STALE = 'The network did not answer just now. This is what the phone last saw.';
const NOT_KEPT = 'The phone could not save it, so nothing was sent.';
const CHANGED = 'The channel has changed since this was drawn. Look at it again.';
const PAID_SINCE = 'More was paid to you since this was drawn, so nothing was claimed yet. Look at it again.';
const NOW_SILENT = 'Not everything could be checked for a larger payment this time, so nothing was claimed yet. Look at it again.';
const NOW_UNREAD = 'A payment to you could not be read this time, so nothing was claimed yet. Look at it again.';
const PAID_MORE = 'More was already paid on this channel than this phone knew, so nothing was paid now. Look at the channel again.';
const OLD_NOT_GIVEN = 'The phone could not be asked for what the old version kept. Payment channels of the old version may be missing here. What they hold is untouched by this.';
const SAME_CHANNEL = 'A channel to them for as many days is there already, and no more can be paid on it. Choose another number of days.';
const NO_MORE = 'No more can be paid on this channel. When its lock ends, take back what is left, and open a new one to go on paying.';
const TOO_MANY = 'This channel holds too many separate amounts for one payment. When its lock ends, take back what is left, and open a new one to go on paying.';
const LEAST = 'With the payments already made on this channel, the least that can be paid now is more than that.';
const RELAY_REFUSED = 'The payment is signed and kept on this phone, but it was turned down on the way. Send it again so the other side sees it.';
const RELAY_SILENT = 'The payment is signed and kept on this phone, but sending it got no answer. Send it again so the other side sees it.';
const NOT_GIVEN = 'The payment is signed and kept on this phone, but it could not be sent. Send it again so the other side sees it.';
const NOT_CLAIMABLE = 'That payment cannot be claimed any more: the money it was made from has left the channel. Look at the channel again.';
const RELAY_UNREAD = 'The phone could not check for new payments, so one made to you since the last look may not show yet. It checks again the next time you open your payment channels.';
const NOT_ALL_ANSWERED =
  'Not everything could be checked, so a larger payment to you may not show here. A claim takes this one, and anything more would have to be paid to you again. If there is time, look again later.';
const notRead = (names: readonly string[]) =>
  `The network did not say how far ${names.join(' and ')} can be split, so a payment to you could not be read. This claim may take less than you were paid, and the rest would have to be paid to you again.`;
const NOT_LOOKED = 'The phone could not look for all your channels, so some may be missing here. Look again.';
const furtherOn = (count: number) =>
  `${count === 1 ? 'A payment channel of this wallet is on a later address than the wallet has here, so it is' : `${count} payment channels of this wallet are on later addresses than the wallet has here, so they are`} not shown. Make a new address in Receive, then look here again. If this still stands here then, make another.`;
/** Of those never looked up, and of those let go for want of room. */
const strangersLeft = (count: number) =>
  `There is no room here for every channel people say they opened for you: ${count} more ${count === 1 ? 'is' : 'are'} not on this list.`;
const strangersLate = (count: number) =>
  count === 1
    ? 'One channel somebody opened to you took too long to read. It may be missing here, or shown as last seen. Look again later.'
    : `${count} channels opened to you by others took too long to read. They may be missing here, or shown as last seen. Look again later.`;

const WORDS: Record<string, string> = {
  'bad-key': 'That key cannot be paid. Ask the other person for theirs, not your own.',
  'bad-timeout': LOCK_RANGE,
  'not-enough': 'There is not enough for that.',
  'nothing-to-pay': 'Enter an amount.',
  'too-small': 'That amount is too small to send.',
  dust: 'That would leave an amount too small to send. Pay a little more or a little less.',
  'need-coin': 'This wallet needs a little coin of its own for the fee.',
  'need-other-coin':
    'The EVR of this wallet cannot pay for this claim from the address it is on. Send a little EVR to another address of this wallet, then claim again.',
  'bad-coin': 'This wallet holds a coin of a kind that cannot be used here.',
  'bad-amount': 'That asset cannot be split that small.',
  'assets-not-supported': 'On this network a channel can hold the coin only.',
  'input-verify-failed': 'What the server said does not match the chain, so nothing was signed. Try again.',
  'input-value-mismatch': 'What the server said does not match the chain, so nothing was signed. Try again.',
};

/** An error as words for the person. */
function say(error: unknown, otherwise: string): Failed {
  if (error instanceof BroadcastGatedError) return no(NOT_ARMED);
  // A send whose answer was lost, or one held up by it: its own words, never "nothing left this phone".
  if (error instanceof CoinSendHeldError) return no(error.message);
  const text = error instanceof Error ? error.message : String(error);
  if (/non-BIP68-final/i.test(text)) return no(NOT_YET);
  if (isCleanBroadcastRejection(error)) {
    // The reason alone: the server sends the whole transaction after it.
    const reason = nodeReason(error);
    return no(`The network did not take it, so nothing was sent. Look at the channel again.${reason && ` The reason it gave: ${reason}`}`, true);
  }
  return no(WORDS[text] ?? otherwise);
}

/** Why nothing was drawn, with how much it takes and how much there is where the engine says it. */
const sayShort = (error: unknown): Failed => ({ ...say(error, CHAIN_UNREAD), ...(error instanceof NotEnoughError ? { short: error.short } : {}) });

// ---------------------------------------------------------------------------
// Who is asking
// ---------------------------------------------------------------------------

/** What a draft was drawn on. An act refuses when the open wallet is no longer this. A wallet is
 *  its key here, as in the name its channels are kept under: the same words in twice are one. */
export interface Reviewed {
  chainId: string;
  /** The wallet's first public key. */
  key: string;
}

interface Me extends Reviewed {
  svc: LiveWalletService;
  client: ElectrumClient;
  net: ChainNetwork;
  /** The wallet's first key, as Magic takes it: a new channel is opened from it. What is done on a channel is done
   *  with the key that channel is on (Known.mine). */
  first: DerivedKey;
  /** All its keys, by their public key. */
  keys: ReadonlyMap<string, DerivedKey>;
  /** LiveWalletService.channelAccess's. Only for what the person's own records name. */
  reach: (named: readonly string[]) => Promise<DerivedKey[] | null>;
  ownCoins: () => Promise<SignableUtxo[]>;
  rows: string;
}

const byPublicKey = (keys: readonly DerivedKey[]) => new Map(keys.map((key) => [bytesToHex(key.publicKey), key]));

async function who(): Promise<Me | null> {
  const svc = liveService();
  try {
    const { client, net, keys, coins, reach } = await svc.channelAccess();
    if (!CHANNEL_CHAINS.includes(net.chainId)) return null;
    const [first] = keys;
    const key = bytesToHex(first.publicKey);
    return { svc, client, net, first, keys: byPublicKey(keys), reach, ownCoins: coins, chainId: net.chainId, key, rows: rowsKey(net.chainId, key) };
  } catch {
    // Locked, or not a wallet of coins.
    return null;
  }
}

const drawnHere = (me: Me, draft: Reviewed) => draft.chainId === me.chainId && draft.key === me.key;
const reviewed = (me: Me): Reviewed => ({ chainId: me.chainId, key: me.key });

/** Magic gave out the key of the first address nothing was paid to, one this wallet may not count as its own yet: what
 *  names it makes it so. For the person's own records alone, never for a note: with one, anyone could make this wallet
 *  grow. False: they could not be looked for. True is not that each was found: one can be further on than is looked. */
async function reachKeys(me: Me, named: readonly string[]): Promise<boolean> {
  const missing = named.filter((key) => !me.keys.has(key));
  if (missing.length === 0) return true;
  try {
    const keys = await me.reach(missing);
    if (keys) me.keys = byPublicKey(keys);
    return true;
  } catch {
    return false;
  }
}

interface Known {
  channel: Channel;
  terms: ChannelTerms;
  address: string;
  role: 'payer' | 'receiver';
  /** The wallet's key that is the script's: it signs for this channel, and asks and tells the relays of it. */
  mine: DerivedKey;
  /** The same key, public, in hex. */
  key: string;
}

/** Amounts by name, back from the digits they are kept as. */
const satsOf = (kept: Record<string, string> = {}) => Object.fromEntries(Object.entries(kept).map(([name, sats]) => [name, BigInt(sats)]));

/** The channel of a row, when its script is one and one of its two keys is this wallet's. The role
 *  is read from the script alone, never from a record. With both this wallet's it is the payer: all
 *  that is in it comes back to who pays. */
function known(me: Me, row: Pick<Row, 'script' | 'steps'>): Known | null {
  let script: Uint8Array;
  try {
    script = hexToBytes(row.script);
  } catch {
    return null;
  }
  const terms = readChannelScript(script);
  if (!terms) return null;
  const payer = bytesToHex(terms.senderPubkey);
  const key = [payer, bytesToHex(terms.receiverPubkey)].find((k) => me.keys.has(k));
  if (key === undefined) return null;
  const channel = { script, net: me.net, steps: satsOf(row.steps) };
  return { channel, terms, address: p2shAddress(script, me.net), role: key === payer ? 'payer' : 'receiver', mine: me.keys.get(key)!, key };
}

/** The terms of a channel somebody opened to this wallet and the person has not kept; null for any other row. A mark on a
 *  payer's row says nothing. There can be thousands, so it reads the script and no more. */
function apart(me: Me, row: Row): ChannelTerms | null {
  if (!row.unkept) return null;
  try {
    const terms = readChannelScript(hexToBytes(row.script));
    const isMine = (key: Uint8Array) => me.keys.has(bytesToHex(key));
    return terms && isMine(terms.receiverPubkey) && !isMine(terms.senderPubkey) ? terms : null;
  } catch {
    return null;
  }
}

function rowAt(me: Me, rows: Row[], address: string): { row: Row; known: Known } | null {
  for (const row of rows) {
    const k = known(me, row);
    if (k?.address === address) return { row, known: k };
  }
  return null;
}

/** The row of the channel at `address`, for the relays to be asked of it; none when the phone has no such channel. */
async function keptAt(me: Me, address: string): Promise<Row[]> {
  const at = rowAt(me, await readRows(me.rows), address);
  return at ? [at.row] : [];
}

// ---------------------------------------------------------------------------
// Coins and the chain's clock
// ---------------------------------------------------------------------------

type Coin = ChannelCoin & { since?: number };

const outpoint = (c: { txid: string; vout: number }) => `${c.txid}:${c.vout}`;

const coinOf = (k: KeptCoin): Coin => ({
  txid: k.txid,
  vout: k.vout,
  valueSats: BigInt(k.value),
  ...(k.asset === undefined ? {} : { assetName: k.asset }),
  ...(k.height === undefined ? {} : { height: k.height }),
  ...(k.since === undefined ? {} : { since: k.since }),
});

const keptOf = (c: Coin): KeptCoin => ({
  txid: c.txid,
  vout: c.vout,
  value: c.valueSats.toString(),
  ...(c.assetName === undefined ? {} : { asset: c.assetName }),
  ...(c.height === undefined ? {} : { height: c.height }),
  ...(c.since === undefined ? {} : { since: c.since }),
});

const unspent = (row: Row): Coin[] => row.coins.filter((k) => !k.spent).map(coinOf);

type Clock = ReturnType<typeof chainClock>;

const inTime = (k: Pick<Known, 'terms'>) => 'seconds' in timeoutLength(k.terms.timeout);
/** Now, in what the channel's lock counts. */
const nowFor = (k: Pick<Known, 'terms'>, tip: Tip) => (inTime(k) ? tip.time : tip.height);

/** What the chain has on a channel's address: its coins, and how many outputs there the wallet does
 *  not read. */
interface Read {
  coins: Coin[];
  leftOut: number;
  /** Its place among all reads, in the order they were asked for. */
  asked: number;
}

let reads = 0;

/** The coins on a channel's address as the chain has them, each confirmed one with where its lock
 *  counts from. An output there that the wallet does not read is counted and stops nothing: anyone
 *  can send one. `before` saves asking again for a coin still in the same block. */
async function readCoins(me: Me, k: Known, before: readonly KeptCoin[], clock: Clock): Promise<Read> {
  const asked = ++reads;
  const was = new Map(before.map((b) => [outpoint(b), b]));
  const coins: Coin[] = [];
  const read = await readP2shCoins(me.client, k.channel.script, me.net);
  for (const coin of read.coins) {
    if (coin.height === undefined) {
      coins.push(coin);
      continue;
    }
    const old = was.get(outpoint(coin));
    const same = old?.height === coin.height && old.since !== undefined;
    coins.push({ ...coin, since: !inTime(k) ? coin.height : same ? old.since : await clock.medianTime(coin.height - 1) });
  }
  return { coins, leftOut: read.leftOut.length, asked };
}

/** What was read of a channel, for the write that takes it in: undefined when one asked for later is written already.
 *  A look that was left and begun again can end last, and its coins would mark one that came in between as spent, and
 *  bring back one claimed in between. */
function unlessOvertaken(me: Me, script: string, read: Read | undefined): Read | undefined {
  const name = `${me.rows}:${script}`;
  if (!read || read.asked < (lastRead.get(name) ?? 0)) return undefined;
  lastRead.set(name, read.asked);
  return read;
}

/** Puts what the chain has now into the row: a coin it no longer lists is marked spent, never
 *  dropped. Gives the coins that are new, by outpoint. */
function takeCoins(row: Row, { coins: fresh, leftOut }: Read): string[] {
  if (leftOut > 0) row.leftOut = leftOut;
  else delete row.leftOut;
  const now = new Map(fresh.map((c) => [outpoint(c), c]));
  const coins = row.coins.map((k): KeptCoin => {
    const coin = now.get(outpoint(k));
    now.delete(outpoint(k));
    return coin ? keptOf(coin) : { ...k, spent: true };
  });
  for (const coin of now.values()) coins.push(keptOf(coin));
  row.coins = coins;
  return [...now.keys()];
}

const assetNames = (coins: readonly ChannelCoin[]) => [...new Set(coins.flatMap((c) => (c.assetName === undefined ? [] : [c.assetName])))];

/** The step of each asset, from the divisions the server gives for it. One it does not answer for
 *  is left out, and the engine pays nothing in an asset with no step. */
async function assetSteps(me: Me, names: readonly string[]): Promise<Record<string, string>> {
  const steps: Record<string, string> = {};
  for (const name of names) {
    try {
      const meta = await me.client.request<{ divisions?: unknown } | null>(ELECTRUM_METHODS.assetGetMeta, [name]);
      steps[name] = assetStep(meta?.divisions as number).toString();
    } catch {
      // Not known this time.
    }
  }
  return steps;
}

/** The assets among these coins whose step was never learnt. */
const stepless = (k: Known, coins: readonly ChannelCoin[]) => assetNames(coins).filter((name) => !Object.hasOwn(k.channel.steps ?? {}, name));

/** Keeps the steps just read for the assets the row has held. */
function takeSteps(row: Row, steps: Record<string, string>): void {
  for (const { asset } of row.coins) {
    if (asset !== undefined && steps[asset] !== undefined) row.steps = { ...row.steps, [asset]: steps[asset] };
  }
}

/** One channel as the chain has it now, and what was `brought` of it, written into its row. Null when
 *  the phone has no such channel; throws when the chain does not answer. */
async function refreshed(me: Me, address: string, { clock = chainClock(me.client), brought = [] }: { clock?: Clock; brought?: readonly Brought[] } = {}) {
  const at = rowAt(me, await readRows(me.rows), address);
  if (!at) return null;
  const read = await readCoins(me, at.known, at.row.coins, clock);
  const steps = await assetSteps(me, assetNames(read.coins));
  const { script } = at.row;
  const ahead = await workedOut(me, at.row, script, brought.filter((b) => b.script === script), read, steps, paced());
  return changeRows(me.rows, (rows) => {
    const now = rowAt(me, rows, address);
    if (!now) return null;
    const last = unlessOvertaken(me, now.row.script, read);
    if (last && takeCoins(now.row, last).length > 0) now.row.hidden = false;
    takeSteps(now.row, steps);
    const k = known(me, now.row)!;
    for (const b of inOrder(now.row, ahead.brought)) if (takeCommitment(k, now.row, b, ahead.weighing)) now.row.hidden = false;
    return { row: now.row, known: k, coins: unspent(now.row) };
  });
}

// ---------------------------------------------------------------------------
// What the relays bring
// ---------------------------------------------------------------------------

/** A channel, and perhaps a payment on it, from somewhere other than this phone's own rows. */
interface Brought {
  script: string;
  from: 'magic' | 'relay';
  commitment?: Commitment;
  /** The time of the note it came in. */
  at?: number;
  hidden?: boolean;
  createdAt?: string;
  /** By the payer's record, or the payer's own note from another phone: this app must not add to what was paid. */
  noMore?: boolean;
  /** The coins its record had, by outpoint: one of them is no new money in the channel, and no more is taken from this. */
  seen?: readonly string[];
}

/** The script a record's two keys and its lock make; null when its address is not that one's. */
function scriptOf(net: ChainNetwork, record: MagicChannel): Uint8Array | null {
  try {
    const [senderPubkey, receiverPubkey] = [record.senderPubkey, record.receiverPubkey].map((key) => hexToBytes(key.toLowerCase()));
    const script = channelScript({ senderPubkey, receiverPubkey, timeout: record.timeoutBlocks ?? timeoutOfMinutes(record.timeoutMinutes ?? 0) });
    return p2shAddress(script, net) === record.address ? script : null;
  } catch {
    return null;
  }
}

/** The coins a payment is made on, by outpoint; null when it cannot be read. */
function madeOn({ partialTxHex }: Commitment): string[] | null {
  try {
    return txFromHex(partialTxHex).inputs.map(outpoint);
  } catch {
    return null;
  }
}

/** What one of Magic's records brings: the channel, and each payment that any copy of it has. Null when none of the
 *  copies is sound. Neither its role nor what it holds is taken from a record. */
function broughtBy(net: ChainNetwork, record: MagicChannel): Brought[] | null {
  const copies = [record, ...(record.others ?? [])];
  const script = copies.map((copy) => scriptOf(net, copy)).find((made) => made !== null);
  if (!script) return null;
  const payments = copies.flatMap(({ latestCommitmentHex: hex, latestSenderSigsHex: sigs }): Commitment[] =>
    hex ? [{ partialTxHex: hex.toLowerCase(), senderSigs: (sigs ?? []).map((sig) => sig.toLowerCase()) }] : [],
  );
  const several = copies.some((copy) => copy.utxos.length > 1) || payments.some((p) => madeOn(p)?.length !== 1);
  const channel: Brought = {
    script: bytesToHex(script),
    from: 'magic',
    hidden: record.hidden,
    createdAt: record.createdAt,
    noMore: several && payments.length > 0,
    seen: copies.flatMap((copy) => copy.utxos.map(outpoint)),
  };
  return payments.length > 0 ? payments.map((commitment) => ({ ...channel, commitment })) : [channel];
}

/** What Magic kept of this wallet's channels on this chain, and what of it is not on the list. The keys that its
 *  records and the kept `rows` name are looked for first, and where they could not be, none is called another wallet's. */
async function fromMagic(me: Me, rows: readonly Row[]): Promise<{ brought: Brought[]; unread: MagicNotShown[]; given: boolean; looked: boolean }> {
  const magic = await readMagicRecords().catch(() => null);
  const records = (magic?.channels ?? [])
    .filter((record) => record.chainId === me.chainId)
    .map((record) => ({ record, brought: broughtBy(me.net, record) }));
  const keysOf = (brought: readonly Brought[]) => {
    const { senderPubkey, receiverPubkey } = readChannelScript(hexToBytes(brought[0].script))!;
    return [senderPubkey, receiverPubkey].map(bytesToHex);
  };
  const strange = records.flatMap(({ brought }) => (brought && !known(me, brought[0]) ? keysOf(brought) : []));
  // The rows too: a backup may bring one to a wallet that has fewer addresses here than where it was made.
  const looked = await reachKeys(me, [...rows.flatMap((row) => row.key ?? []), ...strange]);

  const unread = (magic?.unread ?? [])
    .filter((u) => u.kind === 'channel' && u.chainId === me.chainId)
    .map(({ name, why }): MagicNotShown => ({ name, why }));
  const mine: Brought[] = [];
  const elsewhere: { name: string; brought: Brought[] }[] = [];
  for (const { record, brought } of records) {
    if (!brought) unread.push({ name: record.address, why: 'wrong' });
    else if (known(me, brought[0])) mine.push(...brought);
    else if (looked && !record.hidden) elsewhere.push({ name: record.address, brought });
  }
  if (elsewhere.length > 0) {
    const lists = async () => (await keptChannelLists()).filter((list) => list.chainId === me.chainId);
    const others = await otherWallets(me.net, me.key, lists, (list) => list.rows.map((row) => row.script));
    for (const { name, brought } of elsewhere) {
      // Not one that wallet's own list has: there it is found already.
      if (others.kept.has(brought[0].script)) continue;
      unread.push({ name, why: 'not-mine', wallet: keysOf(brought).map(others.walletOf).find(Boolean)?.name });
    }
  }
  return { brought: mine, unread, given: magic !== null, looked };
}

/** What the relays hold for this wallet's first key and for each other one of its keys that a channel of `named` is on,
 *  paid to it or by it. Each key is asked for by itself, and no other key of the wallet is. Of the channels of `named`
 *  that pay it each one's note is asked for by its name, and beside them all else a key can be asked of, unless told not:
 *  the other notes of those who pay it in `payersOf`, what `anyone` wrote to it, and what it wrote itself (`own`).
 *  Whatever they say is only brought here: the engine checks it. What came counts, whether or not each thing asked was
 *  `answered` by some relay, or every one answered for the channels of `named` that pay it (`whole`). */
async function fromRelays(
  me: Me,
  named: readonly Pick<Row, 'script'>[],
  { payersOf = named, anyone = true, own = true }: { payersOf?: readonly Pick<Row, 'script'>[]; anyone?: boolean; own?: boolean } = {},
): Promise<{ brought: Brought[]; answered: boolean; whole: boolean; cut: boolean }> {
  const asked = new Map<string, { channels: PaidFrom[]; payers: Set<string> }>([[me.key, { channels: [], payers: new Set() }]]);
  const put = (rows: readonly Pick<Row, 'script'>[], add: (to: { channels: PaidFrom[]; payers: Set<string> }, from: PaidFrom) => void) => {
    for (const script of new Set(rows.map((row) => row.script))) {
      const k = known(me, { script });
      if (!k) continue;
      const of = asked.get(k.key) ?? { channels: [], payers: new Set() };
      if (k.role === 'receiver') add(of, { payer: bytesToHex(k.terms.senderPubkey), address: k.address });
      asked.set(k.key, of);
    }
  };
  put(named, (to, from) => to.channels.push(from));
  put(payersOf, (to, { payer }) => to.payers.add(payer));
  const reads = await Promise.all(
    [...asked].map(([key, { channels, payers }]) => paymentsFor(me.net, me.keys.get(key)!, channels, { payers: [...payers], anyone, own })),
  );
  const brought = reads
    .flatMap((read) => read.payments)
    .map(({ script, partialTxHex, senderSigs, noMore, at }): Brought => ({
      script,
      from: 'relay',
      noMore,
      ...(partialTxHex === undefined ? {} : { commitment: { partialTxHex, senderSigs } }),
      at,
    }));
  return {
    brought,
    answered: reads.every((read) => read.answered),
    whole: reads.every((read) => read.whole),
    cut: reads.some((read) => read.cut),
  };
}

/** What the payments on a channel weigh (the engine's weigh), by the payment, with the coins and the steps its row had
 *  then: with others it says nothing. */
interface Weighing {
  by: string;
  of: Map<string, Weighed>;
}
const weighedBy = (row: Row) => JSON.stringify([row.coins, row.steps]);
const weighedAs = ({ partialTxHex, senderSigs }: Commitment) => JSON.stringify([partialTxHex, senderSigs]);

/** In which order a row takes what was `brought`: the relays give the newest first, and of one that is not kept the last
 *  that is taken stays as the newest. */
const inOrder = (row: Row, brought: readonly Brought[]) => (row.unkept ? [...brought].sort((a, b) => (a.at ?? 0) - (b.at ?? 0)) : brought);

/** What stays of the payments on a channel that is not kept, newest first. Whoever opened it can sign one on every set of
 *  the coins in it, and none stands for another. So there stay the newest, and of the rest PAYMENTS_KEPT that pay the most
 *  coin and as many for each asset, of those made from it: the payer can put a worthless one in, and no amount of that
 *  says that a payment in another can go. Before what they pay it counts whether their coins are all there and in a
 *  block, as any other can come to nothing. */
function mostPaying(row: Row, weighs: (commitment: Commitment) => Weighed): Commitment[] {
  const [newest, ...rest] = row.commitments;
  if (rest.length <= PAYMENTS_KEPT) return row.commitments;
  const coins = row.coins.map(coinOf);
  const at = new Map(row.coins.map((coin) => [outpoint(coin), coin]));
  const payments = rest.map((commitment) => {
    const { inputs, read } = weighs(commitment);
    const from = [...inputs].map((spent) => at.get(spent));
    const stands = from.length === 0 ? 0 : Math.min(...from.map((coin) => (!coin || coin.spent ? 0 : coin.height === undefined ? 1 : 2)));
    // Unread it pays nothing, or the step of its asset is not known: then the newest of that asset stay.
    return { commitment, stands, paid: read?.paid ?? { coin: 0n, assets: {} }, assets: from.map((coin) => coin?.asset) };
  });
  const most = (asset?: string) => {
    const amount = ({ paid }: (typeof payments)[number]) => (asset === undefined ? paid.coin : (paid.assets[asset] ?? 0n));
    return payments
      .filter(({ assets }) => asset === undefined || assets.includes(asset))
      .sort((a, b) => b.stands - a.stands || (amount(a) < amount(b) ? 1 : amount(a) > amount(b) ? -1 : 0))
      .slice(0, PAYMENTS_KEPT);
  };
  const stay = new Set([newest, ...[undefined, ...assetNames(coins)].flatMap(most).map(({ commitment }) => commitment)]);
  return row.commitments.filter((commitment) => stay.has(commitment));
}

/** Whether the row has had every coin a payment spends. */
function isOnItsCoins(row: Row, commitment: Commitment): boolean {
  const had = new Set(row.coins.map(outpoint));
  return !!madeOn(commitment)?.every((at) => had.has(at));
}

/** Takes in a payment that was brought. True when the receiver has one it did not have. What was weighed ahead
 *  (workedOut) is not weighed again. */
function takeCommitment(k: Known, row: Row, { commitment, noMore, at }: Brought, weighing?: Weighing): boolean {
  // Before anything else: the relays may have brought that same payment first.
  if (k.role === 'payer' && noMore) row.noMore = true;
  // The payer's own payment, perhaps from another phone: the next is dated after it, and not after a script alone.
  if (k.role === 'payer' && commitment && at !== undefined && at > (row.lastNote ?? 0)) row.lastNote = at;
  if (!commitment || row.commitments.some((c) => isSameCommitment(c, commitment))) return false;
  if (k.role === 'payer') {
    // The payer's own, from a note or a record: known from now on, so that no coin is later offered
    // for less.
    row.commitments.push(commitment);
    return false;
  }
  // Anyone can make one on coins there never were, a new one for every look, and each would be kept. It stays at the
  // relays until the chain has shown each of its coins here.
  if (row.unkept && !isOnItsCoins(row, commitment)) return false;
  const coins = row.coins.map(coinOf);
  const already = weighing?.by === weighedBy(row) ? weighing.of : undefined;
  const weighs = (each: Commitment) => already?.get(weighedAs(each)) ?? weigh(k.channel, each, coins);
  try {
    // Only what the payer signed gets in, and nothing kept goes but for one that pays no less.
    row.commitments = keepCommitments(k.channel, row.commitments, commitment, coins, weighs);
    if (row.unkept) row.commitments = mostPaying(row, weighs);
    return row.commitments.some((c) => c.partialTxHex === commitment.partialTxHex);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// What a screen shows
// ---------------------------------------------------------------------------

export interface ChannelView {
  address: string;
  /** Which of the script's two keys is this wallet's. */
  role: 'payer' | 'receiver';
  hidden: boolean;
  /** Somebody else opened it, only a relay spoke of it, and the person has not kept it. */
  unkept: boolean;
  /** The other side's channel key. */
  otherKey: string;
  /** How long the lock runs from each coin's own confirmation. */
  lock: { seconds: number } | { blocks: number };
  /** What is on the channel's address, as last read from the chain. */
  holds: Amounts;
  /** What every coin ever read there was of, spent ones too: '' for the chain's own coin, else the asset's name. */
  held: string[];
  /** How many outputs the chain last listed there that the wallet does not read. They are in no
   *  amount here and no act touches them. */
  leftOut: number;
  /** What the best payment kept gives the receiver, read from its transaction and those coins. */
  paid: Amounts;
  /** What that payment leaves in the channel: what it holds, less all the payment lets the receiver
   *  take, the fee of the claim too. */
  left: Amounts;
  /** Coin that payment holds back for the fee of its claim: neither paid nor left. */
  heldBack: bigint;
  /** False while a coin the payment spends is in no block: the payer could still move it away. */
  paidConfirmed: boolean;
  /** When the payer can first take money back, by the chain's clock: seconds since 1970, or a block
   *  height for a lock in blocks. The oldest coin's; for the payer, of the rest where what has come free is not worth
   *  taking and there is a rest. Null until one of them is in a block. */
  takeBackFrom: number | null;
  /** The lock of that coin has ended, by the chain's clock. */
  lockEnded: boolean;
  /** The payer: there is money whose lock has ended, and it is worth more than taking it back costs. */
  canTakeBack: boolean;
  /** The receiver: there is a payment to claim. */
  canClaim: boolean;
  /** The receiver: coin of this wallet's own that the claim costs, where the payment leaves none for the fee. */
  needsCoin: bigint;
  /** The receiver: there is a payment to claim and the payer can soon take the money back. */
  claimSoon: boolean;
  /** The payer: the best payment is signed and kept, and the relays are not known to have it. */
  unpublished: boolean;
  /** The payer: why no further payment can be made on it, or null. */
  noMore: string | null;
  /** False when the chain was not read just now: the rest is as the phone last saw it. Nor is it where the server did not
   *  say how an asset in it divides: no payment in that asset can be read then. */
  fresh: boolean;
}

export type ChannelsLoaded =
  | {
      ok: true;
      /** This wallet's channel key, for the other side to pay to. */
      key: string;
      /** Whether a channel on this network can hold an asset as well as the coin. */
      holdsAssets: boolean;
      channels: ChannelView[];
      /** The chain's time the channels were judged by, null when none was heard: handed back to loadChannels. */
      tip: Tip | null;
      /** Why what is shown may be old, when the chain did not answer. */
      chainNote: string | null;
      /** Why a payment made to this wallet may not show yet: the relays did not answer. */
      relayNote: string | null;
      /** What Magic kept of channels on this network and is not among these, and why. */
      unread: MagicNotShown[];
      /** Why channels of this wallet may be missing, when the phone could not look for them all. */
      phoneNote: string | null;
    }
  | Failed;

/** The channels somebody opened to this wallet and the person has not kept. */
export type StrangersLoaded =
  | {
      ok: true;
      /** The first of them, as many as were asked for: those to claim soon, those with something to claim and the rest, in
       *  each the one that holds the most first; hidden ones after all others. */
      channels: ChannelView[];
      /** How many there are with something in them, shown or not, hidden ones apart. */
      count: number;
      /** How many more there are than `channels` has, hidden ones too. */
      more: number;
      /** As in ChannelsLoaded. */
      chainNote: string | null;
      /** The relays did not answer. */
      relayNote: string | null;
      /** Not all the channels the relays name or the phone had are here as they stand now: there were too many, or one took too long. */
      leftNote: string | null;
      /** What it is said of: how many there was no place for, and how many took too long. */
      notLooked: { many: number; late: number };
      /** A relay had more for this wallet than it gives at once: a channel of a payer this phone does not know yet
       *  may not be among these. */
      cut: boolean;
      /** A payment on one of the person's own came too: loadChannels has it, from the phone. */
      ownNews: boolean;
    }
  | Failed;

/** Amounts for who gets them, nothing where there are none: a coin below zero is a fee they bring themselves, and is
 *  said as that. */
const neverBelowZero = ({ coin, assets }: Amounts = { coin: 0n, assets: {} }): Amounts => ({ coin: coin > 0n ? coin : 0n, assets });

/** Where the lock of each of these coins counts from, of those in a block. */
const lockStarts = (coins: readonly Pick<Coin, 'since'>[]): number[] => coins.flatMap((c) => (c.since === undefined ? [] : [c.since]));

const best = (k: Known, row: Row, coins: readonly ChannelCoin[]) =>
  bestCommitment(k.channel, row.commitments, { address: k.address, receiverPubkey: k.terms.receiverPubkey, coins });

/** The assets for want of whose step a payment kept cannot be read, though every coin it was made from is there: `best`
 *  passes it over, and it may pay more. */
function unreadFor(k: Known, row: Row, coins: readonly ChannelCoin[]): string[] {
  const there = new Map(coins.map((coin) => [outpoint(coin), coin]));
  const spent = row.commitments.flatMap((commitment) => {
    const from = (madeOn(commitment) ?? []).map((at) => there.get(at));
    return from.includes(undefined) ? [] : (from as Coin[]);
  });
  return stepless(k, spent).sort();
}

/** What a kept channel still has for its receiver to claim, from its row alone, for a reader with no wallet open
 *  (services/alerts): what the best payment kept spends of the coins not known to be spent (`txid:vout`), none where no
 *  payment kept pays. */
export function unclaimed(net: ChainNetwork, row: Row): { spends: string[] } {
  const script = hexToBytes(row.script);
  const payment = bestCommitment({ script, net, steps: satsOf(row.steps) }, row.commitments, {
    address: p2shAddress(script, net),
    receiverPubkey: readChannelScript(script)!.receiverPubkey,
    coins: unspent(row),
  });
  return { spends: payment ? txFromHex(payment.commitment.partialTxHex).inputs.map(outpoint) : [] };
}

/** As `best`, for one of many: `pause` is awaited before each signature checked and each payment read. */
async function bestPaced(k: Known, row: Row, pause: () => Promise<void>): Promise<Best | null> {
  const incoming = { address: k.address, receiverPubkey: k.terms.receiverPubkey, coins: unspent(row) };
  const readable: Best[] = [];
  for (const commitment of row.commitments) {
    await checkSignatures(k.channel, commitment, pause);
    await pause();
    try {
      readable.push({ commitment, read: readCommitment(k.channel, { ...incoming, commitment }) });
    } catch {
      // It pays nothing.
    }
  }
  return bestOf(readable);
}

/** `payment` is the best one kept. */
function viewOf(k: Known, row: Row, payment: Best | null, tip: Tip | null, fresh: boolean): ChannelView {
  const coins = unspent(row);
  const lock = timeoutLength(k.terms.timeout);
  const paid = neverBelowZero(payment?.read.paid);
  const canClaim = k.role === 'receiver' && (paid.coin > 0n || Object.values(paid.assets).some((amount) => amount > 0n));
  const held = sumCoins(coins);
  const now = tip && nowFor(k, tip);
  const ready = now === null ? [] : maturedCoins(k.channel, coins, now);
  const canTakeBack = k.role === 'payer' && nextReclaim(k.channel, ready).coins.length > 0;
  // Anyone can send to the address: what has come free and is not worth taking says nothing to the payer of when the
  // rest does. To the one who is paid the oldest coin of all does, as early is the safe side for a claim.
  const rest = coins.filter((c) => !ready.includes(c));
  const byRest = k.role === 'payer' && !canTakeBack && rest.length > 0;
  const takeBackFrom = claimDeadline(k.channel, lockStarts(byRest ? rest : coins));
  return counted(coins, {
    address: k.address,
    role: k.role,
    hidden: row.hidden,
    unkept: k.role === 'receiver' && !!row.unkept,
    otherKey: bytesToHex(k.role === 'payer' ? k.terms.receiverPubkey : k.terms.senderPubkey),
    lock,
    holds: held,
    held: [...new Set(row.coins.map((coin) => coin.asset ?? ''))].sort(),
    leftOut: row.leftOut ?? 0,
    paid,
    left: payment ? combined(held, payment.read.gives, -1n) : held,
    heldBack: payment ? payment.read.gives.coin - paid.coin : 0n,
    paidConfirmed: payment?.read.confirmed ?? false,
    takeBackFrom,
    lockEnded: ready.length > 0 && !byRest,
    canTakeBack,
    canClaim,
    needsCoin: canClaim ? payment!.read.needsCoin : 0n,
    claimSoon: canClaim && now !== null && takeBackFrom !== null && now >= claimSoonFrom(lock, takeBackFrom),
    unpublished: k.role === 'payer' && !!row.unpublished,
    noMore: k.role === 'payer' && row.noMore ? NO_MORE : null,
    fresh,
  }, row.commitments);
}

/** The chain, asked until `ms` are over: what is out then fails, and what is asked for after that fails unasked. Each call
 *  is made on the wallet's one client itself, which keeps its connection in its own fields: connected from an object made
 *  over it, that would have a connection of its own, which nobody closes. */
function askedFor(ms: number, me: Me, { medianTime, tip }: Clock) {
  let isOver = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const over = new Promise<never>((_, fail) => {
    timer = setTimeout(() => {
      isOver = true;
      fail(new Error('timeout'));
    }, ms);
  });
  // With nothing out nobody waits for it.
  over.catch(() => undefined);
  const unlessOver = <T>(ask: () => Promise<T>) => (isOver ? over : Promise.race([ask(), over]));
  const client: ElectrumClient = {
    connect: () => unlessOver(() => me.client.connect()),
    request: <T>(method: string, params?: unknown[]) => unlessOver(() => me.client.request<T>(method, params)),
    close: () => me.client.close(),
    isConnected: () => me.client.isConnected(),
    endpoint: () => me.client.endpoint(),
  };
  return { me: { ...me, client }, clock: { tip, medianTime: (height: number) => unlessOver(() => medianTime(height)) }, isOver: () => isOver, done: () => clearTimeout(timer) };
}

/** Reads each of `scripts` from the chain, a few at once, over what `rows` say of its coins, and the steps of the assets
 *  there. A channel it does not answer for is not among what was read, nor is one that takes longer than `most` ms, where
 *  that is said: how many did is `late`. */
async function readAll(me: Me, scripts: readonly string[], rows: readonly Row[], clock: Clock, most?: number) {
  const read = new Map<string, Read>();
  const steps: Record<string, string> = {};
  let late = 0;
  const before = new Map(rows.map((row) => [row.script, row.coins]));
  await eachAtOnce(scripts, READ_AT_ONCE, async (script) => {
    const k = known(me, { script });
    if (!k) return;
    const within = most === undefined ? null : askedFor(most, me, clock);
    const by = within?.me ?? me;
    try {
      const now = await readCoins(by, k, before.get(script) ?? [], within?.clock ?? clock);
      Object.assign(steps, await assetSteps(by, assetNames(now.coins).filter((name) => !Object.hasOwn(steps, name))));
      if (!within?.isOver()) read.set(script, now);
    } catch {
      // Shown as last seen.
    }
    if (within?.isOver()) late++;
    within?.done();
  });
  return { read, steps, late };
}

/** What the chain has of one channel and what was `brought` of it, written into its row, or into a new one. Null where
 *  there is none, or its script is no channel of this wallet's. */
function takeIn(me: Me, rows: Row[], script: string, brought: readonly Brought[], chain: Read | undefined, steps: Record<string, string>, weighing?: Weighing) {
  const onlyTold = brought.every((b) => b.from === 'relay');
  let row = rows.find((r) => r.script === script);
  if (!row) {
    // Anyone can leave a payment at the relays: a channel only they speak of is taken up once the
    // chain shows money on it.
    if (brought.length === 0 || (onlyTold && !chain?.coins.length)) return null;
    const { hidden = false, createdAt = new Date().toISOString() } = brought[0];
    row = { script, hidden, unkept: true, createdAt, commitments: [], coins: [] };
    rows.push(row);
  }
  const seen = brought.flatMap((b) => b.seen ?? []);
  if (chain && takeCoins(row, chain).some((coin) => !seen.includes(coin))) row.hidden = false;
  takeSteps(row, steps);
  const k = known(me, row);
  if (!k) return null;
  if (k.key !== me.key) row.key = k.key;
  // The payer opened it, and the old version kept only what was its person's.
  if (k.role === 'payer' || !onlyTold) delete row.unkept;
  // A record is no news: what the person hid stays hidden.
  for (const b of inOrder(row, brought)) if (takeCommitment(k, row, b, weighing) && b.from === 'relay') row.hidden = false;
  return { row, known: k };
}

/** What a write will do with the payments `brought` of one channel (takeIn), done on a copy of its row before it. While a
 *  write goes on the page stands still and every other one waits, and whoever pays can put a hundred coins and more under
 *  a payment, each with a signature to check, and send as many payments as they like. Here `pause` is awaited before each
 *  step. Gives what is left to write: the payments that did not stay on the copy are not in it. And for the one who is
 *  paid, that copy: the row as it will be. */
async function workedOut(
  me: Me,
  row: Row | undefined,
  script: string,
  brought: readonly Brought[],
  chain: Read | undefined,
  steps: Record<string, string>,
  pause: () => Promise<void>,
): Promise<{ brought: readonly Brought[]; weighing?: Weighing; row?: Row }> {
  await pause();
  const without = (b: Brought): Brought => ({ ...b, commitment: undefined });
  const at = takeIn(me, row ? [structuredClone(row)] : [], script, brought.map(without), chain, steps);
  if (!at) return { brought };
  const { row: copy, known: k } = at;
  const has = ({ commitment }: Brought) => copy.commitments.some((c) => isSameCommitment(c, commitment!));
  const news = inOrder(copy, brought).filter((b) => b.commitment && !has(b));
  if (k.role === 'payer') {
    // They are all taken in, and the best of them is told to the relays.
    for (const commitment of [...copy.commitments, ...news.map((b) => b.commitment!)]) await checkSignatures(k.channel, commitment, pause);
    return { brought };
  }
  if (news.length === 0) return { brought, row: copy };
  const coins = copy.coins.map(coinOf);
  const weighing: Weighing = { by: weighedBy(copy), of: new Map() };
  const weighs = async (commitment: Commitment) => {
    await checkSignatures(k.channel, commitment, pause);
    await pause();
    weighing.of.set(weighedAs(commitment), weigh(k.channel, commitment, coins));
  };
  for (const commitment of copy.commitments) await weighs(commitment);
  for (const b of news) {
    await pause();
    if (copy.unkept && !isOnItsCoins(copy, b.commitment!)) continue;
    await weighs(b.commitment!);
    await pause();
    takeCommitment(k, copy, b, weighing);
  }
  return { brought: brought.map((b) => (!b.commitment || has(b) ? b : without(b))), weighing, row: copy };
}

/** A turn for the page now and then (paced), and no more work for one that was left. */
function turns(isLeft: () => boolean): () => Promise<void> {
  const pause = paced();
  return async () => {
    await pause();
    if (isLeft()) throw new Error('left');
  };
}

/**
 * This wallet's channels, without those somebody opened to it and the person has not kept: loadStrangers has them, and
 * however many there are, nothing here waits for one. With `ask`, each is read from the chain first and the relays are
 * asked what was paid on it to this wallet, and what this wallet paid; a channel the chain does not answer for is shown as
 * the phone last saw it, and the relays not answering takes nothing away. Without, nothing is asked at all.
 *
 * A read without may be handed `last`, the answer of the last look on the same open list: what that one heard of the
 * network stands until the next is answered. That is the chain's time, which channels the chain answered for, and what
 * is said of the chain and the relays. A channel that `last` does not have gets none of its own of that, neither the
 * time nor the answer. All that the phone holds is read now. It is for showing: every act asks for itself. A look takes
 * nothing from `last`. For a page that was left (`isLeft`) nothing is worked out to be shown, and it ends by an error.
 *
 * What the relays turn out not to have of a channel this wallet pays into, and has money in, they are
 * told: its best payment, when none has it or one still holds another, or with none the script, when no
 * note names it. One relay's answer is enough for that: one that is gone for good would else stop it for ever.
 */
export async function loadChannels(ask = true, last: ChannelsLoaded | null = null, isLeft: () => boolean = () => false): Promise<ChannelsLoaded> {
  const me = await who();
  if (!me) return no(NOT_OPEN);
  const heard = !ask && last?.ok ? last : null;
  const clock = chainClock(me.client);
  const before = await readRows(me.rows);
  const old = await fromMagic(me, before);
  // After that: it can make one more key the wallet's.
  const own = before.filter((row) => !apart(me, row));
  const named = new Set([...own, ...old.brought].map(({ script }) => script));
  const found = ask ? await fromRelays(me, [...own, ...old.brought], { payersOf: [], anyone: false }) : { brought: [] as Brought[], answered: false };
  // Magic's first: a new row is what its record says, hidden there or not. A payer can name another channel of theirs in
  // the note of one: that is a stranger's still.
  const all = [...old.brought, ...found.brought.filter(({ script }) => named.has(script) || known(me, { script })?.role === 'payer')];
  const scripts = [...new Set([...named, ...all.map(({ script }) => script)])];
  const tip = ask ? await clock.tip().catch(() => null) : (heard?.tip ?? null);
  const { read, steps } = ask ? await readAll(me, scripts, before, clock) : { read: new Map<string, Read>(), steps: {} };
  // What came of the person's own is written, and the relays are told what they lack, whether or not the page was left.
  const pause = paced();
  const ahead = new Map<string, Awaited<ReturnType<typeof workedOut>>>();
  for (const script of scripts) {
    const brought = all.filter((b) => b.script === script);
    const row = before.find((r) => r.script === script);
    ahead.set(script, await workedOut(me, row, script, brought, read.get(script), steps, pause));
  }
  const untold: string[] = [];
  let rows = await changeRows(me.rows, (kept) => {
    for (const script of scripts) {
      const { brought, weighing } = ahead.get(script)!;
      const at = takeIn(me, kept, script, brought, unlessOvertaken(me, script, read.get(script)), steps, weighing);
      if (at?.known.role !== 'payer' || !read.has(script)) continue;
      const { row, known: k } = at;
      const told = brought.filter((b) => b.from === 'relay');
      const coins = unspent(row);
      const payment = best(k, row, coins)?.commitment;
      const hasIt = (b: Brought) => !payment || b.commitment?.partialTxHex === payment.partialTxHex;
      const isTold = told.some(hasIt);
      if (isTold || !payment) delete row.unpublished;
      // Each relay gives its own note: with another beside the best, one of them is behind, and who reads that
      // one alone would claim less than was paid. So with one that lacks the mark, where what is told can replace it.
      const isWhole = (b: Brought) => hasIt(b) && (!row.noMore || b.noMore || (!payment && !!b.commitment));
      if ((isTold && told.every(isWhole)) || !found.answered || coins.length === 0) continue;
      if (!isTold && payment) row.unpublished = true;
      untold.push(k.address);
    }
    return kept;
  });
  if (untold.length > 0) {
    await forAMoment(Promise.all(untold.map((address) => tell(me, address, { orScript: true }))));
    rows = await readRows(me.rows);
  }
  const shows = turns(isLeft);
  const channels: ChannelView[] = [];
  let stale = false;
  for (const row of rows) {
    if (apart(me, row)) continue;
    const k = known(me, row);
    if (!k) continue;
    const was = heard?.channels.find((c) => c.address === k.address);
    const time = ask || was ? tip : null;
    const fresh = (read.has(row.script) || !!was?.fresh) && time !== null && stepless(k, unspent(row)).length === 0;
    stale ||= ask && !fresh;
    channels.push(viewOf(k, row, await bestPaced(k, row, shows), time, fresh));
  }
  // The person's own, with a key this wallet does not come to here: not on the list, and there can be money in it.
  const further = rows.filter((row) => row.key && !me.keys.has(row.key)).length;
  const phone = [...(old.given ? [] : [OLD_NOT_GIVEN]), ...(!old.looked ? [NOT_LOOKED] : further > 0 ? [furtherOn(further)] : [])];
  const chainNote = stale ? CHAIN_STALE : (heard?.chainNote ?? null);
  const relayNote = ask && !found.answered ? RELAY_UNREAD : (heard?.relayNote ?? null);
  const notes = { chainNote, relayNote, phoneNote: phone.join(' ') || null };
  return { ok: true, key: me.key, holdsAssets: holdsAssets(me.net), channels, tip, unread: old.unread, ...notes };
}

/** Those of `rows` somebody opened to this wallet, not kept and with a coin in them, in the order they are shown in
 *  (StrangersLoaded.channels). It goes by what lies in the row alone, as to check one signature takes longer than all of
 *  it: a payment kept was checked when it came in, so one whose coins are all there counts as something to claim. */
async function strangersIn(me: Me, rows: readonly Row[], tip: Tip | null, pause: () => Promise<void>): Promise<Row[]> {
  const placed: { row: Row; place: number; coin: bigint }[] = [];
  for (const row of rows) {
    const terms = apart(me, row);
    const coins = terms ? unspent(row) : [];
    if (!terms || coins.length === 0) continue;
    await pause();
    const there = new Set(coins.map(outpoint));
    const canClaim = row.commitments.some((commitment) => madeOn(commitment)?.every((at) => there.has(at)));
    const from = claimDeadline({ script: hexToBytes(row.script), net: me.net }, lockStarts(coins));
    const soon = tip !== null && from !== null && nowFor({ terms }, tip) >= claimSoonFrom(timeoutLength(terms.timeout), from);
    placed.push({ row, place: (row.hidden ? 3 : 0) + (canClaim ? (soon ? 0 : 1) : 2), coin: sumCoins(coins).coin });
  }
  return placed.sort((a, b) => a.place - b.place || (a.coin < b.coin ? 1 : a.coin > b.coin ? -1 : 0)).map(({ row }) => row);
}

/** Those of `rows` not kept that there is no room for on the phone (STRANGERS_ROOM), by their script. They have it in the
 *  order they are shown in, those with nothing in them last. One that does not fit puts none out that comes after it: else
 *  one large channel at the head of the list would. */
async function noRoomFor(me: Me, rows: readonly Row[], tip: Tip | null, pause: () => Promise<void>): Promise<string[]> {
  const sizes = new Map<Row, number>();
  for (const row of rows) {
    if (!apart(me, row)) continue;
    await pause();
    // With the turn it was looked up in, which the write may add.
    sizes.set(row, JSON.stringify(row).length + 20);
  }
  let room = STRANGERS_ROOM;
  if ([...sizes.values()].reduce((sum, size) => sum + size, 0) <= room) return [];
  const goes: string[] = [];
  for (const row of new Set([...(await strangersIn(me, rows, tip, pause)), ...sizes.keys()])) {
    const size = sizes.get(row)!;
    if (size <= room) room -= size;
    else goes.push(row.script);
  }
  return goes;
}

/**
 * The channels somebody opened to this wallet and the person has not kept, the first `most` of them. What is paid in one
 * is theirs to claim all the same. The person's own come first: this is asked once loadChannels has answered, whose `tip`
 * it is handed, and waits for nothing of it.
 *
 * Anyone can open one, and write that they did, as often as they like. So with `ask` the chain is read for no more than
 * `most` of them and twice STRANGERS_AT_ONCE, whatever is stored: the first `most`, which the relays are asked about by name,
 * and which grow by the person's own taps alone; those the notes have news of, new ones too, the ones of who pays a channel the
 * person keeps first and then by the newest note; and those with nothing in them when last read, in turn, since one wrong
 * answer of the chain can say so. One that is not
 * read within STRANGER_READ_MS is left as it was, and asked for after the others the next time.
 * One with nothing in it is not shown. Where no payment on it is kept either, it goes once the chain has said so again: its
 * note and a coin bring it back as they brought it first. So it is with one there is no room for on the phone (noRoomFor),
 * which is counted with those not looked up. The one the person is on (`opened`, its address) never goes.
 *
 * Without `ask` nothing is asked, and what `last` heard stands, as in loadChannels. With 'more' only those that `last` does
 * not have are asked for: the next page.
 */
export async function loadStrangers(
  ask: boolean | 'more',
  { tip, last = null, most = STRANGERS_PAGE, isLeft = () => false, opened = () => null }: {
    tip: Tip | null;
    last?: StrangersLoaded | null;
    most?: number;
    isLeft?: () => boolean;
    opened?: () => string | null;
  },
): Promise<StrangersLoaded> {
  const me = await who();
  if (!me) return no(NOT_OPEN);
  const heard = ask !== true && last?.ok ? last : null;
  const had = new Map(heard?.channels.map((c) => [c.address, c]));
  const pause = turns(isLeft);
  let rows = await readRows(me.rows);
  let read = new Map<string, Read>();
  let asked = new Set<string>();
  let found = { answered: true, cut: heard?.cut ?? false };
  const notLooked = heard ? { ...heard.notLooked } : { many: 0, late: 0 };
  let ownNews = false;
  if (ask) {
    const before = rows;
    const page = (await strangersIn(me, before, tip, pause)).slice(0, most).filter((row) => !had.has(known(me, row)!.address));
    const own = before.filter((row) => !apart(me, row));
    const { brought, ...rest } = await fromRelays(me, page, ask === 'more' ? { payersOf: [], anyone: false, own: false } : { payersOf: own, own: false });
    found = { answered: rest.answered, cut: found.cut || rest.cut };
    const news = ask === 'more' ? [] : newsOf(me, before, new Set(page.map((row) => row.script)), own, brought);
    const named = news.slice(0, STRANGERS_AT_ONCE);
    notLooked.many += news.length - named.length;
    const empty = ask === 'more' ? [] : before.filter((row) => row.coins.every((coin) => coin.spent) && !named.includes(row.script) && apart(me, row));
    const inTurn = empty.sort((a, b) => (a.looked ?? 0) - (b.looked ?? 0)).slice(0, STRANGERS_AT_ONCE);
    const turn = 1 + before.reduce((latest, row) => Math.max(latest, row.looked ?? 0), 0);
    // The chain not having answered for one the last time, it holds up none that it was not asked for since.
    const lookedIn = new Map(before.map((row) => [row.script, row.looked ?? 0]));
    const scripts = [...page.map((row) => row.script), ...named, ...inTurn.map((row) => row.script)].sort((a, b) => (lookedIn.get(a) ?? 0) - (lookedIn.get(b) ?? 0));
    // A relay that does not look notes up by name gives those of the person's own channels here alone.
    const mine = new Set(own.map((row) => row.script));
    const toOwn = brought.filter((b) => b.commitment && mine.has(b.script));
    // Those asked for first are noted before they are: where the app is closed while they are waited for, the next look
    // begins with others. That it cannot be written stops nothing.
    const first = new Set(scripts.slice(0, READ_AT_ONCE));
    const note = (kept: Row[]) => {
      for (const row of kept) if (row.unkept && first.has(row.script)) row.looked = turn;
    };
    if (first.size > 0) await changeRows(me.rows, note).catch(() => undefined);
    const chain = await readAll(me, scripts, before, chainClock(me.client), STRANGER_READ_MS);
    read = chain.read;
    notLooked.late += chain.late;
    asked = new Set(scripts);
    const ahead = new Map<string, Awaited<ReturnType<typeof workedOut>>>();
    for (const script of new Set([...scripts, ...toOwn.map((b) => b.script)])) {
      const row = before.find((r) => r.script === script);
      ahead.set(script, await workedOut(me, row, script, brought.filter((b) => b.script === script), read.get(script), chain.steps, pause));
    }
    const willBe = new Map(before.map((row) => [row.script, row]));
    for (const script of scripts) {
      const { row } = ahead.get(script)!;
      if (row) willBe.set(script, row);
    }
    const noRoom = await noRoomFor(me, [...willBe.values()], tip, pause);
    if (scripts.length > 0 || toOwn.length > 0) {
      rows = await changeRows(me.rows, (kept) => {
        for (const script of scripts) {
          const now = unlessOvertaken(me, script, read.get(script));
          const { brought, weighing } = ahead.get(script)!;
          const row = takeIn(me, kept, script, brought, now, chain.steps, weighing)?.row;
          // One that a later look has read since is as that look left it.
          if (!row?.unkept || (read.get(script) && !now)) continue;
          if (now && row.coins.some((coin) => !coin.spent)) delete row.looked;
          else if (now && row.commitments.length === 0) kept.splice(kept.indexOf(row), 1);
          else row.looked = turn;
        }
        for (const script of new Set(toOwn.map((b) => b.script))) {
          const row = kept.find((r) => r.script === script);
          const k = row && known(me, row);
          if (k?.role !== 'receiver') continue;
          const { brought, weighing } = ahead.get(script)!;
          for (const b of brought) {
            if (!takeCommitment(k, row!, b, weighing)) continue;
            row!.hidden = false;
            ownNews = true;
          }
        }
        for (const script of noRoom) {
          const row = kept.find((r) => r.script === script);
          if (!row || !apart(me, row) || known(me, row)!.address === opened()) continue;
          kept.splice(kept.indexOf(row), 1);
          notLooked.many += 1;
        }
        return kept;
      });
    }
  }
  const order = await strangersIn(me, rows, tip, pause);
  const channels: ChannelView[] = [];
  let stale = false;
  for (const row of order.slice(0, most)) {
    await pause();
    const k = known(me, row)!;
    const isRead = read.has(row.script) || !!had.get(k.address)?.fresh;
    const fresh = isRead && tip !== null && stepless(k, unspent(row)).length === 0;
    stale ||= asked.has(row.script) && !fresh;
    channels.push(viewOf(k, row, await bestPaced(k, row, pause), tip, fresh));
  }
  const { many, late } = notLooked;
  return {
    ok: true,
    channels,
    count: order.filter((row) => !row.hidden).length,
    more: order.length - channels.length,
    chainNote: stale ? CHAIN_STALE : (heard?.chainNote ?? null),
    relayNote: found.answered ? (heard?.relayNote ?? null) : RELAY_UNREAD,
    leftNote: [...(many > 0 ? [strangersLeft(many)] : []), ...(late > 0 ? [strangersLate(late)] : [])].join(' ') || null,
    notLooked,
    cut: found.cut,
    ownNews,
  };
}

/** The channels, by their script, that what the relays `brought` says something new of: one the phone does not have, or a
 *  payment it does not have on one that is not kept. Those `shown` are read anyway. First those of who pays one of the
 *  person's `own`, then by the newest note. */
function newsOf(me: Me, rows: readonly Row[], shown: ReadonlySet<string>, own: readonly Row[], brought: readonly Brought[]): string[] {
  const kept = new Map(rows.map((row) => [row.script, row]));
  const payer = (script: string) => bytesToHex(readChannelScript(hexToBytes(script))!.senderPubkey);
  const payers = new Set(own.flatMap((row) => (known(me, row)?.role === 'receiver' ? [payer(row.script)] : [])));
  const mine = new Set(own.map((row) => row.script));
  const at = new Map<string, number>();
  for (const b of brought) {
    if (shown.has(b.script) || mine.has(b.script)) continue;
    const row = kept.get(b.script);
    if (row && (!b.commitment || row.commitments.some((c) => isSameCommitment(c, b.commitment!)))) continue;
    if (!at.has(b.script) && known(me, b)?.role !== 'receiver') continue;
    at.set(b.script, Math.max(at.get(b.script) ?? 0, b.at ?? 0));
  }
  const isPayers = (script: string) => Number(payers.has(payer(script)));
  return [...at.keys()].sort((a, b) => isPayers(b) - isPayers(a) || at.get(b)! - at.get(a)!);
}

/** What a look at one channel found. */
export interface Looked {
  view: ChannelView;
  /** Some relay answered each thing that was asked. */
  heard: boolean;
}

/** One channel as the network has it now, for its page while that stands open: the relays are asked for a payment on it
 *  and the chain for what is on it, and what came is kept, as a look at the list does. Null where the chain did not
 *  answer: what the page shows stands. */
export async function lookAtChannel(address: string): Promise<Looked | null> {
  const me = await who();
  if (!me) return null;
  try {
    const clock = chainClock(me.client);
    const { brought, answered } = await fromRelays(me, await keptAt(me, address), { payersOf: [], anyone: false });
    const at = await refreshed(me, address, { clock, brought });
    if (!at) return null;
    const payment = await bestPaced(at.known, at.row, paced());
    const fresh = stepless(at.known, at.coins).length === 0;
    return { view: viewOf(at.known, at.row, payment, await clock.tip(), fresh), heard: answered };
  } catch {
    return null;
  }
}

/** Writes what the person said of a channel into its row. */
async function changeAt(address: string, change: (row: Row) => void): Promise<{ ok: true } | Failed> {
  const me = await who();
  if (!me) return no(NOT_OPEN);
  const found = await changeRows(me.rows, (rows) => {
    const at = rowAt(me, rows, address);
    if (at) change(at.row);
    return !!at;
  });
  return found ? { ok: true } : no(NO_CHANNEL);
}

/** Hides a channel from the list, or shows it again. It stays on the phone either way, and new
 *  money in it shows it again. */
export const hideChannel = (address: string, hidden: boolean) =>
  changeAt(address, (row) => {
    row.hidden = hidden;
  });

const keep = (row: Row) => {
  delete row.unkept;
};

/** Keeps a channel somebody opened to this wallet: from then on it is the person's own, and is watched. One that was
 *  hidden is shown again, as a hidden one is on no list and is not watched. */
export const keepChannel = (address: string) =>
  changeAt(address, (row) => {
    keep(row);
    row.hidden = false;
  });

// ---------------------------------------------------------------------------
// Opening and funding
// ---------------------------------------------------------------------------

export interface FundDraft extends Reviewed {
  /** The channel's script, hex. */
  script: string;
  address: string;
  /** Who is paid from the channel and how long its lock runs, as the script says them. */
  receiverKey: string;
  lock: { seconds: number } | { blocks: number };
  /** What goes into the channel. */
  pay: Amounts;
  fee: bigint;
  /** The signed funding: what is reviewed is what is sent. */
  rawHex: string;
  txid: string;
  /** What was asked to be opened is a channel there already: the money goes into that one. */
  same?: true;
}

const largestFirst = (a: SignableUtxo, b: SignableUtxo) => (a.valueSats < b.valueSats ? 1 : a.valueSats > b.valueSats ? -1 : 0);

/** A coin as the server described it, against its own transaction: the signature does not cover an
 *  amount, so one said smaller than it is would go to the miners. Throws on a difference. */
async function checked(me: Me, coins: readonly SignableUtxo[], kind: 'evr' | 'asset'): Promise<string[]> {
  const inputs = coins.map((c) => ({ txid: c.txid, vout: c.vout, valueSats: c.valueSats, scriptPubKeyHex: c.scriptPubKeyHex, kind }));
  return verifyInputAmounts(me.client, inputs, me.net.assetMarkerPrefix);
}

/** The wallet's coins of one asset, largest first, as many as hold `amount`, and no other is checked: a wallet can have
 *  hundreds, and each check asks the server for a transaction. */
async function assetCoins(me: Me, name: string, amount: bigint): Promise<SignableUtxo[]> {
  const all: SignableUtxo[] = [];
  for (const key of me.keys.values()) {
    const hash = addressToHash160(key.address).hash;
    for (const u of await electrumListUnspent(me.client, addressToElectrumScripthash(key.address), name)) {
      // The server lists other unconfirmed outputs of the address here too.
      if ((u.asset !== undefined && u.asset !== name) || !Number.isSafeInteger(u.value) || u.value <= 0) continue;
      const script = buildTransferAssetScriptFromHash160(hash, name, BigInt(u.value), me.net.assetMarkerPrefix);
      all.push({
        txid: u.tx_hash,
        vout: u.tx_pos,
        valueSats: BigInt(u.value),
        scriptPubKeyHex: bytesToHex(script),
        privateKey: key.privateKey,
        publicKey: key.publicKey,
      });
    }
  }
  const chosen: SignableUtxo[] = [];
  let have = 0n;
  for (const coin of all.sort(largestFirst)) {
    if (have >= amount) break;
    const [onChain] = await checked(me, [coin], 'asset');
    // Signed over the script the chain holds: one that has not moved since it was made lies in the one that made it.
    chosen.push({ ...coin, scriptPubKeyHex: onChain });
    have += coin.valueSats;
  }
  return chosen;
}

async function quoteFunding(me: Me, script: Uint8Array, pay: Amounts): Promise<Quoted<FundDraft>> {
  try {
    const steps = await assetSteps(me, Object.keys(pay.assets));
    if (Object.keys(pay.assets).some((name) => steps[name] === undefined)) return no(CHAIN_UNREAD);
    const channel: Channel = { script, net: me.net, steps: satsOf(steps) };
    const assets: SignableUtxo[] = [];
    for (const [name, amount] of Object.entries(pay.assets)) assets.push(...(await assetCoins(me, name, amount)));
    const plain = [...(await me.ownCoins())].sort(largestFirst);
    // The funding spends all it is given: one coin more until they carry it. With none it is refused with what it takes.
    for (let count = Math.min(1, plain.length); ; count++) {
      const own = plain.slice(0, count);
      let built;
      try {
        built = buildFunding(channel, { pay, own: [...own, ...assets] });
      } catch (e) {
        if (count < plain.length && e instanceof Error && e.message === 'not-enough') continue;
        throw e;
      }
      await checked(me, own, 'evr');
      const { rawHex, txid, fee } = built;
      const terms = readChannelScript(script);
      if (!terms) throw new Error('bad-key');
      const said = { receiverKey: bytesToHex(terms.receiverPubkey), lock: timeoutLength(terms.timeout) };
      return { ok: true, draft: { ...reviewed(me), script: bytesToHex(script), address: p2shAddress(script, me.net), ...said, pay, fee, rawHex, txid } };
    }
  } catch (e) {
    return sayShort(e);
  }
}

/** A new channel to `receiverKey` (the other side's channel key, hex), locked for `days` from when
 *  each coin is confirmed, with `pay` in it. Nothing is kept or sent until it is funded. */
export async function quoteOpen(receiverKey: string, days: number, pay: Amounts): Promise<Quoted<FundDraft>> {
  const me = await who();
  if (!me) return no(NOT_OPEN);
  let script: Uint8Array;
  try {
    const receiverPubkey = hexToBytes(receiverKey.trim().toLowerCase());
    script = channelScript({ senderPubkey: me.first.publicKey, receiverPubkey, timeout: timeoutOfDays(days) });
  } catch (e) {
    return say(e, WORDS['bad-key']);
  }
  // The same person for as many days is the same channel.
  const same = (await readRows(me.rows)).find((row) => row.script === bytesToHex(script));
  if (same?.noMore) return no(SAME_CHANNEL);
  const quoted = await quoteFunding(me, script, pay);
  return same && quoted.ok ? { ok: true, draft: { ...quoted.draft, same: true } } : quoted;
}

/** More money into a channel this wallet pays from. */
export async function quoteFund(address: string, pay: Amounts): Promise<Quoted<FundDraft>> {
  const me = await who();
  if (!me) return no(NOT_OPEN);
  const at = rowAt(me, await readRows(me.rows), address);
  if (!at) return no(NO_CHANNEL);
  if (at.known.role !== 'payer') return no(NOT_PAYER);
  if (at.row.noMore) return no(NO_MORE);
  return quoteFunding(me, at.known.channel.script, pay);
}

/**
 * Sends a draft's transaction as a send is sent: only when armed, only from the wallet and chain it
 * was drawn on, and disarmed after every try. `first` runs before anything leaves and can answer in its place. `hold`
 * is LiveWalletService.broadcast's.
 */
async function sendDrawn(
  draft: Reviewed & { rawHex: string; txid: string },
  first: (me: Me) => Promise<Done | null> = async () => null,
  { hold = true } = {},
): Promise<Done> {
  const svc = liveService();
  if (!svc.allowBroadcast) return no(NOT_ARMED);
  try {
    const me = await who();
    if (!me) return no(NOT_OPEN);
    if (!drawnHere(me, draft)) return no(OTHER_WALLET, true);
    const stopped = await first(me);
    if (stopped) return stopped;
    try {
      return { ok: true, txid: await svc.broadcast(draft.rawHex, draft.txid, { hold }) };
    } catch (e) {
      return say(e, NOT_SENT);
    }
  } finally {
    svc.allowBroadcast = false;
  }
}

/** Sends a reviewed funding. The channel is on the phone before the money leaves for it, and on the
 *  relays once it is out. */
export async function fund(draft: FundDraft): Promise<Done> {
  const done = await sendDrawn(draft, async (me) => {
    if (known(me, draft)?.role !== 'payer') return no(OTHER_WALLET, true);
    try {
      return await changeRows(me.rows, (rows) => {
        const row = rows.find((r) => r.script === draft.script);
        // Drawn before this phone knew.
        if (row?.noMore) return no(NO_MORE);
        if (!row) rows.push({ script: draft.script, hidden: false, createdAt: new Date().toISOString(), commitments: [], coins: [] });
        return null;
      });
    } catch {
      return no(NOT_KEPT);
    }
  });
  // Not said when it fails: the next look at the list does it.
  if (done.ok) await forAMoment(tellFunded(draft));
  return done;
}

/** Tells the relays of a channel just funded, when no note names it yet. The same person for as many
 *  days is the same channel, which a phone that lost its rows opens again unknowing: they are asked
 *  first, so that nothing is told where a payment is. */
async function tellFunded(draft: FundDraft): Promise<void> {
  const me = await who();
  if (!me || !drawnHere(me, draft)) return;
  const { brought, answered } = await fromRelays(me, [draft]);
  if (answered && !brought.some((b) => b.script === draft.script)) await tell(me, draft.address, { orScript: true });
}

// ---------------------------------------------------------------------------
// Paying
// ---------------------------------------------------------------------------

export interface PayDraft extends Reviewed {
  address: string;
  /** What the person asked to pay now. */
  add: Amounts;
  /** What the receiver is to have in all with it: what the payments so far give, and this. */
  total: Amounts;
  /** What the payment's own transaction gives the receiver in all: `total`, a fee's or a dust's
   *  worth of coin aside. */
  gives: Amounts;
  /** Taken from the channel's coin for the receiver's claim. */
  fee: bigint;
}

export type PayQuoted =
  | { ok: true; draft: PayDraft }
  | (Failed & {
      /** The least that can be asked now, when what was asked would give more than it says:
       *  payments already made on the channel bind it to this much. */
      least?: Amounts;
    });

export type Paid =
  | {
      ok: true;
      /** False: it is signed and kept, and counts as given, but the relays do not have it. */
      published: boolean;
      /** Why not, for the person; never that it was sent. */
      note: string | null;
    }
  | Failed;

const assetsOf = (a: Amounts, b: Amounts) => Object.keys({ ...a.assets, ...b.assets });
const sameAmounts = (a: Amounts, b: Amounts) =>
  a.coin === b.coin && assetsOf(a, b).every((name) => (a.assets[name] ?? 0n) === (b.assets[name] ?? 0n));
const combined = (a: Amounts, b: Amounts, sign: 1n | -1n): Amounts => ({
  coin: a.coin + sign * b.coin,
  assets: Object.fromEntries(assetsOf(a, b).map((name) => [name, (a.assets[name] ?? 0n) + sign * (b.assets[name] ?? 0n)])),
});

/** The payment that adds `add` to what the channel's payments give so far, on these coins. What is
 *  given so far is read as the receiver reads it, from the payments kept and the coins. Throws the
 *  engine's reason when it cannot be made. */
function nextPayment(k: Known, row: Row, coins: readonly Coin[], add: Amounts) {
  const amounts = [add.coin, ...Object.values(add.assets)];
  if (amounts.some((amount) => amount < 0n) || amounts.every((amount) => amount === 0n)) throw new Error('nothing-to-pay');
  const soFar = neverBelowZero(best(k, row, coins)?.read.paid);
  const total = combined(soFar, add, 1n);
  const offer = { coins, known: row.commitments, pay: total };
  const { paid: gives, fee, partialTxHex } = quoteCommitment(k.channel, offer);
  return { soFar, total, gives, fee, offer, partialTxHex };
}

/** A payment of `add` more to the receiver of a channel, drawn and not signed. */
export async function quotePay(address: string, add: Amounts): Promise<PayQuoted> {
  const me = await who();
  if (!me) return no(NOT_OPEN);
  let now: Awaited<ReturnType<typeof refreshed>> = null;
  try {
    now = await refreshed(me, address);
    if (!now) return no(NO_CHANNEL);
    if (now.known.role !== 'payer') return no(NOT_PAYER);
    if (now.row.noMore) return no(NO_MORE);
    const { soFar, total, gives, fee, partialTxHex } = nextPayment(now.known, now.row, now.coins, add);
    if (!fits(now.row.script, partialTxHex, me.net)) return no(TOO_MANY);
    // More than was asked, beyond a fee's and a dust's worth: never drawn. The person asks for that
    // much, having seen it, or does not pay.
    const more = combined(gives, total, -1n);
    if (more.coin > fee + DUST_THRESHOLD_SATS || Object.values(more.assets).some((amount) => amount > 0n)) {
      return { ...no(LEAST), least: combined(gives, soFar, -1n) };
    }
    return { ok: true, draft: { ...reviewed(me), address, add, total, gives, fee } };
  } catch (e) {
    // The engine takes an asset whose step is not known for one that cannot be split so.
    if (now && e instanceof Error && e.message === 'bad-amount' && stepless(now.known, now.coins).length > 0) return no(CHAIN_UNREAD);
    const refused = say(e, CHAIN_UNREAD);
    if (!now || !(e instanceof NotEnoughError)) return refused;
    // The engine counts all that was ever paid on the channel, and the whole fee: the payer is told of this payment,
    // beside what the page says is left to pay.
    const { asset, fee = 0n } = e.short;
    const { left, heldBack } = viewOf(now.known, now.row, best(now.known, now.row, now.coins), null, true);
    if (asset !== undefined) return { ...refused, short: { asset, needs: add.assets[asset] ?? 0n, have: left.assets[asset] ?? 0n } };
    return { ...refused, short: { needs: add.coin, ...(fee > heldBack ? { fee: fee - heldBack } : {}), have: left.coin } };
  }
}

/**
 * Signs a reviewed payment and hands it to the relays. It is signed only if it is still exactly what
 * was drawn, one payment after another on a channel, and it is on the phone before it leaves. Once
 * signed it counts as given whatever the relays answer.
 *
 * The relays are asked first: another phone with the same words may have paid more since, and the one
 * who is paid claims the most there is, so that a payment short of it would pay nothing. When they do
 * not answer, it goes by what this phone knows.
 */
export async function pay(draft: PayDraft): Promise<Paid> {
  const svc = liveService();
  if (!svc.allowBroadcast) return no(NOT_ARMED);
  try {
    const me = await who();
    if (!me) return no(NOT_OPEN);
    if (!drawnHere(me, draft)) return no(OTHER_WALLET, true);
    const { brought } = await fromRelays(me, await keptAt(me, draft.address));
    let coins: Coin[];
    try {
      const now = await refreshed(me, draft.address);
      if (!now) return no(NO_CHANNEL);
      coins = now.coins;
    } catch (e) {
      return say(e, CHAIN_UNREAD);
    }
    let refused: Failed | null;
    try {
      refused = await changeRows(me.rows, (rows) => {
        const at = rowAt(me, rows, draft.address);
        if (!at || at.known.role !== 'payer') return no(NO_CHANNEL);
        const more = takesMore(at, coins, brought);
        // After what the relays brought, which may be the first this phone hears of it.
        if (at.row.noMore) return no(NO_MORE);
        if (more) return no(PAID_MORE, true);
        const { total, gives, fee, offer } = nextPayment(at.known, at.row, coins, draft.add);
        // A payment made since it was drawn, a second tap included, has moved the total.
        if (!sameAmounts(total, draft.total) || !sameAmounts(gives, draft.gives) || fee !== draft.fee) return no(CHANGED, true);
        const { commitment } = signCommitment(at.known.channel, { ...offer, senderKey: at.known.mine.privateKey });
        // It takes the place of those made on exactly the same coins: it gives no less on any of them (the engine's
        // floors), so it covers each of those whole, however the receiver mixes the signatures. One on fewer or other
        // coins stays: a coin can vanish from the chain, and that one is then the best there is.
        const coinsOf = (c: Commitment) => madeOn(c)?.join();
        at.row.commitments = [commitment, ...at.row.commitments.filter((c) => coinsOf(c) !== coinsOf(commitment))];
        at.row.unpublished = true;
        return null;
      });
    } catch (e) {
      return say(e, NOT_KEPT);
    }
    if (refused) return refused;
    return { ok: true, ...(await tell(me, draft.address, { isNew: true })) };
  } finally {
    svc.allowBroadcast = false;
  }
}

/** Takes in what the relays `brought` of a channel this wallet pays into. True when they hold more than this phone
 *  knew was paid, from another with the same words: then nothing of this phone's waits for them any more. */
function takesMore({ row, known: k }: { row: Row; known: Known }, coins: readonly Coin[], brought: readonly Brought[]): boolean {
  const had = [...row.commitments];
  for (const b of brought) if (b.script === row.script) takeCommitment(k, row, b);
  const most = row.commitments.length > had.length && best(k, row, coins);
  if (!most || had.includes(most.commitment)) return false;
  delete row.unpublished;
  return true;
}

/** Waits for the relays to be told, and no longer than a moment: it goes on by itself, and what comes
 *  of it is in the row. That it failed is nobody's to hear: the money is where it was. */
async function forAMoment(work: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([work.catch(() => undefined), new Promise((done) => (timer = setTimeout(done, TELL_WAIT_MS)))]);
  clearTimeout(timer);
}

/**
 * Tells the relays what a payer has to say of a channel: its best payment, of all the row knows, on the
 * coins that are there now; with none, and `orScript`, the script alone. With either, that no more can be paid on it,
 * when that is so. Never throws.
 *
 * Each try is chosen and dated in one write, before it leaves: so a later date is never on a smaller
 * payment, whatever the phone's clock says and however many tries run at once. Only a new payment
 * (`isNew`) takes the phone's time. What is told again is dated just after the last: a relay that was
 * silent may hold a later and larger one, from another phone with the same words, and keeps it.
 *
 * A script alone is always dated [SCRIPT_AGE] back, and is no payment's last: a relay that was silent may
 * hold a payment this phone does not know of, or whose coins it was not shown, and keeps it.
 */
async function tell(me: Me, address: string, { isNew = false, orScript = false } = {}): Promise<{ published: boolean; note: string | null }> {
  const now = Math.floor(Date.now() / 1000);
  try {
    const drawn = await changeRows(me.rows, (rows): { said: ChannelSaid; mine: DerivedKey; date: number; before?: number } | null => {
      const at = rowAt(me, rows, address);
      if (at?.known.role !== 'payer') return null;
      const { row, known: { mine } } = at;
      const payment = best(at.known, row, unspent(row))?.commitment;
      if (!payment) delete row.unpublished;
      const before = row.lastNote;
      const said = { script: row.script, ...(row.noMore ? { noMore: row.noMore } : {}) };
      if (!payment) return orScript ? { said, mine, date: now - SCRIPT_AGE, before } : null;
      const next = before === undefined ? now : before + 1;
      row.lastNote = isNew ? Math.max(now, next) : next;
      return { said: { ...said, ...payment }, mine, date: row.lastNote, before };
    });
    if (!drawn) return { published: false, note: NOT_CLAIMABLE };
    const { said, mine, before } = drawn;
    let { date } = drawn;
    for (;;) {
      try {
        await publishPayment(said, date, me.net, mine);
        break;
      } catch (e) {
        if (!(e instanceof NostrError) || e.kind !== 'refused') throw e;
        // None that answered has it, so its date is free again, or one far ahead would hold up every
        // payment after it. Such a one may be refused for its date alone: once more, dated now, which a
        // relay that holds a later note refuses too. Unless another try was dated since: it has the best
        // there is, and when it landed nothing waits.
        const next = date > now + FAR_AHEAD ? now : undefined;
        const { last, waits } = await changeRows(me.rows, (rows) => {
          const row = rowAt(me, rows, address)?.row;
          const isLast = row?.lastNote === date;
          if (isLast) row.lastNote = next ?? before;
          return { last: isLast, waits: !!row?.unpublished };
        });
        if (!last || next === undefined) return waits ? { published: false, note: RELAY_REFUSED } : { published: true, note: null };
        date = next;
      }
    }
    await changeRows(me.rows, (rows) => {
      const at = rowAt(me, rows, address);
      // One signed since may be the best by now, and waits for its own try.
      if (at?.row.unpublished && best(at.known, at.row, unspent(at.row))?.commitment.partialTxHex === said.partialTxHex) delete at.row.unpublished;
    }).catch(() => undefined);
    return { published: true, note: null };
  } catch (e) {
    return { published: false, note: e instanceof NostrError ? RELAY_SILENT : NOT_GIVEN };
  }
}

/** Tells the relays the best payment of a channel again, by hand. They are asked first, as for a new one: told again
 *  it is dated after the last of this phone's, and so may be after a larger one of another phone, whose place it
 *  would take. */
export async function publishAgain(address: string): Promise<{ ok: true } | Failed> {
  const me = await who();
  if (!me) return no(NOT_OPEN);
  const { brought } = await fromRelays(me, await keptAt(me, address));
  // Which is the best is judged on the coins that are there now, or, unanswered, on those last seen.
  await refreshed(me, address).catch(() => null);
  try {
    const more = await changeRows(me.rows, (rows) => {
      const at = rowAt(me, rows, address);
      return at?.known.role === 'payer' && takesMore(at, unspent(at.row), brought);
    });
    if (more) return no(PAID_MORE, true);
  } catch {
    // A larger one the phone could not keep is not known to what is told next.
    return no(NOT_GIVEN);
  }
  const { published, note } = await tell(me, address);
  return published ? { ok: true } : no(note ?? RELAY_SILENT);
}

// ---------------------------------------------------------------------------
// Claiming and taking back
// ---------------------------------------------------------------------------

/** Plain coins of this wallet, enough to bring `need` and the cost of spending them, each checked against its own
 *  transaction: first those that can pay for a claim of an asset (passesAfterAsset), and of them the largest first. */
async function ownPlain(me: Me, need: bigint): Promise<SignableUtxo[]> {
  const chosen: SignableUtxo[] = [];
  let have = 0n;
  const passes = (coin: SignableUtxo) => Number(passesAfterAsset(coin.publicKey));
  for (const coin of [...(await me.ownCoins())].sort((a, b) => passes(b) - passes(a) || largestFirst(a, b))) {
    // An input of the wallet's own costs about 163000 sats to spend.
    if (have >= need + 200_000n * BigInt(chosen.length)) break;
    chosen.push(coin);
    have += coin.valueSats;
  }
  await checked(me, chosen, 'evr');
  return chosen;
}

export interface ClaimDraft extends Reviewed {
  address: string;
  /** What the claim brings this wallet, the fee taken off. */
  paid: Amounts;
  /** False while a coin it spends is in no block, as in ChannelView. */
  paidConfirmed: boolean;
  /** Coin of this wallet's own that the claim costs, where the payment left none for the fee. */
  needsCoin: bigint;
  fee: bigint;
  /** Why there may be a larger payment than this one, for the person to judge, or null: not every relay answered. */
  note: string | null;
  /** The same: one that is kept could not be read. */
  unread: string | null;
  /** The signed claim: what is reviewed is what is sent. */
  rawHex: string;
  txid: string;
}

/**
 * The claim of the best payment there is on a channel this wallet is paid from. A claim spends the coins every
 * other payment was made from, so the relays are asked first for one made on it since the last look. When not all of
 * them answer, or one kept cannot be read, it is drawn all the same, and says so: the payer could bring a refusal
 * about, and once the lock has ended they can take everything back.
 */
export async function quoteClaim(address: string): Promise<Quoted<ClaimDraft>> {
  const me = await who();
  if (!me) return no(NOT_OPEN);
  try {
    const { brought, whole } = await fromRelays(me, await keptAt(me, address));
    const now = await refreshed(me, address, { brought });
    if (!now) return no(NO_CHANNEL);
    if (now.known.role !== 'receiver') return no(NOT_RECEIVER);
    const payment = best(now.known, now.row, now.coins);
    if (!payment) return no(NOTHING_TO_CLAIM, true);
    const own = payment.read.needsCoin > 0n ? await ownPlain(me, payment.read.needsCoin) : [];
    // All of that can take long enough for another wallet to be opened.
    const still = await who();
    if (!still) return no(NOT_OPEN);
    if (!drawnHere(still, me)) return no(OTHER_WALLET, true);
    const { rawHex, txid, fee, read } = buildClaim(now.known.channel, {
      commitment: payment.commitment,
      coins: now.coins,
      address,
      receiverKey: now.known.mine.privateKey,
      own,
    });
    const paid = neverBelowZero(read.paid);
    const note = whole ? null : NOT_ALL_ANSWERED;
    const names = unreadFor(now.known, now.row, now.coins);
    const unread = names.length > 0 ? notRead(names) : null;
    return { ok: true, draft: { ...reviewed(me), address, paid, paidConfirmed: read.confirmed, needsCoin: read.needsCoin, fee, note, unread, rawHex, txid } };
  } catch (e) {
    return sayShort(e);
  }
}

/**
 * Sends a reviewed claim, if one drawn now brings the same: a payment made since it was reviewed would be void with it.
 * A relay that has fallen silent since is said in a review before it goes. Where the review said so already it goes, so
 * that a dead relay never stops a claim for good.
 *
 * One whose answer was lost is not held, as other sends are, to be handed over again before the wallet's next: that can be
 * the claim of a larger payment on the same coins, and the smaller would go in its place. Pressed again, it is asked for.
 */
export function claim(draft: ClaimDraft): Promise<Done> {
  return sendDrawn(draft, async (me) => {
    const now = await quoteClaim(draft.address);
    const same = now.ok && sameAmounts(now.draft.paid, draft.paid);
    // What the person has not read of it. That something they did read is so no longer holds nothing back.
    const silent = now.ok && !!now.draft.note && now.draft.note !== draft.note;
    const unread = now.ok && !!now.draft.unread && now.draft.unread !== draft.unread;
    if (same && !silent && !unread) {
      // What the person claims is theirs from now on. That the phone could not write so stops no claim.
      await changeAt(draft.address, keep).catch(() => undefined);
      return null;
    }
    // Pressed again after its answer was lost, this claim may itself be what took the coins.
    const isOut = await me.client.request(ELECTRUM_METHODS.txGet, [draft.txid]).then(() => true, () => false);
    if (isOut) return { ok: true, txid: draft.txid };
    if (!now.ok) return now;
    if (same) return no(silent ? NOW_SILENT : NOW_UNREAD, true);
    const since = combined(now.draft.paid, draft.paid, -1n);
    return no([since.coin, ...Object.values(since.assets)].every((amount) => amount >= 0n) ? PAID_SINCE : CHANGED, true);
  }, { hold: false });
}

export interface TakeBackDraft extends Reviewed {
  address: string;
  /** What leaves the channel for this wallet, before the fee: what this take-back takes, and nothing it leaves. */
  back: Amounts;
  /** What of it arrives, the fee taken off. */
  arrives: Amounts;
  /** Coin of this wallet's own that it costs, where the channel holds too little for the fee. */
  needsCoin: bigint;
  /** There is more to take back than one transaction carries: the rest is for another, after this one. */
  more: boolean;
  fee: bigint;
  /** The signed take-back: what is reviewed is what is sent. */
  rawHex: string;
  txid: string;
}

/** The payer takes back what the lock has let go of, by the chain's clock; nothing before. The
 *  node judges it again when it is sent. */
export async function quoteTakeBack(address: string): Promise<Quoted<TakeBackDraft>> {
  const me = await who();
  if (!me) return no(NOT_OPEN);
  try {
    const clock = chainClock(me.client);
    const now = await refreshed(me, address, { clock });
    if (!now) return no(NO_CHANNEL);
    if (now.known.role !== 'payer') return no(NOT_PAYER);
    const ready = maturedCoins(now.known.channel, now.coins, nowFor(now.known, await clock.tip()));
    if (ready.length === 0) return no(now.coins.length === 0 ? EMPTY : NOT_YET, true);
    const { channel, mine } = now.known;
    let next = nextReclaim(channel, ready);
    if (next.coins.length === 0) return no(NOT_WORTH_IT, true);
    let built;
    try {
      built = buildReclaim(channel, { coins: next.coins, senderKey: mine.privateKey });
    } catch (e) {
      if (!(e instanceof Error) || e.message !== 'need-coin') throw e;
      // The channel holds no coin for the fee: the wallet's own pays it, and takes its room in the transaction.
      const own = await ownPlain(me, next.fee);
      next = nextReclaim(channel, ready, own.length);
      built = buildReclaim(channel, { coins: next.coins, senderKey: mine.privateKey, own });
    }
    const { rawHex, txid, fee } = built;
    const back = sumCoins(next.coins);
    const net = back.coin - fee;
    const arrives = neverBelowZero({ coin: net, assets: back.assets });
    return { ok: true, draft: { ...reviewed(me), address, back, arrives, needsCoin: net < 0n ? -net : 0n, more: next.more, fee, rawHex, txid } };
  } catch (e) {
    return sayShort(e);
  }
}

/** Sends a reviewed take-back. */
export function takeBack(draft: TakeBackDraft): Promise<Done> {
  return sendDrawn(draft);
}
