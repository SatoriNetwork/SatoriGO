// A shared wallet (M of N) on Evrmore, as Magic keeps one: the group, a payment
// it proposes, and the signatures on it. Pure: plain records in and out, no
// screen and no relay. What the records say is never taken on trust: a group is
// the one its own keys work out to, what a coin holds is read from the
// transaction that made it, and a signature counts once it verifies.

import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, concatBytes, hexToBytes } from '@noble/hashes/utils';
import { base58check } from '@scure/base';
import * as secp256k1 from '@noble/secp256k1';
import { buildTransferAssetScriptFromHash160 } from './assetScript';
import { feePolicyFor, type ChainNetwork } from './chainParams';
import { assertFeeSane, clampFeeRate } from './feePolicy';
import { addressToHash160, hash160, p2pkhScript } from './keys';
import {
  p2shAddress,
  p2shAssetScript,
  p2shOutputScript,
  p2shScriptSig,
  SIGNATURE_PLACEHOLDER,
  signedBytes,
  type P2shUtxo,
} from './p2sh';
import { DUST_THRESHOLD_SATS, serializeSignedTx, unsignedTx, type Tx, type TxOut } from './txBuilder';

/** The most keys a group can have: the script of 16 is too long to ever be
 *  spent (p2sh.ts), though Magic lets one be made. */
export const MAX_GROUP_KEYS = 15;

export interface Group {
  threshold: number;
  /** Lowercase hex, in the order the script names them. */
  pubkeys: string[];
  script: Uint8Array;
  address: string;
}

/** A group's record, as Magic puts it on the relay. */
export interface GroupRecord {
  blockchain: string;
  p2shAddress: string;
  threshold: number;
  participantPubkeys: string[];
  proposerPubkey: string;
  createdAt: string;
}

export type ReadGroup =
  | { kind: 'group'; group: Group }
  /** A group Magic made that can be paid to and never spent: it is shown, and
   *  has no script, so nothing here can pay into it or from it. */
  | { kind: 'unpayable'; threshold: number; pubkeys: string[]; address: string };

/** The relay's name for the chain. Shared wallets are Evrmore's only. */
function relayChain(net: ChainNetwork): string {
  if (net.chainId === 'evrmore-mainnet') return 'evrmore_mainnet';
  if (net.chainId === 'evrmore-testnet') return 'evrmore_testnet';
  throw new Error('evrmore-only');
}

function addressOf(version: number, hash: Uint8Array): string {
  return base58check(sha256).encode(concatBytes(Uint8Array.of(version), hash));
}

/** A compressed public key, on the curve. */
function isPubkey(hex: unknown): hex is string {
  if (typeof hex !== 'string' || !/^0[23][0-9a-fA-F]{64}$/.test(hex)) return false;
  try {
    secp256k1.ProjectivePoint.fromHex(hex.toLowerCase());
    return true;
  } catch {
    return false;
  }
}

/** OP_M <key>.. OP_N OP_CHECKMULTISIG, the keys in the order given. */
function multisigScript(threshold: number, pubkeys: readonly string[]): Uint8Array {
  return concatBytes(
    Uint8Array.of(0x50 + threshold),
    ...pubkeys.map((key) => concatBytes(Uint8Array.of(33), hexToBytes(key))),
    Uint8Array.of(0x50 + pubkeys.length, 0xae),
  );
}

/** The threshold and keys as lowercase hex, when they can make a script of
 *  `most` keys or fewer; else null. */
function checkKeys(threshold: unknown, pubkeys: unknown, most: number): { threshold: number; pubkeys: string[] } | null {
  if (!Array.isArray(pubkeys) || pubkeys.length < 2 || pubkeys.length > most) return null;
  if (!pubkeys.every(isPubkey)) return null;
  const keys = pubkeys.map((key) => key.toLowerCase());
  if (new Set(keys).size !== keys.length) return null;
  if (typeof threshold !== 'number' || !Number.isInteger(threshold)) return null;
  if (threshold < 1 || threshold > keys.length) return null;
  return { threshold, pubkeys: keys };
}

/** A new group of 2 to 15 keys. Its keys are sorted, so every member who makes
 *  it from the same keys gets the same address. */
export function makeGroup(threshold: number, pubkeys: readonly string[], net: ChainNetwork): Group {
  relayChain(net);
  const checked = checkKeys(threshold, pubkeys, MAX_GROUP_KEYS);
  if (!checked) throw new Error('invalid-group');
  checked.pubkeys.sort();
  const script = multisigScript(checked.threshold, checked.pubkeys);
  return { ...checked, script, address: p2shAddress(script, net) };
}

export function groupRecord(group: Group, proposerPubkey: string, createdAt: Date, net: ChainNetwork): GroupRecord {
  return {
    blockchain: relayChain(net),
    p2shAddress: group.address,
    threshold: group.threshold,
    participantPubkeys: [...group.pubkeys],
    proposerPubkey,
    createdAt: createdAt.toISOString(),
  };
}

