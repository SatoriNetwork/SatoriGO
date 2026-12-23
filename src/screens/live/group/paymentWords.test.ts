import { describe, expect, it } from 'vitest';
import type { Review } from '../../../services/chain/multisig';
import { reviewRows } from './paymentWords';

/** As far as the lines of a review read one. */
const signedBy = (signers: string[]) =>
  ({ outputs: [], feeSats: 1n, signers, group: { threshold: 3, pubkeys: ['a', 'b', 'c', 'd'] } }) as unknown as Review;
const signed = (signers: string[], mine?: string[]) => reviewRows(signedBy(signers), mine).find((r) => r.id === 'signed')?.value;

describe('who has signed, on a payment that exists', () => {
  it('says how many of how many, and whether one of them is me', () => {
    expect(signed([], ['a'])).toBe('0 of 3');
    expect(signed(['a'], ['a'])).toBe('1 of 3: you');
    expect(signed(['a', 'b'], ['a'])).toBe('2 of 3: you and 1 other');
    expect(signed(['a', 'b', 'c'], ['a'])).toBe('3 of 3: you and 2 others');
    expect(signed(['b'], ['a'])).toBe('1 of 3: not you');
    // Two keys of one wallet, both among the members.
    expect(signed(['a', 'b'], ['a', 'b'])).toBe('2 of 3: you');
  });

  it('is not said of a new one', () => {
    expect(signed([])).toBeUndefined();
  });
});
