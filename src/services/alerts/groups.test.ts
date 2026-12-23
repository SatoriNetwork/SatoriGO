// Which shared wallets of the kept list the check looks at, and whose keys it takes for another member's.
import { describe, expect, it } from 'vitest';
import { EVRMORE_MAINNET } from '../chain/chainParams';
import type { Kept } from '../../store/groupList';
import { fakeKeys, recordOf, type FakeKey } from '../../test/fakeGroups';
import { watchGroup } from './groups';

const A = fakeKeys('alerts alice', 2);
const B = fakeKeys('alerts bob');
const C = fakeKeys('alerts carol');
/** A key of another wallet of the person's. */
const SPARE = fakeKeys('alerts spare')[0];

const hex = (keys: readonly FakeKey[]) => keys.map((k) => k.hex);
const row = (keys: readonly FakeKey[], more: Partial<Kept> = {}): Kept => ({ record: recordOf(2, hex(keys)), from: 'here', ...more });
const read = (rows: Kept[], own: readonly FakeKey[] = [], mine: readonly FakeKey[] = [A[0]]) => watchGroup(rows, hex(mine), hex(own), EVRMORE_MAINNET);

describe('watchGroup: the shared wallets the check looks at', () => {
  it('rule 1: takes the other members of one the person made, brought from Magic or kept', () => {
    for (const more of [{ from: 'here' }, { from: 'magic' }, { from: 'relay', kept: true }] as const) {
      expect(read([row([A[0], B[0], C[0]], more)])).toEqual({ myKeys: hex([A[0]]), members: hex([B[0], C[0]]).sort() });
    }
  });

  it('rule 1: a hidden one does not count', () => {
    expect(read([row([A[0], B[0]], { hidden: true })])).toBeNull();
    expect(read([row([A[0], B[0]], { hidden: true }), row([A[0], C[0]])])?.members).toEqual(hex([C[0]]));
  });

  it('rule 1: one only a note told of, never kept, does not count, named or not', () => {
    expect(read([row([A[0], B[0]], { from: 'relay' })])).toBeNull();
    expect(read([row([A[0], B[0]], { from: 'relay', name: 'Theirs' })])).toBeNull();
  });

  it('rule 1: one with no key of this wallet, or whose keys do not give its address, does not count', () => {
    expect(read([row([B[0], C[0]])])).toBeNull();
    const wrong = row([A[0], B[0]]);
    wrong.record = { ...wrong.record, participantPubkeys: hex([A[0], C[0]]) };
    expect(read([wrong])).toBeNull();
  });

  it("rule 1: no key of any of the person's own wallets is another member", () => {
    expect(read([row([A[0], A[1], B[0], SPARE])], [SPARE], [A[0], A[1]])).toEqual({ myKeys: hex([A[0], A[1]]).sort(), members: hex([B[0]]) });
    // The same key by its name on the relays, however it is written.
    expect(watchGroup([row([A[0], SPARE, B[0]])], hex([A[0]]), [SPARE.hex.slice(2).toUpperCase()], EVRMORE_MAINNET)?.members).toEqual(hex([B[0]]));
    // Nobody else is in it: there is nothing to look for.
    expect(read([row([A[0], SPARE])], [SPARE])).toBeNull();
  });

  it('rule 3: all the shared wallets of the wallet make one list, each member once', () => {
    expect(read([row([A[0], B[0]]), row([A[1], B[0], C[0]])], [], [A[0], A[1]])).toEqual({
      myKeys: hex([A[0], A[1]]).sort(),
      members: hex([B[0], C[0]]).sort(),
    });
  });
});
