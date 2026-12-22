// Creating an asset, for the wallet's own keys: whether a name is free, and the
// signed transaction a review shows before anything is sent.
//
// SAFETY-CRITICAL: what is planned here destroys coin for good once broadcast.
// Nothing here broadcasts.

import { feePolicyFor, type EvrmoreNetwork } from './chainParams';
import { assertFeeSane } from './feePolicy';
import { ELECTRUM_METHODS } from './network';
import type { ElectrumClient } from './electrumTypes';
import type { DerivedKey } from './keys';
import type { BuiltTx, SignableUtxo } from './txBuilder';
import { verifyInputAmounts } from './verifyUtxo';
import {
  buildAndSignIssue,
  ipfsBytes,
  issueBurnSats,
  issueChainFor,
  issueOutputs,
  issueTxBytes,
  type Issue,
} from './assetIssue';

/** What the person asked for, as the screen has it. */
export interface IssueRequest {
  type: 'new';
  /** The whole name: ABC. */
  name: string;
  amountSats: bigint;
  /** Decimal places, 0..8. */
  units: number;
  reissuable: boolean;
  /** The IPFS hash or transaction id as typed; '' for none. */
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

/** What the chain says of an asset today. */
export interface AssetOnChain {
  units: number;
  reissuable: boolean;
  hasIpfs: boolean;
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
  return {
    units: typeof raw.divisions === 'number' ? raw.divisions : 0,
    reissuable: Boolean(raw.reissuable),
    hasIpfs: Boolean(raw.has_ipfs),
  };
}

function issueOf(request: IssueRequest): Issue {
  const typed = request.ipfsText.trim();
  const ipfs = typed === '' ? undefined : ipfsBytes(typed);
  // Text the chain cannot store stops here: an asset made without it could
  // never be given it back where the asset cannot be changed.
  if (ipfs === null) throw new Error('ipfs-unreadable');
  return {
    type: 'new',
    name: request.name,
    amountSats: request.amountSats,
    units: request.units,
    reissuable: request.reissuable,
    ...(ipfs ? { ipfs } : {}),
  };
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

/** Build and sign for review. Throws NotEnoughCoinError when coin is short. */
export async function planIssue(wallet: IssueWallet, request: IssueRequest): Promise<IssuePlan> {
  const chain = issueChainFor(wallet.net);
  if (!chain) throw new Error('assets-not-supported');
  const issue = issueOf(request);
  const own = wallet.keys[0].address;
  const burnSats = issueBurnSats(chain, issue);
  // Sized with a change output, which nearly every one has.
  const outputs = issueOutputs(chain, issue, { to: own, changeAddress: own, changeSats: 1n });

  const coinInputs: SignableUtxo[] = [];
  let have = 0n;
  let feeSats = wallet.feeRateSatPerByte * BigInt(issueTxBytes(outputs, 1));
  for (const coin of [...wallet.coins].sort((a, b) => (a.valueSats < b.valueSats ? 1 : a.valueSats > b.valueSats ? -1 : 0))) {
    coinInputs.push(coin);
    have += coin.valueSats;
    feeSats = wallet.feeRateSatPerByte * BigInt(issueTxBytes(outputs, coinInputs.length));
    if (have >= burnSats + feeSats) break;
  }
  if (have < burnSats + feeSats) throw new NotEnoughCoinError(burnSats, feeSats, have);

  // The signature does not cover an input's amount: a server that lies about
  // one would have the difference paid as fee.
  await verifyInputAmounts(
    wallet.client,
    coinInputs.map((u) => ({ txid: u.txid, vout: u.vout, valueSats: u.valueSats, scriptPubKeyHex: u.scriptPubKeyHex, kind: 'evr' as const })),
    wallet.net.assetMarkerPrefix,
  );
  const built = buildAndSignIssue({ chain, issue, to: own, changeAddress: own, coinInputs, feeSats });
  assertFeeSane(built.feeSats, feePolicyFor(wallet.net));
  return { built, issue, burnSats, feeSats: built.feeSats, to: own };
}
