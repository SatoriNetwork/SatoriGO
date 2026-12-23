// How an amount of a shared wallet's payment is written, in its list and on its review.

import { formatAmount } from '../../../services/chain/amounts';
import { displaySymbol, MAX_DISPLAY_ASSET_NAME_LENGTH } from '../../../services/displaySymbol';

/** Exact, and the asset's whole name: cut short, two assets could read the same. */
export const amountWords = (sats: bigint, asset?: string) =>
  `${formatAmount(sats, 8, { grouping: true })} ${asset ? displaySymbol(asset, MAX_DISPLAY_ASSET_NAME_LENGTH) : 'EVR'}`;
