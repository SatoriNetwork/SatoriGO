/**
 * @vitest-environment jsdom
 *
 * Export history's figures are plain decimals to the coin's places: a person hands the file to an
 * accountant.
 */
import { describe, expect, it } from 'vitest';
import { buildTransactionsCsv } from './LiveSettings';
import type { LiveTransaction } from '../../services/chain/electrumProvider';

/** The amount and fee columns of one row, on a coin of `places`. */
function figures(amount: number, feeEvr: number, places: number): string[] {
  const tx: LiveTransaction = {
    txid: 't1', asset: 'DOGE', direction: 'out', amount, feeEvr, status: 'confirmed', timestamp: 0, counterparty: '',
  };
  return buildTransactionsCsv([tx], 'DOGE', places).split('\r\n')[1].split(',').slice(3, 5);
}

describe('the figures in an exported history', () => {
  it('has no leftovers of a row the phone kept from before', () => {
    expect(figures(2146.74, 21.467399999999998, 8)).toEqual(['2146.74', '21.4674']);
    expect(figures(75.45556296, 0.7545556199999908, 8)).toEqual(['75.45556296', '0.75455562']);
    expect(figures(15, 0.4499999999999993, 8)).toEqual(['15', '0.45']);
  });

  it('writes a small figure as a decimal, never 5e-7', () => {
    expect(figures(0.00000001, 0.0000005, 8)).toEqual(['0.00000001', '0.0000005']);
    expect(figures(1e-18, 0.000000512345, 18)).toEqual(['0.000000000000000001', '0.000000512345']);
  });

  it('never writes an amount as 0 that is not, for a token of more places than the coin', () => {
    expect(figures(1e-24, 0, 18)).toEqual(['<0.00000001', '0']);
  });

  it('never cuts the exponent off a figure too large to write out', () => {
    expect(figures(1e30, 0, 18)).toEqual(['1e+30', '0']);
  });

  it('adds no digits on a coin of more places', () => {
    expect(figures(0.1, 0.000259259256921, 18)).toEqual(['0.1', '0.000259259256921']);
    expect(figures(1234.1, 0, 12)).toEqual(['1234.1', '0']);
  });
});
