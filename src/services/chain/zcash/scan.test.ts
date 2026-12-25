// The Zcash gap walk over a scripted gateway: what it finds and what it asks.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { ZCASH_HISTORY_FLOOR, ZCASH_TXS_SPAN, ZcashRpcError, type ZcashRpc } from './rpc';
import { pacedZcashRpc, zcashHighestUsed } from './scan';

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

  it('tells what each history read answered, and reads none it is told', async () => {
    const answered = new Map<number, boolean>();
    const first = gateway({ history: [3] });
    await zcashHighestUsed(first.rpc, addressAt, { gap: 20, max: 500, answered: async (i, used) => void answered.set(i, used) });
    expect(answered.size).toBe(16 + 1 + 4); // 4..19 from the top, 3 itself, then 20..23 past the find
    expect([...answered].filter(([, used]) => used).map(([i]) => i)).toEqual([3]);
    const second = gateway({ history: [3] });
    const res = await zcashHighestUsed(second.rpc, addressAt, { gap: 20, max: 500, known: (i) => answered.get(i) });
    expect(res.used).toBe(3);
    expect(second.calls.filter((c) => c.op === 'txs' && [...answered.keys()].map(addressAt).includes(c.address!))).toEqual([]);
  });

  it('answers no address as empty before every span of it is read, so the next walk finds its history', async () => {
    const answered = new Map<number, boolean>();
    const { rpc } = gateway({ history: [3] });
    // The span that holds address 3's history is not answered: this walk is cut short.
    const cut: ZcashRpc = {
      ...rpc,
      txs: async (address, start, end) => {
        if (address === addressAt(3) && start === ZCASH_HISTORY_FLOOR) throw new Error('gateway busy');
        return rpc.txs(address, start, end);
      },
    };
    const keep = async (i: number, used: boolean) => void answered.set(i, used);
    expect((await zcashHighestUsed(cut, addressAt, { gap: 20, max: 500, answered: keep })).failed).toBe(true);
    expect(answered.get(3)).toBeUndefined();
    const next = gateway({ history: [3] }).rpc;
    expect((await zcashHighestUsed(next, addressAt, { gap: 20, max: 500, known: (i) => answered.get(i) })).used).toBe(3);
  });

  it('finds a coin that came to an address it was told is empty', async () => {
    const known = (i: number) => (i <= 5 ? false : undefined);
    expect((await zcashHighestUsed(gateway({ coins: [5] }).rpc, addressAt, { gap: 20, max: 500, known })).used).toBe(5);
  });

  describe('the reads of addresses not yet answered for', () => {
    afterEach(() => vi.useRealTimers());

    const later = (ms: number) => new Promise((done) => setTimeout(done, ms));
    /** A gateway that takes `ms(address)` over each history read; `answer` is what it then says. */
    function slow(ms: (address: string, start: number) => number, answer: (address: string, start: number) => boolean = () => false) {
      const tip = ZCASH_HISTORY_FLOOR + 16 * (ZCASH_TXS_SPAN + 1); // 17 spans, as the chain stands
      const asked: string[] = [];
      const rpc = {
        info: async () => ({ height: tip }),
        utxos: async () => ({ utxos: [] }),
        txs: async (address: string, start: number) => {
          asked.push(address);
          await later(ms(address, start));
          return { txs: answer(address, start) ? [{}] : [], truncated: false };
        },
      } as unknown as ZcashRpc;
      return { rpc, asked, tip };
    }
    const run = async <T>(work: Promise<T>) => {
      await vi.runAllTimersAsync();
      return work;
    };

    it('a chain never used waits on the pace alone, not on one answer after another', async () => {
      vi.useFakeTimers();
      const { rpc, asked } = slow(() => 800);
      const from = Date.now();
      expect(await run(walk(pacedZcashRpc(rpc)))).toEqual({ used: -1, failed: false, endedOnGapLimit: true });
      expect(asked).toHaveLength(20 * 17);
      // One read every 125 ms, and the last one's answer.
      expect(Date.now() - from).toBeLessThanOrEqual(20 * 17 * 125 + 800);
    });

    it('a find starts no more reads below it than were already out', async () => {
      vi.useFakeTimers();
      const { rpc, asked, tip } = slow(
        () => 300,
        (address, start) => address === addressAt(19) && start === tip - ZCASH_TXS_SPAN,
      );
      expect((await run(walk(pacedZcashRpc(rpc)))).used).toBe(19);
      expect(asked.filter((a) => Number(a.slice(2)) < 19).length).toBeLessThan(8);
    });

    it('a read that fails below a find is nothing: the walk is whole', async () => {
      vi.useFakeTimers();
      // Address 19's history is in its oldest span, the last to answer: 18 has been asked, and has failed, by then.
      const holds = (address: string, start: number) => address === addressAt(19) && start === ZCASH_HISTORY_FLOOR;
      const { rpc, asked } = slow(
        (address, start) => (holds(address, start) ? 900 : 10),
        (address, start) => {
          if (address === addressAt(18)) throw new Error('gateway busy');
          return holds(address, start);
        },
      );
      expect(await run(walk(rpc))).toEqual({ used: 19, failed: false, endedOnGapLimit: true });
      expect(asked).toContain(addressAt(18));
    });
  });

  it('stops reading once it is told to, with a lower bound', async () => {
    const { rpc, calls } = gateway();
    let asked = 0;
    const res = await zcashHighestUsed(rpc, addressAt, { gap: 20, max: 500, stopped: () => ++asked > 2 });
    expect(res).toEqual({ used: -1, failed: true, endedOnGapLimit: false });
    expect(new Set(calls.filter((c) => c.op === 'txs').map((c) => c.address)).size).toBe(2);
  });
});

