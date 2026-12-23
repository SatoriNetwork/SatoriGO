// Creating an asset and issuing more of it (Evrmore and Ravencoin).
//
// SAFETY-CRITICAL: the burn is paid for good, so everything the node would
// refuse is refused here first. The burn amounts and addresses are each chain's
// src/chainparams.cpp; the name rules, the order of the outputs and the checks
// are its src/assets/assets.cpp (EvrmoreOrg/Evrmore, RavenProject/Ravencoin).
// The scripts are byte for byte those of the Magic app (assetIssue.test.ts).
//
// Outputs, in the order the node asks for (the change first, as Magic puts it):
//   main asset    change, burn, owner token NAME!, new asset
//   sub asset     change, burn, PARENT! back, owner token NAME!, new asset
//   unique asset  change, burn, PARENT! back, new asset
//   reissue       change, burn, NAME! back, reissue

import { bytesToHex, concatBytes, hexToBytes } from '@noble/hashes/utils';
import { base58 } from '@scure/base';
import { ASSET_SATS, MAX_ASSET_SATS, decodeAssetScript, OP_DROP, OP_EVR_ASSET, type AssetMarkerPrefix } from './assetScript';
import { addressToHash160, hash160, p2pkhScript } from './keys';
import { scriptHashLock } from './p2sh';
import { DUST_THRESHOLD_SATS, signOwnOutputs, type BuiltTx, type SignableUtxo, type TxOut } from './txBuilder';
import { UNIQUE_TAG } from './assetName';

export { ASSET_SATS, MAX_ASSET_SATS };

export type IssueKind = 'root' | 'sub' | 'unique';

export interface IssueChain {
  marker: AssetMarkerPrefix;
  pubKeyHash: number;
  scriptHash: number;
  /** Ravencoin reads asset data only after a pay-to-pubkey-hash script, so an
   *  asset sent to a script address there would not be an asset at all. */
  assetsAtScriptAddress: boolean;
  burn: Record<IssueKind | 'reissue', { address: string; sats: bigint }>;
  reserved: RegExp;
}

function burns(root: string, sub: string, unique: string, reissue: string): IssueChain['burn'] {
  return {
    root: { address: root, sats: 500n * ASSET_SATS },
    sub: { address: sub, sats: 100n * ASSET_SATS },
    unique: { address: unique, sats: 5n * ASSET_SATS },
    reissue: { address: reissue, sats: 100n * ASSET_SATS },
  };
}

const EVRMORE_RESERVED = /^(EVR|EVER|EVRMORE|EVERMORE|EVRMORECOIN|EVERMORECOIN|EVRS|EVERS|EVRMORES|EVERMORES|EVRMORECOINS|EVERMORECOINS|RVN|RAVEN|RAVENCOIN|RVNS|RAVENS|RAVENCOINS)$/;
const RAVENCOIN_RESERVED = /^(RVN|RAVEN|RAVENCOIN)$/;

export const EVRMORE_ISSUE: IssueChain = {
  marker: 'evr',
  pubKeyHash: 33,
  scriptHash: 92,
  assetsAtScriptAddress: true,
  burn: burns(
    'EXissueAssetXXXXXXXXXXXXXXXXYiYRBD',
    'EXissueSubAssetXXXXXXXXXXXXXWW1ASo',
    'EXissueUniqueAssetXXXXXXXXXXTZjZJ5',
    'EXReissueAssetXXXXXXXXXXXXXXY1ANQH',
  ),
  reserved: EVRMORE_RESERVED,
};

/** Also what a private test network (regtest) takes. */
export const EVRMORE_TESTNET_ISSUE: IssueChain = {
  ...EVRMORE_ISSUE,
  pubKeyHash: 111,
  scriptHash: 196,
  burn: burns(
    'n1issueAssetXXXXXXXXXXXXXXXXWdnemQ',
    'n1issueSubAssetXXXXXXXXXXXXXbNiH6v',
    'n1issueUniqueAssetXXXXXXXXXXS4695i',
    'n1ReissueAssetXXXXXXXXXXXXXXWG9NLd',
  ),
};

export const RAVENCOIN_ISSUE: IssueChain = {
  marker: 'rvn',
  pubKeyHash: 60,
  scriptHash: 122,
  assetsAtScriptAddress: false,
  burn: burns(
    'RXissueAssetXXXXXXXXXXXXXXXXXhhZGt',
    'RXissueSubAssetXXXXXXXXXXXXXWcwhwL',
    'RXissueUniqueAssetXXXXXXXXXXWEAe58',
    'RXReissueAssetXXXXXXXXXXXXXXVEFAWu',
  ),
  reserved: RAVENCOIN_RESERVED,
};

