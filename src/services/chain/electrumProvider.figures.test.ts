// A history row's figures on an 8-place chain are the chain's own. Added and taken away as floats,
// a fee of 0.45 came out 0.4499999999999993, and Export history wrote it so.

import { sha256 } from '@noble/hashes/sha256';
import { base58check } from '@scure/base';
import { describe, expect, it } from 'vitest';
import { ElectrumWalletDataProvider } from './electrumProvider';
import type { ElectrumClient } from './electrumTypes';
import { ELECTRUM_METHODS } from './network';

/** An Evrmore P2PKH address (version 0x21) over twenty bytes of `seed`. */
const address = (seed: number) => base58check(sha256).encode(Uint8Array.from([0x21, ...new Array<number>(20).fill(seed)]));
const OURS = address(0xab);
const THEIRS = address(0xcd);
const TXID = 'f1'.repeat(32);
const PREV = 'f2'.repeat(32);

type Out = { value: number; to: string; asset?: { name: string; amount: number } };

/** The row of a payment that spends all of `held` (our outputs) into `paid`. */
async function row(held: Out[], paid: Out[]) {
  const tx = (txid: string, outs: Out[], vin: unknown[]) => ({
    txid,
    time: 1_700_000_000,
    vin,
    vout: outs.map((o, n) => ({ value: o.value, n, scriptPubKey: { address: o.to, addresses: [o.to], asset: o.asset } })),
  });
  const txs: Record<string, unknown> = {
    [TXID]: tx(TXID, paid, held.map((_, vout) => ({ txid: PREV, vout }))),
    [PREV]: tx(PREV, held, []),
  };
  const client: ElectrumClient = {
    connect: async () => {},
    close: () => {},
    isConnected: () => true,
    endpoint: () => null,
    request: async <T>(method: string, params?: unknown[]) => {
      if (method === ELECTRUM_METHODS.getHistory) return [{ tx_hash: TXID, height: 100 }] as T;
      return txs[String(params?.[0])] as T;
    },
  };
  const [found] = await new ElectrumWalletDataProvider(client).getLiveTransactions(OURS);
  return found;
}

describe('the figures of a history row', () => {
  // [all that was held and spent, what the outputs took, the fee]
  it.each([
    [15, 14.55, 0.45],
    [2146.74, 2125.2726, 21.4674],
    [75.45556296, 74.70100734, 0.75455562],
    [21.32970482, 21.32720482, 0.0025],
    [3, 1.656, 1.344],
  ])('spending %s with %s paid out has a fee of %s', async (held, paid, fee) => {
    const found = await row([{ value: held, to: OURS }], [{ value: paid, to: THEIRS }]);
    expect(found.feeEvr).toBe(fee);
    expect(found.amount).toBe(held);
    expect([found.spentNative, found.totalOutNative]).toEqual([held, paid]);
  });

  // Times 1e8, this one rounds to a unit more than the chain has.
  it('keeps the last place of a large figure', async () => {
    const found = await row(
      [{ value: 40000000.12345678, to: OURS }],
      [{ value: 40000000.12245678, to: THEIRS }],
    );
    expect([found.amount, found.feeEvr]).toEqual([40000000.12345678, 0.001]);
    expect([found.spentNative, found.totalOutNative]).toEqual([40000000.12345678, 40000000.12245678]);
  });

  // Past 2^53 base units a figure is still the one the server gave.
  it('leaves a single figure of any size as it is', async () => {
    const found = await row([{ value: 100000000.00000001, to: OURS }], [{ value: 99999999.99900001, to: THEIRS }]);
    expect([found.amount, found.spentNative, found.totalOutNative]).toEqual([
      100000000.00000001, 100000000.00000001, 99999999.99900001,
    ]);
  });

  it('adds several coins of ours up to the chain figure', async () => {
    const found = await row(
      [{ value: 0.1, to: OURS }, { value: 0.2, to: OURS }],
      [{ value: 0.29999, to: THEIRS }],
    );
    expect(found.amount).toBe(0.3);
    expect(found.feeEvr).toBe(0.00001);
    expect(found.spentNative).toBe(0.3);
  });

  it('adds several outputs up to the chain figure', async () => {
    const found = await row([{ value: 0.31, to: OURS }], [{ value: 0.1, to: THEIRS }, { value: 0.2, to: THEIRS }]);
    expect(found.totalOutNative).toBe(0.3);
  });

  it('takes the change off what was spent as the chain does', async () => {
    const found = await row([{ value: 0.3, to: OURS }], [{ value: 0.19999, to: THEIRS }, { value: 0.1, to: OURS }]);
    expect([found.direction, found.amount, found.feeEvr]).toEqual(['out', 0.2, 0.00001]);
  });

  it('adds several of an asset up to the chain figure', async () => {
    const held = (amount: number) => ({ value: 0, to: OURS, asset: { name: 'SATORI', amount } });
    const found = await row(
      [held(0.1), held(0.2), { value: 1, to: OURS }],
      [{ value: 0, to: THEIRS, asset: { name: 'SATORI', amount: 0.3 } }, { value: 0.99, to: OURS }],
    );
    expect([found.asset, found.amount, found.feeEvr]).toEqual(['SATORI', 0.3, 0.01]);
  });
});
