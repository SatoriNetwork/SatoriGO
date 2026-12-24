import { describe, expect, it } from 'vitest';
import {
  advance,
  markSeen,
  needsHistory,
  unknownTxids,
  type AccountState,
  type BalancesReading,
  type PaymentsReading,
  type ReadTx,
} from './rule';

const ME = 'addr-main';
const NEW = 'addr-new';
const id = (n: number) => n.toString(16).padStart(8, '0').repeat(8);
const got = (base: bigint, asset = '') => [{ asset, base, decimals: 8 }];
const tx = (n: number, height: number, gains: ReadTx['gains'] = got(100n), addresses = [ME]): ReadTx => ({
  id: id(n),
  height,
  addresses,
  gains,
});
const read = (tip: number, txs: ReadTx[], addresses = [ME]): PaymentsReading => ({ kind: 'payments', tip, addresses, txs });
/** Through JSON, as it is kept between runs. */
const kept = (s: AccountState): AccountState => JSON.parse(JSON.stringify(s)) as AccountState;
/** Run readings one after another, giving what each told. */
function run(...readings: PaymentsReading[]) {
  let state: AccountState | undefined;
  return readings.map((r) => {
    const out = advance(state, r);
    state = kept(out.state);
    return out.news;
  });
}
const refs = (news: { ref: string }[]) => news.map((n) => n.ref);

