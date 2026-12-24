// Why a wallet cannot be added on a network, said in one place: enableChain (liveStore.ts), the network
// list and its panel (ChainSwitcher.tsx) all ask here.

import { walletFamily, type WalletFamily } from '../services/chain/engine';
import type { WalletSummary } from '../services/chain/liveWallet';

/** The sentence, or null where `wallet` can be added on the network. A recovery phrase makes a wallet on
 *  every network, a single key of coins or EVM on coins and EVM only, a NEB key and 25 Monero words on
 *  their own only. */
export function whyCannotAdd(wallet: WalletSummary, to: { family: WalletFamily; displayName: string }): string | null {
  if (wallet.moneroKeySource === 'words') {
    return to.family === 'monero' ? null : 'This wallet was imported from 25 Monero words, which work on Monero only.';
  }
  if (wallet.kind !== 'pk') return null;
  if (walletFamily(wallet) === 'neb') {
    return to.family === 'neb' ? null : 'This wallet was imported from a NEB key, which works on NEB only.';
  }
  if (to.family === 'utxo' || to.family === 'evm') return null;
  const more = to.family === 'neb' ? ' To use a NEB key, import it as a new wallet.' : '';
  return `${to.displayName} can only be added to a wallet made from a recovery phrase.${more}`;
}
