// The clock of a payment channel's lock: the chain's own, and from when by it a claim is due soon. Apart from the
// store, for the check of the closed app (services/alerts), which must not load it.

import { hexToBytes } from '@noble/hashes/utils';
import { eachAtOnce } from '../eachAtOnce';
import type { ElectrumClient } from './electrumTypes';
import { ELECTRUM_METHODS } from './network';

/** The last stretch of a lock: this long before the payer can take the money back. */
const CLAIM_LAST_SECONDS = 3 * 86_400;
const CLAIM_LAST_BLOCKS = 3 * 1440;
/** Of the eleven headers of one median time, how many are asked for at once. */
const HEADERS_AT_ONCE = 4;

/** From when the last stretch runs, in what the lock counts, where the payer can first take money back at `takeBackFrom`. */
export function claimLastFrom(lock: { seconds: number } | { blocks: number }, takeBackFrom: number): number {
  return takeBackFrom - ('seconds' in lock ? CLAIM_LAST_SECONDS : CLAIM_LAST_BLOCKS);
}

/** From when a claim is due soon, counted the same way: a quarter of the lock before the payer can take the money
 *  back, or the whole last stretch where that is longer. */
export function claimSoonFrom(lock: { seconds: number } | { blocks: number }, takeBackFrom: number): number {
  return Math.min(takeBackFrom - ('seconds' in lock ? lock.seconds : lock.blocks) / 4, claimLastFrom(lock, takeBackFrom));
}

/** The chain's own clock, by which a lock in time is counted: a block's median time is that of the
 *  eleven blocks ending with it. Each block is asked for once, by however many readers at once; one that
 *  was not answered is asked for again by the next. */
export function chainClock(client: ElectrumClient) {
  const times = new Map<number, Promise<number>>();
  async function readTime(height: number): Promise<number> {
    const header = await client.request<string>('blockchain.block.header', [height]);
    // The time is the four bytes after the version and the two hashes.
    if (typeof header !== 'string' || !/^[0-9a-f]{160,}$/i.test(header)) throw new Error('bad-header');
    return hexToBytes(header.slice(136, 144)).reduce((n, byte, i) => n + byte * 256 ** i, 0);
  }
  function time(height: number): Promise<number> {
    let at = times.get(height);
    if (!at) {
      at = readTime(height);
      times.set(height, at);
      at.catch(() => times.delete(height));
    }
    return at;
  }
  async function medianTime(height: number): Promise<number> {
    const heights = Array.from({ length: Math.min(height, 10) + 1 }, (_, i) => height - i);
    const all: number[] = [];
    await eachAtOnce(heights, HEADERS_AT_ONCE, async (h) => all.push(await time(h)));
    return all.sort((a, b) => a - b)[Math.floor(all.length / 2)];
  }
  let tip: Promise<Tip> | null = null;
  async function readTip(): Promise<Tip> {
    const head = await client.request<{ height: number }>(ELECTRUM_METHODS.headersSubscribe, []);
    if (!Number.isSafeInteger(head?.height) || head.height <= 0) throw new Error('bad-header');
    return { height: head.height, time: await medianTime(head.height) };
  }
  return { medianTime, tip: () => (tip ??= readTip()) };
}

export interface Tip {
  height: number;
  /** Its median time. */
  time: number;
}
