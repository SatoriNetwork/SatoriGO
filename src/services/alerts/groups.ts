// The open app's side of the shared wallets: of a wallet's kept list, what the check is to look at. It reads the
// store's rule, so like app.ts it is not part of the folder's index.

import type { ChainNetwork } from '../chain/chainParams';
import { readGroupRecord } from '../chain/multisig';
import { nameOnRelays } from '../nostr/note';
import { isMine, type Kept } from '../../store/groupList';
import type { WatchGroup } from './watch';

/** `rows` is the list one wallet keeps on one chain. One counts that the person keeps and has not hidden, and that
 *  one of the wallet's keys (`myKeys`) is in: one only a note told of is not the person's. `ownKeys`: keys of any of
 *  the person's wallets, none of which is another member's. null where no other member is left. */
export function watchGroup(rows: readonly Kept[], myKeys: readonly string[], ownKeys: readonly string[], net: ChainNetwork): WatchGroup | null {
  const own = new Set([...myKeys, ...ownKeys].map(nameOnRelays));
  const mine = new Set<string>();
  const members = new Set<string>();
  for (const row of rows) {
    if (row.hidden || !isMine(row)) continue;
    const read = readGroupRecord(row.record, myKeys, net);
    if (read?.kind !== 'group') continue;
    for (const key of read.group.pubkeys) {
      if (myKeys.includes(key)) mine.add(key);
      else if (!own.has(nameOnRelays(key))) members.add(key);
    }
  }
  return members.size ? { myKeys: [...mine].sort(), members: [...members].sort() } : null;
}
