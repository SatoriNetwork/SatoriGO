// Creating an asset: what the screen does around the plan (assetIssuePlan.ts).
// The review is tied to the wallet and chain it was built on, the name is asked
// again just before the send, and what came of the send is one of three things.

import { activeChainTarget, activeFamily, liveService } from '../../store/liveStore';
import { networkFor, type ChainId } from '../../services/chain/chainParams';
import type { IssuePlan, IssueRequest } from '../../services/chain/assetIssuePlan';
import { CoinSendHeldError, isCleanBroadcastRejection, UnansweredCoinSendError } from '../../services/chain/unansweredSend';

/** The chains this screen is for. */
export const MINT_CHAINS: readonly ChainId[] = ['evrmore-mainnet', 'evrmore-testnet'];

/** The chain on screen when an asset can be made on it here, else null. */
export function mintChain(): ChainId | null {
  if (activeFamily() !== 'utxo') return null;
  const { chainId } = networkFor(activeChainTarget() as ChainId);
  return MINT_CHAINS.includes(chainId) ? chainId : null;
}

interface Where {
  walletId: string | null;
  chainId: ChainId | null;
}

function where(): Where {
  return { walletId: liveService().activeWalletId(), chainId: mintChain() };
}

function stillThere(at: Where): boolean {
  const now = where();
  return at.chainId !== null && now.chainId === at.chainId && now.walletId === at.walletId && liveService().isUnlocked();
}

/** A plan, and the wallet and chain it was built on. */
export interface Reviewed extends Where {
  plan: IssuePlan;
}

export async function buildForReview(request: IssueRequest): Promise<Reviewed> {
  const at = where();
  if (at.chainId === null) throw new Error('assets-not-supported');
  const plan = await liveService().buildIssue(request);
  if (!stillThere(at)) throw new Error('wallet-changed');
  return { ...at, plan };
}

export type IssueOutcome =
  | { kind: 'made'; txid: string }
  /** Nothing was sent, or the network refused it whole: nothing was destroyed. */
  | { kind: 'not-made'; why: 'name-taken' | 'wallet-changed' | 'refused'; words?: string }
  /** It may have gone through. Never tried a second time. */
  | { kind: 'unknown' };

const NAME_TAKEN = /already in the mempool|has already been used/i;

/**
 * The node's own reason, out of a refusal. The wallet's server words one as
 * "the transaction was rejected by network rules.\n\n<reason>\n[<the whole
 * transaction>]", and the wallet's client ends it with " (code 1)".
 */
function nodeReason(refusal: string): string {
  return refusal
    .replace(/^[\s\S]*?rejected by network rules\.?/i, '')
    .replace(/\s*\(code -?\d+\)\s*$/, '')
    .replace(/\s*\[[0-9a-f]*\]\s*$/i, '')
    .trim();
}

function outcomeOfError(err: unknown): IssueOutcome {
  if (!isCleanBroadcastRejection(err)) return { kind: 'unknown' };
  const words = nodeReason(err instanceof Error ? err.message : String(err));
  return { kind: 'not-made', why: NAME_TAKEN.test(words) ? 'name-taken' : 'refused', words };
}

/**
 * Send what was reviewed. `broadcast` is the store's (arm, then broadcast).
 * Throws only when nothing was sent and it can be tried again: the name could
 * not be checked, or an earlier send of the wallet's, whose answer was lost,
 * holds this one up (a CoinSendHeldError: its message is the words to show).
 */
export async function sendReviewed(
  reviewed: Reviewed,
  send: { arm(on: boolean): void; broadcast(rawHex: string): Promise<string> },
): Promise<IssueOutcome> {
  const name = reviewed.plan.issue.name;
  if (!stillThere(reviewed)) return { kind: 'not-made', why: 'wallet-changed' };
  if ((await liveService().assetOnChain(name)) !== null) return { kind: 'not-made', why: 'name-taken' };
  if (!stillThere(reviewed)) return { kind: 'not-made', why: 'wallet-changed' };
  send.arm(true);
  try {
    const txid = await send.broadcast(reviewed.plan.built.rawHex);
    liveService().forgetAssetMeta(name);
    return { kind: 'made', txid };
  } catch (err) {
    // Of the held kind, only the one for these very bytes means they may be out.
    if (err instanceof CoinSendHeldError && !(err instanceof UnansweredCoinSendError)) throw err;
    return outcomeOfError(err);
  } finally {
    send.arm(false);
  }
}
