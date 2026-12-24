// The address of a script (P2SH): where Magic keeps a group's money and a payment
// channel's. This is what both need of such an address: its scripts, what is on
// it, and spending from it. The script itself (who signs, after how long) is the
// caller's. The transaction is txBuilder's (unsignedTx, serializeSignedTx), its
// own P2PKH inputs included (signP2pkhInput).

import { sha256 } from '@noble/hashes/sha256';
import { concatBytes, hexToBytes, bytesToHex } from '@noble/hashes/utils';
import { base58check } from '@scure/base';
import * as secp256k1 from '@noble/secp256k1';
import { eachAtOnce } from '../eachAtOnce';
import { buildTransferAssetScriptFromHash160, readAssetAfterLock } from './assetScript';
import type { ChainNetwork } from './chainParams';
import { electrumGetRawTx, electrumListUnspent } from './electrumClient';
import type { ElectrumClient, ElectrumUtxo } from './electrumTypes';
import {
  addressToHash160,
  hash160,
  isSpendableAddress,
  isValidAddress,
  p2pkhScript,
  scriptToElectrumScripthash,
} from './keys';
import {
  derEncodeSignature,
  legacySighash,
  pushData,
  serializeSignedTx,
  signDigest,
  txid,
  unsignedTx,
  type Tx,
} from './txBuilder';
import { parseTx, type ParsedTx } from './verifyUtxo';

/** A script longer than this can be paid to and never spent: it has to be pushed
 *  whole to spend, and no push is longer (16 compressed keys make 547 bytes). */
export const MAX_REDEEM_SCRIPT_BYTES = 520;

export const SIGHASH_ALL = 0x01;
/** This input and the output at its index, nothing else: what a channel's payer signs. */
export const SIGHASH_SINGLE_ANYONECANPAY = 0x83;

/** OP_HASH160 <hash of a script> OP_EQUAL, the 23 bytes that pay to the script of that hash. */
export function scriptHashLock(hash: Uint8Array): Uint8Array {
  return concatBytes(Uint8Array.of(0xa9, 0x14), hash, Uint8Array.of(0x87));
}

/** The 23 bytes that pay to `redeemScript`. */
export function p2shOutputScript(redeemScript: Uint8Array): Uint8Array {
  if (redeemScript.length > MAX_REDEEM_SCRIPT_BYTES) throw new Error('script-too-large');
  return scriptHashLock(hash160(redeemScript));
}

export function p2shAddress(redeemScript: Uint8Array, net: ChainNetwork): string {
  const hash = p2shOutputScript(redeemScript).slice(2, 22);
  return base58check(sha256).encode(concatBytes(Uint8Array.of(net.scriptHash), hash));
}

/** Only Evrmore reads an asset at a script address. Ravencoin looks for one at a
 *  fixed place, behind an ordinary address: sent to a script, it is lost. */
export function holdsAssets(net: ChainNetwork): boolean {
  return net.assetMarkerPrefix === 'evr';
}

/** Whether the wallet can pay `address` on `net`: what the transaction builder makes from an address alone, and on
 *  Evrmore a script's address too (a shared wallet's). No other chain pays one: an asset sent there would be lost. */
export function canPay(address: string, net: ChainNetwork): boolean {
  return isSpendableAddress(address, net) || (holdsAssets(net) && isValidAddress(address, net));
}

/** The output script that pays `address` on `net`, an ordinary one or a script's. */
export function lockFor(address: string, net: ChainNetwork): Uint8Array {
  let version: number;
  let hash: Uint8Array;
  try {
    ({ version, hash } = addressToHash160(address));
  } catch {
    throw new Error('invalid-address');
  }
  if (version === net.pubKeyHash) return p2pkhScript(hash);
  if (version === net.scriptHash) return scriptHashLock(hash);
  throw new Error('invalid-address');
}

/** The script that sends an asset to what `lock` pays, an ordinary address's or a script's: what says "asset"
 *  follows either the same way. */
