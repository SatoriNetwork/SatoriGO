import { sameSeed } from '../../store/liveStore';
import { sameSecretByAddress } from '../../services/chain/siblings';
import type { WalletSummary } from '../../services/chain/liveWallet';

/** The list's entries gathered into wallets AS THE PERSON COUNTS THEM. A wallet of words, and a
 *  single key, has an entry on each chain it is used on (the move from Magic makes
 *  "<name> (Ravencoin)" beside each of its wallets), and those are one wallet with one thing to write
 *  down. Which entries are of the same words or key is the store's to say (sameSeed): never a name, so
 *  no set of words or key is hidden behind another's card. In the list's order, each wallet led by its
 *  first entry. */
export function walletsBySecret(wallets: WalletSummary[]): WalletSummary[][] {
  const gathered: WalletSummary[][] = [];
  for (const w of wallets) {
    // A key held in both forms has one mark and two addresses: each form is written down by itself.
    const same = gathered.find((group) => sameSeed(group[0], w) && group.every((x) => sameSecretByAddress(x, w) !== false));
    if (same) same.push(w);
    else gathered.push([w]);
  }
  return gathered;
}
