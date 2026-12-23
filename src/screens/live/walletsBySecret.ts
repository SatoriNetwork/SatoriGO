import { belongsToSeedGroup, sameSeed } from '../../store/liveStore';
import type { WalletSummary } from '../../services/chain/liveWallet';
import { sameSecretByAddress } from '../../services/chain/siblings';

/** The list's entries gathered into wallets AS THE PERSON COUNTS THEM. A wallet of words, and a
 *  single key, has an entry on each chain it is used on (the move from Magic makes
 *  "<name> (Ravencoin)" beside each of its wallets), and those are one wallet with one thing to write
 *  down. Which entries are of the same words is the store's to say (sameSeed). Two single keys are
 *  one only where their addresses prove it, never by a name: a key left out of the count is a key
 *  nobody wrote down. A phrase and a single key are never one, and Monero from its own 25 words is
 *  of no other entry's (belongsToSeedGroup). In the list's order, each wallet led by its first
 *  entry. */
export function walletsBySecret(wallets: WalletSummary[]): WalletSummary[][] {
  const gathered: WalletSummary[][] = [];
  for (const w of wallets) {
    const same = gathered.find(([first]) =>
      belongsToSeedGroup(w)
        ? belongsToSeedGroup(first) && sameSeed(wallets, first, w)
        : sameSecretByAddress(first, w) === true,
    );
    if (same) same.push(w);
    else gathered.push([w]);
  }
  return gathered;
}
