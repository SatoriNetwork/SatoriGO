// Payment channels as the wallet keeps and uses them, between the engine (services/chain/channel.ts)
// and the screens: open and fund, pay, be paid, claim, take back after the lock.
//
// The phone keeps one row a channel, under the wallet and the chain it belongs to, and nothing between
// two calls but those rows: a restart goes on from them. What a channel holds is the chain's word and
// what a payment pays is the engine's. The relay, Magic's records and a file only bring scripts and
// payments, each checked by the engine before it counts. Nothing here deletes a row.
//
// Every act is reviewed first: a quote gives a draft, and the act takes that draft, on the wallet and
// chain it was drawn on, armed as a send is (the screen asks the password and arms, as LiveSend does).

import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { buildTransferAssetScriptFromHash160 } from '../services/chain/assetScript';
import {
  bestCommitment,
  buildFunding,
  channelScript,
  claimDeadline,
  maturedCoins,
  readChannelScript,
  timeoutLength,
  timeoutOfDays,
  type Amounts,
  type Channel,
  type ChannelCoin,
  type ChannelTerms,
  type Commitment,
} from '../services/chain/channel';
import type { ChainNetwork } from '../services/chain/chainParams';
import { electrumListUnspent } from '../services/chain/electrumClient';
import type { ElectrumClient } from '../services/chain/electrumTypes';
import { addressToElectrumScripthash, addressToHash160, type DerivedKey } from '../services/chain/keys';
import { BroadcastGatedError, type LiveWalletService } from '../services/chain/liveWallet';
import { ELECTRUM_METHODS } from '../services/chain/network';
import { p2shAddress, readP2shUtxos } from '../services/chain/p2sh';
import { CoinSendHeldError } from '../services/chain/unansweredSend';
import type { SignableUtxo } from '../services/chain/txBuilder';
import { verifyInputAmounts } from '../services/chain/verifyUtxo';
import { getStorage } from '../services/storage';
import { liveService } from './liveStore';

/** The chains a channel can be on. */
const CHAINS: readonly string[] = ['evrmore-mainnet', 'evrmore-testnet', 'ravencoin-mainnet'];
/** The receiver is told to claim from this long before the payer can take the money back, or from a
 *  quarter of the lock before when that is longer. */
const CLAIM_SOON_SECONDS = 3 * 86_400;
const CLAIM_SOON_BLOCKS = 3 * 1440;

export type ChannelSource = 'here' | 'magic' | 'relay' | 'file';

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

interface Row {
  /** The redeem script, hex: the channel itself. */
  script: string;
  from: ChannelSource;
  hidden: boolean;
  createdAt: string;
  /** Newest first. The payer's: every one signed, or brought by a record. The receiver's: what the
   *  engine's keepCommitments returns. */
  commitments: Commitment[];
  /** Every coin ever read on its address, spent ones too. */
  coins: KeptCoin[];
}

const rowsKey = (walletId: string, chainId: string) => `channels:${walletId}:${chainId}`;

async function readRows(key: string): Promise<Row[]> {
  const rows = await getStorage().get<Row[]>(key);
  return Array.isArray(rows) ? rows : [];
}

// One write after another, each over what the one before wrote. `change` alters the rows it is given
// and they are written when it returns; when it throws, nothing is.
let writing: Promise<unknown> = Promise.resolve();

function changeRows<T>(key: string, change: (rows: Row[]) => T): Promise<T> {
  const done = writing.then(async () => {
    const rows = await readRows(key);
    const result = change(rows);
    await getStorage().set(key, rows);
    return result;
  });
  writing = done.catch(() => undefined);
  return done;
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
}

export type Quoted<T> = { ok: true; draft: T } | Failed;

export type Done = { ok: true; txid: string; /** Something that did not stop it, to be said. */ note: string | null } | Failed;

const no = (message: string, changed?: boolean): Failed => ({ ok: false, message, ...(changed ? { changed } : {}) });

const NOT_OPEN = 'Open and unlock a wallet on Evrmore or Ravencoin first.';
const NOT_ARMED = 'Confirm it first.';
const OTHER_WALLET = 'This was drawn for another wallet or network. Draw it again.';
const NO_CHANNEL = 'This wallet has no such channel.';
const NOT_PAYER = 'Only the one who pays into this channel can do that.';
const CHAIN_UNREAD = 'The network did not answer. Try again.';
const CHAIN_STALE = 'The network did not answer just now. This is what the phone last saw.';
const NOT_KEPT = 'The phone could not save it, so nothing was sent.';