export function assetScriptFor(lock: Uint8Array, assetName: string, amountSats: bigint): Uint8Array {
  // Cut from the form to an ordinary address, whose hash is no part of what follows it.
  const anyHash = new Uint8Array(20);
  const p2pkhForm = buildTransferAssetScriptFromHash160(anyHash, assetName, amountSats);
  return concatBytes(lock, p2pkhForm.slice(p2pkhScript(anyHash).length));
}

/** The output script that sends an asset to the address of `redeemScript`. */
export function p2shAssetScript(
  redeemScript: Uint8Array,
  assetName: string,
  amountSats: bigint,
  net: ChainNetwork,
): Uint8Array {
  if (!holdsAssets(net)) throw new Error('assets-not-supported');
  return assetScriptFor(p2shOutputScript(redeemScript), assetName, amountSats);
}

export interface P2shUtxo {
  txid: string;
  vout: number;
  /** Coin sats, or the asset's amount when `assetName` is set. */
  valueSats: bigint;
  assetName?: string;
  /** The block it is in, as the server says; absent until it is in one. */
  height?: number;
}

/** What is on a script address: the coins and assets read, and the outputs the
 *  server lists there that this wallet does not read, each named. */
export interface P2shCoins {
  coins: P2shUtxo[];
  leftOut: { txid: string; vout: number }[];
}

/** What a list of coins adds up to: the coin, and each asset's amount by its name. */
export interface CoinSums {
  coin: bigint;
  assets: Record<string, bigint>;
}

export function sumCoins(coins: readonly Pick<P2shUtxo, 'valueSats' | 'assetName'>[]): CoinSums {
  const sums: CoinSums = { coin: 0n, assets: {} };
  for (const { valueSats, assetName } of coins) {
    if (assetName === undefined) sums.coin += valueSats;
    else sums.assets[assetName] = (sums.assets[assetName] ?? 0n) + valueSats;
  }
  return sums;
}

/** What each transaction read here pays one script address, its coins by vout,
 *  and those being asked for, for as long as the app runs: a txid's bytes never
 *  change. Nothing else of the transaction is kept: one that pays many is large,
 *  and an address paid often would keep hundreds. The key is the address and the
 *  txid: a transaction may pay several addresses, each its own coins, and an
 *  address says its chain too, by which an output is read. */
const keptCoins = new Map<string, Promise<ReadonlyMap<number, Readonly<P2shUtxo>>>>();
export const TXS_AT_ONCE = 4;

/** The coins of the transaction `id` on `address`, the one of `redeemScript`,
 *  asked of the server unless they have been read. Readers at once share the
 *  question. One that could not be fetched, or whose bytes are not that
 *  transaction, keeps nothing. */
function coinsPaidBy(
  client: ElectrumClient,
  id: string,
  redeemScript: Uint8Array,
  net: ChainNetwork,
  address: string,
): Promise<ReadonlyMap<number, Readonly<P2shUtxo>>> {
  const key = `${address}:${id}`;
  let read = keptCoins.get(key);
  if (!read) {
    read = electrumGetRawTx(client, id).then((raw) => coinsOf(transactionOf(raw, id), id, redeemScript, net));
    keptCoins.set(key, read);
    read.catch(() => keptCoins.delete(key));
  }
  return read;
}

/** The outputs the server lists on the address of `redeemScript`, assets included where the chain has them: its word
 *  alone, with no transaction read. */
export async function listP2shUnspent(
  client: ElectrumClient,
  redeemScript: Uint8Array,
  net: ChainNetwork,
): Promise<ElectrumUtxo[]> {
  const scripthash = scriptToElectrumScripthash(p2shOutputScript(redeemScript));
  if (!client.isConnected()) await client.connect();
  return electrumListUnspent(client, scripthash, holdsAssets(net) ? true : undefined);
}

