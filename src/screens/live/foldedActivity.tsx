// Which Activity rows are folded away, said once for Home's Activity, the tab's
// badge, an asset's own list, a row's page and Send. Anyone can make a token log
// a transfer from the person's address (address poisoning): such a row carries a
// stranger's address into their history as if they had paid it.
//
// A token row, one with a contract, is judged by what the wallet says of that
// contract, never by the name the token gives itself, and no verdict is not a
// pass. The chain's own coin has
// none, staking rows are the coin's, and no row of another chain has one: all of
// those read as they always did.

import { useMemo } from 'react';
import { activeEvmChain, countUnread, nativeTickerFor, useLiveStore } from '../../store/liveStore';
import type { LiveTransaction } from '../../services/chain/electrumProvider';
import { displaySymbol } from '../../services/displaySymbol';

/** 'unlisted': an arrival of a token the wallet does not vouch for. 'unchecked':
 *  one of a token it holds and has no verdict on yet (the token list or the mark
 *  did not answer). 'empty': a token row that moved nothing. 'unvouched': a
 *  "sent" row of a token the wallet does not vouch for and the person did not add. */
export type Folded = 'unlisted' | 'unchecked' | 'empty' | 'unvouched';

/** Contracts are lower case, as rows carry them. */
interface FoldRule {
  /** The chain's own tokens and those judged listed. */
  vouched: ReadonlySet<string>;
  /** Those and the ones the person added: their "sent" rows are kept. */
  keptOut: ReadonlySet<string>;
  /** Those and the ones judged unlisted. */
  judged: ReadonlySet<string>;
  /** Added or found ones with no verdict yet: asked about again at each refresh. */
  waiting: ReadonlySet<string>;
  /** The names the coin and the vouched tokens are drawn by. */
  vouchedNames: ReadonlySet<string>;
}

interface Token {
  address: string;
  symbol: string;
  trusted?: boolean;
}

const drawnName = (symbol: string) => displaySymbol(symbol).toUpperCase();

function foldRule(
  nativeTicker: string,
  tokens: { tracked: readonly Token[]; discovered: readonly Token[] },
  open: Parameters<typeof activeEvmChain>[0],
): FoldRule {
  const all = [...tokens.tracked, ...tokens.discovered];
  // The chain's own contracts are the real ones, whatever was said of them.
  const listed = [...(activeEvmChain(open)?.defaultTokens ?? []), ...all.filter((t) => t.trusted === true)];
  const contracts = (list: readonly { address: string }[]) => list.map((t) => t.address.toLowerCase());
  const vouched = new Set(contracts(listed));
  const keptOut = new Set([...vouched, ...contracts(tokens.tracked)]);
  const judged = new Set([...vouched, ...contracts(all.filter((t) => t.trusted === false))]);
  const waiting = new Set(contracts(all).filter((c) => !judged.has(c)));
  const vouchedNames = new Set([nativeTicker, ...listed.map((t) => t.symbol ?? '')].map(drawnName));
  return { vouched, keptOut, judged, waiting, vouchedNames };
}

export function useFoldRule(): FoldRule {
  const tokens = useLiveStore((s) => s.evmTokens);
  const evm = useLiveStore((s) => s.evm);
  const native = nativeTickerFor();
  return useMemo(() => foldRule(native, tokens, { evm }), [native, tokens, evm]);
}

/** Why a row is not the person's payment, or null. A row with a fee of ours
 *  is one we signed. */
export function notAPayment(tx: LiveTransaction, rule: FoldRule): 'empty' | 'unvouched' | null {
  if (!tx.contractAddress || tx.feeEvr > 0) return null;
  if (tx.amount === 0) return 'empty';
  return tx.direction === 'out' && !rule.keptOut.has(tx.contractAddress) ? 'unvouched' : null;
}

/** The addresses an EVM Send takes for ones the person has paid: those of rows
 *  that went out and are the person's. A row that came in does not make its
 *  sender one. Nor does a token row with no fee of ours whose contract is not
 *  vouched for, even one the person added. */
export function usePaidAddresses(): string[] {
  const txs = useLiveStore((s) => s.txs);
  const rule = useFoldRule();
  return useMemo(
    () =>
      txs
        .filter(
          (tx) =>
            tx.direction === 'out' &&
            !notAPayment(tx, rule) &&
            (tx.feeEvr > 0 || !tx.contractAddress || rule.vouched.has(tx.contractAddress)),
        )
        .map((tx) => tx.counterparty),
    [txs, rule],
  );
}

