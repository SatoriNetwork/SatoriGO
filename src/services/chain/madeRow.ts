// A wallet's row of a transaction that made an asset, or more of one. Each address reads its own side of it: the
// one that paid for it (LiveTransaction.destroyedNative) need not be the one that got what was made (`made`).

import { EVRMORE_ISSUE, EVRMORE_TESTNET_ISSUE, RAVENCOIN_ISSUE } from './assetIssue';
import type { LiveTransaction } from './electrumProvider';

const BURN_ADDRESSES = new Set(
  [EVRMORE_ISSUE, EVRMORE_TESTNET_ISSUE, RAVENCOIN_ISSUE].flatMap((chain) => Object.values(chain.burn).map((b) => b.address)),
);

/**
 * `row`, the addresses' `entries` put together, as a making when this wallet's coin was destroyed and what was made
 * came to it: it is then of that asset, however much larger the coin destroyed. Any other row reads as it did.
 */
export function asMaking(row: LiveTransaction, entries: readonly LiveTransaction[]): LiveTransaction {
  if (!entries.some((e) => e.destroyedNative !== undefined || e.made)) return row;
  const destroyedNative = entries.find((e) => e.destroyedNative !== undefined)?.destroyedNative;
  const made = entries.find((e) => e.made)?.made;
  const plain = { ...row };
  delete plain.destroyedNative;
  delete plain.made;
  return destroyedNative !== undefined && made ? { ...plain, ...made, direction: 'in', destroyedNative } : plain;
}

/**
 * `row` as an exported history lists it. A making is two rows of one txid, so that the file's coin adds up: what was
 * made, which nobody sent, and the `coin` destroyed for it. The fee stays on the first. Any other row is itself.
 */
export function exportedRows(row: LiveTransaction, coin: string): LiveTransaction[] {
  const { destroyedNative, counterparty } = row;
  if (destroyedNative === undefined) return [row];
  return [
    { ...row, counterparty: '' },
    {
      ...row,
      asset: coin,
      direction: 'out',
      amount: destroyedNative,
      feeEvr: 0,
      counterparty: BURN_ADDRESSES.has(counterparty) ? counterparty : '',
    },
  ];
}
