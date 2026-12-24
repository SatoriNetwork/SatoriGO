import { describe, expect, it } from 'vitest';
import type { Told } from './rule';
import type { AccountKind, WatchAccount } from './watch';
import { alertsFor } from './words';

// A collapsed notice cuts a long title, and then it cannot be read what happened.
describe('a notice title with no amount or coin name', () => {
  const account = (kind: AccountKind, more: Partial<WatchAccount> = {}): WatchAccount => ({
    key: `w1:mainnet:${kind}`,
    walletId: 'w1',
    walletName: 'Savings',
    kind,
    chain: 'mainnet',
    addresses: [],
    ...more,
  });
  const waits: Told = { ref: 'aa', waits: true };
  const got = (asset: string): Told => ({ ref: 'bb', asset, base: 1n, decimals: 8 });

  it.each<[string, WatchAccount, Told]>([
    ['a Safe payment', account('safe', { safe: { owner: '0x2' } }), waits],
    ['a shared wallet payment a member signed', account('group'), waits],
    ['a payment channel', account('channel', { channel: { myKey: '02aa', payers: ['03bb'] } }), waits],
    ['a channel to claim', account('claim', { claim: { myKey: '02aa', payer: '03bb', script: '', spends: [] } }), waits],
    ['a channel to claim in its last days', account('claim', { claim: { myKey: '02aa', payer: '03bb', script: '', spends: [] } }), { ref: 'last', waits: true }],
    ['money, with balances hidden', account('utxo'), got('')],
    ['an asset the person never chose', account('utxo'), got('STRANGE')],
  ])('is at most 30 characters: %s', (_name, of, news) => {
    const [alert] = alertsFor(of, [news], { chainName: 'Evrmore', coin: 'EVR' }, true);
    expect(alert.title.length, alert.title).toBeLessThanOrEqual(30);
  });
});