/** Why Home's Activity folds a row, or null. */
export function foldReason(tx: LiveTransaction, rule: FoldRule): Folded | null {
  if (tx.contractAddress && tx.direction === 'in' && !rule.vouched.has(tx.contractAddress)) {
    // A copy of a vouched name is not that token, checked or not.
    return rule.waiting.has(tx.contractAddress) && !isCopy(tx, rule) ? 'unchecked' : 'unlisted';
  }
  return notAPayment(tx, rule);
}

/** A token row drawn by the name of the coin, or of a vouched token, whose
 *  contract is neither's. It is marked wherever the name would pass it for that
 *  one, with or without a verdict on it. */
export function isCopy(tx: LiveTransaction, rule: FoldRule): boolean {
  return !!tx.contractAddress && !rule.vouched.has(tx.contractAddress) && rule.vouchedNames.has(drawnName(tx.asset));
}

/** How a listed row is drawn: null as any row, else quiet, with why. */
export const rowMark = (tx: LiveTransaction, rule: FoldRule): Folded | null =>
  foldReason(tx, rule) ?? (isCopy(tx, rule) ? 'unlisted' : null);

/** The same on a token's own page, which folds no row for being unlisted: a row
 *  whose token has no verdict is marked there too. */
export const unjudgedMark = (tx: LiveTransaction, rule: FoldRule): Folded | null =>
  tx.contractAddress && !rule.judged.has(tx.contractAddress) ? foldReason(tx, rule) : null;

/** The word a marked row carries. */
export const markWord = (mark: Folded) =>
  mark === 'empty' ? 'nothing moved' : mark === 'unchecked' ? 'not checked yet' : 'unlisted';

/** What the Activity tab's badge says: the store's count less the rows the list
 *  folds away, read again when a token is judged. With one folded it is the
 *  smaller of that count and the listed rows', so a send of the person's own,
 *  which the store leaves out until it is reported, does not light it. */
export function useShownUnread(): number {
  const unread = useLiveStore((s) => s.unreadActivity);
  const txs = useLiveStore((s) => s.txs);
  const seen = useLiveStore((s) => s.activitySeen);
  const tokens = useLiveStore((s) => s.evmTokens);
  const evm = useLiveStore((s) => s.evm);
  return useMemo(() => {
    // Nothing new: the nav is on every screen, so no rule is asked for and no row walked.
    if (!unread) return 0;
    const rule = foldRule(nativeTickerFor(), tokens, { evm });
    const listed = txs.filter((tx) => !foldReason(tx, rule));
    return listed.length === txs.length ? unread : Math.min(unread, countUnread(listed, seen));
  }, [unread, txs, seen, tokens, evm]);
}

function foldSentence(folded: readonly Folded[], showing: boolean): string {
  const n = folded.length;
  const transfers = n === 1 ? 'transfer' : 'transfers';
  const only = (why: Folded) => folded.every((f) => f === why);
  if (only('unchecked')) {
    return showing
      ? `Showing ${n} incoming ${transfers} of ${n === 1 ? 'a token' : 'tokens'} not checked yet. Hide`
      : `${n} incoming ${transfers} hidden: ${n === 1 ? 'token' : 'tokens'} not checked yet. Show`;
  }
  if (folded.includes('unchecked')) {
    return showing ? `Showing ${n} ${transfers}, some not checked yet. Hide` : `${n} ${transfers} hidden, some not checked yet. Show`;
  }
  if (only('unlisted') || only('empty')) {
    const what = only('unlisted') ? `${n} incoming ${transfers} of unlisted tokens` : `${n} ${transfers} that moved nothing`;
    return showing ? `Showing ${what}. Hide` : `${what} hidden. Show`;
  }
  return showing
    ? `Showing ${n} ${transfers} of unlisted tokens, or that moved nothing. Hide`
    : `${n} ${transfers} hidden: unlisted tokens, or nothing moved. Show`;
}

/** The one line over a list that says what is folded, and puts it back. */
export function FoldNote({ folded, showing, onToggle }: { folded: readonly Folded[]; showing: boolean; onToggle(): void }) {
  return (
    <button
      type="button"
      className="text-dim activity-unlisted-note"
      onClick={onToggle}
      aria-pressed={showing}
      data-testid="live-activity-unlisted-note"
    >
      {foldSentence(folded, showing)}
    </button>
  );
}