describe('pacedZcashRpc', () => {
  afterEach(() => vi.useRealTimers());

  const answering = (refusals: number, status = 429) => {
    const at: number[] = [];
    let left = refusals;
    const rpc = {
      info: async () => ({ height: TIP }),
      txs: async () => {
        at.push(Date.now());
        if (left > 0) {
          left--;
          throw new ZcashRpcError('http', 'busy', status);
        }
        return { txs: [], truncated: false, resumeFrom: null };
      },
    } as unknown as ZcashRpc;
    return { rpc, at };
  };

  it('starts history reads no closer together than the pace, the rest unchanged', async () => {
    vi.useFakeTimers();
    const { rpc, at } = answering(0);
    const paced = pacedZcashRpc(rpc);
    expect(paced.info).toBe(rpc.info);
    const all = Promise.all([0, 1, 2, 3, 4].map(() => paced.txs('a', 1, 2)));
    await vi.runAllTimersAsync();
    await all;
    const gaps = at.slice(1).map((t, i) => t - at[i]);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(125); // eight a second, under the gateway's ten
  });

  it('waits a "rate limited" answer out, and gives up if it never ends', async () => {
    vi.useFakeTimers();
    const twice = answering(2);
    const answered = pacedZcashRpc(twice.rpc).txs('a', 1, 2);
    await vi.runAllTimersAsync();
    expect(await answered).toMatchObject({ txs: [] });
    expect(twice.at[1] - twice.at[0]).toBeGreaterThanOrEqual(1000);

    const always = answering(1000);
    const refused = expect(pacedZcashRpc(always.rpc).txs('a', 1, 2)).rejects.toMatchObject({ status: 429 });
    await vi.runAllTimersAsync();
    await refused;
    expect(always.at).toHaveLength(5);
  });

  it('passes any other failure straight on', async () => {
    const { rpc, at } = answering(1, 502);
    await expect(pacedZcashRpc(rpc).txs('a', 1, 2)).rejects.toMatchObject({ status: 502 });
    expect(at).toHaveLength(1);
  });
});
