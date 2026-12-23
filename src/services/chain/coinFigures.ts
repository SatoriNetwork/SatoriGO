// Coin figures as the chain has them. Added or taken away as floats they come out a hair off, a fee
// of 21.4674 as 21.467399999999998, so an 8-place chain's sums are made in whole base units.

import { amountToNumber } from './amounts';

// Through the decimal text: times 1e8, a large figure can round to a unit more than the chain has.
const units = (coins: number): bigint => BigInt(coins.toFixed(8).replace('.', ''));

/** `a + b` of two 8-place figures. Nought and a figure is that figure, however large. */
export const addCoins = (a: number, b: number): number => amountToNumber(units(a) + units(b), 8);

/** A figure as a file gives it: a plain decimal to the coin's places, never "5e-7". A row the phone
 *  kept from before may still carry a float's leftovers, which fall past those places. */
export function figureText(coins: number, places: number): string {
  const figure = Number(coins.toFixed(places));
  const text = String(figure);
  return text.includes('e-') ? figure.toFixed(places).replace(/0+$/, '') : text;
}