/** null: this chain has no asset creation here. By chain, never by marker:
 *  other chains share Ravencoin's markers with burns of their own. */
export function issueChainFor(net: { chainId: string }): IssueChain | null {
  if (net.chainId === 'evrmore-mainnet') return EVRMORE_ISSUE;
  if (net.chainId === 'evrmore-testnet') return EVRMORE_TESTNET_ISSUE;
  if (net.chainId === 'ravencoin-mainnet') return RAVENCOIN_ISSUE;
  return null;
}

// ---------------------------------------------------------------------------
// names, amounts, IPFS text
// ---------------------------------------------------------------------------

export function issueKindOf(name: string): IssueKind {
  if (name.includes('#')) return 'unique';
  return name.includes('/') ? 'sub' : 'root';
}

/** The asset a sub or unique asset hangs under; null for a main asset. */
export function parentOf(name: string): string | null {
  const kind = issueKindOf(name);
  if (kind === 'root') return null;
  return name.slice(0, kind === 'unique' ? name.indexOf('#') : name.lastIndexOf('/'));
}

function partProblem(part: string): string | null {
  if (!/^[A-Z0-9._]+$/.test(part)) return 'Use only capital letters, numbers, dots and underscores.';
  if (/^[._]|[._]$/.test(part)) return 'A dot or underscore cannot start or end a name.';
  if (/[._]{2}/.test(part)) return 'Dots and underscores cannot be next to each other.';
  return null;
}

/** null when the chain takes `name` (a whole name: ABC, ABC/SUB or ABC#tag);
 *  otherwise what is wrong with it, in words for the person typing it. */
export function assetNameProblem(name: string, chain: IssueChain): string | null {
  if (name === '') return 'Enter a name.';
  const kind = issueKindOf(name);
  const tagAt = kind === 'unique' ? name.indexOf('#') : name.length;
  const [root, ...subs] = name.slice(0, tagAt).split('/');
  const rootProblem = partProblem(root);
  if (rootProblem) return rootProblem;
  if (root.length < 3 || root.length > 30) return 'A name has 3 to 30 characters.';
  if (chain.reserved.test(root)) return 'That name is reserved.';
  for (const sub of subs) {
    if (sub === '') return 'Add a name after the /.';
    const problem = partProblem(sub);
    if (problem) return problem;
  }
  if (kind === 'unique') {
    const tag = name.slice(tagAt + 1);
    if (tag === '') return 'Add a tag after the #.';
    if (!UNIQUE_TAG.test(tag)) return 'A tag takes letters, numbers and @ $ % & * ( ) [ ] { } _ . ? : -.';
    return name.length > 31 ? 'The whole name can have at most 31 characters.' : null;
  }
  return name.length > 30 ? 'The whole name can have at most 30 characters.' : null;
}

/** Whether `sats` can be written with `units` decimal places. */
function fitsUnits(sats: bigint, units: number): boolean {
  return sats % 10n ** BigInt(8 - units) === 0n;
}

export function amountProblem(sats: bigint, units: number): string | null {
  if (!Number.isInteger(units) || units < 0 || units > 8) return 'Decimals go from 0 to 8.';
  if (sats <= 0n) return 'The amount must be more than 0.';
  if (sats > MAX_ASSET_SATS) return 'The most there can be is 21,000,000,000.';
  if (!fitsUnits(sats, units)) return 'The amount has more decimal places than the asset.';
  return null;
}

/** The 34 bytes the chain stores for a Qm... IPFS hash or a 64-character
 *  transaction id; null for anything else (the chain takes no other IPFS form). */
export function ipfsBytes(text: string): Uint8Array | null {
  if (/^[0-9a-fA-F]{64}$/.test(text)) return concatBytes(Uint8Array.of(0x54, 0x20), hexToBytes(text.toLowerCase()));
  if (!/^Qm[1-9A-HJ-NP-Za-km-z]{44}$/.test(text)) return null;
  const bytes = base58.decode(text);
  return bytes.length === 34 && bytes[0] === 0x12 && bytes[1] === 0x20 ? bytes : null;
}

/** The text ipfsBytes made those bytes of: a transaction id in hex, or a Qm hash. */
export function ipfsText(bytes: Uint8Array): string {
  return bytes[0] === 0x54 ? bytesToHex(bytes.slice(2)) : base58.encode(bytes);
}

// ---------------------------------------------------------------------------
// what is issued
// ---------------------------------------------------------------------------

