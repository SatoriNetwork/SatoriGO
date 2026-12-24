// The tokens the wallet finds by itself on an EVM chain, per account: those a history read saw move
// through the address. Anyone can send it as many worthless ones as they like, so what is kept of
// them has to hold what the wallet vouches for through any number of those, and still be bounded.

/** Found tokens the wallet does not vouch for, kept per account and chain: judged unlisted, or
 *  waiting for a verdict. More than one read of history brings (100 transfers each way), so none of
 *  a read's is dropped before it is judged. Those it vouches for are all kept: a stranger cannot
 *  make one, and the chain's public token list is as far as they go. */
export const MAX_UNVOUCHED_FOUND = 300;

interface Found {
  address: string;
  trusted?: boolean;
}

/** `found` with what `seen` brings that neither list holds put ahead of it, the oldest of the
 *  unvouched dropped; null when it brings nothing. */
export function withFound<T extends Found>(tracked: readonly Found[], found: readonly T[], seen: readonly T[]): T[] | null {
  const known = new Set([...tracked, ...found].map((t) => t.address.toLowerCase()));
  const fresh = seen.filter((t) => !known.has(t.address.toLowerCase()));
  if (fresh.length === 0) return null;
  let unvouched = 0;
  return [...fresh, ...found].filter((t) => t.trusted === true || ++unvouched <= MAX_UNVOUCHED_FOUND);
}
