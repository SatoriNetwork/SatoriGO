// The clock of a payment channel's lock: the chain's own, and from when by it a claim is due soon. Apart from the
// store, for the check of the closed app (services/alerts), which must not load it.

import { hexToBytes } from '@noble/hashes/utils';
import type { ElectrumClient } from './electrumTypes';
import { ELECTRUM_METHODS } from './network';

/** The receiver is told to claim from this long before the payer can take the money back, or from a
 *  quarter of the lock before when that is longer. */
const CLAIM_SOON_SECONDS = 3 * 86_400;
const CLAIM_SOON_BLOCKS = 3 * 1440;

/** From when a claim is due soon, in what the lock counts, where the payer can first take money back at `takeBackFrom`. */
export function claimSoonFrom(lock: { seconds: number } | { blocks: number }, takeBackFrom: number): number {
  return takeBackFrom - ('seconds' in lock ? Math.max(CLAIM_SOON_SECONDS, lock.seconds / 4) : Math.max(CLAIM_SOON_BLOCKS, lock.blocks / 4));
}

/** The chain's own clock, by which a lock in time is counted: a block's median time is that of the
 *  eleven blocks ending with it. Each block is asked for once. */
export function chainClock(client: ElectrumClient) {
  const times = new Map<number, number>();
  async function time(height: number): Promise<number> {
    let at = times.get(height);
    if (at === undefined) {
      const header = await client.request<string>('blockchain.block.header', [height]);
      // The time is the four bytes after the version and the two hashes.
      if (typeof header !== 'string' || !/^[0-9a-f]{160,}$/i.test(header)) throw new Error('bad-header');
      at = hexToBytes(header.slice(136, 144)).reduce((n, byte, i) => n + byte * 256 ** i, 0);
      times.set(height, at);
    }
    return at;
  }
  async function medianTime(height: number): Promise<number> {
    const all: number[] = [];
    for (let h = Math.max(0, height - 10); h <= height; h++) all.push(await time(h));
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
