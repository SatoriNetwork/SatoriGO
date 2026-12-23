// The open app's side of the payment channels: of the lists the phone keeps, whose notes the check is to look for,
// and which channels it is to say of when their money is to be claimed. It reads the store's rows, so like groups.ts
// it is not part of the folder's index.

import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { claimDeadline, readChannelScript, timeoutLength } from '../chain/channel';
import { claimSoonFrom } from '../chain/channelClock';
import type { ChainNetwork } from '../chain/chainParams';
import { isPubkey } from '../chain/multisig';
import { p2shAddress } from '../chain/p2sh';
import { keptChannelLists, unclaimed, type Row } from '../../store/channels';
import { walletKeys } from './groups';
import type { ClaimSource, WatchChannel, WatchSources } from './watch';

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
 *  that the person has not hidden, and whose payer is none of the person's own keys (`ownKeys`). */
function counting(rows: readonly Row[], myKey: string, ownKeys: readonly string[]): { row: Row; payer: string }[] {
  const me = myKey.toLowerCase();
  const own = new Set(ownKeys);
  return rows.flatMap((row) => {
    const keys = row.hidden ? null : keysOf(row);
    return keys?.paid === me && !own.has(keys.payer) ? [{ row, payer: keys.payer }] : [];
  });
}

/** Whose notes are looked for of the channels that pay `myKey`. null where no channel counts. */
export function watchChannel(rows: readonly Row[], myKey: string, ownKeys: readonly string[]): WatchChannel | null {
  const payers = new Set(counting(rows, myKey, ownKeys).map((c) => c.payer));
  return payers.size ? { myKey: myKey.toLowerCase(), payers: [...payers].sort() } : null;
}

/** One channel, for when its money is to be claimed: from when that is soon is the list's own rule, by the oldest coin
 *  left in a block. With none left, by the newest ever seen: there is nothing to look at before a lock has run on it. */
function watchClaim(row: Row, net: ChainNetwork, myKey: string, payer: string): ClaimSource {
  const script = hexToBytes(row.script);
  const { since, spends } = unclaimed(net, row);
  const seen = row.coins.flatMap((c) => (c.since === undefined ? [] : [c.since]));
  const takeBackFrom = claimDeadline({ script, net }, since.length || !seen.length ? since : [Math.max(...seen)]);
  const from = takeBackFrom === null ? {} : { from: claimSoonFrom(timeoutLength(readChannelScript(script)!.timeout), takeBackFrom) };
  return { address: p2shAddress(script, net), myKey, payer, script: row.script, spends, ...from };
}

/** Per wallet id, what the check is to look at of the channels that pay it on its chain: whose notes, key by key, and
 *  each channel for its claim. All is read from what is stored in the open. A channel may pay a later key of the wallet,
 *  which its row names: those are looked at and no other key, as a relay learns each one asked of. */
export async function channelsOf(
  wallets: WatchSources['wallets'],
  addressesOf: (wallet: WatchSources['wallets'][number]) => readonly string[],
): Promise<Pick<WatchSources, 'channels' | 'claims'>> {
  const lists = await keptChannelLists();
  const channels: Record<string, WatchChannel[]> = {};
  const claims: Record<string, ClaimSource[]> = {};
  if (!lists.length) return { channels, claims };
  const { utxo, ownOf, listOf } = walletKeys(wallets, addressesOf);
  const payers = new Set(lists.flatMap((l) => l.rows.flatMap((r) => keysOf(r)?.payer ?? [])));
  const own = ownOf([...payers].filter(isPubkey));

  for (const wallet of utxo) {
    const list = lists.find((l) => listOf(l, wallet));
    if (!list) continue;
    const first = list.firstKey.toLowerCase();
    const named = list.rows.flatMap((row) => (typeof row.key === 'string' ? row.key.toLowerCase() : []));
    const keys = [...new Set([first, ...named.sort()])];
    const found = keys.flatMap((key) => {
      const channel = watchChannel(list.rows, key, own);
      return channel ? [key === first ? channel : { ...channel, later: true as const }] : [];
    });
    if (found.length) channels[wallet.w.id] = found;
    const toClaim = keys.flatMap((key) => counting(list.rows, key, own).map(({ row, payer }) => watchClaim(row, wallet.net, key, payer)));
    if (toClaim.length) claims[wallet.w.id] = toClaim;
  }
  return { channels, claims };
}