describe('payments', () => {
  it('tells nothing on the first look, mempool or confirmed', () => {
    expect(run(read(1000, [tx(1, 990), tx(2, 0), tx(3, 5)]))[0]).toEqual([]);
  });

  it('tells each new payment once: ten at once are ten', () => {
    const ten = Array.from({ length: 10 }, (_, i) => tx(i + 1, 0));
    const [, second, third] = run(read(1000, []), read(1001, ten), read(1002, ten));
    expect(second).toHaveLength(10);
    expect(new Set(refs(second)).size).toBe(10);
    expect(third).toEqual([]);
  });

  it('does not tell again when it confirms', () => {
    const [, mempool, confirmed] = run(read(1000, []), read(1000, [tx(1, 0)]), read(1001, [tx(1, 1001)]));
    expect(mempool).toHaveLength(1);
    expect(confirmed).toEqual([]);
  });

  it('does not tell again after a chain reorganises: moved, gone, and back', () => {
    const out = run(
      read(1000, []),
      read(1001, [tx(1, 1001)]),
      read(1003, [tx(1, 1003)]),
      read(1004, []),
      read(2000, [tx(1, 1999)]),
      read(2001, [tx(1, 0)]),
    );
    expect(out.map((n) => n.length)).toEqual([0, 1, 0, 0, 0, 0]);
  });

  it('a run cut off before its state was saved tells the same again under the same ref', () => {
    const first = advance(undefined, read(1000, []));
    const a = advance(first.state, read(1001, [tx(1, 0)]));
    const again = advance(first.state, read(1001, [tx(1, 0)]));
    expect(refs(again.news)).toEqual(refs(a.news));
  });

  it('a server that answers with nothing loses nothing and repeats nothing', () => {
    const out = run(read(1000, [tx(1, 500)]), read(1001, []), read(1002, [tx(1, 500), tx(2, 1002)]));
    expect(out.map((n) => n.length)).toEqual([0, 0, 1]);
  });

  it('old payments are not told when the first look was answered short', () => {
    const out = run(read(1000, []), read(1001, [tx(1, 500), tx(2, 900)]));
    expect(out[1]).toEqual([]);
  });

  it('a tip far too high for one run does not swallow what comes after it', () => {
    const out = run(read(1000, []), read(9_000_000, []), read(1002, [tx(1, 1002)]));
    expect(out[2]).toHaveLength(1);
  });

  it('a payment confirmed while the phone was off for days is told', () => {
    const out = run(read(1000, []), read(9000, [tx(1, 1500)]));
    expect(out[1]).toHaveLength(1);
  });

  it('a payment a few blocks under the last look is told: that server was a little ahead', () => {
    const out = run(read(1000, []), read(1002, [tx(1, 995)]));
    expect(out[1]).toHaveLength(1);
  });

  it('an address new to the account tells nothing that was there before', () => {
    const out = run(read(1000, []), read(1001, [tx(1, 990, got(5n), [NEW]), tx(2, 200, got(5n), [NEW])], [ME, NEW]));
    expect(out[1]).toEqual([]);
  });

  it('money that reached a new address since the last look is told', () => {
    const out = run(read(1000, []), read(1005, [tx(1, 1003, got(5n), [NEW]), tx(2, 0, got(5n), [NEW])], [ME, NEW]));
    expect(out[1]).toHaveLength(2);
  });

  it.each([
    ['an address that never answers', (r: PaymentsReading): PaymentsReading => ({ ...r, unread: true })],
    ['a detail that is never given', (r: PaymentsReading): PaymentsReading => ({ ...r, txs: [...r.txs, { id: id(9), height: 1001, addresses: [ME] }] })],
  ])('an account held back by %s tells nothing old of an address added to it later', (_, held) => {
    // The address joins at the fourth look: paid at 1150, before the look at 1200, and at 1205, after it.
    const joined = [tx(1, 1150, got(5n), [NEW]), tx(2, 1205, got(7n), [NEW])];
    const out = run(
      read(1000, []),
      held(read(1100, [])),
      held(read(1200, [])),
      held(read(1210, joined, [ME, NEW])),
      held(read(1220, joined, [ME, NEW])),
    );
    expect(out.map((n) => n.map((x) => x.base))).toEqual([[], [], [], [7n], []]);
  });

  it('an unused address watched from the start tells what arrives on it', () => {
    const out = run(read(1000, [], [ME, NEW]), read(1001, [tx(1, 0, got(5n), [NEW])], [ME, NEW]));
    expect(out[1]).toHaveLength(1);
  });

  it('says nothing for a transaction that gave the account nothing (own send, move between own addresses)', () => {
    expect(run(read(1000, []), read(1001, [tx(1, 0, [])]))[1]).toEqual([]);
  });

  it('tells money received in the same run as the own send', () => {
    const out = run(read(1000, []), read(1001, [tx(1, 0, []), tx(2, 0, got(7n))]));
    expect(refs(out[1])).toEqual([`${id(2)}:`]);
  });

  it('one transaction giving two assets is two tellings with two refs', () => {
    const two = tx(1, 0, [...got(7n), ...got(3n, 'SATORI')]);
    expect(refs(run(read(1000, []), read(1001, [two]))[1])).toEqual([`${id(1)}:`, `${id(1)}:SATORI`]);
  });

  it('asks for the detail of new transactions only', () => {
    const state = advance(undefined, read(1000, [tx(1, 900)])).state;
    expect(unknownTxids(state, read(1001, [tx(1, 900), tx(2, 0), tx(3, 500)]))).toEqual([id(2)]);
    expect(unknownTxids(undefined, read(1001, [tx(2, 0)]))).toEqual([]);
  });

  it('a detail that could not be read is asked again, however late, and the others are told once', () => {
    const state = advance(undefined, read(1000, [])).state;
    const failed = advance(state, read(1001, [{ ...tx(1, 1001), gains: undefined }, tx(2, 1001)]));
    expect(refs(failed.news)).toEqual([`${id(2)}:`]);
    const later = read(9000, [tx(1, 1001), tx(2, 1001)]);
    expect(unknownTxids(failed.state, later)).toEqual([id(1)]);
    expect(refs(advance(failed.state, later).news)).toEqual([`${id(1)}:`]);
  });

  it('keeps the state from growing without end, never dropping what the server still lists', () => {
    const many = (from: number, n: number) => Array.from({ length: n }, (_, i) => tx(from + i, 10));
    let state = advance(undefined, read(1000, many(1, 3000))).state;
    expect(advance(state, read(1001, many(1, 3000))).news).toEqual([]);
    state = advance(state, read(1002, many(10_000, 3))).state;
    expect(state.kind === 'payments' && state.seen.length).toBeLessThanOrEqual(2003);
  });

  it('marks as seen without telling', () => {
    const state = advance(undefined, read(1000, [])).state;
    const seen = markSeen(state, { txids: [id(1)] })!;
    expect(advance(seen, read(1001, [tx(1, 0), tx(2, 0)])).news).toHaveLength(1);
    expect(markSeen(undefined, { txids: [id(1)] })).toBeUndefined();
    const claim = { kind: 'claim', from: 100, told: 50 } as const;
    expect(markSeen(claim, { txids: [id(1)] })).toBe(claim);
  });
});