const WORDS: Record<string, string> = {
  'bad-key': 'That is not a channel key. Ask the other person for theirs: 66 letters and numbers, not your own.',
  'bad-timeout': 'The lock can be 1 to 388 days.',
  'not-enough': 'There is not enough for that.',
  'nothing-to-pay': 'Enter an amount.',
  'too-small': 'That amount is too small to send.',
  dust: 'That would leave an amount too small to send. Pay a little more or a little less.',
  'need-coin': 'This wallet needs a little coin of its own for the fee.',
  'bad-coin': 'This wallet holds a coin of a kind that cannot be used here.',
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
  if (/non-BIP68-final/i.test(text)) return no('The lock has not ended yet.');
  if (/rejected by network rules/i.test(text)) return no('The network did not take it. Look at the channel again.', true);
  return no(WORDS[text] ?? otherwise);
}

// ---------------------------------------------------------------------------
// Who is asking
// ---------------------------------------------------------------------------

/** What a draft was drawn on. An act refuses when the open wallet is no longer this. */
export interface Reviewed {
  walletId: string;
  chainId: string;
  /** The wallet's channel key. */
  key: string;
}

interface Me extends Reviewed {
  svc: LiveWalletService;
  client: ElectrumClient;
  net: ChainNetwork;
  /** The channel key: the wallet's first, as Magic takes it. */
  mine: DerivedKey;
  keys: DerivedKey[];
  ownCoins: () => Promise<SignableUtxo[]>;
  rows: string;
}

async function who(): Promise<Me | null> {
  const svc = liveService();
  try {
    const { client, net, keys, coins } = await svc.channelAccess();
    const walletId = svc.activeWalletId();
    if (!walletId || !CHAINS.includes(net.chainId)) return null;
    const mine = svc.deriveKey(0);
    const key = bytesToHex(mine.publicKey);
    return { svc, client, net, mine, keys, ownCoins: coins, walletId, chainId: net.chainId, key, rows: rowsKey(walletId, net.chainId) };
  } catch {
    // Locked, or not a wallet of coins.
    return null;
  }
}

const drawnHere = (me: Me, draft: Reviewed) => draft.walletId === me.walletId && draft.chainId === me.chainId && draft.key === me.key;
const reviewed = (me: Me): Reviewed => ({ walletId: me.walletId, chainId: me.chainId, key: me.key });

interface Known {
  channel: Channel;
  terms: ChannelTerms;
  address: string;
  role: 'payer' | 'receiver';
}

/** The channel of a script, when it is one and this wallet's key is one of its two. The role is
 *  read from the script alone, never from a record. */
function known(me: Me, scriptHex: string): Known | null {
  let script: Uint8Array;
  try {
    script = hexToBytes(scriptHex);
  } catch {
    return null;
  }
  const terms = readChannelScript(script);
  if (!terms) return null;
  const role = bytesToHex(terms.senderPubkey) === me.key ? 'payer' : bytesToHex(terms.receiverPubkey) === me.key ? 'receiver' : null;
  return role && { channel: { script, net: me.net }, terms, address: p2shAddress(script, me.net), role };
}