/**
 * The coins and assets on the address of `redeemScript`, as the server lists
 * them. The server only says which outputs there are: each is read from its own
 * transaction, whose bytes must hash to its txid.
 *
 * Anyone can send any output to an address. One this wallet does not read
 * (what says asset where the node reads none, a coin value beside an asset, a
 * script that does not pay this address) is left out and named in `leftOut`: it never fails the
 * read. Only what cannot be fetched does: the list, or a transaction, and bytes
 * that do not hash to its txid are not that transaction (`input-verify-failed`).
 */
export async function readP2shCoins(
  client: ElectrumClient,
  redeemScript: Uint8Array,
  net: ChainNetwork,
): Promise<P2shCoins> {
  const rows = await listP2shUnspent(client, redeemScript, net);

  const address = p2shAddress(redeemScript, net);
  const paid = new Map<string, ReadonlyMap<number, Readonly<P2shUtxo>>>();
  await eachAtOnce(new Set(rows.map((row) => row.tx_hash)), TXS_AT_ONCE, async (id) =>
    paid.set(id, await coinsPaidBy(client, id, redeemScript, net, address)),
  );
  const read: P2shCoins = { coins: [], leftOut: [] };
  for (const { tx_hash, tx_pos, height } of rows) {
    const coin = paid.get(tx_hash)!.get(tx_pos);
    if (!coin) read.leftOut.push({ txid: tx_hash, vout: tx_pos });
    // A copy either way: what is kept is no reader's to change.
    else read.coins.push(Number.isSafeInteger(height) && height > 0 ? { ...coin, height } : { ...coin });
  }
  return read;
}

/** The coins and assets of readP2shCoins alone, without what it left out. */
export async function readP2shUtxos(
  client: ElectrumClient,
  redeemScript: Uint8Array,
  net: ChainNetwork,
): Promise<P2shUtxo[]> {
  return (await readP2shCoins(client, redeemScript, net)).coins;
}

/**
 * What output `vout` of the transaction `rawHex` holds on the address of
 * `redeemScript`. The bytes must hash to `id`, and the output must pay that
 * address in a form this wallet reads. Throws `input-verify-failed` otherwise.
 */
export function readP2shOutput(
  rawHex: string,
  id: string,
  vout: number,
  redeemScript: Uint8Array,
  net: ChainNetwork,
): P2shUtxo {
  const coin = outputOf(transactionOf(rawHex, id), id, vout, redeemScript, net);
  if (!coin) throw new Error('input-verify-failed');
  return coin;
}

/** The transaction of these bytes, which must be the one named `id`. */
export function transactionOf(rawHex: string, id: string): ParsedTx {
  const prev = parseTx(rawHex);
  if (txid(prev.strippedHex) !== id) throw new Error('input-verify-failed');
  return prev;
}

/** The coins of `prev` on the address of `redeemScript`, by vout: what is not
 *  read there is not among them. */
function coinsOf(prev: ParsedTx, id: string, redeemScript: Uint8Array, net: ChainNetwork): Map<number, P2shUtxo> {
  const lockHex = bytesToHex(p2shOutputScript(redeemScript));
  const coins = new Map<number, P2shUtxo>();
  prev.outputs.forEach(({ scriptHex }, vout) => {
    // Only an output that starts so can be one. outputOf is asked of those
    // alone: it makes the lock anew each time, and a payout has thousands.
    const coin = scriptHex.startsWith(lockHex) ? outputOf(prev, id, vout, redeemScript, net) : null;
    if (coin) coins.set(vout, coin);
  });
  return coins;
}

/** What output `vout` of `prev` holds on the address of `redeemScript`; null
 *  when it is not there, does not pay that address, or is not read here. */
function outputOf(
  prev: ParsedTx,
  id: string,
  vout: number,
  redeemScript: Uint8Array,
  net: ChainNetwork,
): P2shUtxo | null {
  const lock = p2shOutputScript(redeemScript);
  const lockHex = bytesToHex(lock);
  const out = prev.outputs[vout];
  if (out?.scriptHex === lockHex) return { txid: id, vout, valueSats: out.nValue };
  if (!holdsAssets(net) || !out?.scriptHex.startsWith(lockHex) || out.nValue !== 0n) return null;
  const asset = readAssetAfterLock(hexToBytes(out.scriptHex), lock.length);
  return asset && { txid: id, vout, valueSats: asset.amount, assetName: asset.name };
}