const bal = (block: number, native: bigint, incoming?: BalancesReading['incoming'], patience = 3): BalancesReading => ({
  kind: 'balances',
  block,
  patience,
  balances: [{ asset: '', base: native, decimals: 18 }],
  incoming,
});
const row = (n: number, base: bigint, height: number) => ({ id: `0x${n}`, asset: '', base, height });
function runBal(...readings: BalancesReading[]) {
  let state: AccountState | undefined;
  return readings.map((r) => {
    const out = advance(state, r);
    state = kept(out.state);
    return out.news;
  });
}

/** Readings one after another from a state, giving what each told. */
function runFrom(from: AccountState, ...readings: BalancesReading[]) {
  let state = from;
  return readings.map((r) => {
    const out = advance(state, r);
    state = kept(out.state);
    return out.news;
  });
}

describe('balances', () => {
  it('tells nothing on the first look', () => {
    expect(runBal(bal(100, 5n, [row(1, 5n, 99)]))[0]).toEqual([]);
  });

  it('tells each listed payment once, exactly', () => {
    const big = 123_456_789_012_345_678_901n;
    const rows = [row(1, big, 101), row(2, 1n, 101)];
    const out = runBal(bal(100, 0n), bal(102, big + 1n, rows), bal(103, big + 1n, rows));
    expect(out[1].map((n) => n.base)).toEqual([big, 1n]);
    expect(out[2]).toEqual([]);
  });

  it('tells a payment listed in the same run as a larger own send', () => {
    const out = runBal(bal(100, 100n), bal(102, 40n, [row(1, 10n, 101)]));
    expect(out[1].map((n) => n.base)).toEqual([10n]);
  });

  it('tells nothing for a payment from before the first look', () => {
    expect(runBal(bal(100, 100n), bal(102, 90n, [row(1, 100n, 90)]))[1]).toEqual([]);
  });

  it('a rise the list never shows is told after a few runs, once, and not again if listed late', () => {
    const out = runBal(
      bal(100, 100n),
      bal(101, 130n, []),
      bal(102, 130n, []),
      bal(103, 130n, []),
      bal(104, 130n, [row(1, 30n, 101)]),
    );
    expect(out.map((n) => n.length)).toEqual([0, 0, 0, 1, 0]);
    expect(out[3][0].base).toBe(30n);
  });

  it('a rise the list shows late is told as its payment, not as a difference too', () => {
    const out = runBal(bal(100, 100n), bal(101, 130n, []), bal(102, 130n, [row(1, 30n, 101)]), bal(103, 130n), bal(104, 130n));
    expect(out.map((n) => n.length)).toEqual([0, 0, 1, 0, 0]);
  });

  it('tells a rise at once where nothing lists payments', () => {
    const out = runBal(bal(100, 100n, undefined, 0), bal(101, 150n, undefined, 0), bal(102, 150n, undefined, 0));
    expect(out.map((n) => n.map((x) => x.base))).toEqual([[], [50n], []]);
  });

  it('a payment listed past the block the balances were read at waits for them', () => {
    const out = runBal(bal(100, 100n), bal(101, 130n, [row(1, 30n, 102)]), bal(102, 130n, [row(1, 30n, 102)]), bal(103, 130n), bal(104, 130n));
    expect(out.map((n) => n.length)).toEqual([0, 0, 1, 0, 0]);
  });

  it("what the person's own transaction brought back is counted and never told; a stranger's payment beside it is", () => {
    const rows = [{ ...row(1, 30n, 101), own: true }, row(2, 5n, 101)];
    const out = runBal(bal(100, 100n), bal(102, 135n, rows), bal(103, 135n, rows), bal(104, 135n), bal(105, 135n), bal(106, 135n));
    expect(out.map((n) => n.map((x) => x.base))).toEqual([[], [5n], [], [], [], []]);
  });

  it("coin that came back inside the person's own call is never told as a difference, and that call hides no later rise", () => {
    const called = (block: number, native: bigint, incoming: BalancesReading['incoming'] = []): BalancesReading => ({
      ...bal(block, native, incoming),
      calls: [{ id: '0xC', height: 101 }],
    });
    const out = runBal(
      bal(100, 100n),
      called(102, 130n),
      called(103, 130n),
      called(104, 130n),
      called(105, 130n),
      called(106, 150n),
      called(107, 150n),
      called(108, 150n),
    );
    expect(out.map((n) => n.map((x) => x.base))).toEqual([[], [], [], [], [], [], [], [20n]]);
    // A stranger's listed payment in the same run is told all the same.
    expect(runBal(bal(100, 100n), called(102, 140n, [row(1, 10n, 101)]))[1].map((n) => n.base)).toEqual([10n]);
  });

  it('an own call from before the first look, or past the block read, hides nothing', () => {
    for (const height of [90, 200]) {
      const reading = (block: number): BalancesReading => ({ ...bal(block, 130n, []), calls: [{ id: '0xc', height }] });
      const out = runBal(bal(100, 100n), reading(101), reading(102), reading(103));
      expect(out.map((n) => n.length)).toEqual([0, 0, 0, 1]);
    }
  });

  it('ignores an answer from a node that is behind', () => {
    const out = runBal(bal(100, 100n, undefined, 0), bal(90, 10n, undefined, 0), bal(101, 100n, undefined, 0));
    expect(out.map((n) => n.length)).toEqual([0, 0, 0]);
  });

  it('a balance that drops and comes back to what it was is not money received', () => {
    const out = runBal(bal(100, 100n, undefined, 0), bal(101, 0n, undefined, 0), bal(102, 100n, undefined, 0));
    expect(out[2]).toEqual([]);
  });

  it('money as large as what was sent is told once a second look showed the balance without it', () => {
    const out = runBal(bal(100, 100n, undefined, 0), bal(101, 0n, undefined, 0), bal(102, 0n, undefined, 0), bal(9000, 100n, undefined, 0));
    expect(out.map((n) => n.map((x) => x.base))).toEqual([[], [], [], [100n]]);
  });

  it('the same from a state kept with the balance of long ago still in it', () => {
    const kept: AccountState = { kind: 'balances', block: 200, floor: 100, seen: [], assets: { '': { bal: '0', told: '0', waits: 0, floor: 100, was: '100' } } };
    const out = runFrom(kept, bal(201, 0n, undefined, 0), bal(9000, 100n, undefined, 0));
    expect(out.map((n) => n.map((x) => x.base))).toEqual([[], [100n]]);
  });

  it('an asset with no answer keeps what was known; a new one is noted, not told', () => {
    let state = advance(undefined, bal(100, 5n)).state;
    state = advance(state, { kind: 'balances', block: 101, patience: 0, balances: [{ asset: '0xt', base: 9n, decimals: 6 }] }).state;
    const out = advance(state, bal(102, 5n, undefined, 0));
    expect(out.news).toEqual([]);
  });

  it('knows when the list of payments is worth asking for', () => {
    const state = advance(undefined, bal(100, 5n)).state;
    expect(needsHistory(undefined, bal(101, 9n))).toBe(false);
    expect(needsHistory(state, bal(101, 5n))).toBe(false);
    expect(needsHistory(state, bal(101, 4n))).toBe(true);
    expect(needsHistory(advance(state, bal(101, 9n, [])).state, bal(102, 9n))).toBe(true);
  });

  it('marks balances and payments the open app showed, without telling', () => {
    const state = advance(undefined, bal(100, 5n)).state;
    const seen = markSeen(state, { block: 105, balances: [{ asset: '', base: '50' }] })!;
    expect(advance(seen, bal(106, 50n)).news).toEqual([]);
    expect(advance(seen, bal(106, 49n, [row(1, 45n, 104)])).news).toEqual([]);
  });
});

