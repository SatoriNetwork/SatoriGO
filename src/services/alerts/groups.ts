// The open app's side of the shared wallets: of the lists the phone keeps, what the check is to look at. It reads the
// store's rows and rule, so like app.ts it is not part of the folder's index.

import { hexToBytes } from '@noble/hashes/utils';
import { networkFor, type ChainId, type ChainNetwork } from '../chain/chainParams';
import { pubkeyToAddress } from '../chain/keys';
import { isPubkey, readGroupRecord } from '../chain/multisig';
import { nameOnRelays } from '../nostr/note';
import { isMine, keptLists, type Kept } from '../../store/groupList';
import type { WatchGroup, WatchSources } from './watch';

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

/** The coin wallets, and whose a key is: a wallet's where its address is one of those known of the wallet
 *  (`addressesOf`). A key of a wallet's that no known address tells of is not known to be the person's. */
export function walletKeys(wallets: WatchSources['wallets'], addressesOf: (wallet: WatchSources['wallets'][number]) => readonly string[]) {
  const utxo = wallets
    .filter((w) => (w.family ?? 'utxo') === 'utxo')
    .map((w) => ({ w, net: networkFor(w.network as ChainId), addresses: new Set(addressesOf(w)) }));
  type Wallet = (typeof utxo)[number];
  const addressFor = (key: string, { net }: Wallet) => pubkeyToAddress(hexToBytes(key), net);
  const isOf = (key: string, wallet: Wallet) => wallet.addresses.has(addressFor(key, wallet));
  const ownOf = (keys: readonly string[]) => keys.filter((key) => utxo.some((wallet) => isOf(key, wallet)));
  /** A kept list is the wallet's whose first key has the wallet's first address. */
  const listOf = (list: { chainId: string; firstKey: string }, wallet: Wallet) =>
    list.chainId === wallet.net.chainId && isPubkey(list.firstKey) && addressFor(list.firstKey, wallet) === wallet.w.address;
  return { utxo, isOf, ownOf, listOf };
}

/** Per wallet id, what the check is to look at of the shared wallets it keeps on its chain. All is read from what is
 *  stored in the open, so no wallet is unlocked for it. Whose a list and a key are, walletKeys says. */
export async function groupsOf(
  wallets: WatchSources['wallets'],
  addressesOf: (wallet: WatchSources['wallets'][number]) => readonly string[],
): Promise<Record<string, WatchGroup>> {
  const lists = await keptLists();
  const groups: Record<string, WatchGroup> = {};
  if (!lists.length) return groups;
  const { utxo, isOf, ownOf, listOf } = walletKeys(wallets, addressesOf);

  // Every key any list names, and of those the person's own.
  const named = lists.flatMap((l) => l.rows.flatMap((r) => (Array.isArray(r.record.participantPubkeys) ? r.record.participantPubkeys : [])));
  const keys = [...new Set(named.filter(isPubkey).map((k) => k.toLowerCase()))];
  const own = ownOf(keys);

  for (const wallet of utxo) {
    const rows = lists.filter((l) => listOf(l, wallet)).flatMap((l) => l.rows);
    const group = watchGroup(rows, own.filter((key) => isOf(key, wallet)), own, wallet.net);
    if (group) groups[wallet.w.id] = group;
  }
  return groups;
}
