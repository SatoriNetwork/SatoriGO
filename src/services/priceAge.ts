// How old a price on screen is, and what is said once it is old.
//
// The gateway keeps a price it could not read again, and the wallet keeps one
// the gateway stopped answering for. Either may be hours or days old while
// looking like any other, so every quote carries `asOf` (services/prices.ts,
// the store) and a screen that shows money from an old one says so.

/** Past this a price is old. A source that answers is read again each minute,
 *  so a price this old has missed many reads; in fifteen minutes a large coin
 *  can also move by a per cent, which a person would read as a bad rate. */
export const PRICE_OLD_AFTER_MS = 15 * 60_000;

/** Unknown is not old: with no time there is nothing to say. */
export function isOldPrice(asOf: number | undefined, now: number = Date.now()): boolean {
  return asOf !== undefined && now - asOf > PRICE_OLD_AFTER_MS;
}

function ageWords(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  const hours = Math.floor(minutes / 60);
  const [n, unit] = minutes < 60 ? [minutes, 'minute'] : hours < 48 ? [hours, 'hour'] : [Math.floor(hours / 24), 'day'];
  return `${n} ${unit}${n === 1 ? '' : 's'}`;
}

/** The one line a screen says for the prices behind the figures it shows, one
 *  `asOf` for each; null while none of them is old. */
export function oldPriceLine(asOfs: ReadonlyArray<number | undefined>, now: number = Date.now()): string | null {
  const old = asOfs.filter((asOf): asOf is number => isOldPrice(asOf, now));
  if (old.length === 0) return null;
  const age = ageWords(now - Math.min(...old));
  return asOfs.length === 1 ? `This price is ${age} old.` : `Prices here are up to ${age} old.`;
}
