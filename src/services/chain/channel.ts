// A payment channel, as Magic makes it: coins at the address of a script that the payer and the
// receiver spend together, or the payer alone once a time lock has passed. The payer offers money by
// signing half of a spend of it (a commitment) and handing that over off the chain; the receiver
// completes the newest, best one and broadcasts it. Everything money can be lost by is here: the
// script, the commitment's layout and signatures, what a commitment really pays, the claim and the
// take-back. No screen, no storage, no network: coins come in as read from the chain (readP2shCoins).
// The receiver keeps the commitments that keepCommitments returns. The payer keeps its last one on each
// set of coins: that one gives no less on any of them than those before it on the same.
//
// A payer's signature covers its own input and the one output at the same position (0x83), nothing
// else, and the receiver chooses the rest. So in every commitment made here output i is what is left
// of input i, back to the channel (or a payment to the receiver when nothing is left), what an input
// gives never goes down from one commitment to the next, and what a commitment pays is counted from
// those pairs, never from amounts sent beside it.

import * as secp256k1 from '@noble/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, concatBytes, hexToBytes } from '@noble/hashes/utils';
import { OP_EVR_ASSET, buildTransferAssetScriptFromHash160, decodeAssetScript } from './assetScript';
import type { ChainNetwork } from './chainParams';
import { hash160, p2pkhScript } from './keys';
import {
  SIGHASH_SINGLE_ANYONECANPAY,
  SIGNATURE_PLACEHOLDER,
  p2shAddress,
  p2shAssetScript,
  p2shOutputScript,
  p2shScriptSig,
  signP2shInput,
  signedBytes,
  sumCoins,
  txFromHex,
  verifyP2shSignature,
  type CoinSums,
  type P2shUtxo,
} from './p2sh';
import {
  DUST_THRESHOLD_SATS as DUST,
  pushData,
  serializeSignedTx,
  signP2pkhInput,
  unsignedTx,
  type SignableUtxo,
  type Tx,
  type TxOut,
} from './txBuilder';

/** Sat a byte, Magic's rate, so both lay out the same bytes. The relay floor is 1000. */
export const CHANNEL_FEE_RATE = 1100n;
const RELAY_FEE_RATE = 1000n;
/** What Magic counts for the two signatures and the script of one input of a claim. The most they
 *  take is 2 bytes more, which the rate above the floor covers many times over. */
const CLAIM_INPUT_BYTES = 265;
/** Larger than this and no node relays it: it refuses one of 100,000. */
const MAX_TX_BYTES = 99_999;
const FINAL = 0xffffffff;
const EMPTY = new Uint8Array(0);
const OWN_INPUT_PLACEHOLDER = concatBytes(pushData(SIGNATURE_PLACEHOLDER), pushData(new Uint8Array(33)));
/** What the input of one plain coin adds to a transaction's fee. */
const OWN_INPUT_FEE = CHANNEL_FEE_RATE * BigInt(41 + OWN_INPUT_PLACEHOLDER.length);

export interface Channel {
  /** The redeem script. */
  script: Uint8Array;
  net: ChainNetwork;
  /** The smallest amount each asset moves in, by name, as the chain has it: 10 ** (8 - its
   *  divisions). A node refuses any other amount, so an asset with no step here is not paid in. */
  steps?: AssetSteps;
}

export type AssetSteps = Readonly<Record<string, bigint>>;

/** The step of an asset with so many divisions (0 to 8), as its issue says. */
export function assetStep(divisions: number): bigint {
  if (!Number.isInteger(divisions) || divisions < 0 || divisions > 8) throw new Error('bad-amount');
  return 10n ** BigInt(8 - divisions);
}

export interface ChannelTerms {
  senderPubkey: Uint8Array;
  receiverPubkey: Uint8Array;
  /** What OP_CHECKSEQUENCEVERIFY is given: a count of blocks, or TIME_LOCK | a count of 512 s. */
  timeout: number;
}

/** A coin or asset on the channel's address. `height` is absent until it is confirmed. */
export type ChannelCoin = P2shUtxo;

export interface Commitment {
  partialTxHex: string;
  /** One signature an input, hex, the sighash byte last. */
  senderSigs: string[];
}

/** The same payment under the same signatures: one kept with broken ones does not keep the signed one out. */
export const isSameCommitment = (a: Commitment, b: Commitment) =>
  a.partialTxHex === b.partialTxHex && a.senderSigs.join() === b.senderSigs.join();

/** Sats of the chain's coin, and of each asset by name. */
export type Amounts = CoinSums;

const same = (a: Uint8Array, b: Uint8Array) => bytesToHex(a) === bytesToHex(b);
const outpoint = (x: { txid: string; vout: number }) => `${x.txid}:${x.vout}`;
const sum = (values: bigint[]) => values.reduce((a, b) => a + b, 0n);
const addressScript = (publicKey: Uint8Array) => p2pkhScript(hash160(publicKey));

// ---------------------------------------------------------------------------
// The script
// ---------------------------------------------------------------------------

const TIME_LOCK = 0x400000;
const MAX_UNITS = 0xffff;

/** A time lock of so many minutes, as Magic's record gives it. */
export function timeoutOfMinutes(minutes: number): number {
  const units = Math.ceil((minutes * 60) / 512);
  if (!(units >= 1 && units <= MAX_UNITS)) throw new Error('bad-timeout');
  return TIME_LOCK | units;
}

/** A time lock of so many days (Magic's screen offers 1 to 388). */
export function timeoutOfDays(days: number): number {
  if (!Number.isInteger(days)) throw new Error('bad-timeout');
  return timeoutOfMinutes(days * 1440);
}

/** How long the lock runs, from each coin's own confirmation. */
export function timeoutLength(timeout: number): { seconds: number } | { blocks: number } {
  return timeout & TIME_LOCK ? { seconds: (timeout & MAX_UNITS) * 512 } : { blocks: timeout };
}