/** A transaction someone else sent as hex (a proposal, a commitment). */
export function txFromHex(hex: string): Tx {
  const parsed = parseTx(hex);
  if (parsed.isSegwit) throw new Error('malformed-tx');
  const tx = unsignedTx(
    parsed.inputs,
    parsed.outputs.map((o) => ({ valueSats: o.nValue, scriptPubKey: hexToBytes(o.scriptHex) })),
  );
  parsed.inputs.forEach((input, i) => (tx.inputs[i].scriptSig = input.scriptSig));
  return { ...tx, version: parsed.version, locktime: parsed.locktime };
}

/** One signature (DER, then the hash type) over input `index`, which spends the
 *  address of `redeemScript`. */
export function signP2shInput(
  tx: Tx,
  index: number,
  redeemScript: Uint8Array,
  privateKey: Uint8Array,
  hashType: number = SIGHASH_ALL,
): Uint8Array {
  return signDigest(legacySighash(tx, index, redeemScript, hashType), privateKey, hashType);
}

/** Whether `signature` is `publicKey`'s over that input, with that hash type, in
 *  the one form a node relays (strict DER, low S). */
export function verifyP2shSignature(
  tx: Tx,
  index: number,
  redeemScript: Uint8Array,
  signature: Uint8Array,
  publicKey: Uint8Array,
  hashType: number = SIGHASH_ALL,
): boolean {
  if (signature[signature.length - 1] !== hashType) return false;
  const der = signature.slice(0, -1);
  try {
    const sLengthAt = 5 + der[3];
    const r = BigInt(`0x${bytesToHex(der.slice(4, 4 + der[3]))}`);
    const s = BigInt(`0x${bytesToHex(der.slice(sLengthAt + 1))}`);
    // Strict: exactly the bytes this r and s are written as.
    if (bytesToHex(derEncodeSignature(r, s)) !== bytesToHex(der)) return false;
    const digest = legacySighash(tx, index, redeemScript, hashType);
    return secp256k1.verify(new secp256k1.Signature(r, s), digest, publicKey, { lowS: true });
  } catch {
    return false;
  }
}

/** The shortest push of `data`, the only one a node relays: nothing is OP_0, a
 *  single 1 to 16 is OP_1 to OP_16. */
function minimalPush(data: Uint8Array): Uint8Array {
  if (data.length === 0) return Uint8Array.of(0x00);
  if (data.length === 1 && data[0] >= 1 && data[0] <= 16) return Uint8Array.of(0x50 + data[0]);
  return pushData(data);
}

/**
 * The scriptSig of a P2SH input: the caller's pushes, then the script itself.
 * A group's: [EMPTY, ...signatures in the keys' order]; EMPTY is the extra item
 * CHECKMULTISIG eats. A channel's end in the branch it takes (1 or EMPTY).
 */
export function p2shScriptSig(pushes: readonly Uint8Array[], redeemScript: Uint8Array): Uint8Array {
  return concatBytes(...[...pushes, redeemScript].map(minimalPush));
}

/** Stands for a signature not made yet, at the longest one gets (DER with a low
 *  S is at most 71 bytes, then the hash type). */
export const SIGNATURE_PLACEHOLDER: Uint8Array = new Uint8Array(72);

/** The bytes `tx` will be once input i carries scriptSigs[i]; the fee is this
 *  times the rate. An own P2PKH input's stands as SIGNATURE_PLACEHOLDER's push
 *  and the key's. */
export function signedBytes(tx: Tx, scriptSigs: readonly Uint8Array[]): number {
  if (scriptSigs.length !== tx.inputs.length) throw new Error('one scriptSig per input');
  const inputs = tx.inputs.map((input, i) => ({ ...input, scriptSig: scriptSigs[i] }));
  return serializeSignedTx({ ...tx, inputs }).virtualSize;
}