/** A record someone else wrote. It counts only if its keys and threshold work
 *  out to the address it names and one of `myKeys` is in it; else null. */
export function readGroupRecord(record: unknown, myKeys: readonly string[], net: ChainNetwork): ReadGroup | null {
  const r = record as Partial<GroupRecord> | null;
  if (!r || r.blockchain !== relayChain(net)) return null;
  // Magic allows 16.
  const checked = checkKeys(r.threshold, r.participantPubkeys, 16);
  if (!checked) return null;
  const mine = new Set(myKeys.map((key) => key.toLowerCase()));
  if (!checked.pubkeys.some((key) => mine.has(key))) return null;
  // The record's own order: what proves it is that it gives the address.
  const script = multisigScript(checked.threshold, checked.pubkeys);
  // Not p2shAddress: that refuses the 16 key script, which still has to be shown.
  const address = addressOf(net.scriptHash, hash160(script));
  if (address !== r.p2shAddress) return null;
  if (checked.pubkeys.length > MAX_GROUP_KEYS) return { kind: 'unpayable', ...checked, address };
  return { kind: 'group', group: { ...checked, script, address } };
}

/** A proposed payment's record, as Magic puts it on the relay. */
export interface ProposalRecord {
  /** The double hash of partialTxHex, not reversed as a txid is. */
  id: string;
  p2shAddress: string;
  blockchain: string;
  /** The transaction with every input script empty. */
  partialTxHex: string;
  proposerPubkey: string;
  description: string | null;
  /** One map for each input: a member's key to their signature. */
  signatures: Record<string, string>[];
  threshold: number;
  createdAt: string;
  rejectorPubkeys: string[];
  participantPubkeys: string[];
}

const EMPTY = new Uint8Array(0);

/** Magic's id for a transaction: the double hash of its unsigned bytes. */
function bodyId(unsignedHex: string): string {
  return bytesToHex(sha256(sha256(hexToBytes(unsignedHex))));
}

/** The output script that pays `address`, an ordinary one or a script's. */
function lockFor(address: string, net: ChainNetwork): Uint8Array {
  let version: number;
  let hash: Uint8Array;
  try {
    ({ version, hash } = addressToHash160(address));
  } catch {
    throw new Error('invalid-address');
  }
  if (version === net.pubKeyHash) return p2pkhScript(hash);
  if (version === net.scriptHash) return concatBytes(Uint8Array.of(0xa9, 0x14), hash, Uint8Array.of(0x87));
  throw new Error('invalid-address');
}

/** The script that sends `amount` of an asset to what `lock` pays: what says
 *  "asset" is the same behind either kind of lock. */
function assetScriptFor(lock: Uint8Array, name: string, amount: bigint): Uint8Array {
  const hash = lock.length === 25 ? lock.slice(3, 23) : lock.slice(2, 22);
  const p2pkhForm = buildTransferAssetScriptFromHash160(hash, name, amount);
  return concatBytes(lock, p2pkhForm.slice(p2pkhScript(hash).length));
}

/** The bytes `tx` will be once M members have signed every input. */
function fullBytes(tx: Tx, group: Group): number {
  const scriptSig = p2shScriptSig(
    [EMPTY, ...new Array<Uint8Array>(group.threshold).fill(SIGNATURE_PLACEHOLDER)],
    group.script,
  );
  return signedBytes(
    tx,
    tx.inputs.map(() => scriptSig),
  );
}

const sum = (coins: readonly P2shUtxo[]) => coins.reduce((total, c) => total + c.valueSats, 0n);

/** Magic's choice of coins: the smallest one that covers `target`, else the
 *  largest first until they do. */
function pick(coins: readonly P2shUtxo[], target: bigint): P2shUtxo[] {
  if (target <= 0n) return [];
  const bySize = [...coins].sort((a, b) => (a.valueSats < b.valueSats ? -1 : a.valueSats > b.valueSats ? 1 : 0));
  const one = bySize.find((c) => c.valueSats >= target);
  if (one) return [one];
  const picked: P2shUtxo[] = [];
  // Largest first, equal ones in the order the chain lists them.
  for (const coin of [...coins].sort((a, b) => (a.valueSats < b.valueSats ? 1 : a.valueSats > b.valueSats ? -1 : 0))) {
    if (sum(picked) >= target) break;
    picked.push(coin);
  }
  return picked;
}

/** Magic's size estimate, the one its fee comes from. */
function magicInputBytes(group: Group): bigint {
  return BigInt(40 + 1 + group.threshold * 73 + 2 + (1 + group.pubkeys.length * 34 + 2));
}

export interface SpendRequest {
  group: Group;
  /** Every coin and asset on the group's address, from readP2shUtxos, which
   *  reads each amount from the transaction that made it. */
  coins: readonly P2shUtxo[];
  to: string;
  /** Left out for the coin. */
  asset?: string;
  /** 'all' of the coin is what is left after the fee. */
  amount: bigint | 'all';
  satPerByte: bigint;
  proposerPubkey: string;
  description?: string;
  createdAt: Date;
  net: ChainNetwork;
}