export function channelScript({ senderPubkey, receiverPubkey, timeout }: ChannelTerms): Uint8Array {
  for (const key of [senderPubkey, receiverPubkey]) {
    // A mistyped key would lock the money to nobody.
    try {
      if (key.length !== 33) throw new Error();
      secp256k1.ProjectivePoint.fromHex(key).assertValidity();
    } catch {
      throw new Error('bad-key');
    }
  }
  if (same(senderPubkey, receiverPubkey)) throw new Error('bad-key');
  const units = timeout & ~TIME_LOCK;
  if (!Number.isInteger(timeout) || units < 1 || units > MAX_UNITS) throw new Error('bad-timeout');

  const number: number[] = [];
  for (let v = timeout; v > 0; v >>= 8) number.push(v & 0xff);
  if (number[number.length - 1] & 0x80) number.push(0);
  const lock = timeout <= 16 ? [0x50 + timeout] : [number.length, ...number];
  const key = (k: Uint8Array) => pushData(k);
  return concatBytes(
    Uint8Array.of(0x63, 0x52), // IF 2
    key(senderPubkey),
    key(receiverPubkey),
    Uint8Array.of(0x52, 0xae, 0x67, ...lock, 0xb2, 0x75), // 2 CHECKMULTISIG ELSE t CSV DROP
    key(senderPubkey),
    Uint8Array.of(0xac, 0x68), // CHECKSIG ENDIF
  );
}

/** The terms of a channel script, or null when it is not exactly one. */
export function readChannelScript(script: Uint8Array): ChannelTerms | null {
  const op = script[73];
  if (op === undefined) return null;
  let timeout = op - 0x50;
  if (op <= 4) timeout = [...script.slice(74, 74 + op)].reduce((n, byte, i) => n + byte * 256 ** i, 0);
  const terms = { senderPubkey: script.slice(3, 36), receiverPubkey: script.slice(37, 70), timeout };
  try {
    // Every byte is the one these terms give, the payer's second key included.
    return same(channelScript(terms), script) ? terms : null;
  } catch {
    return null;
  }
}

function termsOf(channel: Pick<Channel, 'script'>): ChannelTerms {
  const terms = readChannelScript(channel.script);
  if (!terms) throw new Error('not-a-channel');
  return terms;
}

// ---------------------------------------------------------------------------
// Outputs
// ---------------------------------------------------------------------------

/** The output that pays `amount` of the coin, or of `asset`, behind the lock of `script`. */
function paysTo(lock: 'channel' | Uint8Array, channel: Channel, amount: bigint, asset?: string): TxOut {
  if (asset === undefined) {
    return { valueSats: amount, scriptPubKey: lock === 'channel' ? p2shOutputScript(channel.script) : addressScript(lock) };
  }
  const script =
    lock === 'channel'
      ? p2shAssetScript(channel.script, asset, amount, channel.net)
      : buildTransferAssetScriptFromHash160(hash160(lock), asset, amount, channel.net.assetMarkerPrefix);
  return { valueSats: 0n, scriptPubKey: script };
}

interface ReadOutput {
  to: 'channel' | 'receiver' | 'other';
  asset?: string;
  amount: bigint;
}

/** What an output pays and to whom; null for any form but a plain payment or asset transfer. */
function readOutput(channel: Channel, terms: ChannelTerms, out: TxOut): ReadOutput | null {
  const s = out.scriptPubKey;
  const p2sh = s[0] === 0xa9 && s[1] === 0x14 && s[22] === 0x87;
  const p2pkh = s[0] === 0x76 && s[1] === 0xa9 && s[2] === 0x14 && s[23] === 0x88 && s[24] === 0xac;
  if (!p2sh && !p2pkh) return null;
  const lock = s.slice(0, p2sh ? 23 : 25);
  const to = same(lock, p2shOutputScript(channel.script))
    ? 'channel'
    : same(lock, addressScript(terms.receiverPubkey))
      ? 'receiver'
      : 'other';
  if (s.length === lock.length) return { to, amount: out.valueSats };

  if (channel.net.assetMarkerPrefix !== 'evr' || out.valueSats !== 0n) return null;
  const blank = new Uint8Array(20);
  const tail = s.slice(lock.length);
  const decoded = decodeAssetScript(concatBytes(p2pkhScript(blank), tail));
  if (!decoded) return null;
  const { name, amount } = decoded.transfer;
  try {
    // A plain transfer and nothing after it, or it is not what this pays.
    if (!same(buildTransferAssetScriptFromHash160(blank, name, amount).slice(25), tail)) return null;
  } catch {
    return null;
  }
  return { to, asset: name, amount };
}

/** What input `coin` gives away when output `out` is the one signed with it. */
function given(channel: Channel, terms: ChannelTerms, coin: ChannelCoin, out: TxOut): bigint {
  const read = readOutput(channel, terms, out);
  const back = read?.to === 'channel' && read.asset === coin.assetName ? read.amount : 0n;
  return back < coin.valueSats ? coin.valueSats - back : 0n;
}

/** Whether an amount is one a node lets this asset move in. The coin moves in any. */
function onStep(channel: Channel, { asset, amount }: { asset?: string; amount: bigint }): boolean {
  if (asset === undefined) return true;
  const step = Object.hasOwn(channel.steps ?? {}, asset) ? channel.steps![asset] : 0n;
  return step > 0n && amount % step === 0n;
}

const total = (entries: { asset?: string; amount: bigint }[]): Amounts =>
  sumCoins(entries.map(({ asset, amount }) => ({ assetName: asset, valueSats: amount })));

// ---------------------------------------------------------------------------
// Signatures
// ---------------------------------------------------------------------------

function payerSigned(channel: Pick<Channel, 'script'>, terms: ChannelTerms, tx: Tx, index: number, signatureHex = ''): boolean {
  if (!/^(?:[0-9a-f]{2})+$/i.test(signatureHex)) return false;
  const signature = hexToBytes(signatureHex);
  return verifyP2shSignature(tx, index, channel.script, signature, terms.senderPubkey, SIGHASH_SINGLE_ANYONECANPAY);
}

/** What was found of the payer's signatures on each commitment asked of, for as long as the app runs: one can spend more
 *  than a hundred coins, whose signatures take a phone a second and more, and every draw asks. That is of the script, the
 *  transaction and the signatures and of nothing else, so it is kept by all of them, whole: with one byte another it is
 *  another commitment. */
const found = new Map<string, boolean>();
const foundUnder = ({ script }: Pick<Channel, 'script'>, { partialTxHex, senderSigs }: Commitment) =>
  bytesToHex(sha256(JSON.stringify([bytesToHex(script), partialTxHex, senderSigs])));

