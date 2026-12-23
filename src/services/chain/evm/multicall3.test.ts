// Many reads in one eth_call (multicall3.ts). scripts/uniswap-probe.ts runs the same encoding
// against the real chains.

import { describe, expect, it } from 'vitest';
import { selector } from './erc20';
import { isEvmAddress } from './keys';
import { MULTICALL3, decodeAggregate3, encodeAggregate3 } from './multicall3';
import { SATORI_REWARD_CONTRACTS } from './satoriRewards';
import { answerAggregate3 } from './testing/multicall3';

describe('Multicall3 reads', () => {
  const READS = [
    { to: SATORI_REWARD_CONTRACTS.airdrop, data: '0xaabbccdd' },
    { to: SATORI_REWARD_CONTRACTS.lens, data: `0x1698ee82${'11'.repeat(40)}` },
    { to: SATORI_REWARD_CONTRACTS.hub, data: '0x' },
  ];

  it('packs the reads into one call and gets each answer back in order, a failed one as null', () => {
    const asked: Array<{ to: string; data: string }> = [];
    const packed = encodeAggregate3(READS);
    expect(packed.startsWith(selector('aggregate3((address,bool,bytes)[])'))).toBe(true);
    const answers = ['0x' + '22'.repeat(32), null, '0x'];
    const returned = answerAggregate3(packed, (to, data) => {
      asked.push({ to, data });
      return answers[asked.length - 1];
    });
    expect(asked).toEqual(READS.map((r) => ({ to: r.to.toLowerCase(), data: r.data })));
    expect(decodeAggregate3(returned, 3)).toEqual(answers);
  });

  it('refuses an answer for a different number of reads, or one that points outside itself', () => {
    const returned = answerAggregate3(encodeAggregate3(READS), () => '0x' + '22'.repeat(32));
    expect(() => decodeAggregate3(returned, 2)).toThrow(/different number/);
    expect(() => decodeAggregate3(returned.slice(0, -64), 3)).toThrow(/malformed/);
    expect(() => decodeAggregate3('0x', 3)).toThrow(/too short/);
    expect(() => encodeAggregate3([{ to: '0x12', data: '0x' }])).toThrow(/address/);
  });

  it('is pinned to the standard address', () => {
    expect(MULTICALL3).toBe('0xcA11bde05977b3631167028862bE2a173976CA11');
    expect(isEvmAddress(MULTICALL3)).toBe(true);
  });
});
