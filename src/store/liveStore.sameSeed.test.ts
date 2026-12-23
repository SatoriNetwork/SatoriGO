// What makes two entries the same words or key, and which wallet a picked network opens. Never a name.
import { describe, expect, it } from 'vitest';
import type { WalletSummary } from '../services/chain/liveWallet';
import { sameSeed, walletOnChain } from './liveStore';

// Two secrets, each with its Evrmore and its Ravencoin address: one hash under each chain's version byte.
const EVR_A = 'ETxs3azJ3a1MGdwpZP2vMDUgedup71V7dw';
const EVR_B = 'ENy5pdFieDFbjp8xgtCbinPdRZXdwFp7w2';
const RVN_A = 'RL69dX35DSX1MLiADi2XSbpveFsHJg5isU';
const RVN_B = 'RF6NQZJVp5mFpWuJMDCCpAjsRBV76DaK75';

let n = 0;
function w(over: Partial<WalletSummary>): WalletSummary {
  n++;
  return { id: `w${n}`, name: 'Savings', network: 'mainnet', family: 'utxo', kind: 'seed', address: '', passwordless: true, active: false, createdAt: n, ...over };
}
const btc = (over: Partial<WalletSummary> = {}) => w({ network: 'bitcoin-mainnet', address: 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu', ...over });

describe('sameSeed', () => {
  it('two marks decide alone: equal is the same, different is not, whatever else says', () => {
    expect(sameSeed(w({ seedId: 'aa', address: EVR_A }), btc({ seedId: 'aa', name: 'Other' }))).toBe(true);
    expect(sameSeed(w({ seedId: 'aa', seedGroup: 'g' }), btc({ seedId: 'bb', seedGroup: 'g' }))).toBe(false);
    expect(sameSeed(w({ seedId: 'aa', address: EVR_A }), w({ seedId: 'bb', address: EVR_A }))).toBe(false);
  });

  it('with one mark or none, the addresses where they can tell', () => {
    const a = w({ address: EVR_A });
    expect(sameSeed(a, w({ address: RVN_A, network: 'ravencoin-mainnet', name: 'Other', seedId: 'aa' }))).toBe(true);
    expect(sameSeed(w({ address: EVR_A, seedGroup: 'g' }), w({ address: EVR_B, seedGroup: 'g' }))).toBe(false);
  });

  it('then one equal seed group', () => {
    expect(sameSeed(w({ seedGroup: 'g', name: 'One' }), btc({ seedGroup: 'g', name: 'Two' }))).toBe(true);
    expect(sameSeed(w({ seedGroup: '0xab', family: 'evm' }), btc({ seedGroup: '1Ab' }))).toBe(false);
  });

  it('and else not, one name or not', () => {
    expect(sameSeed(w({ address: EVR_A }), btc())).toBe(false);
    expect(sameSeed(w({ address: EVR_A, seedId: 'aa' }), btc())).toBe(false);
  });
});

describe('walletOnChain', () => {
  const key = () => w({ kind: 'pk', active: true, address: EVR_A, seedId: 'kk' });
  const words = () => w({ family: 'evm', address: '0x' + '1'.repeat(40), seedId: 'aa' });

  it('opens nobody else for a single key, nor for 25 Monero words', () => {
    expect(walletOnChain([key(), words()], 'evm:base')).toBeNull();
    const monero = w({ family: 'monero', network: 'xmr:mainnet', active: true, address: '4x' });
    expect(walletOnChain([monero, words()], 'evm:base')).toBeNull();
    expect(walletOnChain([w({ kind: 'pk', family: 'evm', active: true, address: '0x' + '2'.repeat(40) }), btc()], 'bitcoin-mainnet')).toBeNull();
  });

  it('of a key held in both forms, which have one mark, opens the form on screen, whatever stands first', () => {
    const form = (address: string, network: string, active = false) => w({ kind: 'pk', seedId: 'kk', address, network, active });
    const [one, two] = [form(RVN_A, 'ravencoin-mainnet'), form(RVN_B, 'ravencoin-mainnet')];
    expect(walletOnChain([one, two, form(EVR_B, 'mainnet', true)], 'ravencoin-mainnet')).toBe(two);
    expect(walletOnChain([two, one, form(EVR_A, 'mainnet', true)], 'ravencoin-mainnet')).toBe(one);
  });

  it('opens a key\'s own wallet where the mark proves it', () => {
    const own = w({ kind: 'pk', family: 'evm', address: '0x' + '3'.repeat(40), seedId: 'kk' });
    expect(walletOnChain([key(), words(), own], 'evm:base')).toBe(own);
  });
});
