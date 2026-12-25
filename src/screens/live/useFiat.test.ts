import { describe, expect, it } from 'vitest';

import { phoneLanguage } from '../../test/phoneLanguage';
import { typedAmountFiat } from './useFiat';

describe('typedAmountFiat (the fiat line under an amount field)', () => {
  const unit = { value: 2000, currency: 'USD' as const };

  it('multiplies a typed amount by the unit price', () => {
    expect(typedAmountFiat(' 0.05 ', unit, 8)).toEqual({ value: 100, currency: 'USD' });
  });

  it('reads a comma as the box does: a decimal point where the language writes one, else no amount', () => {
    phoneLanguage('de-DE');
    expect(typedAmountFiat(' 0,05 ', unit, 8)).toEqual({ value: 100, currency: 'USD' });
    expect(typedAmountFiat('1.500,5', unit, 8)).toBeNull();
    phoneLanguage('en-US');
    expect(typedAmountFiat(' 0,05 ', unit, 8)).toBeNull();
  });

  it('says nothing under an amount the box refuses for its places', () => {
    expect(typedAmountFiat('25.1234567', unit, 6)).toBeNull();
  });

  it('says nothing for an unpriced asset, an empty field, zero, a negative or text', () => {
    expect(typedAmountFiat('1', undefined, 8)).toBeNull();
    for (const text of ['', '   ', '0', '-1', 'abc', '1e999', '9'.repeat(400)]) expect(typedAmountFiat(text, unit, 8)).toBeNull();
  });
});