/** Checks the payer's signatures on a commitment ahead of what asks of them (keepCommitments, bestCommitment), so that it
 *  has none to check: `pause` is awaited before each. Where that throws, nothing is found of the commitment. */
export async function checkSignatures(channel: Pick<Channel, 'script'>, commitment: Commitment, pause: () => Promise<void>): Promise<void> {
  let terms: ChannelTerms;
  let tx: Tx;
  let under: string;
  const senderSigs = [...(commitment.senderSigs ?? [])];
  try {
    terms = termsOf(channel);
    tx = unverifiedTx({ ...commitment, senderSigs });
    under = foundUnder(channel, { ...commitment, senderSigs });
  } catch {
    // No signature is looked at of one like this.
    return;
  }
  if (found.has(under)) return;
  let isSigned = true;
  for (let i = 0; isSigned && i < tx.inputs.length; i++) {
    await pause();
    isSigned = payerSigned(channel, terms, tx, i, senderSigs[i]);
  }
  found.set(under, isSigned);
}

/** The transaction of a commitment, in the form a claim of it is relayed and mined at once, with a signature given for
 *  each input. Throws otherwise. Whether they are the payer's it does not say. */
function unverifiedTx(commitment: Commitment): Tx {
  let tx: Tx;
  try {
    tx = txFromHex(commitment.partialTxHex);
  } catch {
    throw new Error('unreadable');
  }
  // A locktime or a sequence of the payer's choosing could hold the claim back past the take-back.
  const final = tx.inputs.every((input) => input.sequence === FINAL);
  if (tx.version !== 2 || tx.locktime !== 0 || !final || tx.inputs.length === 0) throw new Error('unreadable');
  if (new Set(tx.inputs.map(outpoint)).size !== tx.inputs.length) throw new Error('unreadable');
  if (tx.outputs.length < tx.inputs.length) throw new Error('no-output-for-input');
  if (commitment.senderSigs.length !== tx.inputs.length) throw new Error('bad-signature');
  return tx;
}

/** A commitment whose every input the payer signed over its own output (unverifiedTx). Throws otherwise. Says nothing of the
 *  coins it spends. */
function verifiedTx(channel: Pick<Channel, 'script'>, commitment: Commitment): Tx {
  const terms = termsOf(channel);
  const tx = unverifiedTx(commitment);
  const under = foundUnder(channel, commitment);
  if (!found.has(under)) found.set(under, tx.inputs.every((_, i) => payerSigned(channel, terms, tx, i, commitment.senderSigs[i])));
  if (!found.get(under)) throw new Error('bad-signature');
  return tx;
}