/**
 * An unsigned payment from a group, its record ready to sign and send round.
 * The same coins give the same transaction Magic would build, except where
 * Magic's would not do: it never sends less than was asked, never leaves change
 * too small to spend, and never pays less than the network takes.
 */
export function proposeSpend(request: SpendRequest): ProposalRecord {
  const { group, asset, net } = request;
  const chain = relayChain(net);
  const policy = feePolicyFor(net);
  // Half the ceiling at most: a fee also holds the change too small to keep, and
  // must still be one reviewProposal accepts.
  const halfCeiling = policy.ceilingSatPerByte / 2n;
  const clamped = clampFeeRate(request.satPerByte, policy);
  const rate = clamped < halfCeiling ? clamped : halfCeiling;

  const groupLock = p2shOutputScript(group.script);
  const toLock = lockFor(request.to, net);
  const coins = request.coins.filter((c) => c.assetName === undefined);
  const held = asset === undefined ? [] : request.coins.filter((c) => c.assetName === asset);

  const all = request.amount === 'all';
  const amount = request.amount === 'all' ? sum(asset === undefined ? coins : held) : request.amount;
  if (amount <= 0n) throw new Error(all ? 'insufficient-funds' : 'invalid-amount');
  if (asset !== undefined && sum(held) < amount) throw new Error('insufficient-asset');
  const assetIn = asset === undefined ? [] : pick(held, amount);
  const assetChange = asset === undefined ? 0n : sum(assetIn) - amount;

  const assetOutput = (lock: Uint8Array, value: bigint): TxOut => ({
    valueSats: 0n,
    scriptPubKey: assetScriptFor(lock, asset as string, value),
  });
  const build = (coinsIn: readonly P2shUtxo[], sent: bigint, change: bigint): Tx => {
    const outputs: TxOut[] = [
      asset === undefined ? { valueSats: sent, scriptPubKey: toLock } : assetOutput(toLock, amount),
    ];
    if (change > 0n) outputs.push({ valueSats: change, scriptPubKey: groupLock });
    if (assetChange > 0n) {
      outputs.push({ valueSats: 0n, scriptPubKey: p2shAssetScript(group.script, asset as string, assetChange, net) });
    }
    return unsignedTx([...assetIn, ...coinsIn], outputs);
  };

  // The fee depends on which coins are spent, which depends on the fee.
  const total = sum(coins);
  let fee = (magicInputBytes(group) + 68n + 10n) * rate;
  let coinsIn: readonly P2shUtxo[] = [];
  let sent = amount;
  for (let pass = 0; pass < 4; pass++) {
    const target = asset === undefined ? amount + fee : fee;
    const picked = pick(coins, target);
    if (sum(picked) >= target) {
      coinsIn = picked;
      sent = amount;
    } else {
      if (asset !== undefined) throw new Error('insufficient-evr-for-fee');
      if (amount > total || total <= fee) throw new Error('insufficient-funds');
      // Every coin, as the chain lists them. Only for 'all' may less arrive; a
      // named amount must come out whole on a later pass.
      coinsIn = coins;
      sent = total - fee;
    }
    const change = sum(coinsIn) - (asset === undefined ? sent : 0n) - fee;
    const draft = build(coinsIn, 1n, change > 0n ? 1n : 0n);
    const estimate =
      (BigInt(draft.inputs.length) * magicInputBytes(group) + BigInt(draft.outputs.length) * 34n + 10n) * rate;
    // Magic's estimate is short for long asset names.
    const least = BigInt(fullBytes(draft, group)) * policy.floorSatPerByte;
    const next = estimate > least ? estimate : least;
    if (next === fee) break;
    fee = next;
  }

  if (asset === undefined && all) sent = total - fee;
  if (asset === undefined && !all && sent !== amount) throw new Error('insufficient-funds');
  let change = sum(coinsIn) - (asset === undefined ? sent : 0n) - fee;
  if (change < 0n) throw new Error(asset === undefined ? 'insufficient-funds' : 'insufficient-evr-for-fee');
  if (change < DUST_THRESHOLD_SATS) {
    fee += change;
    change = 0n;
  }
  if (asset === undefined && sent < DUST_THRESHOLD_SATS) throw new Error('amount-too-small');
  assertFeeSane(fee, policy);

  const partialTxHex = serializeSignedTx(build(coinsIn, sent, change)).rawHex;
  return {
    id: bodyId(partialTxHex),
    p2shAddress: group.address,
    blockchain: chain,
    partialTxHex,
    proposerPubkey: request.proposerPubkey,
    description: request.description ?? null,
    signatures: [...assetIn, ...coinsIn].map(() => ({})),
    threshold: group.threshold,
    createdAt: request.createdAt.toISOString(),
    rejectorPubkeys: [],
    participantPubkeys: [...group.pubkeys],
  };
}
