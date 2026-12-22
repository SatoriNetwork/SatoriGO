// The address of a script (P2SH): where Magic keeps a group's money and a payment
// channel's. This is what both need of such an address: its scripts, what is on
// it, and spending from it. The script itself (who signs, after how long) is the
// caller's. The transaction is txBuilder's (unsignedTx, serializeSignedTx), its
// own P2PKH inputs included (signP2pkhInput).

import { sha256 } from '@noble/hashes/sha256';
import { concatBytes, hexToBytes, bytesToHex } from '@noble/hashes/utils';
import { base58check } from '@scure/base';
import * as secp256k1 from '@noble/secp256k1';
import { buildTransferAssetScriptFromHash160, decodeAssetScript } from './assetScript';
import type { ChainNetwork } from './chainParams';
import { electrumGetRawTx } from './electrumClient';
import type { ElectrumClient, ElectrumUtxo } from './electrumTypes';
import { hash160, p2pkhScript, scriptToElectrumScripthash } from './keys';
import { ELECTRUM_METHODS } from './network';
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
import { parseTx } from './verifyUtxo';

/** A script longer than this can be paid to and never spent: it has to be pushed
 *  whole to spend, and no push is longer (16 compressed keys make 547 bytes). */
export const MAX_REDEEM_SCRIPT_BYTES = 520;

export const SIGHASH_ALL = 0x01;
/** This input and the output at its index, nothing else: what a channel's payer signs. */
export const SIGHASH_SINGLE_ANYONECANPAY = 0x83;

/** OP_HASH160 <hash of the script> OP_EQUAL, the 23 bytes that pay to it. */
export function p2shOutputScript(redeemScript: Uint8Array): Uint8Array {
  if (redeemScript.length > MAX_REDEEM_SCRIPT_BYTES) throw new Error('script-too-large');
  return concatBytes(Uint8Array.of(0xa9, 0x14), hash160(redeemScript), Uint8Array.of(0x87));
}

export function p2shAddress(redeemScript: Uint8Array, net: ChainNetwork): string {
  const hash = p2shOutputScript(redeemScript).slice(2, 22);
  return base58check(sha256).encode(concatBytes(Uint8Array.of(net.scriptHash), hash));
}

/** Only Evrmore reads an asset at a script address. Ravencoin looks for one at a
 *  fixed place, behind an ordinary address: sent to a script, it is lost. */
function holdsAssets(net: ChainNetwork): boolean {
  return net.assetMarkerPrefix === 'evr';
}

/** The output script that sends an asset to the address of `redeemScript`. */
export function p2shAssetScript(
  redeemScript: Uint8Array,
  assetName: string,
  amountSats: bigint,
  net: ChainNetwork,
): Uint8Array {
  if (!holdsAssets(net)) throw new Error('assets-not-supported');
  const lock = p2shOutputScript(redeemScript);
  // What says "asset" follows any lock the same way: cut it from the P2PKH form.
  const p2pkhForm = buildTransferAssetScriptFromHash160(lock.slice(2, 22), assetName, amountSats);
  return concatBytes(lock, p2pkhForm.slice(p2pkhScript(lock.slice(2, 22)).length));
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

/**
 * The coins and assets on the address of `redeemScript`. The server only says
 * which outputs there are: each is read from its own transaction, whose bytes
 * must hash to its txid, and its script must be one that pays this address.
 * Throws `input-verify-failed` otherwise.
 */
export async function readP2shUtxos(
  client: ElectrumClient,
  redeemScript: Uint8Array,
  net: ChainNetwork,
): Promise<P2shUtxo[]> {
  const lock = p2shOutputScript(redeemScript);
  const scripthash = scriptToElectrumScripthash(lock);
  if (!client.isConnected()) await client.connect();
  const rows = await client.request<ElectrumUtxo[]>(
    ELECTRUM_METHODS.listUnspent,
    holdsAssets(net) ? [scripthash, true] : [scripthash],
  );

  const raws = new Map<string, string>();
  const found: P2shUtxo[] = [];
  for (const { tx_hash, tx_pos, height } of rows) {
    let raw = raws.get(tx_hash);
    if (!raw) {
      raw = await electrumGetRawTx(client, tx_hash);
      raws.set(tx_hash, raw);
    }
    const coin = readP2shOutput(raw, tx_hash, tx_pos, redeemScript, net);
    found.push(Number.isSafeInteger(height) && height > 0 ? { ...coin, height } : coin);
  }
  return found;
}

/**
 * What output `vout` of the transaction `rawHex` holds on the address of
 * `redeemScript`. The bytes must hash to `id`, and the output must pay that
 * address. Throws `input-verify-failed` otherwise.
 */
export function readP2shOutput(
  rawHex: string,
  id: string,
  vout: number,
  redeemScript: Uint8Array,
  net: ChainNetwork,
): P2shUtxo {
  const prev = parseTx(rawHex);
  if (txid(prev.strippedHex) !== id) throw new Error('input-verify-failed');
  const lock = p2shOutputScript(redeemScript);
  const lockHex = bytesToHex(lock);
  const out = prev.outputs[vout];
  if (out?.scriptHex === lockHex) return { txid: id, vout, valueSats: out.nValue };
  if (!holdsAssets(net) || !out?.scriptHex.startsWith(lockHex) || out.nValue !== 0n) {
    throw new Error('input-verify-failed');
  }
  const asP2pkh = concatBytes(p2pkhScript(lock.slice(2, 22)), hexToBytes(out.scriptHex).slice(lock.length));
  const asset = decodeAssetScript(asP2pkh);
  if (!asset) throw new Error('input-verify-failed');
  const { name, amount } = asset.transfer;
  return { txid: id, vout, valueSats: amount, assetName: name };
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
