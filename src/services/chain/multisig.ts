// A shared wallet (M of N) on Evrmore, as Magic keeps one: the group, a payment
// it proposes, and the signatures on it. Pure: plain records in and out, no
// screen and no relay. What the records say is never taken on trust: a group is
// the one its own keys work out to, what a coin holds is read from the
// transaction that made it, and a signature counts once it verifies.

import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, concatBytes, hexToBytes } from '@noble/hashes/utils';
import { base58check } from '@scure/base';
import * as secp256k1 from '@noble/secp256k1';
import { buildTransferAssetScriptFromHash160, decodeAssetScript } from './assetScript';
import { feePolicyFor, type ChainNetwork } from './chainParams';
import type { ElectrumClient } from './electrumTypes';
import { assertFeeSane, clampFeeRate } from './feePolicy';
import { addressToHash160, hash160, p2pkhScript } from './keys';
import {
  p2shAddress,
  p2shAssetScript,
  p2shOutputScript,
  p2shScriptSig,
  readP2shOutput,
  readP2shUtxos,
  SIGNATURE_PLACEHOLDER,
  signedBytes,
  signP2shInput,
  txFromHex,
  verifyP2shSignature,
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

/** A group's record, as Magic keeps it and as a note of it says it. */
export interface GroupRecord {
  /** As Magic names it: 'evrmore_mainnet', 'evrmore_testnet'. */
  blockchain: string;
  p2shAddress: string;
  threshold: number;
  /** In the script's order: Magic derives the address from them as given. */
  participantPubkeys: string[];
  proposerPubkey: string;
  /** ISO 8601. */
  createdAt: string;
}

export type ReadGroup =
  | { kind: 'group'; group: Group }
  /** A group Magic made that can be paid to and never spent: it is shown, and
   *  has no script, so nothing here can pay into it or from it. */
  | { kind: 'unpayable'; threshold: number; pubkeys: string[]; address: string };

/** A record's name for the chain, as Magic writes it. Shared wallets are Evrmore's only. */
export function relayChain(net: ChainNetwork): string {
  if (net.chainId === 'evrmore-mainnet') return 'evrmore_mainnet';
  if (net.chainId === 'evrmore-testnet') return 'evrmore_testnet';
  throw new Error('evrmore-only');
}

function addressOf(version: number, hash: Uint8Array): string {
  return base58check(sha256).encode(concatBytes(Uint8Array.of(version), hash));
}

/** A compressed public key, on the curve. */
export function isPubkey(hex: unknown): hex is string {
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

/** A proposed payment's record, as Magic keeps it and as its notes say it. */
export interface ProposalRecord {
  /** The double SHA-256 of partialTxHex, its bytes not reversed as a txid's are. */
  id: string;
  p2shAddress: string;
  blockchain: string;
  /** The transaction with every input script empty. */
  partialTxHex: string;
  proposerPubkey: string;
  /** At most 2000 characters on the relays. */
  description: string | null;
  /** One map for each input: a member's key to their signature, the sighash byte last. */
  signatures: Record<string, string>[];
  threshold: number;
  createdAt: string;
  /** Who said no. */
  rejectorPubkeys: string[];
  /** All the group's keys: a note of the payment goes to each. */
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

/** A record's transaction, its input scripts emptied, and those bytes: what is
 *  reviewed and what is signed. Throws `unreadable` for bytes that are not the
 *  one way this transaction is written. */
function readBody(hex: unknown): { tx: Tx; unsignedHex: string } {
  let sent: Tx;
  try {
    sent = txFromHex(hex as string);
    if (serializeSignedTx(sent).rawHex !== hex) throw new Error('unreadable');
  } catch {
    throw new Error('unreadable');
  }
  const tx = { ...sent, inputs: sent.inputs.map((input) => ({ ...input, scriptSig: EMPTY })) };
  return { tx, unsignedHex: serializeSignedTx(tx).rawHex };
}

export interface ProposalOutput {
  address: string;
  /** Coin sats, or the asset's amount when `assetName` is set. */
  valueSats: bigint;
  assetName?: string;
  /** Back to the group. */
  change: boolean;
}

/** Where an output script pays and what of an asset it moves. Only the forms
 *  read here can be signed: an address, or an address and an asset transfer,
 *  every byte of it accounted for. */
function readOutput(out: TxOut, group: Group, net: ChainNetwork): ProposalOutput {
  const script = out.scriptPubKey;
  const ordinary = script[0] === 0x76;
  const lock = script.slice(0, ordinary ? 25 : 23);
  const hash = lock.length >= 23 ? lock.slice(ordinary ? 3 : 2, ordinary ? 23 : 22) : EMPTY;
  const expected = ordinary
    ? hash.length === 20 && p2pkhScript(hash)
    : hash.length === 20 && concatBytes(Uint8Array.of(0xa9, 0x14), hash, Uint8Array.of(0x87));
  if (!expected || bytesToHex(expected) !== bytesToHex(lock)) throw new Error('unreadable');
  const address = addressOf(ordinary ? net.pubKeyHash : net.scriptHash, hash);
  const change = address === group.address;
  if (script.length === lock.length) return { address, valueSats: out.valueSats, change };

  let name: string;
  let amount: bigint;
  try {
    // Written again as a transfer, it must be these bytes: that also refuses a
    // new asset, more of one, its owner token and a transfer with a message.
    ({ name, amount } = decodeAssetScript(concatBytes(p2pkhScript(hash), script.slice(lock.length)))!.transfer);
    if (bytesToHex(assetScriptFor(lock, name, amount)) !== bytesToHex(script)) throw new Error('unreadable');
  } catch {
    throw new Error('unreadable');
  }
  if (out.valueSats !== 0n) throw new Error('unreadable');
  return { address, valueSats: amount, assetName: name, change };
}

/** The signatures of `sources` that are a member's over that input, the first
 *  good one of each member. Anything else is dropped. */
function goodSignatures(tx: Tx, group: Group, sources: unknown[]): Record<string, string>[] {
  return tx.inputs.map((_, i) => {
    const good: Record<string, string> = {};
    for (const source of sources) {
      const given: unknown = Array.isArray(source) ? source[i] : null;
      for (const [name, hex] of Object.entries(given ?? {})) {
        const member = name.toLowerCase();
        if (!group.pubkeys.includes(member) || good[member] || typeof hex !== 'string') continue;
        if (!/^([0-9a-fA-F]{2})+$/.test(hex)) continue;
        if (verifyP2shSignature(tx, i, group.script, hexToBytes(hex), hexToBytes(member))) {
          good[member] = hex.toLowerCase();
        }
      }
    }
    return good;
  });
}

export interface Review {
  group: Group;
  net: ChainNetwork;
  /** The record to keep and pass on: the reviewed bytes, and only the
   *  signatures that verify. */
  record: ProposalRecord;
  inputs: P2shUtxo[];
  outputs: ProposalOutput[];
  feeSats: bigint;
  /** The members who have signed every input, in the keys' order. */
  signers: string[];
  enough: boolean;
}

/** The members with a signature on every input, in the keys' order. */
const onEveryInput = (group: Group, signatures: Record<string, string>[]) => group.pubkeys.filter((key) => signatures.every((of) => of[key]));

function withSignatures(review: Omit<Review, 'signers' | 'enough'>, signatures: Record<string, string>[]): Review {
  const signers = onEveryInput(review.group, signatures);
  return {
    ...review,
    record: { ...review.record, signatures },
    signers,
    enough: signers.length >= review.group.threshold,
  };
}

/** The members who have signed `record`: it needs the payment's own bytes alone,
 *  nothing of the chain. Throws `unreadable` for bytes that are no payment. */
export function signersOf(group: Group, record: { partialTxHex: string; signatures: Record<string, string>[] }): string[] {
  const { tx } = readBody(record.partialTxHex);
  return onEveryInput(group, goodSignatures(tx, group, [record.signatures]));
}

/** The key of `myKeys` a payment of `group` still waits for: a member's that has
 *  neither signed it nor said no to it. Null when there is none, or it has the
 *  signatures it needs. The one rule behind the screen's "waits for you" and the
 *  notice given while the app is closed. */
export function waitsForKey(
  group: Pick<Group, 'threshold' | 'pubkeys'>,
  signers: readonly string[],
  saidNo: readonly string[],
  myKeys: readonly string[],
): string | null {
  if (signers.length >= group.threshold) return null;
  return group.pubkeys.find((key) => myKeys.includes(key) && !signers.includes(key) && !saidNo.includes(key)) ?? null;
}

/** The id a proposal of this transaction has, signed or not: how a payment is
 *  known again on the chain, whoever signed the one that was sent. */
export function proposalIdOf(txHex: string): string {
  return bodyId(readBody(txHex).unsignedHex);
}

/**
 * Reads a proposed payment of `group`: all a person is shown comes from the
 * transaction itself, and what each input holds from `previous`, the raw
 * transactions it spends, by txid. Throws for anything that cannot be read or
 * does not add up; nothing that throws can be signed.
 */
export function reviewProposal(
  group: Group,
  record: unknown,
  previous: ReadonlyMap<string, string>,
  net: ChainNetwork,
): Review {
  const chain = relayChain(net);
  const given = (record ?? {}) as Partial<ProposalRecord>;
  if (given.p2shAddress !== group.address || given.blockchain !== chain) throw new Error('wrong-group');
  const { tx, unsignedHex } = readBody(given.partialTxHex);
  if (given.id !== bodyId(unsignedHex)) throw new Error('id-mismatch');
  // As proposeSpend and Magic build it. Magic signs with these whatever the
  // bytes say, so its signature would be over another transaction.
  if (tx.version !== 2 || tx.locktime !== 0 || tx.inputs.some((i) => i.sequence !== 0xffffffff)) {
    throw new Error('unreadable');
  }
  if (!tx.inputs.length || !tx.outputs.length) throw new Error('unreadable');
  if (new Set(tx.inputs.map((i) => `${i.txid}:${i.vout}`)).size !== tx.inputs.length) throw new Error('unreadable');

  const inputs = tx.inputs.map((input) => {
    const raw = previous.get(input.txid);
    if (!raw) throw new Error('input-verify-failed');
    return readP2shOutput(raw, input.txid, input.vout, group.script, net);
  });
  const outputs = tx.outputs.map((out) => readOutput(out, group, net));

  // What goes in of each asset comes out; what is left of the coin is the fee.
  const left = new Map<string | undefined, bigint>([[undefined, 0n]]);
  for (const c of inputs) left.set(c.assetName, (left.get(c.assetName) ?? 0n) + c.valueSats);
  for (const o of outputs) left.set(o.assetName, (left.get(o.assetName) ?? 0n) - o.valueSats);
  const feeSats = left.get(undefined)!;
  left.delete(undefined);
  if (feeSats < 0n || [...left.values()].some((v) => v !== 0n)) throw new Error('unbalanced');
  const policy = feePolicyFor(net);
  assertFeeSane(feeSats, policy);
  if (feeSats > BigInt(fullBytes(tx, group)) * policy.ceilingSatPerByte) throw new Error('fee-too-high');

  const text = (value: unknown) => (typeof value === 'string' ? value : '');
  return withSignatures(
    {
      group,
      net,
      record: {
        id: given.id,
        p2shAddress: group.address,
        blockchain: chain,
        partialTxHex: unsignedHex,
        proposerPubkey: text(given.proposerPubkey),
        description: typeof given.description === 'string' ? given.description : null,
        signatures: [],
        threshold: group.threshold,
        createdAt: text(given.createdAt),
        rejectorPubkeys: Array.isArray(given.rejectorPubkeys)
          ? given.rejectorPubkeys.filter((k) => typeof k === 'string')
          : [],
        participantPubkeys: [...group.pubkeys],
      },
      inputs,
      outputs,
      feeSats,
    },
    goodSignatures(tx, group, [given.signatures]),
  );
}

/**
 * reviewProposal with the transactions `record` spends read by `previousOf`
 * (null: there is no such transaction). What `previousOf` throws is passed on.
 */
export async function reviewFromChain(
  group: Group,
  record: unknown,
  previousOf: (txid: string) => Promise<string | null>,
  net: ChainNetwork,
): Promise<Review> {
  try {
    return reviewProposal(group, record, new Map(), net);
  } catch (err) {
    // Every other reason stands whatever the chain holds.
    if (!(err instanceof Error) || err.message !== 'input-verify-failed') throw err;
  }
  const previous = new Map<string, string>();
  for (const { txid, vout } of txFromHex((record as ProposalRecord).partialTxHex).inputs) {
    const raw = await previousOf(txid);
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

/** Another copy of the reviewed payment: the same bytes, or it throws. */
function sameProposal(reviewed: Review, record: unknown): Partial<ProposalRecord> {
  const given = (record ?? {}) as Partial<ProposalRecord>;
  let unsignedHex: string | null = null;
  try {
    ({ unsignedHex } = readBody(given.partialTxHex));
  } catch {
    // Not a transaction: not the one reviewed either.
  }
  if (unsignedHex !== reviewed.record.partialTxHex) throw new Error('proposal-changed');
  return given;
}

/**
 * Signs what was reviewed. `fresh` is the record as it stands now: if its bytes
 * are not the reviewed ones, nothing is signed (`proposal-changed`). Returns the
 * review with this signature and those of `fresh`; its record is what to send.
 */
export function signProposal(reviewed: Review, fresh: unknown, privateKey: Uint8Array): Review {
  const { signatures } = sameProposal(reviewed, fresh);
  const { group } = reviewed;
  const member = bytesToHex(secp256k1.getPublicKey(privateKey, true));
  if (!group.pubkeys.includes(member)) throw new Error('not-a-member');
  const tx = txFromHex(reviewed.record.partialTxHex);
  const all = goodSignatures(tx, group, [reviewed.record.signatures, signatures]);
  all.forEach((of, i) => (of[member] = bytesToHex(signP2shInput(tx, i, group.script, privateKey))));
  return withSignatures(reviewed, all);
}

/** Adds another copy's signatures to the review: the same bytes, or it throws
 *  `proposal-changed`. Two members who signed at once are brought together. */
export function joinSignatures(reviewed: Review, other: unknown): Review {
  const { signatures } = sameProposal(reviewed, other);
  const tx = txFromHex(reviewed.record.partialTxHex);
  return withSignatures(reviewed, goodSignatures(tx, reviewed.group, [reviewed.record.signatures, signatures]));
}

/** The signed transaction, ready to send. Throws `not-enough-signatures`. */
export function finalTransaction(reviewed: Review): { rawHex: string; txid: string } {
  const { group, record } = reviewed;
  if (!reviewed.enough) throw new Error('not-enough-signatures');
  const tx = txFromHex(record.partialTxHex);
  tx.inputs.forEach((input, i) => {
    // In the order the script names the keys, as CHECKMULTISIG reads them.
    const signatures = group.pubkeys
      .map((key) => record.signatures[i][key])
      .filter(Boolean)
      .slice(0, group.threshold);
    input.scriptSig = p2shScriptSig([EMPTY, ...signatures.map(hexToBytes)], group.script);
  });
  const { rawHex, txid } = serializeSignedTx(tx);
  return { rawHex, txid };
}

/**
 * The coins of a reviewed payment that are no longer on the group's address:
 * with any, it can never be sent. Only a read of the chain says so. A read that
 * fails throws, which says nothing about the payment.
 */
export async function spentCoins(client: ElectrumClient, reviewed: Review): Promise<P2shUtxo[]> {
  const unspent = await readP2shUtxos(client, reviewed.group.script, reviewed.net);
  const there = new Set(unspent.map((c) => `${c.txid}:${c.vout}`));
  return reviewed.inputs.filter((c) => !there.has(`${c.txid}:${c.vout}`));
}
