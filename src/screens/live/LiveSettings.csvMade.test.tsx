/**
 * @vitest-environment jsdom
 *
 * Export history of a making: what was made and the coin destroyed for it are two rows of one txid, so the
 * coin in the file adds up. Every other row is as it was.
 */
import { describe, expect, it } from 'vitest';
import { buildTransactionsCsv } from './LiveSettings';
import { EVRMORE_ISSUE, EVRMORE_TESTNET_ISSUE, RAVENCOIN_ISSUE } from '../../services/chain/assetIssue';
import type { LiveTransaction } from '../../services/chain/electrumProvider';

const TXID = 'f1'.repeat(32);
const WHEN = '2026-12-24T12:00:00.000Z';
const BURN = EVRMORE_ISSUE.burn.root.address;
const THEIRS = 'EXaMpLeAddressOfSomebodyElse';

const row = (more: Partial<LiveTransaction>): LiveTransaction => ({
  txid: TXID,
  asset: 'WALKNINE',
  direction: 'in',
  amount: 100,
  feeEvr: 0.00339,
  status: 'confirmed',
  blockHeight: 100,
  timestamp: Date.parse(WHEN),
  counterparty: BURN,
  ...more,
});

/** The file's lines under its header. */
const lines = (txs: LiveTransaction[], coin = 'EVR') => buildTransactionsCsv(txs, coin, 8).split('\r\n').slice(1);

describe('a making in an exported history', () => {
  it('is the asset in, from nobody, and then the coin destroyed out, with the fee once', () => {
    expect(lines([row({ destroyedNative: 500 })])).toEqual([
      `${WHEN},in,WALKNINE,100,0.00339,confirmed,100,${TXID},`,
      `${WHEN},out,EVR,500,0,confirmed,100,${TXID},${BURN}`,
    ]);
  });

  it('names the burn address of the test network too', () => {
    const burn = EVRMORE_TESTNET_ISSUE.burn.reissue.address;
    expect(lines([row({ destroyedNative: 100, counterparty: burn })])[1]).toBe(
      `${WHEN},out,EVR,100,0,confirmed,100,${TXID},${burn}`,
    );
  });

  // A wallet of several addresses: the row's counterparty can be another address of its own.
  it('gives the coin no counterparty where the row carries another address than a burn one', () => {
    expect(lines([row({ destroyedNative: 500, counterparty: THEIRS })])).toEqual([
      `${WHEN},in,WALKNINE,100,0.00339,confirmed,100,${TXID},`,
      `${WHEN},out,EVR,500,0,confirmed,100,${TXID},`,
    ]);
  });

  it("is in Ravencoin's coin on Ravencoin", () => {
    const burn = RAVENCOIN_ISSUE.burn.sub.address;
    expect(lines([row({ destroyedNative: 100, counterparty: burn })], 'RVN')).toEqual([
      `${WHEN},in,WALKNINE,100,0.00339,confirmed,100,${TXID},`,
      `${WHEN},out,RVN,100,0,confirmed,100,${TXID},${burn}`,
    ]);
  });
});

describe('every other row of an exported history', () => {
  it.each([
    [
      'a plain send',
      row({ asset: 'EVR', direction: 'out', amount: 2.00339, counterparty: THEIRS }),
      `${WHEN},out,EVR,2,0.00339,confirmed,100,${TXID},${THEIRS}`,
    ],
    [
      'an asset somebody else made and sent here',
      row({ feeEvr: 0, counterparty: THEIRS }),
      `${WHEN},in,WALKNINE,100,0,confirmed,100,${TXID},${THEIRS}`,
    ],
    [
      'a making an older build kept, which says nothing destroyed',
      row({}),
      `${WHEN},in,WALKNINE,100,0.00339,confirmed,100,${TXID},${BURN}`,
    ],
  ])('lists %s as before', (_what, tx, want) => {
    expect(lines([tx])).toEqual([want]);
  });
});
