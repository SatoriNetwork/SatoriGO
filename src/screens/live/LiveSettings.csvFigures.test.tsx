/**
 * @vitest-environment jsdom
 *
 * Export history's figures are plain decimals to the coin's places: a person hands the file to an
 * accountant.
 */
import { describe, expect, it, vi } from 'vitest';
import { buildTransactionsCsv } from './LiveSettings';
import { LiveWalletService } from '../../services/chain/liveWallet';
import type { WalletFamily } from '../../services/chain/engine';
import type { LiveTransaction } from '../../services/chain/electrumProvider';

/** The amount and fee columns of one row, on a coin of `places`. */
function figures(amount: number, feeEvr: number, places: number): string[] {
  const tx: LiveTransaction = {
    txid: 't1', asset: 'DOGE', direction: 'in', amount, feeEvr, status: 'confirmed', timestamp: 0, counterparty: '',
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

describe('the token in an exported history', () => {
  const tx: LiveTransaction = {
    txid: 't1', asset: 'USDC', direction: 'in', amount: 5, feeEvr: 0, status: 'confirmed', timestamp: 0, counterparty: '',
  };
  const columns = (txs: LiveTransaction[]) => buildTransactionsCsv(txs, 'ETH', 18).split('\r\n').map((l) => l.split(','));

  it('is told by its contract, so a copy of a name does not read as the token', () => {
    const [header, copy, coin] = columns([{ ...tx, contractAddress: '0x5555' }, { ...tx, asset: 'ETH' }]);
    expect(header.slice(-2)).toEqual(['counterparty', 'token_contract']);
    expect([copy.at(-1), coin.at(-1)]).toEqual(['0x5555', '']);
  });

  it('adds no column where no row is of a token', () => {
    expect(columns([tx])[0].at(-1)).toBe('counterparty');
  });
});

// The file's amount is the one a payment's page says: adding it to the fee column counts the fee once.
describe('the amount of a sent row in an exported history', () => {
  /** The amount and fee columns of one row, sent unless said, of a `family` wallet whose coin is `coin`. */
  function columns(family: WalletFamily | undefined, coin: string, over: Partial<LiveTransaction> = {}): string[] {
    const tx: LiveTransaction = {
      txid: 't1', asset: coin, direction: 'out', amount: 5.002486, feeEvr: 0.002486, status: 'confirmed', timestamp: 0,
      counterparty: '', ...over,
    };
    return buildTransactionsCsv([tx], coin, 8, undefined, family).split('\r\n')[1].split(',').slice(3, 5);
  }

  it.each([
    ['Evrmore', 'utxo', 'EVR'],
    ['Ravencoin', 'utxo', 'RVN'],
    ['the Bitcoin kind', 'utxo', 'BTC'],
    ['Zcash', 'zcash', 'ZEC'],
  ] as const)('on %s is what went to the receiver, the fee in its own column', (_chain, family, coin) => {
    expect(columns(family, coin)).toEqual(['5', '0.002486']);
  });

  it('of a payment to oneself is 0, the fee in its column', () => {
    expect(columns('utxo', 'EVR', { amount: 0.002486 })).toEqual(['0', '0.002486']);
  });

  it('is 0 there too where the row carries the leftovers of a float', () => {
    expect(columns('utxo', 'EVR', { amount: 0.0024860000000000004 })).toEqual(['0', '0.002486']);
  });

  it('of an asset stays: the fee is in the coin', () => {
    expect(columns('utxo', 'EVR', { asset: 'SATORIEVR', amount: 12 })).toEqual(['12', '0.002486']);
  });

  it('of a payment received has nothing taken off', () => {
    expect(columns('utxo', 'EVR', { direction: 'in' })).toEqual(['5.002486', '0.002486']);
  });

  it('with no fee known stays as it is', () => {
    expect(columns('zcash', 'ZEC', { feeEvr: 0 })).toEqual(['5.002486', '0']);
  });

  it.each([
    ['evm', 'ETH'],
    ['monero', 'XMR'],
    ['substrate', 'TAO'],
    ['neb', 'NEB'],
  ] as const)('on %s (%s) stays: the fee is not inside it', (family, coin) => {
    expect(columns(family, coin, { amount: 5 })).toEqual(['5', '0.002486']);
  });

  it('is read by the chain the wallet is on, as the Export button asks for it', () => {
    expect(columns(undefined, 'EVR')).toEqual(['5', '0.002486']);
    const family = vi.spyOn(LiveWalletService.prototype, 'activeWalletFamily').mockReturnValue('evm');
    expect(columns(undefined, 'ETH')).toEqual(['5.002486', '0.002486']);
    family.mockRestore();
  });
});
