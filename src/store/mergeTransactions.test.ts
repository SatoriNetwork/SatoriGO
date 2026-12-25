// Wallet-level aggregation of per-address transaction classifications.
//
// Each of a wallet's addresses classifies the same transaction independently and
// only sees its own side of it. The old merge picked ONE of those entries and
// showed it as the wallet's movement, so a send of 1 coin out of a 100-coin utxo
// with the change returning to another of our own addresses read as "out 100".
// These fixtures are that failure and its neighbours.

import { describe, expect, it } from 'vitest';
import { localPendingFromPlan, mergeTransactions } from './liveStore';
import { ElectrumWalletDataProvider, type LiveTransaction } from '../services/chain/electrumProvider';
import { shownAmount } from '../screens/live/rowFigure';

/** One address's view of a transaction. */
function view(
  over: Partial<LiveTransaction> & Pick<LiveTransaction, 'direction' | 'amount'>,
): LiveTransaction {
  return {
    txid: 'tx1',
    asset: 'EVR',
    feeEvr: 0,
    status: 'confirmed',
    blockHeight: 100,
    timestamp: 1_700_000_000_000,
    counterparty: 'Eexternal000000000000000000000000',
    ...over,
  };
}

describe('mergeTransactions', () => {
  it('reports the WALLET net, not one address, when change returns to another of our addresses', () => {
    // Send 1.0 to a stranger from a 100.0 utxo held at a secondary address;
    // 98.9999 change lands on the primary. Truth: 1.0001 left the wallet.
    const spender = view({
      direction: 'out',
      amount: 100,
      spentNative: 100,
      totalOutNative: 99.9999,
      feeEvr: 0.0001,
    });
    const changeReceiver = view({
      direction: 'in',
      amount: 98.9999,
      spentNative: 0,
      totalOutNative: 99.9999,
    });

    const [merged] = mergeTransactions([[spender], [changeReceiver]]);
    expect(merged.direction).toBe('out');
    expect(merged.amount).toBeCloseTo(1.0001, 8);
    expect(merged.feeEvr).toBeCloseTo(0.0001, 8);
  });

  it('sums inputs drawn from SEVERAL of our addresses, and the fee with them', () => {
    // Inputs 2.0 (secondary) + 0.5 (primary), 1.0 out, 1.4999 change to primary.
    const totalOut = 2.4999;
    const secondary = view({
      direction: 'out',
      amount: 2,
      spentNative: 2,
      totalOutNative: totalOut,
      feeEvr: 0,
    });
    // The primary both spends 0.5 and receives 1.4999 change: net +0.9999.
    const primary = view({
      direction: 'in',
      amount: 0.9999,
      spentNative: 0.5,
      totalOutNative: totalOut,
      feeEvr: 0,
    });

    const [merged] = mergeTransactions([[secondary], [primary]]);
    expect(merged.direction).toBe('out');
    expect(merged.amount).toBeCloseTo(1.0001, 8);
    // Per-address fees were both 0 (each clamped); the wallet really paid 0.0001.
    expect(merged.feeEvr).toBeCloseTo(0.0001, 8);
  });

  it('adds up an incoming payment split across two of our addresses', () => {
    // Someone pays us 10, split 5 + 5. Showing one entry would report half.
    const a = view({ direction: 'in', amount: 5, spentNative: 0, totalOutNative: 10 });
    const b = view({ direction: 'in', amount: 5, spentNative: 0, totalOutNative: 10 });

    const [merged] = mergeTransactions([[a], [b]]);
    expect(merged.direction).toBe('in');
    expect(merged.amount).toBeCloseTo(10, 8);
    expect(merged.feeEvr).toBe(0); // we sent nothing, so we paid no fee
  });

  it('nets a transfer between our OWN addresses down to what it actually cost', () => {
    // 4.0 moved from one of our addresses to another. The wallet is down only
    // the fee, and that is what the list should say.
    const from = view({
      direction: 'out',
      amount: 4.0001,
      spentNative: 4.0001,
      totalOutNative: 4,
      feeEvr: 0.0001,
    });
    const to = view({ direction: 'in', amount: 4, spentNative: 0, totalOutNative: 4 });

    const merged = mergeTransactions([[from], [to]]);
    expect(merged).toHaveLength(1); // still ONE row, not two
    expect(merged[0].direction).toBe('out');
    expect(merged[0].amount).toBeCloseTo(0.0001, 8);
  });

  it('leaves a single-address wallet exactly as the classifier saw it', () => {
    const only = view({ direction: 'out', amount: 5, spentNative: 5.5, totalOutNative: 5.4999, feeEvr: 0.0001 });
    expect(mergeTransactions([[only]])).toEqual([only]);
  });

  it('keeps the sender view for the descriptive fields', () => {
    const spender = view({
      direction: 'out',
      amount: 10,
      spentNative: 10,
      totalOutNative: 9.9999,
      counterparty: 'Erecipient00000000000000000000000',
    });
    const changeReceiver = view({
      direction: 'in',
      amount: 8.9999,
      spentNative: 0,
      totalOutNative: 9.9999,
      counterparty: 'Eourselves000000000000000000000000',
    });
    const [merged] = mergeTransactions([[spender], [changeReceiver]]);
    // The external recipient is the useful counterparty to show for a send.
    expect(merged.counterparty).toBe('Erecipient00000000000000000000000');
  });

  it('falls back to the per-address fee when an older cached entry has no raw fields', () => {
    // Entries written before the raw fields existed must not produce NaN or 0.
    const spender = view({ direction: 'out', amount: 100, feeEvr: 0.0001 });
    const changeReceiver = view({ direction: 'in', amount: 98.9999, feeEvr: 0 });
    const [merged] = mergeTransactions([[spender], [changeReceiver]]);
    expect(merged.amount).toBeCloseTo(1.0001, 8);
    expect(merged.feeEvr).toBeCloseTo(0.0001, 8);
  });

  it('dedupes by txid and sorts pending first, then by height descending', () => {
    const pending = view({ txid: 'p', direction: 'in', amount: 1, status: 'pending', blockHeight: undefined });
    const low = view({ txid: 'a', direction: 'in', amount: 1, blockHeight: 10 });
    const high = view({ txid: 'b', direction: 'in', amount: 1, blockHeight: 99 });
    const dupeOfHigh = view({ txid: 'b', direction: 'in', amount: 1, blockHeight: 99 });

    const merged = mergeTransactions([[low, high], [pending, dupeOfHigh]]);
    expect(merged.map((t) => t.txid)).toEqual(['p', 'b', 'a']);
  });
});