describe('a claim to be made on a channel', () => {
  it('told again in the last stretch on an older note: a note from before the first telling is still no news', () => {
    const due = (note: number, last: boolean) => ({ kind: 'claim', from: 10, due: true, last, note, now: 200 }) as const;
    const first: AccountState = { kind: 'claim', from: 10, told: 100 };
    const second = advance(first, due(50, true));
    expect(second.news).toHaveLength(1);
    expect(advance(second.state, due(80, true)).news).toEqual([]);
  });
});

describe('what the open app showed, handed to every run until the app writes another', () => {
  const shownAt = (block: number, base: string) => ({ block, balances: [{ asset: '', base }] });

  it('payments: applied twice, or again after a newer look, it changes nothing', () => {
    const shown = { txids: [id(2)] };
    const once = markSeen(advance(undefined, read(1000, [tx(1, 990)])).state, shown)!;
    expect(markSeen(kept(once), shown)).toEqual(once);
    const later = advance(once, read(1001, [tx(1, 990), tx(2, 1001), tx(3, 1001)]));
    expect(refs(later.news)).toEqual([`${id(3)}:`]);
    expect(markSeen(kept(later.state), shown)).toEqual(later.state);
  });

  it('balances: applied twice it changes nothing', () => {
    const once = markSeen(advance(undefined, bal(100, 5n)).state, shownAt(105, '50'))!;
    expect(markSeen(kept(once), shownAt(105, '50'))).toEqual(once);
    expect(advance(once, bal(106, 50n)).news).toEqual([]);
  });

  it('balances: applied after a newer look it changes nothing, so a rise told since is not told again', () => {
    const shown = shownAt(105, '50');
    const seen = markSeen(advance(undefined, bal(100, 5n)).state, shown)!;
    const rise = advance(advance(seen, bal(110, 50n)).state, bal(120, 80n, undefined, 0));
    expect(rise.news.map((n) => n.base)).toEqual([30n]);
    const again = markSeen(kept(rise.state), shown)!;
    expect(again).toEqual(rise.state);
    expect(advance(again, bal(130, 80n, undefined, 0)).news).toEqual([]);
  });

  it('balances: seen at the very block of the last look, a rise still waiting to be named is not told', () => {
    const waiting = advance(advance(undefined, bal(100, 5n)).state, bal(105, 50n, []));
    expect(waiting.news).toEqual([]);
    const seen = markSeen(kept(waiting.state), shownAt(105, '50'))!;
    expect(runFrom(seen, bal(106, 50n, []), bal(107, 50n, []), bal(108, 50n, []))).toEqual([[], [], []]);
    // Not seen, it is told once the list has had its time.
    expect(runFrom(waiting.state, bal(106, 50n, []), bal(107, 50n, [])).flat().map((n) => n.base)).toEqual([45n]);
  });

  it('balances with no block they were read at, or that are no numbers, are left out: in doubt it is told', () => {
    const state = advance(undefined, bal(100, 5n)).state;
    expect(markSeen(state, { balances: [{ asset: '', base: '50' }] })).toEqual(state);
    const junkBases = ['fifty', '', '-50', '5e1'].map((base) => shownAt(105, base));
    for (const junk of [...junkBases, null, 7, 'x', { txids: 'abc', balances: 7, block: 'high' }, { block: 105, balances: [null, 7, { asset: 3, base: '50' }] }]) {
      expect(advance(markSeen(state, junk as never), bal(106, 50n, undefined, 0)).news.map((n) => n.base)).toEqual([45n]);
    }
    const paid = advance(undefined, read(1000, [])).state;
    for (const junk of [null, 7, { txids: 'abc' }, { txids: [null, 7, {}] }]) {
      expect(refs(advance(markSeen(paid, junk as never), read(1001, [tx(1, 0)])).news)).toEqual([`${id(1)}:`]);
    }
  });

  it('with nothing kept of the account yet there is nothing to note', () => {
    expect(markSeen(undefined, shownAt(105, '50'))).toBeUndefined();
    const state = advance(undefined, bal(100, 5n)).state;
    expect(markSeen(state, undefined)).toBe(state);
  });
});
