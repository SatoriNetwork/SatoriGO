// Which Activity rows are folded away, said once for Home's Activity, the tab's
// badge, an asset's own list, a row's page and Send. Anyone can make a token log
// a transfer from the person's address (address poisoning): such a row carries a
// stranger's address into their history as if they had paid it.
//
// EVM only, and never the chain's own coin or a staking row: on every other
// chain each row reads as it always did.

import { useMemo } from 'react';
import { activeEvmChain, activeFamily, countUnread, nativeTickerFor, useLiveStore } from '../../store/liveStore';
import type { LiveTransaction } from '../../services/chain/electrumProvider';

/** 'unlisted': an unlisted token's arrival. 'empty': a token row that moved
 *  nothing. 'unvouched': a "sent" row of a token the wallet found by itself and
 *  does not vouch for. */
export type Folded = 'unlisted' | 'empty' | 'unvouched';

interface FoldRule {
  evm: boolean;
  nativeTicker: string;
  /** Symbols whose arrivals fold. */
  unlistedIn: ReadonlySet<string>;
  /** Symbols whose "sent" rows fold. */
  unlistedOut: ReadonlySet<string>;
}

interface Token {
  symbol: string;
  trusted?: boolean;
}

const key = (symbol: string) => symbol.trim().toUpperCase();

function foldRule(
  evm: boolean,
  nativeTicker: string,
  tokens: { tracked: readonly Token[]; discovered: readonly Token[] },
  open: Parameters<typeof activeEvmChain>[0],
): FoldRule {
  const own: readonly { symbol?: string }[] = activeEvmChain(open)?.defaultTokens ?? [];
  const all = [...tokens.tracked, ...tokens.discovered];
  const notVouched = (list: readonly Token[]) => new Set(list.filter((t) => t.trusted === false).map((t) => key(t.symbol)));
  // A listed verdict wins for a shared symbol, as in the token registry, and so
  // does the name of one of the chain's own tokens.
  const listed = [...own.map((t) => key(t.symbol ?? '')), ...all.filter((t) => t.trusted === true).map((t) => key(t.symbol))];
  const unlistedIn = notVouched(all);
  for (const sym of listed) unlistedIn.delete(sym);
  // For a "sent" row, a token the person tracks counts as listed, and so does
  // one not checked yet.
  const unlistedOut = notVouched(tokens.discovered);
  const stays = [...tokens.tracked, ...tokens.discovered.filter((t) => t.trusted !== false)];
  for (const sym of [...listed, ...stays.map((t) => key(t.symbol))]) unlistedOut.delete(sym);
  return { evm, nativeTicker: key(nativeTicker), unlistedIn, unlistedOut };
}

export function useFoldRule(): FoldRule {
  const tokens = useLiveStore((s) => s.evmTokens);
  const evm = useLiveStore((s) => s.evm);
  const isEvm = activeFamily() === 'evm';
  const native = nativeTickerFor();
  return useMemo(() => foldRule(isEvm, native, tokens, { evm }), [isEvm, native, tokens, evm]);
}

const isTokenRow = (tx: LiveTransaction, rule: FoldRule) => rule.evm && !tx.staking && key(tx.asset) !== rule.nativeTicker;

/** Why a row is not the person's payment, or null. A row with a fee of ours
 *  is one we signed. */
export function notAPayment(tx: LiveTransaction, rule: FoldRule): 'empty' | 'unvouched' | null {
  if (!isTokenRow(tx, rule) || tx.feeEvr > 0) return null;
  if (tx.amount === 0) return 'empty';
  return tx.direction === 'out' && rule.unlistedOut.has(key(tx.asset)) ? 'unvouched' : null;
}

/** The addresses an EVM Send takes for ones the person has paid: those of rows
 *  that went out and are the person's. A row that came in does not make its
 *  sender one. Nor does a row with no fee of ours under a name that an
 *  unvouched token bears, one not judged yet included: a row carries no
 *  contract, so a copy of USDC, or of the coin's own name, reads like the real
 *  one. */
export function usePaidAddresses(): string[] {
  const txs = useLiveStore((s) => s.txs);
  const tokens = useLiveStore((s) => s.evmTokens);
  const evm = useLiveStore((s) => s.evm);
  const rule = useFoldRule();
  return useMemo(() => {
    // The chain's own contracts are the real ones, whatever was said of them.
    const own = new Set((activeEvmChain({ evm })?.defaultTokens ?? []).map((t) => t.address.toLowerCase()));
    const copied = new Set(
      [...tokens.tracked, ...tokens.discovered]
        .filter((t) => t.trusted !== true && !own.has(t.address.toLowerCase()))
        .map((t) => key(t.symbol)),
    );
    return txs
      .filter((tx) => tx.direction === 'out' && !notAPayment(tx, rule) && (tx.feeEvr > 0 || !copied.has(key(tx.asset))))
      .map((tx) => tx.counterparty);
  }, [txs, tokens, evm, rule]);
}

/** Why Home's Activity folds a row, or null. */
export function foldReason(tx: LiveTransaction, rule: FoldRule): Folded | null {
  if (isTokenRow(tx, rule) && tx.direction === 'in' && rule.unlistedIn.has(key(tx.asset))) return 'unlisted';
  return notAPayment(tx, rule);
}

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
    const rule = foldRule(activeFamily() === 'evm', nativeTickerFor(), tokens, { evm });
    const listed = txs.filter((tx) => !foldReason(tx, rule));
    return listed.length === txs.length ? unread : Math.min(unread, countUnread(listed, seen));
  }, [unread, txs, seen, tokens, evm]);
}

function foldSentence(folded: readonly Folded[], showing: boolean): string {
  const n = folded.length;
  const transfers = n === 1 ? 'transfer' : 'transfers';
  const only = (why: Folded) => folded.every((f) => f === why);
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
