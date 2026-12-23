// Creating an asset and changing one, for the wallet's own keys: whether a name
// is free, what the chain says of an asset, and the signed transaction a review
// shows before anything is sent.
//
// SAFETY-CRITICAL: what is planned here destroys coin for good once broadcast.
// Nothing here broadcasts.

import { bytesToHex } from '@noble/hashes/utils';
import { base58 } from '@scure/base';
import { feePolicyFor, type EvrmoreNetwork } from './chainParams';
import { assertFeeSane } from './feePolicy';
import { ELECTRUM_METHODS } from './network';
import type { ElectrumClient } from './electrumTypes';
import { addressToElectrumScripthash, addressToHash160, type DerivedKey } from './keys';
import { electrumListUnspent, SUPPLY_DIGITS } from './electrumClient';
import { buildTransferAssetScriptFromHash160 } from './assetScript';
import type { BuiltTx, SignableUtxo } from './txBuilder';
import { verifyInputAmounts } from './verifyUtxo';
import {
  ASSET_SATS,
  buildAndSignIssue,
  ipfsBytes,
  issueBurnSats,
  issueChainFor,
  issueOutputs,
  issueTxBytes,
  ownerTokenSpent,
  type Issue,
} from './assetIssue';

/** What the person asked for, as the screen has it. */
export interface IssueRequest {
  /** `new` makes an asset; `reissue` makes more of one, or changes the rest. */
  type: 'new' | 'reissue';
  /** The whole name: ABC, ABC/SUB or ABC#tag. */
  name: string;
  /** How many to make; for a reissue how many more, and 0 is allowed. */
  amountSats: bigint;
  /** Decimal places, 0..8. */
  units: number;
  reissuable: boolean;
  /** The IPFS hash or transaction id as typed; '' for none, and a reissue
   *  then keeps the present one. */
  ipfsText: string;
}

export interface IssuePlan {
  built: BuiltTx;
  issue: Issue;
  /** Destroyed for good when this is sent. */
  burnSats: bigint;
  feeSats: bigint;
  /** Where what is made goes: the wallet's own first address. */
  to: string;
}

/** The wallet's coin does not cover the burn and the fee. */
export class NotEnoughCoinError extends Error {
  constructor(
    readonly burnSats: bigint,
    readonly feeSats: bigint,
    readonly haveSats: bigint,
  ) {
    super('not-enough-coin');
    this.name = 'NotEnoughCoinError';
  }

  get missingSats(): bigint {
    return this.burnSats + this.feeSats - this.haveSats;
  }
}

/** The issue spends an owner token that none of the wallet's addresses holds. */
export class NoOwnerTokenError extends Error {
  constructor(readonly token: string) {
    super('no-owner-token');
    this.name = 'NoOwnerTokenError';
  }
}

/** The asset can no longer be changed. */
export class AssetLockedError extends Error {
  constructor(readonly asset: string) {
    super('asset-locked');
    this.name = 'AssetLockedError';
  }
}

/** The change asked for would leave the asset as it is: 100 EVR for nothing. */
export class NothingToChangeError extends Error {
  constructor() {
    super('nothing-to-change');
    this.name = 'NothingToChangeError';
  }
}

export class NotInABlockError extends Error {
  constructor(readonly asset: string) {
    super('not-in-a-block');
    this.name = 'NotInABlockError';
  }
}

/** What the chain says of an asset today. */
export interface AssetOnChain {
  units: number;
  reissuable: boolean;
  hasIpfs: boolean;
  /** How many there are. */
  supplySats: bigint;
  /** Its IPFS text as the server writes it: the 34 bytes in base 58. */
  ipfs?: string;
  /**
   * The server answered from its mempool: a change of the asset, or its making, is not in a block yet. The count
   * is then none to show: it says what will be, or for some seconds after the block, counts the change twice.
   */
  pending?: boolean;
}

/**
 * Whether a reissue asking for `request` would leave the asset as `now` has it:
 * none more, the same decimal places, as open to change, and no IPFS text but the
 * one it has. Text the chain cannot store is not judged here: it is refused.
 */
export function changesNothing(request: IssueRequest, now: AssetOnChain): boolean {
  if (request.amountSats !== 0n || request.units !== now.units || request.reissuable !== now.reissuable) return false;
  const typed = request.ipfsText.trim();
  if (typed === '') return true;
  const ipfs = ipfsBytes(typed);
  return ipfs !== null && base58.encode(ipfs) === now.ipfs;
}

/**
 * The asset called exactly `name`, or null when the name is free. Asked of the
 * server every time (an asset still waiting for a block counts), never from a
 * cache, and the name goes as typed: a unique asset's tag keeps its small letters.
 */
export async function assetOnChain(client: ElectrumClient, name: string): Promise<AssetOnChain | null> {
  const raw = await client.request<Record<string, unknown> | null>(ELECTRUM_METHODS.assetGetMeta, [name]);
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('asset-lookup-failed');
  if (Object.keys(raw).length === 0) return null;
  // Above 2^53 the number is rounded already: the digits are what is exact.
  const supply = raw[SUPPLY_DIGITS] ?? raw.sats_in_circulation;
  if (typeof raw.divisions !== 'number' || !(typeof supply === 'string' || Number.isSafeInteger(supply))) {
    throw new Error('asset-lookup-failed');
  }
  const height = (raw.source as { height?: unknown } | undefined)?.height;
  return {
    units: raw.divisions,
    reissuable: Boolean(raw.reissuable),
    hasIpfs: Boolean(raw.has_ipfs),
    supplySats: BigInt(supply as string | number),
    ...(typeof raw.ipfs === 'string' ? { ipfs: raw.ipfs } : {}),
    ...(typeof height === 'number' && height < 0 ? { pending: true } : {}),
  };
}

