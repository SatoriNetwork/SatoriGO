// The payment channels that pay a wallet: whether a payer has written of one since the last look. A channel's payment
// is off the chain, a sealed note from the payer on the Nostr relays, so this goes by what stands in the clear, with
// public keys alone: who wrote a note, its kind, its `d` and when. It never says that money came, or how much.

import { networkFor, type ChainId } from '../../chain/chainParams';
import { KIND } from '../../nostr/kinds';
import type { readNotes } from '../../nostr/relays';
import { waitingFrom, type Waiting } from '../../nostr/waiting';
import type { AccountState } from '../rule';
import type { WatchAccount } from '../watch';
import { oneEach, recordOf } from './group';
import type { Read, ReadContext } from './types';

/** An id is 20 characters, all of which the state keeps: the channel as the relays show it (its writer and `d`, which
 *  is not its address), then the time of the note. So what was seen also says how late each channel was seen. */
const PART = 10;
/** The channel's part of such an id: what every note of one channel shares. */
export const channelIn = (id: string) => id.slice(0, PART);
const channelOf = (note: Pick<Waiting, 'writer' | 'd'>) => channelIn(recordOf(note));
export const channelNoteId = (note: Pick<Waiting, 'writer' | 'd' | 'at'>) => channelOf(note) + String(note.at).padStart(PART, '0');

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
    const channel = channelIn(id);
    latest.set(channel, Math.max(Number(id.slice(PART)), latest.get(channel) ?? 0));
  }
  // Only a note later than the last seen of its channel is news: a relay that is behind gives an earlier one.
  const told = oneEach(written.filter((note) => note.at > (latest.get(channelOf(note)) ?? -1)), channelNoteId);
  const ids = written.map(channelNoteId);
  return { reading: { kind: 'waiting', ids, quiet: ids.filter((id) => !told.has(id)) }, words: { chainName: net.displayName, coin: net.ticker } };
}
