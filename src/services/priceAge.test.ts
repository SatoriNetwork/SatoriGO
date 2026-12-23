import { describe, expect, it } from 'vitest';
import { isOldPrice, oldPriceLine, PRICE_OLD_AFTER_MS } from './priceAge';

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

describe('when a price is old', () => {
  it('is old past thirty minutes, not at them', () => {
    expect(PRICE_OLD_AFTER_MS).toBe(30 * MIN);
    expect(isOldPrice(NOW - 30 * MIN, NOW)).toBe(false);
    expect(isOldPrice(NOW - 30 * MIN - 1, NOW)).toBe(true);
  });

  it('says nothing after one refused read of a source, and speaks after the second', () => {
    // A source that refuses the gateway is tried again some 16 minutes later.
    expect(isOldPrice(NOW - 17 * MIN, NOW)).toBe(false);
    expect(isOldPrice(NOW - 33 * MIN, NOW)).toBe(true);
  });

  it('is not called old when nothing says when it was read', () => {
    expect(isOldPrice(undefined, NOW)).toBe(false);
  });
});

describe('the line that says so', () => {
  it('is nothing while every price shown is fresh', () => {
    expect(oldPriceLine([], NOW)).toBeNull();
    expect(oldPriceLine([NOW, NOW - 29 * MIN, undefined], NOW)).toBeNull();
  });

  it('counts in minutes, then hours, then days, never rounding up', () => {
    const one = (age: number) => oldPriceLine([NOW - age], NOW);
    expect(one(31 * MIN + 59_000)).toBe('This price is 31 minutes old.');
    expect(one(HOUR)).toBe('This price is 1 hour old.');
    expect(one(47 * HOUR + 59 * MIN)).toBe('This price is 47 hours old.');
    expect(one(8 * DAY + 20 * HOUR)).toBe('This price is 8 days old.');
  });

  it('speaks of no single price where several are shown and only one of them is old', () => {
    expect(oldPriceLine([NOW - 8 * DAY, NOW, undefined], NOW)).toBe('Prices here are up to 8 days old.');
  });

  it('with several prices on the screen, names the oldest as the most they can be', () => {
    expect(oldPriceLine([NOW - 8 * DAY, NOW, NOW - 20 * DAY], NOW)).toBe('Prices here are up to 20 days old.');
  });
});