export interface NewAssetIssue {
  type: 'new';
  /** The whole name: ABC, ABC/SUB or ABC#tag. */
  name: string;
  amountSats: bigint;
  /** Decimal places, 0..8. */
  units: number;
  reissuable: boolean;
  /** From ipfsBytes. */
  ipfs?: Uint8Array;
}

export interface ReissueIssue {
  type: 'reissue';
  name: string;
  /** More units to make; 0 to change only the rest. */
  addSats: bigint;
  /** Decimal places from now on; never fewer than `oldUnits`. */
  units: number;
  /** What the chain says of the asset today. */
  oldUnits: number;
  supplySats: bigint;
  reissuable: boolean;
  /** Absent keeps the asset's present IPFS text. */
  ipfs?: Uint8Array;
}

export type Issue = NewAssetIssue | ReissueIssue;

/** What the chain would refuse of an issue. Its message is for a person. */
export class IssueProblemError extends Error {}

export function issueProblem(chain: IssueChain, issue: Issue): string | null {
  const nameProblem = assetNameProblem(issue.name, chain);
  if (nameProblem) return nameProblem;
  if (issue.ipfs && issue.ipfs.length !== 34) return 'IPFS text must be 34 bytes.';
  const unique = issueKindOf(issue.name) === 'unique';
  if (issue.type === 'new') {
    if (unique && (issue.amountSats !== ASSET_SATS || issue.units !== 0 || issue.reissuable)) {
      return 'A unique asset is exactly 1, with no decimals, and cannot be changed.';
    }
    return amountProblem(issue.amountSats, issue.units);
  }
  if (unique) return 'A unique asset cannot be changed.';
  if (issue.addSats < 0n) return 'The amount cannot be less than 0.';
  if (issue.units < issue.oldUnits) return 'Decimal places can only be added.';
  if (issue.units > 8 || !Number.isInteger(issue.units)) return 'Decimals go from 0 to 8.';
  if (issue.addSats >= MAX_ASSET_SATS || issue.supplySats + issue.addSats > MAX_ASSET_SATS) {
    return 'The most there can be is 21,000,000,000.';
  }
  // The node checks the new amount against the decimals the asset has now.
  if (!fitsUnits(issue.addSats, issue.oldUnits)) return 'The amount has more decimal places than the asset.';
  return null;
}

/** The owner token this spends and sends back, which the caller must include
 *  among its inputs; null when none is needed (a new main asset). */
export function ownerTokenSpent(issue: Issue): string | null {
  if (issue.type === 'reissue') return `${issue.name}!`;
  const parent = parentOf(issue.name);
  return parent === null ? null : `${parent}!`;
}

/** Where the coin destroyed for `issue` goes, and how much. */
export function burnOf(chain: IssueChain, issue: Issue): { address: string; sats: bigint } {
  return chain.burn[issue.type === 'reissue' ? 'reissue' : issueKindOf(issue.name)];
}

export function issueBurnSats(chain: IssueChain, issue: Issue): bigint {
  return burnOf(chain, issue).sats;
}

// ---------------------------------------------------------------------------
// scripts
// ---------------------------------------------------------------------------

/** The script that pays `address`, which must be one of this chain's. */
function addressScript(chain: IssueChain, address: string): { script: Uint8Array; isScriptAddress: boolean } {
  const { version, hash } = addressToHash160(address);
  if (version === chain.pubKeyHash) return { script: p2pkhScript(hash), isScriptAddress: false };
  if (version === chain.scriptHash) {
    return { script: scriptHashLock(hash), isScriptAddress: true };
  }
  throw new Error('That address is not one of this chain');
}

function amountLE(sats: bigint): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, sats, true);
  return out;
}

function text(value: string): Uint8Array {
  return Uint8Array.from(value, (c) => c.charCodeAt(0));
}

/** <address script> OP_ASSET <push: marker, kind, name, rest> OP_DROP */
function assetOutput(
  chain: IssueChain,
  address: string,
  kind: 'q' | 'o' | 'r' | 't',
  name: string,
  ...rest: Uint8Array[]
): TxOut {
  const target = addressScript(chain, address);
  if (target.isScriptAddress && !chain.assetsAtScriptAddress) {
    throw new Error('An address of this kind cannot hold assets on this chain');
  }
  const blob = concatBytes(text(chain.marker), text(kind), Uint8Array.of(name.length), text(name), ...rest);
  const push = blob.length < 0x4c ? Uint8Array.of(blob.length) : Uint8Array.of(0x4c, blob.length);
  return {
    valueSats: 0n,
    scriptPubKey: concatBytes(target.script, Uint8Array.of(OP_EVR_ASSET), push, blob, Uint8Array.of(OP_DROP)),
  };
}

