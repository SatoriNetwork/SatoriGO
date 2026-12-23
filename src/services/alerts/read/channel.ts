// The payment channels that pay a wallet: whether a payer has written of one since the last look. A channel's payment
// is off the chain, a sealed note from the payer on the Nostr relays, so this goes by what stands in the clear, with
// public keys alone: who wrote a note, its kind, its `d` and when. It never says that money came, or how much.

import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import { networkFor, type ChainId } from '../../chain/chainParams';
import { KIND } from '../../nostr/kinds';
import type { readNotes } from '../../nostr/relays';
import { waitingFrom, type Waiting } from '../../nostr/waiting';
import type { AccountState } from '../rule';
import type { WatchAccount } from '../watch';
import type { Read, ReadContext } from './types';

/** An id is 20 characters, all of which the state keeps: the channel as the relays show it (its writer and `d`, which
 *  is not its address), then the time of the note. So what was seen also says how late each channel was seen. */
const PART = 10;
const channelOf = ({ writer, d }: Waiting) => bytesToHex(sha256(utf8ToBytes(`${writer}:${d}`))).slice(0, PART);
const idOf = (note: Waiting) => channelOf(note) + String(note.at).padStart(PART, '0');

export async function readChannel(
  account: WatchAccount,
  state: AccountState | undefined,
  notes: typeof readNotes,
  ctx: ReadContext,
): Promise<Read> {
  const net = networkFor(account.chain as ChainId);
  const { myKey, payers } = account.channel!;
  // The payers are named as writers: a stranger's note, or one of the person's own, is not asked for.
  const written = waitingFrom((await ctx.first(notes({ kinds: [KIND.CHANNEL_PAYMENT], to: [myKey], from: payers }))).notes, [myKey]);

  const latest = new Map<string, number>();
  for (const id of state?.kind === 'waiting' ? state.seen : []) {
    const channel = id.slice(0, PART);
    latest.set(channel, Math.max(Number(id.slice(PART)), latest.get(channel) ?? 0));
  }
  // Only a note later than the last seen of its channel is news: a relay that is behind gives an earlier one. Of one
  // writer's news a look tells one, and the others are only marked seen.
  const later = written.filter((note) => note.at > (latest.get(channelOf(note)) ?? -1));
  const told = new Set(new Map(later.map((note) => [note.writer, idOf(note)])).values());
  const ids = written.map(idOf);
  return { reading: { kind: 'waiting', ids, quiet: ids.filter((id) => !told.has(id)) }, words: { chainName: net.displayName, coin: net.ticker } };
}
