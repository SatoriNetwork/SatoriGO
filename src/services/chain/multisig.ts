// A shared wallet (M of N) on Evrmore, as Magic keeps one: the group, a payment
// it proposes, and the signatures on it. Pure: plain records in and out, no
// screen and no relay. What the records say is never taken on trust: a group is
// the one its own keys work out to, what a coin holds is read from the
// transaction that made it, and a signature counts once it verifies.

import { sha256 } from '@noble/hashes/sha256';
import { concatBytes, hexToBytes } from '@noble/hashes/utils';
import { base58check } from '@scure/base';
import * as secp256k1 from '@noble/secp256k1';
import type { ChainNetwork } from './chainParams';
import { hash160 } from './keys';
import { p2shAddress } from './p2sh';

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