function assetOutputOf(chain: IssueChain, issue: Issue, to: string): TxOut {
  const reissuable = issue.reissuable ? 1 : 0;
  if (issue.type === 'new') {
    return assetOutput(
      chain, to, 'q', issue.name,
      amountLE(issue.amountSats),
      Uint8Array.of(issue.units, reissuable, issue.ipfs ? 1 : 0),
      issue.ipfs ?? new Uint8Array(0),
    );
  }
  // A reissue writes 0xff for "decimals unchanged" and has no IPFS flag.
  return assetOutput(
    chain, to, 'r', issue.name,
    amountLE(issue.addSats),
    Uint8Array.of(issue.units === issue.oldUnits ? 0xff : issue.units, reissuable),
    issue.ipfs ?? new Uint8Array(0),
  );
}

/**
 * The outputs of the transaction. `to` gets what is made (the asset, and its
 * owner token); `changeAddress` gets the coin change and the owner token that
 * was spent. The inputs are the caller's: coins for the burn and the fee, and
 * the owner token ownerTokenSpent names. Signing is left to the caller (a
 * multisig group signs its own way); buildAndSignIssue does it for plain keys.
 */
export function issueOutputs(
  chain: IssueChain,
  issue: Issue,
  { to, changeAddress, changeSats }: { to: string; changeAddress: string; changeSats: bigint },
): TxOut[] {
  const problem = issueProblem(chain, issue);
  if (problem) throw new IssueProblemError(problem);
  const outputs: TxOut[] = [];
  if (changeSats > 0n) outputs.push({ valueSats: changeSats, scriptPubKey: addressScript(chain, changeAddress).script });
  const burn = burnOf(chain, issue);
  outputs.push({ valueSats: burn.sats, scriptPubKey: addressScript(chain, burn.address).script });
  const spent = ownerTokenSpent(issue);
  if (spent) outputs.push(assetOutput(chain, changeAddress, 't', spent, amountLE(ASSET_SATS)));
  if (issue.type === 'new' && issueKindOf(issue.name) !== 'unique') {
    outputs.push(assetOutput(chain, to, 'o', `${issue.name}!`));
  }
  outputs.push(assetOutputOf(chain, issue, to));
  return outputs;
}

/** Size in bytes with `inputs` pay-to-pubkey-hash inputs, for the fee. */
export function issueTxBytes(outputs: TxOut[], inputs: number): number {
  return outputs.reduce((sum, o) => sum + 9 + o.scriptPubKey.length, 10 + 149 * inputs);
}

/**
 * Build and sign with the wallet's own keys. `coinInputs` pay the burn and the
 * fee; `ownerInput` is the owner token ownerTokenSpent names.
 */
export function buildAndSignIssue(params: {
  chain: IssueChain;
  issue: Issue;
  to: string;
  changeAddress: string;
  coinInputs: SignableUtxo[];
  ownerInput?: SignableUtxo;
  feeSats: bigint;
}): BuiltTx {
  const { chain, issue, to, changeAddress, coinInputs, ownerInput, feeSats } = params;
  const needed = ownerTokenSpent(issue);
  if (!needed && ownerInput) throw new Error('A new main asset spends no owner token');
  if (needed) {
    const held = ownerInput && decodeAssetScript(ownerInput.scriptPubKeyHex, chain.marker);
    const mine = held && hash160(ownerInput.publicKey).every((byte, i) => byte === held.p2pkhHash160[i]);
    if (!held || !mine || held.transfer.name !== needed || held.transfer.amount !== ASSET_SATS) {
      throw new Error(`This needs your owner token ${needed}`);
    }
  }
  // A plain pay-to-pubkey-hash script is 25 bytes; an asset spent as coin would be lost.
  if (coinInputs.some((u) => u.scriptPubKeyHex.length !== 50)) throw new Error('Only plain coin can pay the burn and the fee');
  const change = coinInputs.reduce((sum, u) => sum + u.valueSats, 0n) - issueBurnSats(chain, issue) - feeSats;
  if (coinInputs.length === 0 || change < 0n) throw new Error('Not enough coin for the burn and the fee');
  const sendChange = change > DUST_THRESHOLD_SATS;
  const outputs = issueOutputs(chain, issue, { to, changeAddress, changeSats: sendChange ? change : 0n });
  const inputs = ownerInput ? [ownerInput, ...coinInputs] : coinInputs;
  return signOwnOutputs(inputs, outputs, sendChange ? feeSats : feeSats + change);
}
