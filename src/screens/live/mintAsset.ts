// Creating or changing an asset: what the screen does around the plan
// (assetIssuePlan.ts). The review is tied to the wallet and chain it was built
// on, a new name is asked again just before the send, and what came of the send
// is one of three things.

import { activeChainTarget, activeFamily, liveService } from '../../store/liveStore';
import { networkFor, type ChainId } from '../../services/chain/chainParams';
import type { IssuePlan, IssueRequest } from '../../services/chain/assetIssuePlan';
import { CoinSendHeldError, isCleanBroadcastRejection, nodeReason, UnansweredCoinSendError } from '../../services/chain/unansweredSend';

/** Evrmore's chains: where an asset is made here, and where shared wallets are too (group/groups.ts). */
export const MINT_CHAINS: readonly ChainId[] = ['evrmore-mainnet', 'evrmore-testnet'];

/** The chain on screen when it is one of those, else null. */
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
  /** The IPFS text the plan was built with: the form's field may hold another by now. */
  ipfsText: string;
}

export async function buildForReview(request: IssueRequest): Promise<Reviewed> {
  const at = where();
  if (at.chainId === null) throw new Error('assets-not-supported');
  const plan = await liveService().buildIssue(request);
  if (!stillThere(at)) throw new Error('wallet-changed');
  return { ...at, plan, ipfsText: request.ipfsText.trim() };
}

export type IssueOutcome =
  | { kind: 'made'; txid: string }
  /** Nothing was sent, or the network refused it whole: nothing was destroyed. */
  | { kind: 'not-made'; why: 'name-taken' | 'wallet-changed' | 'not-in-a-block' | 'refused'; words?: string }
  /** It may have gone through. Never tried a second time. */
  | { kind: 'unknown' };

const NAME_TAKEN = /already in the mempool|has already been used/i;

// The node changes an asset only once its making, and the change before, are in a block.
const NOT_IN_A_BLOCK = /reissue-chaining-not-allowed|reissue asset: asset_name '[^']*' doesn't exist/i;

function outcomeOfError(err: unknown): IssueOutcome {
  if (!isCleanBroadcastRejection(err)) return { kind: 'unknown' };
  const words = nodeReason(err);
  const why = NAME_TAKEN.test(words) ? 'name-taken' : NOT_IN_A_BLOCK.test(words) ? 'not-in-a-block' : 'refused';
  return { kind: 'not-made', why, words };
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
  const { type, name } = reviewed.plan.issue;
  if (!stillThere(reviewed)) return { kind: 'not-made', why: 'wallet-changed' };
  // A change is of an asset that is there: only a new name has to be free.
  if (type === 'new' && (await liveService().assetOnChain(name)) !== null) return { kind: 'not-made', why: 'name-taken' };
  if (!stillThere(reviewed)) return { kind: 'not-made', why: 'wallet-changed' };
  send.arm(true);
  try {
    const txid = await send.broadcast(reviewed.plan.built.rawHex);
    return { kind: 'made', txid };
  } catch (err) {
    // Of the held kind, only the one for these very bytes means they may be out.
    if (err instanceof CoinSendHeldError && !(err instanceof UnansweredCoinSendError)) throw err;
    return outcomeOfError(err);
  } finally {
    send.arm(false);
    // Whatever came of it, what was read of the asset before may no longer be true.
    liveService().forgetAssetMeta(name);
  }
}
