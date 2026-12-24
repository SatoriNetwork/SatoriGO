// A payment channel that pays a wallet, as the end of its lock comes near. What was paid in it is the receiver's only
// once claimed: after the lock ends the payer can take it all back. Read from the coins on the channel's address and,
// for a payment the phone has not taken in, from when the payer's notes on the Nostr relays were written, with public
// keys and the channel's script alone.

import { hexToBytes } from '@noble/hashes/utils';
import { claimDeadline, readChannelScript, timeoutLength } from '../../chain/channel';
import { chainClock, claimLastFrom, claimSoonFrom } from '../../chain/channelClock';
import { networkFor, type ChainId } from '../../chain/chainParams';
import type { ElectrumClient } from '../../chain/electrumTypes';
import { listP2shUnspent } from '../../chain/p2sh';
import { KIND } from '../../nostr/kinds';
import type { readNotes } from '../../nostr/relays';
import { waitingFrom } from '../../nostr/waiting';
import type { AccountState, ClaimReading } from '../rule';
import type { WatchAccount } from '../watch';
import type { Read, ReadContext } from './types';

/** How long a channel far from its end is left unread. Never longer: one wrong answer (a server behind or half up)
 *  would otherwise keep it quiet past that end. */
const READ_EVERY_MS = 24 * 60 * 60_000;
/** How far behind a payer's clock may be, in seconds, and their note still count. A needless notice costs a tap, a
 *  missed one the money. */
const SLOW_CLOCK = 3600;

/** Null: the channel is far from its end and was read lately, so nothing was looked at. */
export async function readClaim(
  account: WatchAccount,
  state: AccountState | undefined,
  lastRead: number | undefined,
  client: ElectrumClient,
  notes: typeof readNotes,
  ctx: ReadContext,
): Promise<Read | null> {
  const net = networkFor(account.chain as ChainId);
  const { myKey, payer, spends, ...claim } = account.claim!;
  const script = hexToBytes(claim.script);
  const lock = timeoutLength(readChannelScript(script)!.timeout);
  const inTime = 'seconds' in lock;
  const ago = Date.now() - (lastRead ?? 0);
  const quietUntil = state?.kind === 'claim' && ago >= 0 && ago < READ_EVERY_MS ? state.from : 0;
  // A lock in time is judged by the phone's clock with nothing asked; one in blocks needs the chain's height.
  if (inTime && Date.now() / 1000 < quietUntil) return null;

  const clock = chainClock(client);
  const tip = await ctx.first(client.connect().then(clock.tip));
  const now = inTime ? tip.time : tip.height;
  if (!inTime && now < quietUntil) return null;

  // The list alone, no coin's own transaction: anyone can send small coins here, and fetching one for each would run
  // the look out of its time.
  const coins = await listP2shUnspent(client, script, net);
  const heights = coins.flatMap((c) => (c.height > 0 ? [c.height] : []));
  const oldest = heights.length ? Math.min(...heights) : null;
  // Where the oldest coin's lock counts from. With none in a block, as if one were mined now.
  const since = oldest === null ? now : inTime ? await clock.medianTime(oldest - 1) : oldest;
  const takeBackFrom = claimDeadline({ script, net }, [since])!;
  const from = claimSoonFrom(lock, takeBackFrom);
  // A lock whose quarter is its last stretch or less is first due in it: there is no time before, and no second notice.
  const lastFrom = claimLastFrom(lock, takeBackFrom);
  const reading: ClaimReading = { kind: 'claim', from, due: false, last: from < lastFrom && now >= lastFrom, now: Math.floor(Date.now() / 1000) };

  if (oldest !== null && now >= from) {
    // The phone's own record does not wait for the relays: with none answering, it alone is gone by.
    const written = await notes({ kinds: [KIND.CHANNEL_PAYMENT], to: [myKey], from: [payer] }).then(
      (read) => waitingFrom(read.notes, [myKey]).map((n) => n.at),
      () => [],
    );
    if (written.length) reading.note = Math.max(...written);
    const listed = new Set(coins.map((c) => `${c.tx_hash}:${c.tx_pos}`));
    const recorded = spends.length > 0 && spends.every((spent) => listed.has(spent));
    // A payment the phone has not taken in: written after the oldest coin there could have been paid on, which the
    // payer may do before it is in a block.
    reading.due = recorded || (reading.note !== undefined && reading.note > (await clock.medianTime(oldest - 1)) - SLOW_CLOCK);
  }
  return { reading, words: { chainName: net.displayName, coin: net.ticker } };
}