/** Whether the payer of the channel `script` signed `commitment`, every input of it. */
export function signedByPayer(script: Uint8Array, commitment: Commitment): boolean {
  try {
    verifiedTx({ script }, commitment);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// What an incoming commitment pays
// ---------------------------------------------------------------------------

export interface CommitmentRead {
  /** What claiming it adds to the receiver: the coin after the fee, below zero when the fee is the
   *  receiver's to pay. */
  paid: Amounts;
  /** What it lets the receiver take, fee included. */
  gives: Amounts;
  /** Coin the receiver must bring to claim it; 0n for none. */
  needsCoin: bigint;
  /** Whether every coin it spends is confirmed. Until then the payer may still take them back. */
  confirmed: boolean;
}

/**
 * The claim of a verified commitment, short of signatures and of any coin the receiver adds. Its
 * outputs are the commitment's as written when they account for everything and pay a fee a node
 * takes. Otherwise: the outputs signed with the inputs, whatever else returns to the channel, and all
 * that is left in one payment each to the receiver.
 */
function planClaim(channel: Channel, tx: Tx, coins: readonly ChannelCoin[]) {
  const terms = termsOf(channel);
  const byOutpoint = new Map(coins.map((coin) => [outpoint(coin), coin]));
  const spent = tx.inputs.map((input) => {
    const coin = byOutpoint.get(outpoint(input));
    if (!coin) throw new Error('input-not-unspent');
    return coin;
  });
  const n = spent.length;
  const reads = tx.outputs.map((out, i) => {
    const read = readOutput(channel, terms, out);
    if (!read) throw new Error('unknown-output');
    // No node takes a claim that moves a fraction of an asset's step.
    if (!onStep(channel, read)) throw new Error('bad-amount');
    const dust = read.asset === undefined && read.amount < DUST;
    if (dust && i < n) throw new Error('dust');
    return { ...read, out, dust, signed: i < n };
  });
  const inputs = sumCoins(spent);
  const toReceiver = (entries: ReadOutput[]) => total(entries.filter((r) => r.to === 'receiver'));
  const read = (paid: Amounts, needsCoin: bigint): CommitmentRead => ({
    paid,
    gives: total(spent.map((c, i) => ({ asset: c.assetName, amount: given(channel, terms, c, tx.outputs[i]) }))),
    needsCoin,
    confirmed: spent.every((c) => (c.height ?? 0) > 0),
  });

  const scriptSig = p2shScriptSig(
    [EMPTY, SIGNATURE_PLACEHOLDER, SIGNATURE_PLACEHOLDER, Uint8Array.of(1)],
    channel.script,
  );
  /** The claim's size with these outputs and `own` of the receiver's coins added. */
  const sizeOf = (outs: TxOut[], own = 0): bigint => {
    const added = Array.from({ length: own }, (_, i) => ({ txid: '00'.repeat(32), vout: i }));
    const shape = unsignedTx([...tx.inputs, ...added], outs);
    const size = signedBytes(shape, [...tx.inputs.map(() => scriptSig), ...added.map(() => OWN_INPUT_PLACEHOLDER)]);
    if (size > MAX_TX_BYTES) throw new Error('too-big');
    return BigInt(size);
  };

  const written = total(reads);
  const exact = Object.keys({ ...inputs.assets, ...written.assets }).every((a) => written.assets[a] === inputs.assets[a]);
  if (exact && !reads.some((r) => r.dust)) {
    const fee = inputs.coin - written.coin;
    const size = sizeOf(tx.outputs);
    // Enough to be relayed, and not over by more than the payer's estimate of the size may run (a few
    // bytes an input) and an output of its own would cost.
    const slack = CHANNEL_FEE_RATE * BigInt(40 + 8 * n);
    if (fee >= size * RELAY_FEE_RATE && fee - size * CHANNEL_FEE_RATE < slack) {
      const fund = (_own: readonly SignableUtxo[]) => ({ added: [] as SignableUtxo[], fee, change: 0n });
      return { terms, outs: tx.outputs, fund, read: read(toReceiver(reads), 0n) };
    }
  }

  // Past the inputs nothing is signed: a payment to the receiver is made anew, and a dust return
  // could not be on the chain anyway.
  const kept = reads.filter((r) => r.signed || (r.to !== 'receiver' && !r.dust));
  const held = total(kept);
  const outs = kept.map((k) => k.out);
  for (const [name, amount] of Object.entries(held.assets)) {
    if (amount > (inputs.assets[name] ?? 0n)) throw new Error('costs-me');
  }
  const receiver: ReadOutput[] = kept.filter((k) => k.to === 'receiver');
  for (const [name, amount] of Object.entries(inputs.assets)) {
    const left = amount - (held.assets[name] ?? 0n);
    if (left === 0n) continue;
    outs.push(paysTo(terms.receiverPubkey, channel, left, name));
    receiver.push({ to: 'receiver', asset: name, amount: left });
  }
  const excess = inputs.coin - held.coin;
  if (excess < 0n) throw new Error('costs-me');

  const feeWith = (own: number, change: boolean) =>
    CHANNEL_FEE_RATE * sizeOf(change ? [...outs, paysTo(terms.receiverPubkey, channel, 0n)] : outs, own);
  let fee = feeWith(0, true);
  if (excess - fee < DUST) fee = excess >= feeWith(0, false) ? excess : feeWith(1, true);
  const paid = total(receiver);
  paid.coin += excess - fee;
  const afterAsset = spent.some((c) => c.assetName !== undefined);
  const fund = (own: readonly SignableUtxo[]) => {
    // The payer's signatures hold the channel's inputs where they are, so the receiver's own come after them.
    const passing = afterAsset ? own.filter((u) => passesAfterAsset(u.publicKey)) : own;
    try {
      return topUp(passing, excess, feeWith);
    } catch (err) {
      // All of them would do: it is the keys they are under that will not.
      if (passing.length < own.length && topUp(own, excess, feeWith)) throw new Error('need-other-coin');
      throw err;
    }
  };
  return { terms, outs, fund, read: read(paid, fee > excess ? fee - excess : 0n) };
}

export interface Incoming {
  commitment: Commitment;
  /** The address the commitment (or the record kept) says it is for. */
  address: string;
  /** The receiver's own channel key: a channel to any other pays this wallet nothing. */
  receiverPubkey: Uint8Array;
  /** The unspent coins of the channel, as the chain has them. */
  coins: readonly ChannelCoin[];
}

function incomingClaim(channel: Channel, { commitment, address, receiverPubkey, coins }: Incoming) {
  const ours = same(termsOf(channel).receiverPubkey, receiverPubkey) && p2shAddress(channel.script, channel.net) === address;
  if (!ours) throw new Error('not-my-channel');
  const tx = verifiedTx(channel, commitment);
  return { tx, plan: planClaim(channel, tx, coins) };
}

/** What a commitment really pays, from its transaction and the chain's coins alone. Throws when it
 *  pays nothing: not this wallet's channel, a signature missing, a coin gone, a claim no node takes. */
export function readCommitment(channel: Channel, incoming: Incoming): CommitmentRead {
  return incomingClaim(channel, incoming).plan.read;
}

/** Whether `next` pays no less than `current`: of every asset, and of the coin (a few sats of a
 *  bigger claim's fee aside, when it gives more of an asset and no less coin). */
export function paysNoLess(next: CommitmentRead, current: CommitmentRead): boolean {
  const of = (amounts: Amounts, name: string) => amounts.assets[name] ?? 0n;
  const names = Object.keys({ ...current.paid.assets, ...next.paid.assets });
  if (names.some((name) => of(next.paid, name) < of(current.paid, name))) return false;
  if (next.paid.coin >= current.paid.coin) return true;
  return next.gives.coin >= current.gives.coin && names.some((name) => of(next.paid, name) > of(current.paid, name));
}

/** What a commitment is weighed by against others: the coins it spends, and what it pays where that can be read. */
export interface Weighed {
  inputs: ReadonlySet<string>;
  read?: CommitmentRead;
}

/** `coins` is every coin of the channel ever read, spent or not. One the payer did not sign spends nothing here. */
export function weigh(channel: Channel, commitment: Commitment, coins: readonly ChannelCoin[]): Weighed {
  let inputs: ReadonlySet<string> = new Set();
  try {
    const tx = verifiedTx(channel, commitment);
    inputs = new Set(tx.inputs.map(outpoint));
    return { inputs, read: planClaim(channel, tx, coins).read };
  } catch {
    return { inputs };
  }
}

/**
 * The commitments to keep once `incoming` arrives, newest first. One is let go only for another
 * that spends no coin it does not and pays no less, so whatever a server says of a coin today, the
 * best claim is still here. `coins` is every coin of the channel ever read, spent or not; a
 * commitment spending one that is not among them is kept. Who has weighed them with those coins
 * already says so by `weighs`.
 */
export function keepCommitments(
  channel: Channel,
  kept: readonly Commitment[],
  incoming: Commitment,
  coins: readonly ChannelCoin[],
  weighs: (commitment: Commitment) => Weighed = (commitment) => weigh(channel, commitment, coins),
): Commitment[] {
  verifiedTx(channel, incoming);
  const worth = (commitment: Commitment) => ({ commitment, ...weighs(commitment) });
  type Worth = ReturnType<typeof worth>;
  // One that cannot be read covers nothing.
  const covers = (a: Worth, b: Worth) =>
    !!a.read && !!b.read && [...a.inputs].every((input) => b.inputs.has(input)) && paysNoLess(a.read, b.read);

  let result: Worth[] = [];
  for (const next of [incoming, ...kept].map(worth)) {
    if (result.some((r) => r.commitment.partialTxHex === next.commitment.partialTxHex || covers(r, next))) continue;
    result = [...result.filter((r) => !covers(next, r)), next];
  }
  return result.map((r) => r.commitment);
}

export interface Best {
  commitment: Commitment;
  read: CommitmentRead;
}

/** Of the commitments that can be claimed (newest first), the one to claim now; null for none. A newer one
 *  takes an older one's place only by paying no less. */
export function bestOf(readable: readonly Best[]): Best | null {
  return readable.reduceRight<Best | null>((best, each) => (!best || paysNoLess(each.read, best.read) ? each : best), null);
}

/** Of the commitments kept (newest first), the one to claim now; null when none pays. */
export function bestCommitment(channel: Channel, kept: readonly Commitment[], incoming: Omit<Incoming, 'commitment'>): Best | null {
  return bestOf(
    kept.flatMap((commitment) => {
      try {
        return [{ commitment, read: readCommitment(channel, { ...incoming, commitment }) }];
      } catch {
        return [];
      }
    }),
  );
}

// ---------------------------------------------------------------------------
// Paying
// ---------------------------------------------------------------------------

/** The most each coin was ever offered by, over every commitment known that the payer signed. */
function floors(channel: Channel, known: readonly Commitment[], coins: readonly ChannelCoin[]) {
  const terms = termsOf(channel);
  const byOutpoint = new Map(coins.map((coin) => [outpoint(coin), coin]));
  const floor = new Map<string, bigint>();
  for (const { partialTxHex, senderSigs } of known) {
    let tx: Tx;
    try {
      tx = txFromHex(partialTxHex);
    } catch {
      continue;
    }
    tx.inputs.forEach((input, i) => {
      const coin = byOutpoint.get(outpoint(input));
      // Only the payer can have signed it, so anything else here binds nobody.
      if (!coin || !tx.outputs[i] || !payerSigned(channel, terms, tx, i, senderSigs[i])) return;
      const gives = given(channel, terms, coin, tx.outputs[i]);
      if (gives > (floor.get(outpoint(coin)) ?? 0n)) floor.set(outpoint(coin), gives);
    });
  }
  return floor;
}

/** The most the receiver can take of the unspent coins with all the commitments known, a Magic one
 *  included: what is offered, the fee share with it. */
export function offered(channel: Channel, known: readonly Commitment[], coins: readonly ChannelCoin[]): Amounts {
  const floor = floors(channel, known, coins);
  return total(coins.map((c) => ({ asset: c.assetName, amount: floor.get(outpoint(c)) ?? 0n })));
}

export interface Payment {
  /** The unspent coins of the channel, as the chain has them. */
  coins: readonly ChannelCoin[];
  /** The commitments signed or seen for this channel, wherever they were made. One may be left out only
   *  where a later one on the same coins is here. */
  known: readonly Commitment[];
  /** What the receiver is to get in all, not what is added to the last offer. */
  pay: Amounts;
  senderKey: Uint8Array;
}

export interface SignedPayment {
  commitment: Commitment;
  /** What its outputs pay the receiver: at least what was asked, more where an earlier commitment
   *  already gave more. */
  paid: Amounts;
  /** Taken from the channel's coin for the claim; 0n when it has none. */
  fee: bigint;
}

/** Of what there is not enough: the coin, or the asset named. */
export interface Short {
  asset?: string;
  /** What was asked for, the fee not in it. */
  needs: bigint;
  /** The fee on top of it, of the coin, where it was worked out. */
  fee?: bigint;
  have: bigint;
}

export class NotEnoughError extends Error {
  /** `reason` is 'need-coin' where the coin that is short is the wallet's own, for a fee. */
  constructor(readonly short: Short, reason: 'not-enough' | 'need-coin' = 'not-enough') {
    super(reason);
  }
}

interface Slot {
  coin: ChannelCoin;
  gives: bigint;
}

/** Coin inputs first, then each asset's, in a fixed order. */
function inOrder(coins: readonly ChannelCoin[]): ChannelCoin[] {
  const key = (c: ChannelCoin) => `${c.assetName === undefined ? 0 : 1}:${c.assetName ?? ''}:${c.txid}:${String(c.vout).padStart(10, '0')}`;
  return [...coins].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

/** The outputs of a commitment whose claim costs `fee`: output i what is left of input i, or a
 *  payment to the receiver when nothing is, then what remains to pay. `all` gives every coin. */
function layout(channel: Channel, payment: Omit<Payment, 'senderKey'>, floor: Map<string, bigint>, fee: bigint, all: boolean) {
  const terms = termsOf(channel);
  const slots: Slot[] = inOrder(payment.coins).map((coin) => ({ coin, gives: floor.get(outpoint(coin)) ?? 0n }));
  const outs: (TxOut | undefined)[] = slots.map(() => undefined);
  const owed = new Map<string | undefined, bigint>();

  const asked = total([{ amount: payment.pay.coin }, ...Object.entries(payment.pay.assets).map(([asset, amount]) => ({ asset, amount }))]);
  const names = new Set([undefined, ...slots.map((s) => s.coin.assetName), ...Object.keys(asked.assets)]);
  let short = false;
  for (const name of names) {
    const group = slots.filter((s) => s.coin.assetName === name);
    const isCoin = name === undefined;
    const pay = isCoin ? asked.coin : (asked.assets[name] ?? 0n);
    const have = sum(group.map((s) => s.coin.valueSats));
    let want = pay + (isCoin && group.length ? fee : 0n);
    if (isCoin && all) want = have;
    if (want > have) {
      if (!isCoin || pay > have || group.length === 0) throw new NotEnoughError({ asset: name, needs: pay, have });
      // Short only for the fee. With no coin payment asked, the receiver brings the rest of it.
      short = pay > 0n;
      want = have;
    }
    let extra = want - sum(group.map((s) => s.gives));
    for (const slot of group) {
      const room = slot.coin.valueSats - slot.gives;
      const add = extra < room ? extra : room;
      if (add > 0n) {
        slot.gives += add;
        extra -= add;
      }
      // What would be left is too small to be on the chain.
      const left = slot.coin.valueSats - slot.gives;
      if (isCoin && left > 0n && left < DUST) slot.gives = slot.coin.valueSats;
    }
    const gives = sum(group.map((s) => s.gives));
    const cost = isCoin && group.length ? fee : 0n;
    owed.set(name, gives > cost ? gives - cost : 0n);
  }

  const receiver = (amount: bigint, asset?: string) => paysTo(terms.receiverPubkey, channel, amount, asset);
  slots.forEach(({ coin, gives }, i) => {
    if (gives < coin.valueSats) outs[i] = paysTo('channel', channel, coin.valueSats - gives, coin.assetName);
  });
  // An asset input taken whole pays the receiver its own amount, a whole number of the asset's units.
  slots.forEach(({ coin }, i) => {
    if (outs[i] || coin.assetName === undefined) return;
    outs[i] = receiver(coin.valueSats, coin.assetName);
    owed.set(coin.assetName, owed.get(coin.assetName)! - coin.valueSats);
  });
  // The coin inputs taken whole share the coin payment, none of them as dust.
  const whole = slots.flatMap((_, i) => (outs[i] ? [] : [i]));
  let coin = owed.get(undefined) ?? 0n;
  if (coin >= DUST * BigInt(whole.length)) {
    whole.forEach((at, j) => {
      const most = coin - DUST * BigInt(whole.length - 1 - j);
      let amount = slots[at].coin.valueSats < most ? slots[at].coin.valueSats : most;
      if (j === whole.length - 1 && coin - amount < DUST) amount = coin;
      outs[at] = receiver(amount);
      coin -= amount;
    });
  } else {
    // No coin payment to put there (the fee took it all): an asset payment goes there instead.
    for (const at of whole) {
      const [name, amount] = [...owed].find(([asset, left]) => asset !== undefined && left > 0n) ?? [];
      if (name === undefined || amount === undefined) throw new Error('cannot-lay-out');
      outs[at] = receiver(amount, name);
      owed.set(name, 0n);
    }
  }
  const rest = outs as TxOut[];
  if (coin >= DUST) rest.push(receiver(coin));
  for (const [name, left] of owed) {
    if (name !== undefined && left > 0n) rest.push(receiver(left, name));
  }
  return { tx: unsignedTx(slots.map((s) => s.coin), rest), coinInputs: slots.some((s) => s.coin.assetName === undefined), short };
}

/** A layout and the fee it was laid out for, which its own claim's size asks. */
function withFee(channel: Channel, payment: Omit<Payment, 'senderKey'>, floor: Map<string, bigint>, all: boolean) {
  let fee = 0n;
  let built = layout(channel, payment, floor, fee, all);
  // As Magic does: the fee moves outputs, which moves the size, so a few passes.
  for (let pass = 0; pass < 3 && built.coinInputs && !built.short; pass++) {
    const size = serializeSignedTx(built.tx).virtualSize + CLAIM_INPUT_BYTES * built.tx.inputs.length;
    const needed = BigInt(size) * CHANNEL_FEE_RATE;
    if (needed <= fee) break;
    fee = needed;
    built = layout(channel, payment, floor, fee, all);
  }
  return { ...built, fee: built.coinInputs ? fee : 0n };
}

/** The transaction of a payment, unsigned, with what it pays the receiver and its fee. */
function laidOut(channel: Channel, payment: Omit<Payment, 'senderKey'>) {
  const terms = termsOf(channel);
  const { pay, coins } = payment;
  const amounts = [pay.coin, ...Object.values(pay.assets)];
  if (amounts.some((a) => a < 0n) || amounts.every((a) => a === 0n)) throw new Error('nothing-to-pay');
  if (pay.coin > 0n && pay.coin < DUST) throw new Error('too-small');
  if (coins.length === 0 || new Set(coins.map(outpoint)).size !== coins.length) throw new Error('not-enough');

  const floor = floors(channel, payment.known, coins);
  let built = withFee(channel, payment, floor, false);
  // What is left would not carry the fee of a claim that returns it: give every coin, whose claim is
  // smaller, if that pays what was asked.
  if (built.short) built = withFee(channel, payment, floor, true);
  const { tx, fee } = built;
  const reads = tx.outputs.map((out) => readOutput(channel, terms, out)!);
  if (reads.some((r) => (r.asset === undefined ? r.amount < DUST : r.amount <= 0n))) throw new Error('dust');
  // A commitment off an asset's step could never be claimed.
  if (reads.some((r) => !onStep(channel, r))) throw new Error('bad-amount');
  const paid = total(reads.filter((r) => r.to === 'receiver'));
  if (paid.coin < pay.coin) {
    throw new NotEnoughError({ needs: pay.coin, fee, have: sum(coins.filter((c) => c.assetName === undefined).map((c) => c.valueSats)) });
  }
  return { tx, paid, fee };
}

/** What signCommitment would pay the receiver for this, the fee, and the transaction it would sign,
 *  without signing anything: more than was asked where a commitment already known gave more. */
export function quoteCommitment(
  channel: Channel,
  payment: Omit<Payment, 'senderKey'>,
): Omit<SignedPayment, 'commitment'> & Pick<Commitment, 'partialTxHex'> {
  const { tx, paid, fee } = laidOut(channel, payment);
  return { paid, fee, partialTxHex: serializeSignedTx(tx).rawHex };
}

/** Lays out and signs the payer's half of a payment. */
export function signCommitment(channel: Channel, payment: Payment): SignedPayment {
  if (!same(secp256k1.getPublicKey(payment.senderKey, true), termsOf(channel).senderPubkey)) throw new Error('not-my-channel');
  const { tx, paid, fee } = laidOut(channel, payment);
  // signP2shInput refuses an input with no output at its index, where a signature would be good for
  // any spend of the payer's coins.
  const senderSigs = tx.inputs.map((_, i) =>
    bytesToHex(signP2shInput(tx, i, channel.script, payment.senderKey, SIGHASH_SINGLE_ANYONECANPAY)),
  );
  return { commitment: { partialTxHex: serializeSignedTx(tx).rawHex, senderSigs }, paid, fee };
}

// ---------------------------------------------------------------------------
// Claiming, taking back, funding
// ---------------------------------------------------------------------------

export interface BuiltChannelTx {
  rawHex: string;
  txid: string;
  fee: bigint;
}

/** The signature checks in `script`, counted as a node counts them in one (CScript::GetSigOpCount, accurate): up to
 *  a push that runs past the end, or the opcode of an asset, behind which it reads all as data. */
export function sigChecks(script: Uint8Array): number {
  let count = 0;
  let last = 0xff;
  for (let i = 0; i < script.length; ) {
    const op = script[i++];
    if (op === OP_EVR_ASSET) break;
    if (op <= 0x4e) {
      // A push of so many bytes, or one whose length comes in the next 1, 2 or 4.
      const width = op < 0x4c ? 0 : 1 << (op - 0x4c);
      if (i + width > script.length) break;
      const size = width ? script.slice(i, i + width).reduce((n, byte, at) => n + byte * 256 ** at, 0) : op;
      i += width + size;
      if (i > script.length) break;
    } else if (op === 0xac || op === 0xad) {
      count++;
    } else if (op === 0xae || op === 0xaf) {
      count += last >= 0x51 && last <= 0x60 ? last - 0x50 : 20;
    }
    last = op;
  }
  return count;
}

/** Whether Evrmore's node passes on a plain coin of this key spent after an asset of a script address. It takes that
 *  input for one of a script too (1.1.0, AreInputsStandard: `scriptType` keeps what the asset left in it), reads the
 *  key as the script, and refuses over 15 signature checks: 3 keys in 100. Before the asset, any key passes. */
export const passesAfterAsset = (publicKey: Uint8Array) => sigChecks(publicKey) <= 15;

/** The plain coins of one key, which may be added for a fee: an asset spent as one would be lost. */
function plainCoins(own: readonly SignableUtxo[]): SignableUtxo[] {
  for (const u of own) {
    if (u.scriptPubKeyHex !== bytesToHex(addressScript(u.publicKey))) throw new Error('bad-coin');
  }
  return [...own].sort((a, b) => (a.valueSats < b.valueSats ? 1 : a.valueSats > b.valueSats ? -1 : 0));
}

/** As many of `own`, largest first, as it takes to pay what `excess` does not, with their change. */
function topUp(
  own: readonly SignableUtxo[],
  excess: bigint,
  feeWith: (own: number, change: boolean) => bigint,
): { added: SignableUtxo[]; fee: bigint; change: bigint } {
  const sorted = plainCoins(own);
  for (let count = 0; count <= sorted.length; count++) {
    const added = sorted.slice(0, count);
    const have = excess + sum(added.map((u) => u.valueSats));
    const withChange = feeWith(count, true);
    if (have - withChange >= DUST) return { added, fee: withChange, change: have - withChange };
    if (have >= feeWith(count, false)) return { added, fee: have, change: 0n };
  }
  // With all of them in it; with none, with the one it takes at least.
  const fee = feeWith(sorted.length, true) - excess + (sorted.length > 0 ? 0n : OWN_INPUT_FEE);
  throw new NotEnoughError({ needs: 0n, fee, have: sum(sorted.map((u) => u.valueSats)) }, 'need-coin');
}

function signOwn(tx: Tx, from: number, added: readonly SignableUtxo[]) {
  added.forEach((u, i) => {
    tx.inputs[from + i].scriptSig = signP2pkhInput(tx, from + i, hexToBytes(u.scriptPubKeyHex), u.privateKey, u.publicKey);
  });
}

function built(tx: Tx, fee: bigint): BuiltChannelTx {
  const { rawHex, txid } = serializeSignedTx(tx);
  return { rawHex, txid, fee };
}

/** Completes a commitment: the receiver's signature beside the payer's on every channel input, and
 *  the receiver's own coins (`own`) only where the commitment left too little for the fee. */
export function buildClaim(
  channel: Channel,
  claim: Omit<Incoming, 'receiverPubkey'> & { receiverKey: Uint8Array; own?: readonly SignableUtxo[] },
): BuiltChannelTx & { read: CommitmentRead } {
  const receiverPubkey = secp256k1.getPublicKey(claim.receiverKey, true);
  const { tx: offer, plan } = incomingClaim(channel, { ...claim, receiverPubkey });
  const { added, fee, change } = plan.fund(claim.own ?? []);
  const outs = change > 0n ? [...plan.outs, paysTo(receiverPubkey, channel, change)] : plan.outs;
  const tx = unsignedTx([...offer.inputs, ...added], outs);
  offer.inputs.forEach((_, i) => {
    const mine = signP2shInput(tx, i, channel.script, claim.receiverKey);
    const theirs = hexToBytes(claim.commitment.senderSigs[i]);
    tx.inputs[i].scriptSig = p2shScriptSig([EMPTY, theirs, mine, Uint8Array.of(1)], channel.script);
  });
  signOwn(tx, offer.inputs.length, added);
  return { ...built(tx, fee), read: plan.read };
}

/**
 * When the payer can first take a coin back, the earliest over `since`: for each confirmed coin its
 * height (a lock in blocks) or the median time of the block before it (a lock in time). A claim has
 * to be on the chain before that: the OLDEST coin's lock ends first. Null with no confirmed coin.
 */
export function claimDeadline(channel: Channel, since: readonly number[]): number | null {
  const length = timeoutLength(termsOf(channel).timeout);
  if (since.length === 0) return null;
  // A lock of N blocks is over for the block after the tip once the tip is N - 1 past the coin's.
  return Math.min(...since) + ('seconds' in length ? length.seconds : length.blocks - 1);
}

/** The coins whose lock has passed at `tip`: its median time, or its height for a lock in blocks. */
export function maturedCoins<T extends { since?: number }>(channel: Channel, coins: readonly T[], tip: number): T[] {
  return coins.filter((coin) => coin.since !== undefined && claimDeadline(channel, [coin.since])! <= tip);
}

/** A take-back of `coins` in their order, unsigned: an output for each asset, and the bytes it will be with `own`
 *  coins of the wallet in front and, with `change`, an output for what is left of the coin. */
function reclaimOf(channel: Channel, coins: readonly ChannelCoin[]) {
  const { senderPubkey, timeout } = termsOf(channel);
  const held = sumCoins(coins);
  const outs = Object.entries(held.assets).map(([name, amount]) => paysTo(senderPubkey, channel, amount, name));
  const locked = coins.map((c) => ({ txid: c.txid, vout: c.vout, sequence: timeout }));
  const placeholder = p2shScriptSig([SIGNATURE_PLACEHOLDER, EMPTY], channel.script);
  const bytesWith = (own: number, change: boolean): number => {
    const added = Array.from({ length: own }, (_, i) => ({ txid: '00'.repeat(32), vout: i }));
    const back = change ? [paysTo(senderPubkey, channel, 0n)] : [];
    const sigs = [...added.map(() => OWN_INPUT_PLACEHOLDER), ...locked.map(() => placeholder)];
    return signedBytes(unsignedTx([...added, ...locked], [...outs, ...back]), sigs);
  };
  return { held, outs, locked, bytesWith };
}

export interface NextReclaim {
  /** What buildReclaim is to take, none when nothing is worth taking. */
  coins: ChannelCoin[];
  /** Its fee, no coin of the wallet's added. */
  fee: bigint;
  /** Something is left that is worth another take-back. */
  more: boolean;
}

/**
 * What the next take-back takes of `coins`, their lock passed. Anyone can send to a channel's address, so:
 * - a plain coin that is worth less than its own input costs stays behind. An asset never does.
 * - it is no larger than a node relays, with `own` coins of the wallet in it. The oldest come first, as what the payer
 *   put in was there before what a stranger sent; of one block, the largest.
 * With no asset, it is worth it only when some of the coin arrives; where it is not, what came after is looked at.
 */
export function nextReclaim(channel: Channel, coins: readonly ChannelCoin[], own = 0): NextReclaim {
  const none: NextReclaim = { coins: [], fee: 0n, more: false };
  const [any] = coins;
  if (!any) return none;
  const bytes = (part: readonly ChannelCoin[]) => reclaimOf(channel, part).bytesWith(own, true);
  const inputBytes = bytes([any, any]) - bytes([any]);
  const inputFee = BigInt(inputBytes) * CHANNEL_FEE_RATE;
  const age = (c: ChannelCoin) => c.height ?? Infinity;
  const worth = coins
    .filter((c) => c.assetName !== undefined || c.valueSats >= inputFee)
    .sort((a, b) => (age(a) === age(b) ? Number(b.valueSats - a.valueSats) : age(a) - age(b)));
  let part = worth;
  for (let over = bytes(part) - MAX_TX_BYTES; over > 0 && part.length > 0; over = bytes(part) - MAX_TX_BYTES) {
    part = part.slice(0, -Math.ceil(over / inputBytes));
  }
  if (part.length === 0) return none;
  const fee = BigInt(bytes(part)) * CHANNEL_FEE_RATE;
  const next = nextReclaim(channel, worth.slice(part.length), own);
  if (part.every((c) => c.assetName === undefined) && sumCoins(part).coin - fee < DUST) return next;
  return { coins: part, fee, more: next.coins.length > 0 };
}

/** Takes `coins`, their lock passed, back to the payer's own address; `own` pays the fee where the
 *  channel's coin does not, and goes first, where any key passes (passesAfterAsset). The node refuses it while any
 *  of them is still locked. */
export function buildReclaim(
  channel: Channel,
  reclaim: { coins: readonly ChannelCoin[]; senderKey: Uint8Array; own?: readonly SignableUtxo[] },
): BuiltChannelTx {
  const publicKey = secp256k1.getPublicKey(reclaim.senderKey, true);
  if (!same(publicKey, termsOf(channel).senderPubkey)) throw new Error('not-my-channel');
  if (reclaim.coins.length === 0) throw new Error('not-enough');
  const { held, outs, locked, bytesWith } = reclaimOf(channel, inOrder(reclaim.coins));
  const feeWith = (count: number, change: boolean) => {
    const bytes = bytesWith(count, change);
    if (bytes > MAX_TX_BYTES) throw new Error('too-big');
    return BigInt(bytes) * CHANNEL_FEE_RATE;
  };
  const { added, fee, change } = topUp(reclaim.own ?? [], held.coin, feeWith);
  if (change > 0n) outs.push(paysTo(publicKey, channel, change));
  if (outs.length === 0) throw new Error('not-enough');
  const tx = unsignedTx([...added, ...locked], outs);
  locked.forEach((_, i) => {
    const at = added.length + i;
    const signature = signP2shInput(tx, at, channel.script, reclaim.senderKey);
    tx.inputs[at].scriptSig = p2shScriptSig([signature, EMPTY], channel.script);
  });
  signOwn(tx, 0, added);
  return built(tx, fee);
}

/** Funds the channel from the payer's own coins and assets (`own`, all of them spent), the change
 *  back to the payer's channel address. */
export function buildFunding(
  channel: Channel,
  funding: { pay: Amounts; own: readonly SignableUtxo[] },
): BuiltChannelTx {
  const { senderPubkey } = termsOf(channel);
  const held: { asset?: string; amount: bigint }[] = funding.own.map((u) => {
    if (u.scriptPubKeyHex === bytesToHex(addressScript(u.publicKey))) return { amount: u.valueSats };
    const asset = decodeAssetScript(u.scriptPubKeyHex);
    if (!asset || !same(asset.p2pkhHash160, hash160(u.publicKey))) throw new Error('bad-coin');
    return { asset: asset.transfer.name, amount: asset.transfer.amount };
  });
  const have = total(held);
  const { pay } = funding;
  if (pay.coin < 0n || (pay.coin > 0n && pay.coin < DUST)) throw new Error('too-small');
  const outs: TxOut[] = pay.coin > 0n ? [paysTo('channel', channel, pay.coin)] : [];
  for (const [name, amount] of Object.entries(pay.assets)) {
    if (!onStep(channel, { asset: name, amount })) throw new Error('bad-amount');
    outs.push(paysTo('channel', channel, amount, name));
  }
  if (outs.length === 0) throw new Error('nothing-to-pay');
  for (const name of Object.keys({ ...have.assets, ...pay.assets })) {
    const [held, asked] = [have.assets[name] ?? 0n, pay.assets[name] ?? 0n];
    const left = held - asked;
    if (left < 0n) throw new NotEnoughError({ asset: name, needs: asked, have: held });
    if (left > 0n) outs.push(paysTo(senderPubkey, channel, left, name));
  }
  const sigs = funding.own.map(() => OWN_INPUT_PLACEHOLDER);
  const feeOf = (all: TxOut[]) => BigInt(signedBytes(unsignedTx(funding.own, all), sigs)) * CHANNEL_FEE_RATE;
  let fee = feeOf([...outs, paysTo(senderPubkey, channel, 0n)]);
  const change = have.coin - pay.coin - fee;
  if (change >= DUST) outs.push(paysTo(senderPubkey, channel, change));
  else {
    fee = have.coin - pay.coin;
    if (fee < feeOf(outs)) throw new NotEnoughError({ needs: pay.coin, fee: feeOf(outs) + (have.coin > 0n ? 0n : OWN_INPUT_FEE), have: have.coin });
  }
  const tx = unsignedTx(funding.own, outs);
  signOwn(tx, 0, funding.own);
  return built(tx, fee);
}
