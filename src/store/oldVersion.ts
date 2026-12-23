// What the old version of the app kept (services/magicRecords.ts) and a list of this one does not show, the same for the
// shared wallets (groupList.ts) and the channels (channels.ts): why it does not, and which wallet of this phone has it.

import { hexToBytes } from '@noble/hashes/utils';
import type { ChainNetwork } from '../services/chain/chainParams';
import { pubkeyToAddress } from '../services/chain/keys';
import { isPubkey } from '../services/chain/multisig';
import type { MagicUnread } from '../services/magicRecords';
import { useLiveStore } from './liveStore';

/** One of Magic's that is not on the list. `not-mine`: sound, with no key of this wallet in it, nor of its next
 *  addresses. `wrong`: its keys do not give its address. The rest are MagicUnread's own; a null name is Magic's
 *  whole list. `name` is the record's address; `label` is what the person called it in Magic, there for `not-mine`
 *  and `wrong` when they gave one. `wallet`, for `not-mine`: the name of the wallet of this phone that one of its
 *  keys is the first of, when there is one. */
export interface MagicNotShown {
  name: string | null;
  why: MagicUnread['why'] | 'not-mine' | 'wrong';
  label?: string;
  wallet?: string;
}

/** For Magic's that are not the open wallet's, which `firstKey` is: the wallet of this phone a key is the first of, and
 *  what the others keep already, of `lists`, each list's as `namesIn` names it. From what is stored and listed in the
 *  open, so that no wallet is unlocked and no relay asked. */
export async function otherWallets<L extends { firstKey: string }>(
  net: ChainNetwork,
  firstKey: string,
  lists: () => Promise<readonly L[]>,
  namesIn: (list: L) => readonly string[],
) {
  const { wallets } = useLiveStore.getState();
  // The chain is in the address: a key's address on this one is no wallet's of another.
  const walletOf = (key: string) => {
    const address = pubkeyToAddress(hexToBytes(key), net);
    return wallets.find((w) => w.address === address);
  };
  // A list that cannot be read silences nothing. Nor does one of a wallet that is gone from the phone.
  const all = await lists().catch(() => []);
  const others = all.filter((l) => l.firstKey !== firstKey && isPubkey(l.firstKey) && walletOf(l.firstKey));
  return { walletOf, kept: new Set(others.flatMap(namesIn)) };
}