describe('the figures of a wallet row are the chain\'s own, not what floats make of them', () => {
  it('adds the addresses up and takes the fee from them', () => {
    const [merged] = mergeTransactions([
      [view({ direction: 'out', amount: 10, spentNative: 10, totalOutNative: 14.55 })],
      [view({ direction: 'out', amount: 5, spentNative: 5, totalOutNative: 14.55 })],
    ]);
    expect([merged.amount, merged.feeEvr]).toEqual([15, 0.45]);

    const [small] = mergeTransactions([
      [view({ direction: 'out', amount: 0.1 })],
      [view({ direction: 'out', amount: 0.2 })],
    ]);
    expect(small.amount).toBe(0.3);
  });

  it('shows a payment just sent with its fee added exactly', () => {
    const plan = { built: { txid: 'p1' }, amountSats: 10_000_000n, feeSats: 20_000_000n, toAddress: 'D1' };
    const row = localPendingFromPlan(plan as unknown as Parameters<typeof localPendingFromPlan>[0], 'dogecoin');
    expect([row.amount, row.feeEvr]).toEqual([0.3, 0.2]);
  });
});

// The rows above are written by hand. These are transactions as the one-address reader reads them, put
// together: A is the wallet's first address, where change goes, B and C are its others.
const [A, B, C, THEIRS] = ['EfirstAddressA', 'EotherAddressB', 'EotherAddressC', 'EtheirAddress'];
const coin = (address: string, value: number) => ({ value, scriptPubKey: { address } });
const token = (address: string, amount: number) => ({ value: 0, scriptPubKey: { address, asset: { name: 'TOKEN', amount } } });

