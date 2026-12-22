// How far the account of a phrase has been used, by the gap rule the
// Bitcoin-family scan walks: a chain ends after 20 addresses in a row with no
// transaction. The gateway answers history one address and one span of blocks at
// a time, so a coin is looked for first (one call for 20 addresses) and history
// only for the addresses above the highest one that holds a coin.

import { ZCASH_HISTORY_FLOOR, ZCASH_TXS_SPAN, type ZcashRpc } from './rpc';

/** History calls in flight for one address. */
const SPANS_AT_ONCE = 4;

/** Newest blocks first, so a used address answers early; an unused one costs
 *  every span. */
async function hasHistory(rpc: ZcashRpc, address: string, tip: number): Promise<boolean> {
  const spans: [number, number][] = [];
  for (let end = tip; end >= ZCASH_HISTORY_FLOOR; end -= ZCASH_TXS_SPAN + 1) {
    spans.push([Math.max(ZCASH_HISTORY_FLOOR, end - ZCASH_TXS_SPAN), end]);
  }
  for (let i = 0; i < spans.length; i += SPANS_AT_ONCE) {
    const pages = await Promise.all(
      spans.slice(i, i + SPANS_AT_ONCE).map(([start, end]) => {
        const read = () => rpc.txs(address, start, end);
        return read().catch(read); // one retry: an unused wallet is hundreds of calls
      }),
    );
    if (pages.some((p) => p.txs.length > 0 || p.truncated)) return true;
  }
  return false;
}

/**
 * The highest used index of one chain, -1 when none is; no address at or past
 * `max` is looked at. `endedOnGapLimit` is true only when `gap` empty addresses
 * were seen above it; a walk that stopped at `max` first has a lower bound.
 * `failed` means a call did not answer, and `used` is then a lower bound too.
 */
export async function zcashHighestUsed(
  rpc: ZcashRpc,
  addressAt: (index: number) => string,
  opts: { gap: number; max: number; onAddress?: () => void },
): Promise<{ used: number; failed: boolean; endedOnGapLimit: boolean }> {
  let used = -1;
  let seen = 0;
  try {
    const tip = (await rpc.info()).height;
    for (;;) {
      const end = Math.min(used + 1 + opts.gap, opts.max);
      if (end <= seen) return { used, failed: false, endedOnGapLimit: seen - (used + 1) >= opts.gap };
      const batch = Array.from({ length: end - seen }, (_, i) => addressAt(seen + i));
      const funded = new Set((await rpc.utxos(batch)).utxos.map((u) => u.address));
      for (let i = batch.length - 1; i >= 0; i--) {
        opts.onAddress?.();
        if (funded.has(batch[i]) || (await hasHistory(rpc, batch[i], tip))) {
          used = seen + i;
          break;
        }
      }
      seen = end;
    }
  } catch {
    return { used, failed: true, endedOnGapLimit: false };
  }
}
