// The open app's side of the payment channels: of the lists the phone keeps, whose notes the check is to look for.
// It reads the store's rows, so like groups.ts it is not part of the folder's index.

import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { readChannelScript } from '../chain/channel';
import { isPubkey } from '../chain/multisig';
import { keptChannelLists, type Row } from '../../store/channels';
import { walletKeys } from './groups';
import type { WatchChannel, WatchSources } from './watch';

/** The keys of a kept channel, or null for a row that is none. */
function keysOf(row: Row): { payer: string; paid: string } | null {
  try {
    const terms = readChannelScript(hexToBytes(row.script));
    return terms && { payer: bytesToHex(terms.senderPubkey), paid: bytesToHex(terms.receiverPubkey) };
  } catch {
    return null;
  }
}

/** `rows` is the list one wallet keeps on one chain, `myKey` one of the wallet's keys. A channel counts that pays that key,
 *  that the person has not hidden, and whose payer is none of the person's own keys (`ownKeys`). null where none is. */
export function watchChannel(rows: readonly Row[], myKey: string, ownKeys: readonly string[]): WatchChannel | null {
  const me = myKey.toLowerCase();
  const own = new Set(ownKeys);
  const payers = new Set<string>();
  for (const row of rows) {
    const keys = row.hidden ? null : keysOf(row);
    if (keys?.paid === me && !own.has(keys.payer)) payers.add(keys.payer);
  }
  return payers.size ? { myKey: me, payers: [...payers].sort() } : null;
}

/** Per wallet id, what the check is to look at of the channels that pay it on its chain, key by key. All is read from
 *  what is stored in the open. A channel may pay a later key of the wallet, which its row names: those are looked at and
 *  no other key, as a relay learns each one asked of. */
export async function channelsOf(
  wallets: WatchSources['wallets'],
  addressesOf: (wallet: WatchSources['wallets'][number]) => readonly string[],
): Promise<Record<string, WatchChannel[]>> {
  const lists = await keptChannelLists();
  const channels: Record<string, WatchChannel[]> = {};
  if (!lists.length) return channels;
  const { utxo, ownOf, listOf } = walletKeys(wallets, addressesOf);
  const payers = new Set(lists.flatMap((l) => l.rows.flatMap((r) => keysOf(r)?.payer ?? [])));
  const own = ownOf([...payers].filter(isPubkey));

  for (const wallet of utxo) {
    const list = lists.find((l) => listOf(l, wallet));
    if (!list) continue;
    const first = list.firstKey.toLowerCase();
    const named = list.rows.flatMap((row) => (typeof row.key === 'string' ? row.key.toLowerCase() : []));
    const found = [...new Set([first, ...named.sort()])].flatMap((key) => {
      const channel = watchChannel(list.rows, key, own);
      return channel ? [key === first ? channel : { ...channel, later: true as const }] : [];
    });
    if (found.length) channels[wallet.w.id] = found;
  }
  return channels;
}
