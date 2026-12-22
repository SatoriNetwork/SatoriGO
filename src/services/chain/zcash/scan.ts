// How far the account of a phrase has been used, by the gap rule the
// Bitcoin-family scan walks: a chain ends after 20 addresses in a row with no
// transaction. The gateway answers history one address and one span of blocks at
// a time, so a coin is looked for first (one call for 20 addresses) and history
// only for the addresses above the highest one that holds a coin.

import { ZCASH_HISTORY_FLOOR, ZCASH_TXS_SPAN, ZcashRpcError, type ZcashRpc } from './rpc';

/** History calls in flight for one address. */
const SPANS_AT_ONCE = 4;

/** One history read every this often. The gateway lets about ten a second
 *  through after a short burst and answers 429 past that, and the open wallet's
 *  own reads come out of the same allowance. */
const HISTORY_EVERY_MS = 125;
/** How long a 429 is waited out (the gateway says one second), and how often. */
const BUSY_WAIT_MS = 2000;
const BUSY_TRIES = 5;

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** The gateway as a scan of hundreds of history reads asks it: at a pace it
 *  lets through, waiting out the answer that says it was asked too often. */
export function pacedZcashRpc(rpc: ZcashRpc): ZcashRpc {
  let free = 0;
  const turn = async () => {
    const at = Math.max(Date.now(), free);
    free = at + HISTORY_EVERY_MS;
    if (at > Date.now()) await sleep(at - Date.now());
  };
  return {
    ...rpc,
    txs: async (...args) => {
      for (let tries = 1; ; tries++) {
        await turn();
        try {
          return await rpc.txs(...args);
        } catch (err) {
          if (!(err instanceof ZcashRpcError && err.status === 429) || tries >= BUSY_TRIES) throw err;
          await sleep(BUSY_WAIT_MS);
        }
      }
    },
  };
}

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
 * `failed` means a call did not answer, or `stopped` ended the walk, and `used`
 * is then a lower bound too. The history of an address `known` answers for (true
 * = it has some) is not asked again, and `answered` is told each one that was read.
 */
export async function zcashHighestUsed(
  rpc: ZcashRpc,
  addressAt: (index: number) => string,
  opts: {
    gap: number;
    max: number;
    onAddress?: () => void;
    known?: (index: number) => boolean | undefined;
    answered?: (index: number, used: boolean) => Promise<unknown>;
    stopped?: () => boolean;
  },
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
        if (opts.stopped?.()) return { used, failed: true, endedOnGapLimit: false };
        opts.onAddress?.();
        if (funded.has(batch[i])) {
          used = seen + i;
          break;
        }
        let has = opts.known?.(seen + i);
        if (has === undefined) {
          has = await hasHistory(rpc, batch[i], tip);
          await opts.answered?.(seen + i, has);
        }
        if (has) {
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