function rowAt(me: Me, rows: Row[], address: string): { row: Row; known: Known } | null {
  for (const row of rows) {
    const k = known(me, row.script);
    if (k?.address === address) return { row, known: k };
  }
  return null;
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

function holds(coins: readonly ChannelCoin[]): Amounts {
  const amounts: Amounts = { coin: 0n, assets: {} };
  for (const c of coins) {
    if (c.assetName === undefined) amounts.coin += c.valueSats;
    else amounts.assets[c.assetName] = (amounts.assets[c.assetName] ?? 0n) + c.valueSats;
  }
  return amounts;
}

/** The chain's own clock, by which a lock in time is counted: a block's median time is that of the
 *  eleven blocks ending with it. Each block is asked for once. */
function chainClock(client: ElectrumClient) {
  const times = new Map<number, number>();
  async function time(height: number): Promise<number> {
    let at = times.get(height);
    if (at === undefined) {
      const header = await client.request<string>('blockchain.block.header', [height]);
      // The time is the four bytes after the version and the two hashes.
      if (typeof header !== 'string' || !/^[0-9a-f]{160,}$/i.test(header)) throw new Error('bad-header');
      at = hexToBytes(header.slice(136, 144)).reduce((n, byte, i) => n + byte * 256 ** i, 0);
      times.set(height, at);
    }
    return at;
  }
  async function medianTime(height: number): Promise<number> {
    const all: number[] = [];
    for (let h = Math.max(0, height - 10); h <= height; h++) all.push(await time(h));
    return all.sort((a, b) => a - b)[Math.floor(all.length / 2)];
  }
  let tip: Promise<Tip> | null = null;
  async function readTip(): Promise<Tip> {
    const head = await client.request<{ height: number }>(ELECTRUM_METHODS.headersSubscribe, []);
    if (!Number.isSafeInteger(head?.height) || head.height <= 0) throw new Error('bad-header');
    return { height: head.height, time: await medianTime(head.height) };
  }
  return { medianTime, tip: () => (tip ??= readTip()) };
}

interface Tip {
  height: number;
  /** Its median time. */
  time: number;
}

type Clock = ReturnType<typeof chainClock>;

const inTime = (k: Known) => 'seconds' in timeoutLength(k.terms.timeout);
/** Now, in what the channel's lock counts. */
const nowFor = (k: Known, tip: Tip) => (inTime(k) ? tip.time : tip.height);

/** The coins on a channel's address as the chain has them, each confirmed one with where its lock
 *  counts from. `before` saves asking again for a coin still in the same block. */
async function readCoins(me: Me, k: Known, before: readonly KeptCoin[], clock: Clock): Promise<Coin[]> {
  const was = new Map(before.map((b) => [outpoint(b), b]));
  const coins: Coin[] = [];
  for (const coin of await readP2shUtxos(me.client, k.channel.script, me.net)) {
    if (coin.height === undefined) {
      coins.push(coin);
      continue;
    }
    const old = was.get(outpoint(coin));
    const same = old?.height === coin.height && old.since !== undefined;
    coins.push({ ...coin, since: !inTime(k) ? coin.height : same ? old.since : await clock.medianTime(coin.height - 1) });
  }
  return coins;
}

/** Puts what the chain has now into the row: a coin it no longer lists is marked spent, never
 *  dropped. True when a coin is new. */
function takeCoins(row: Row, fresh: readonly Coin[]): boolean {
  const now = new Map(fresh.map((c) => [outpoint(c), c]));
  const coins = row.coins.map((k): KeptCoin => {
    const coin = now.get(outpoint(k));
    now.delete(outpoint(k));
    return coin ? keptOf(coin) : { ...k, spent: true };
  });
  for (const coin of now.values()) coins.push(keptOf(coin));
  row.coins = coins;
  return now.size > 0;
}

// ---------------------------------------------------------------------------
// What a screen shows
// ---------------------------------------------------------------------------

export interface ChannelView {
  address: string;
  /** Which of the script's two keys is this wallet's. */
  role: 'payer' | 'receiver';
  from: ChannelSource;
  hidden: boolean;
  /** The other side's channel key. */
  otherKey: string;
  /** How long the lock runs from each coin's own confirmation. */
  lock: { seconds: number } | { blocks: number };
  /** What is on the channel's address, as last read from the chain. */
  holds: Amounts;
  /** What the best payment kept gives the receiver, read from its transaction and those coins. */
  paid: Amounts;
  /** Coin of their own the receiver has to bring to claim it. */
  needsCoin: bigint;
  /** False while a coin the payment spends is in no block: the payer could still move it away. */
  paidConfirmed: boolean;
  /** When the payer can first take money back, by the chain's clock: seconds since 1970, or a block
   *  height for a lock in blocks. The oldest coin's. Null until a coin is in a block. */
  takeBackFrom: number | null;
  /** The payer: there is money whose lock has ended. */
  canTakeBack: boolean;
  /** The receiver: there is a payment to claim and the payer can soon take the money back. */
  claimSoon: boolean;
  /** False when the chain was not read just now: the rest is as the phone last saw it. */
  fresh: boolean;
}

export type ChannelsLoaded =
  | {
      ok: true;
      /** This wallet's channel key, for the other side to pay to. */
      key: string;
      channels: ChannelView[];
      /** Why what is shown may be old, when the chain did not answer. */
      chainNote: string | null;
    }
  | Failed;

const best = (k: Known, row: Row, coins: readonly ChannelCoin[]) =>
  bestCommitment(k.channel, row.commitments, { address: k.address, receiverPubkey: k.terms.receiverPubkey, coins });

function viewOf(k: Known, row: Row, tip: Tip | null, fresh: boolean): ChannelView {
  const coins = unspent(row);
  const lock = timeoutLength(k.terms.timeout);
  const payment = best(k, row, coins);
  const paid = payment?.read.paid ?? { coin: 0n, assets: {} };
  const pays = paid.coin > 0n || Object.values(paid.assets).some((amount) => amount > 0n);
  const takeBackFrom = claimDeadline(k.channel, coins.flatMap((c) => (c.since === undefined ? [] : [c.since])));
  const now = tip && nowFor(k, tip);
  const soon = 'seconds' in lock ? Math.max(CLAIM_SOON_SECONDS, lock.seconds / 4) : Math.max(CLAIM_SOON_BLOCKS, lock.blocks / 4);
  return {
    address: k.address,
    role: k.role,
    from: row.from,
    hidden: row.hidden,
    otherKey: bytesToHex(k.role === 'payer' ? k.terms.receiverPubkey : k.terms.senderPubkey),
    lock,
    holds: holds(coins),
    // Below zero is a fee the receiver brings: said in needsCoin.
    paid: { coin: paid.coin > 0n ? paid.coin : 0n, assets: paid.assets },
    needsCoin: payment?.read.needsCoin ?? 0n,
    paidConfirmed: payment?.read.confirmed ?? false,
    takeBackFrom,
    canTakeBack: k.role === 'payer' && now !== null && maturedCoins(k.channel, coins, now).length > 0,
    claimSoon: k.role === 'receiver' && pays && now !== null && takeBackFrom !== null && now >= takeBackFrom - soon,
    fresh,
  };
}

/**
 * This wallet's channels. With `ask`, each is read from the chain first; a channel the chain does not
 * answer for is shown as the phone last saw it, never left out. Without, nothing is asked at all.
 */
export async function loadChannels(ask = true): Promise<ChannelsLoaded> {
  const me = await who();
  if (!me) return no(NOT_OPEN);
  const clock = chainClock(me.client);
  const read = new Map<string, Coin[]>();
  let tip: Tip | null = null;
  if (ask) {
    tip = await clock.tip().catch(() => null);
    for (const row of await readRows(me.rows)) {
      const k = known(me, row.script);
      if (!k) continue;
      try {
        read.set(row.script, await readCoins(me, k, row.coins, clock));
      } catch {
        // Shown as last seen.
      }
    }
  }
  const rows = await changeRows(me.rows, (all) => {
    for (const row of all) {
      const coins = read.get(row.script);
      if (coins && takeCoins(row, coins)) row.hidden = false;
    }
    return all;
  });
  const channels: ChannelView[] = [];
  let stale = false;
  for (const row of rows) {
    const k = known(me, row.script);
    if (!k) continue;
    const fresh = read.has(row.script) && tip !== null;
    stale ||= ask && !fresh;
    channels.push(viewOf(k, row, tip, fresh));
  }
  return { ok: true, key: me.key, channels, chainNote: stale ? CHAIN_STALE : null };
}

/** Hides a channel from the list, or shows it again. It stays on the phone either way, and new
 *  money in it shows it again. */
export async function hideChannel(address: string, hidden: boolean): Promise<{ ok: true } | Failed> {
  const me = await who();
  if (!me) return no(NOT_OPEN);
  const found = await changeRows(me.rows, (rows) => {
    const at = rowAt(me, rows, address);
    if (at) at.row.hidden = hidden;
    return !!at;
  });
  return found ? { ok: true } : no(NO_CHANNEL);
}

// ---------------------------------------------------------------------------
// Opening and funding
// ---------------------------------------------------------------------------

export interface FundDraft extends Reviewed {
  /** The channel's script, hex. */
  script: string;
  address: string;
  /** What goes into the channel. */
  pay: Amounts;
  fee: bigint;
  /** The signed funding: what is reviewed is what is sent. */
  rawHex: string;
  txid: string;
}

const largestFirst = (a: SignableUtxo, b: SignableUtxo) => (a.valueSats < b.valueSats ? 1 : a.valueSats > b.valueSats ? -1 : 0);

/** A coin as the server described it, against its own transaction: the signature does not cover an
 *  amount, so one said smaller than it is would go to the miners. Throws on a difference. */
async function checked(me: Me, coins: readonly SignableUtxo[], kind: 'evr' | 'asset'): Promise<string[]> {
  const inputs = coins.map((c) => ({ txid: c.txid, vout: c.vout, valueSats: c.valueSats, scriptPubKeyHex: c.scriptPubKeyHex, kind }));
  return verifyInputAmounts(me.client, inputs, me.net.assetMarkerPrefix);
}

/** The wallet's coins of one asset, largest first, as many as hold `amount`. */
async function assetCoins(me: Me, name: string, amount: bigint): Promise<SignableUtxo[]> {
  const all: SignableUtxo[] = [];
  for (const key of me.keys) {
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
  // One that has not moved since it was made lies in another script, which the funding does not sign.
  const onChain = await checked(me, all, 'asset');
  const plain = all.filter((coin, i) => onChain[i] === coin.scriptPubKeyHex).sort(largestFirst);
  const chosen: SignableUtxo[] = [];
  let have = 0n;
  for (const coin of plain) {
    if (have >= amount) break;
    chosen.push(coin);
    have += coin.valueSats;
  }
  return chosen;
}

async function quoteFunding(me: Me, script: Uint8Array, pay: Amounts): Promise<Quoted<FundDraft>> {
  const channel: Channel = { script, net: me.net };
  try {
    const assets: SignableUtxo[] = [];
    for (const [name, amount] of Object.entries(pay.assets)) assets.push(...(await assetCoins(me, name, amount)));
    const plain = [...(await me.ownCoins())].sort(largestFirst);
    // The funding spends all it is given: one coin more until they carry it.
    for (let count = 1; count <= plain.length; count++) {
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
      return { ok: true, draft: { ...reviewed(me), script: bytesToHex(script), address: p2shAddress(script, me.net), pay, fee, rawHex, txid } };
    }
    throw new Error('not-enough');
  } catch (e) {
    return say(e, CHAIN_UNREAD);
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
    script = channelScript({ senderPubkey: me.mine.publicKey, receiverPubkey, timeout: timeoutOfDays(days) });
  } catch (e) {
    return say(e, WORDS['bad-key']);
  }
  return quoteFunding(me, script, pay);
}

/** More money into a channel this wallet pays from. */
export async function quoteFund(address: string, pay: Amounts): Promise<Quoted<FundDraft>> {
  const me = await who();
  if (!me) return no(NOT_OPEN);
  const at = rowAt(me, await readRows(me.rows), address);
  if (!at) return no(NO_CHANNEL);
  if (at.known.role !== 'payer') return no(NOT_PAYER);
  return quoteFunding(me, at.known.channel.script, pay);
}

/** Sends a reviewed funding. The channel is on the phone before the money leaves for it. */
export async function fund(draft: FundDraft): Promise<Done> {
  const svc = liveService();
  if (!svc.allowBroadcast) return no(NOT_ARMED);
  try {
    const me = await who();
    if (!me) return no(NOT_OPEN);
    if (!drawnHere(me, draft) || known(me, draft.script)?.role !== 'payer') return no(OTHER_WALLET, true);
    try {
      await changeRows(me.rows, (rows) => {
        if (rows.some((row) => row.script === draft.script)) return;
        rows.push({ script: draft.script, from: 'here', hidden: false, createdAt: new Date().toISOString(), commitments: [], coins: [] });
      });
    } catch {
      return no(NOT_KEPT);
    }
    return await sent(svc, draft);
  } finally {
    svc.allowBroadcast = false;
  }
}

/** Broadcasts a draft's transaction as a send is: armed, and disarmed after. */
async function sent(svc: LiveWalletService, draft: { rawHex: string; txid: string }): Promise<Done> {
  try {
    return { ok: true, txid: await svc.broadcast(draft.rawHex, draft.txid), note: null };
  } catch (e) {
    return say(e, 'It could not be sent. Nothing left this phone. Try again.');
  }
}
