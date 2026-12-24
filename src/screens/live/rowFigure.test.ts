import { describe, expect, it } from 'vitest';
import { notNothing, rowFigure } from './rowFigure';

/** The figure as Activity writes it in full, to `places`. */
const row = (amount: number, places = 18) => rowFigure(amount, amount.toLocaleString('en-US', { maximumFractionDigits: places }));

describe('rowFigure', () => {
  it('leaves a figure a row holds as it is', () => {
    expect(rowFigure(0, '0')).toBe('0');
    for (const full of ['5', '0.0006988875', '999.12345678', '211.5882', '999,999,999.99', '0.000000000001']) {
      expect(rowFigure(1, full)).toBe(full);
    }
  });

  it('cuts the places, never rounds them, and marks that there are more', () => {
    expect(row(0.012345678901234567)).toBe('0.01234567…');
    expect(row(0.999999999999999)).toBe('0.99999999…');
    expect(row(123.456789012345)).toBe('123.45678901…');
    expect(row(0.000000012345678901)).toBe('0.00000001…');
  });

  it('marks nothing where only zeros are left out', () => {
    expect(rowFigure(1, '123,456.78000000000')).toBe('123,456.780000');
  });

  it('never cuts the whole part', () => {
    expect(rowFigure(1, '1,234,567,890.12')).toBe('1,234,567,890…');
    expect(rowFigure(1, '999,999,999,999.99')).toBe('999,999,999,999…');
    expect(rowFigure(1, '999,999,999,999')).toBe('999,999,999,999');
  });

  it('says a bound where the digits would be zeros only, or too many for a row', () => {
    expect(row(1e-18)).toBe('<0.00000001');
    expect(row(0.000000009999999999)).toBe('<0.00000001');
    expect(row(1e-12, 8)).toBe('<0.00000001');
    expect(row(1_000_000_000_000)).toBe('999,999,999,999+');
    expect(row(2.5e15)).toBe('999,999,999,999+');
  });
});

describe('notNothing', () => {
  it('says a bound only where an amount that is not zero reads as zero', () => {
    expect(notNothing(1e-18, '0')).toBe('<0.00000001');
    expect(notNothing(0, '0')).toBe('0');
    expect(notNothing(1e-18, '0.000000000000000001')).toBe('0.000000000000000001');
  });
});
