import { describe, expect, it } from 'vitest';
import { fakeChain } from '../../test/fakeChannelWorld';
import { chainClock } from './channelClock';
import type { ElectrumClient } from './electrumTypes';

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** A chain of 60 blocks with uneven times, its clock, and what is asked of it: the heights, and how many were out at
 *  once at the most. `fails` are the heights not answered for. */
function world() {
  const chain = fakeChain();
  for (let i = 0; i < 30; i++) chain.mine(1, 30 + ((i * 47) % 200) - (i % 3) * 40);
  const seen = { asked: [] as number[], most: 0, fails: new Set<number>() };
  let out = 0;
  const request = async (method: string, params: unknown[] = []) => {
    const height = params[0] as number;
    if (method === 'blockchain.block.header') seen.asked.push(height);
    seen.most = Math.max(seen.most, ++out);
    // The later ones are answered sooner.
    await wait(4 - (seen.asked.length % 4));
    out--;
    if (seen.fails.has(height)) throw new Error('request timeout');
    return chain.client.request(method, params);
  };
  return { chain, seen, clock: chainClock({ ...chain.client, request } as ElectrumClient) };
}
const sorted = (heights: number[]) => [...heights].sort((a, b) => a - b);
const upTo = (height: number, count = 11) => Array.from({ length: count }, (_, i) => height - count + 1 + i);

describe("the chain's clock", () => {
  it('gives the median time of eleven blocks, of fewer at the start of the chain, and of the tip', async () => {
    const { chain, clock } = world();
    for (const height of [0, 3, 10, 11, 40, 57]) expect(await clock.medianTime(height), `${height}`).toBe(chain.medianTime(height));
    expect(await clock.tip()).toEqual({ height: chain.height, time: chain.medianTime(chain.height) });
  });

  it('asks for the eleven together, no more than four out at once', async () => {
    const { seen, clock } = world();
    await clock.medianTime(40);
    expect(sorted(seen.asked)).toEqual(upTo(40));
    expect(seen.most).toBe(4);
  });

  it('asks for a block once, however many ask for it at once', async () => {
    const { chain, seen, clock } = world();
    expect(await Promise.all([40, 40, 42].map(clock.medianTime))).toEqual([40, 40, 42].map((height) => chain.medianTime(height)));
    expect(sorted(seen.asked)).toEqual(upTo(42, 13));
  });

  it('keeps no answer that failed: the block is asked for again, and the others are not', async () => {
    const { chain, seen, clock } = world();
    seen.fails.add(40);
    await expect(clock.medianTime(40)).rejects.toThrow('request timeout');
    await wait(10);
    const had = seen.asked.filter((height) => height !== 40);
    seen.fails.clear();
    seen.asked.length = 0;
    expect(await clock.medianTime(40)).toBe(chain.medianTime(40));
    expect(seen.asked).toContain(40);
    expect(seen.asked.filter((height) => had.includes(height))).toEqual([]);
  });
});