async function issueOf(client: ElectrumClient, request: IssueRequest): Promise<Issue> {
  const typed = request.ipfsText.trim();
  const ipfs = typed === '' ? undefined : ipfsBytes(typed);
  // Text the chain cannot store stops here: an asset made without it could
  // never be given it back where the asset cannot be changed.
  if (ipfs === null) throw new Error('ipfs-unreadable');
  const { name, amountSats, units, reissuable } = request;
  const asked = { name, units, reissuable, ...(ipfs ? { ipfs } : {}) };
  if (request.type === 'new') return { type: 'new', amountSats, ...asked };
  // Planned on what the chain says now, not on what a screen read earlier.
  const now = await assetOnChain(client, name);
  if (!now) throw new Error('unknown-asset');
  if (now.pending) throw new NotInABlockError(name);
  if (!now.reissuable) throw new AssetLockedError(name);
  if (changesNothing(request, now)) throw new NothingToChangeError();
  return { type: 'reissue', addSats: amountSats, oldUnits: now.units, supplySats: now.supplySats, ...asked };
}

/** What a plan needs of the wallet (LiveWalletService.buildIssue hands it over). */
export interface IssueWallet {
  client: ElectrumClient;
  net: EvrmoreNetwork;
  /** The wallet's keys, the first address first. */
  keys: DerivedKey[];
  /** Its spendable plain coin. */
  coins: SignableUtxo[];
  feeRateSatPerByte: bigint;
}

/**
 * The owner token `token`, at whichever of the wallet's addresses holds it. It is
 * claimed under a transfer's script; one that has not moved since it was made
 * sits in another, and verifyInputAmounts gives back the chain's to sign over.
 */
async function findOwnerToken(wallet: IssueWallet, token: string): Promise<SignableUtxo | undefined> {
  for (const key of wallet.keys) {
    const listed = await electrumListUnspent(wallet.client, addressToElectrumScripthash(key.address), token);
    // While anything to the address waits for a block, all of it is listed here.
    const held = listed.find((u) => u.asset === token);
    if (!held) continue;
    const { hash } = addressToHash160(key.address);
    return {
      txid: held.tx_hash,
      vout: held.tx_pos,
      valueSats: ASSET_SATS,
      scriptPubKeyHex: bytesToHex(buildTransferAssetScriptFromHash160(hash, token, ASSET_SATS, wallet.net.assetMarkerPrefix)),
      privateKey: key.privateKey,
      publicKey: key.publicKey,
    };
  }
  return undefined;
}

/** Build and sign for review. Throws NotEnoughCoinError when coin is short,
 *  NoOwnerTokenError or AssetLockedError when the wallet may not issue it,
 *  NothingToChangeError for a change that is none, and NotInABlockError for one
 *  of an asset whose last change, or making, waits for its block. */
export async function planIssue(wallet: IssueWallet, request: IssueRequest): Promise<IssuePlan> {
  const chain = issueChainFor(wallet.net);
  if (!chain) throw new Error('assets-not-supported');
  const issue = await issueOf(wallet.client, request);
  const own = wallet.keys[0].address;
  const burnSats = issueBurnSats(chain, issue);
  // Sized with a change output, which nearly every one has. What the chain would
  // refuse of the issue itself is refused here.
  const outputs = issueOutputs(chain, issue, { to: own, changeAddress: own, changeSats: 1n });

  const token = ownerTokenSpent(issue);
  const owner = token === null ? undefined : await findOwnerToken(wallet, token);
  if (token !== null && !owner) throw new NoOwnerTokenError(token);
  const tokenInputs = owner ? [owner] : [];
  const feeFor = (coins: number) => wallet.feeRateSatPerByte * BigInt(issueTxBytes(outputs, tokenInputs.length + coins));

  const coinInputs: SignableUtxo[] = [];
  let have = 0n;
  let feeSats = feeFor(1);
  for (const coin of [...wallet.coins].sort((a, b) => (a.valueSats < b.valueSats ? 1 : a.valueSats > b.valueSats ? -1 : 0))) {
    coinInputs.push(coin);
    have += coin.valueSats;
    feeSats = feeFor(coinInputs.length);
    if (have >= burnSats + feeSats) break;
  }
  if (have < burnSats + feeSats) throw new NotEnoughCoinError(burnSats, feeSats, have);

  // The signature does not cover an input's amount: a server that lies about
  // one would have the difference paid as fee.
  const claim = ({ txid, vout, valueSats, scriptPubKeyHex }: SignableUtxo, kind: 'asset' | 'evr') =>
    ({ txid, vout, valueSats, scriptPubKeyHex, kind });
  const chainScripts = await verifyInputAmounts(
    wallet.client,
    [...tokenInputs.map((u) => claim(u, 'asset')), ...coinInputs.map((u) => claim(u, 'evr'))],
    wallet.net.assetMarkerPrefix,
  );
  // The token leads the list verified above.
  const ownerInput = owner && { ...owner, scriptPubKeyHex: chainScripts[0] };
  const built = buildAndSignIssue({ chain, issue, to: own, changeAddress: own, coinInputs, ownerInput, feeSats });
  assertFeeSane(built.feeSats, feePolicyFor(wallet.net));
  return { built, issue, burnSats, feeSats: built.feeSats, to: own };
}
