// The Zcash gap walk over a scripted gateway: what it finds and what it asks.

import { describe, expect, it } from 'vitest';
import { ZCASH_HISTORY_FLOOR, ZCASH_TXS_SPAN, type ZcashRpc } from './rpc';
import { zcashHighestUsed } from './scan';

const TIP = ZCASH_HISTORY_FLOOR + 3 * (ZCASH_TXS_SPAN + 1); // four spans, the newest one block
const addressAt = (i: number) => `t-${i}`;

function gateway(opts: { history?: number[]; coins?: number[]; fail?: number } = {}) {
  const calls: { op: string; address?: string; span?: [number, number] }[] = [];
  let failures = opts.fail ?? 0;
  const rpc = {
    info: async () => ({ height: TIP }),
    utxos: async (addresses: string[]) => {
      calls.push({ op: 'utxos' });
      expect(addresses.length).toBeLessThanOrEqual(20);
      return { utxos: (opts.coins ?? []).map((i) => ({ address: addressAt(i) })).filter((u) => addresses.includes(u.address)) };
    },
    txs: async (address: string, start: number, end: number) => {
      calls.push({ op: 'txs', address, span: [start, end] });
      if (failures > 0) {
        failures--;
        throw new Error('gateway busy');
      }
      // The oldest span holds it: every span has to be asked.
      const hit = start === ZCASH_HISTORY_FLOOR && (opts.history ?? []).map(addressAt).includes(address);
      return { txs: hit ? [{}] : [], truncated: false };
    },
  } as unknown as ZcashRpc;
  return { rpc, calls };
}

const walk = (rpc: ZcashRpc, max = 500) => zcashHighestUsed(rpc, addressAt, { gap: 20, max });

describe('zcashHighestUsed', () => {
  it('an unused chain: 20 addresses, every span from the floor to the tip, one utxos call', async () => {
    const { rpc, calls } = gateway();
    expect(await walk(rpc)).toEqual({ used: -1, failed: false, endedOnGapLimit: true });
    expect(calls.filter((c) => c.op === 'utxos')).toHaveLength(1);
    expect(calls.filter((c) => c.op === 'txs')).toHaveLength(20 * 4);
    const spans = calls.filter((c) => c.address === addressAt(0)).map((c) => c.span!);
    spans.sort((a, b) => a[0] - b[0]);
    expect(spans[0][0]).toBe(ZCASH_HISTORY_FLOOR);
    expect(spans.at(-1)![1]).toBe(TIP);
    for (let i = 1; i < spans.length; i++) expect(spans[i][0]).toBe(spans[i - 1][1] + 1);
  });

  it('follows each find 20 further, by history alone', async () => {
    expect((await walk(gateway({ history: [12, 31, 50] }).rpc)).used).toBe(50);
    // 20 empty in a row end it.
    expect((await walk(gateway({ history: [12, 33] }).rpc)).used).toBe(12);
  });

  it('a coin answers for its address: no history read at or below it', async () => {
    const { rpc, calls } = gateway({ coins: [19] });
    expect((await walk(rpc)).used).toBe(19);
    expect(calls.some((c) => c.address === addressAt(19))).toBe(false);
    expect(new Set(calls.filter((c) => c.op === 'txs').map((c) => c.address)).size).toBe(20); // 20..39
  });

  it('stops at the ceiling', async () => {
    const coins = [19, 38];
    expect((await walk(gateway({ coins }).rpc, 30)).used).toBe(19);
  });

  it('retries one failed read, and says when the gateway does not answer', async () => {
    expect((await walk(gateway({ history: [0], fail: 1 }).rpc)).failed).toBe(false);
    expect(await walk(gateway({ coins: [5], fail: 1000 }).rpc)).toEqual({ used: -1, failed: true, endedOnGapLimit: false });
  });
});
