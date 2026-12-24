// An Activity row's figure, short enough to stand beside its coin's name.
//
// A figure the layout cuts reads as another amount, so it is shortened here, where it can say so:
// the digits shown are the full figure's own first ones, never rounded again, with "…" for the
// rest, and the whole part is never cut. What would show as zeros only, or has a whole part too
// long for a row, is said as a bound. The transaction's own screen has every digit.

/** A figure this long or shorter is shown as it is. */
const LENGTH = 14;
/** The most places a shortened figure keeps, as a balance row does. */
const PLACES = 8;
/** The longest whole part a row writes out: that of 999,999,999,999. */
const WHOLE = 15;

/** `full` is `amount` as the row would write it in full. */
export function rowFigure(amount: number, full: string): string {
  // Less than the last place this asset is written to: not nothing.
  if (full === '0' && amount > 0) return '<0.00000001';
  if (full.length <= LENGTH) return full;
  const [whole, fraction = ''] = full.split('.');
  if (whole.length > WHOLE) return '999,999,999,999+';
  const places = Math.max(0, Math.min(PLACES, LENGTH - 1 - whole.length));
  const kept = fraction.slice(0, places);
  if (whole === '0' && !/[1-9]/.test(kept)) return '<0.00000001';
  const more = /[1-9]/.test(fraction.slice(places));
  return `${whole}${kept && `.${kept}`}${more ? '…' : ''}`;
}