/** The wallet's row of a transaction that spends `spent` and pays `paid`: Activity's words for it, its fee,
 *  and the Amount the page and the exported file both say (the page draws none where it is 0). */
async function walletRow(spent: unknown[], paid: unknown[]) {
  const vin = spent.map((_, i) => ({ txid: `p${i}`, vout: 0 }));
  const txs: Record<string, unknown> = { tx1: { txid: 'tx1', vin, vout: paid, time: 1 } };
  spent.forEach((out, i) => (txs[`p${i}`] = { txid: `p${i}`, vin: [], vout: [out] }));
  const provider = new ElectrumWalletDataProvider({
    isConnected: () => true,
    request: async (_method: string, params: unknown[]) => txs[params[0] as string],
  } as never);
  const lists = await Promise.all(
    [A, B, C].map(async (address) => [await provider.classifyTxHash(address, 'tx1', 100)].flatMap((t) => t ?? [])),
  );
  const [row] = mergeTransactions(lists);
  return { activity: `${row.direction} ${row.amount} ${row.asset}`, fee: row.feeEvr, amount: shownAmount(row, 'utxo', 'EVR') };
}

describe('a row names the asset that moved, whichever address paid its fee', () => {
  it.each([
    [
      'a token sent from the first address, the fee paid from another',
      [token(A, 10), coin(B, 500)],
      [token(THEIRS, 1), token(A, 9), coin(A, 499.99)],
      { activity: 'out 1 TOKEN', fee: 0.01, amount: 1 },
    ],
    [
      'a token taken back from a channel, the fee paid from another address',
      [token('ePchannelScript', 1), coin(B, 500)],
      [token(A, 1), coin(A, 499.99)],
      { activity: 'in 1 TOKEN', fee: 0.01, amount: 1 },
    ],
    [
      'a token sent, the fee from two addresses and the second holding less than it',
      [token(A, 10), coin(A, 1), coin(B, 0.005)],
      [token(THEIRS, 0.001), token(A, 9.999), coin(A, 0.995)],
      { activity: 'out 0.001 TOKEN', fee: 0.01, amount: 0.001 },
    ],
    [
      'coin sent from another address, its change back to the first, as before',
      [coin(B, 100)],
      [coin(THEIRS, 1), coin(A, 98.99)],
      { activity: 'out 1.01 EVR', fee: 0.01, amount: 1 },
    ],
    [
      'a token moved between own addresses, the fee paid from another: only the fee left',
      [token(A, 10), coin(B, 500)],
      [token(C, 1), token(A, 9), coin(A, 499.99)],
      { activity: 'out 0.01 EVR', fee: 0.01, amount: 0 },
    ],
    [
      'a token moved between own addresses, the second address holding less than the fee',
      [token(A, 10), coin(A, 1), coin(B, 0.005)],
      [token(C, 1), token(A, 9), coin(A, 0.995)],
      { activity: 'out 0.01 EVR', fee: 0.01, amount: 0 },
    ],
    [
      'a token moved between own addresses, the fee from the first',
      [token(A, 10), coin(A, 1)],
      [token(C, 1), token(A, 9), coin(A, 0.99)],
      { activity: 'out 0.01 EVR', fee: 0.01, amount: 0 },
    ],
  ])('%s', async (_case, spent, paid, reads) => {
    const row = await walletRow(spent, paid);
    expect(row.amount).toBeGreaterThanOrEqual(0);
    expect(row).toEqual(reads);
  });

  it('claims no coin figure from rows saved before the coin an asset row received was kept', () => {
    const token = { asset: 'TOKEN', amount: 1, feeEvr: 0.005, totalOutNative: 0.995 };
    const [row] = mergeTransactions([
      [view({ ...token, direction: 'out', spentNative: 1 })],
      [view({ direction: 'out', amount: 0.005, spentNative: 0.005, totalOutNative: 0.995 })],
      [view({ ...token, direction: 'in', feeEvr: 0, spentNative: 0 })],
    ]);
    expect([row.asset, row.amount, shownAmount(row, 'utxo', 'EVR')]).toEqual(['TOKEN', 0, 0]);
  });
});
