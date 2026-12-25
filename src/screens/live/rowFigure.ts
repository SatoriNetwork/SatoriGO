// An Activity row's figure, short enough to stand beside its coin's name.
//
// A figure the layout cuts reads as another amount, so it is shortened here, where it can say so:
// the digits shown are the full figure's own first ones, never rounded again, with "…" for the
// rest, and the whole part is never cut. What would show as zeros only, or has a whole part too
// long for a row, is said as a bound. The transaction's own screen shortens nothing.

import { addCoins } from '../../services/chain/coinFigures';
import type { LiveTransaction } from '../../services/chain/electrumProvider';
import type { WalletFamily } from '../../services/chain/engine';

/** A figure this long or shorter is shown as it is. */
const LENGTH = 14;
/** The most places a shortened figure keeps, as a balance row does. */
const PLACES = 8;
/** The longest whole part a row writes out: that of 999,999,999,999. */
const WHOLE = 15;
const DUST = '<0.00000001';

/** What "Amount" says of a payment, on its page and in the exported file, on a `family` chain whose coin is
 *  `coin`. On the Bitcoin kind and on Zcash a sent row of the coin is what left the wallet, the fee inside
 *  it; the other families keep the fee apart already. Nought: a payment to oneself. */
export function shownAmount(tx: LiveTransaction, family: WalletFamily, coin: string): number {
  const holdsFee =
    tx.direction === 'out' && (family === 'utxo' || family === 'zcash') && tx.asset.toUpperCase() === coin.toUpperCase();
  return holdsFee ? addCoins(tx.amount, -tx.feeEvr) : tx.amount;
}

/** `full`, or a bound where it reads as zero and `amount` is not: less than the last place the
 *  asset is written to is not nothing. */
export const notNothing = (amount: number, full: string): string => (full === '0' && amount > 0 ? DUST : full);

/** What follows a row's figure: the coin's name, unless it is a long one (nearly always an
 *  airdropped name), which the row's title or the head of the page already says whole. */
export const rowName = (shown: string): string => (shown.length > 10 ? '' : ` ${shown}`);

/** `full` is `amount` as the row would write it in full. */
export function rowFigure(amount: number, full: string): string {
  if (full.length <= LENGTH) return notNothing(amount, full);
  const [whole, fraction = ''] = full.split('.');
  if (whole.length > WHOLE) return '999,999,999,999+';
  const places = Math.max(0, Math.min(PLACES, LENGTH - 1 - whole.length));
  const kept = fraction.slice(0, places);
  if (whole === '0' && !/[1-9]/.test(kept)) return DUST;
  const more = /[1-9]/.test(fraction.slice(places));
  return `${whole}${kept && `.${kept}`}${more ? '…' : ''}`;
}
