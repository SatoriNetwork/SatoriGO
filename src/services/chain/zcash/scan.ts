// How far the account of a phrase has been used, by the gap rule the
// Bitcoin-family scan walks: a chain ends after 20 addresses in a row with no
// transaction. The gateway answers history one address and one span of blocks at
// a time, so a coin is looked for first (one call for 20 addresses) and history
// only for the addresses above the highest one that holds a coin. Those reads go
// out side by side: the pace below is what a scan waits on.

import { eachAtOnce } from '../../eachAtOnce';
import { ZCASH_HISTORY_FLOOR, ZCASH_TXS_SPAN, ZcashRpcError, type ZcashRpc } from './rpc';

/** History calls in flight: a second's worth at the pace below, so an answer
 *  that takes under a second holds nothing up. */
const CALLS_AT_ONCE = 8;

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

/** The spans one history is read in, newest first, so a used address answers
 *  early; an unused one costs them all. */
function spansTo(tip: number): [number, number][] {
  const spans: [number, number][] = [];
  for (let end = tip; end >= ZCASH_HISTORY_FLOOR; end -= ZCASH_TXS_SPAN + 1) {
    spans.push([Math.max(ZCASH_HISTORY_FLOOR, end - ZCASH_TXS_SPAN), end]);
  }
  return spans;
}

/**
 * The highest used index of one chain, -1 when none is; no address at or past
 * `max` is looked at. `endedOnGapLimit` is true only when `gap` empty addresses
 * were seen above it; a walk that stopped at `max` first has a lower bound.
 * `failed` means a call did not answer, or `stopped` ended the walk, and `used`
 * is then a lower bound too. The history of an address `known` answers for (true
 * = it has some) is not asked again, and `answered` is told what each read answered,
 * save one below a find, which does not count.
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
    const spans = spansTo((await rpc.info()).height);
    for (;;) {
      const end = Math.min(used + 1 + opts.gap, opts.max);
      if (end <= seen) return { used, failed: false, endedOnGapLimit: seen - (used + 1) >= opts.gap };
      const batch = Array.from({ length: end - seen }, (_, i) => addressAt(seen + i));
      const funded = new Set((await rpc.utxos(batch)).utxos.map((u) => u.address));
      // The highest of the batch known to be used, and the highest a read failed for.
      let found = -1;
      let failed = -1;
      let stopped = false;
      // Top down, to the first a coin or an earlier read says is used.
      const reads: { index: number; span: [number, number] }[] = [];
      const unread = new Map<number, number>();
      for (let i = batch.length - 1; i >= 0 && found < 0; i--) {
        const index = seen + i;
        const has = funded.has(batch[i]) ? true : opts.known?.(index);
        if (has) found = index;
        if (has !== undefined) opts.onAddress?.();
        else {
          unread.set(index, spans.length);
          for (const span of spans) reads.push({ index, span });
        }
      }
      // Side by side, as each is needed unless one above it turns out used. Nothing
      // is started at or below a find, nor below a failure, which only a find above
      // it makes good.
      await eachAtOnce(reads, CALLS_AT_ONCE, async ({ index, span }) => {
        if (stopped || index <= Math.max(found, failed)) return;
        if (span === spans[0]) {
          if (opts.stopped?.()) {
            stopped = true;
            return;
          }
          opts.onAddress?.();
        }
        const read = () => rpc.txs(batch[index - seen], ...span);
        let page: Awaited<ReturnType<typeof read>>;
        try {
          page = await read().catch(read); // one retry: an unused wallet is hundreds of calls
        } catch {
          failed = Math.max(failed, index);
          return;
        }
        const left = unread.get(index)! - 1;
        unread.set(index, left);
        const has = page.txs.length > 0 || page.truncated;
        if (index > found && (has || left === 0)) {
          if (has) found = index;
          await opts.answered?.(index, has);
        }
      });
      if (stopped || failed > found) return { used, failed: true, endedOnGapLimit: false };
      if (found >= 0) used = found;
      seen = end;
    }
  } catch {
    return { used, failed: true, endedOnGapLimit: false };
  }
}
