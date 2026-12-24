// What a screen has drawn of a payment channel or a shared wallet, said to the check so that it is not told again
// (services/alerts/app.ts sawNews). Each is called by the component that draws the thing and takes only what that one
// draws. In doubt nothing is said: a second notice costs less than one that never comes.

import { useEffect } from 'react';
import { sawNews } from '../../services/alerts/app';
import { channelNoteId } from '../../services/alerts/read/channel';
import { recordOf } from '../../services/alerts/read/group';
import type { AccountKind, WatchAccount } from '../../services/alerts/watch';
import { heardIn, heardOf } from '../../services/nostr/heard';
import { nameOnRelays } from '../../services/nostr/note';
import type { ChannelView } from '../../store/channels';
import type { GroupPayment } from '../../store/groupPayments';

/** The ids, or none where they cannot be worked out: a money screen is never failed by this. */
function safely(ids: () => string[]): string[] {
  try {
    return ids();
  } catch {
    return [];
  }
}

function useSaw(kind: AccountKind, ids: string[], of?: (account: WatchAccount) => boolean): void {
  const all = ids.join();
  useEffect(() => {
    if (all) void sawNews(kind, all.split(','), of);
    // `of` goes with the ids: each id is of one thing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, all]);
}

/** A channel's figures drawn. Not one the chain did not answer for: what is in it may be old. */
export function useSeenChannel(view: ChannelView): void {
  useSaw('channel', safely(() => (view.fresh ? heardIn(view, view.address).map(channelNoteId) : [])));
}

/** Payments of a shared wallet, drawn with who has signed them: the signatures among those. */
export function useSeenSignatures(payments: readonly GroupPayment[]): void {
  useSaw(
    'group',
    safely(() =>
      payments.flatMap(({ id, review }) => {
        if (!review) return [];
        const signed = new Set(review.signers.map(nameOnRelays));
        return heardOf(id).filter((n) => signed.has(n.writer)).map(recordOf);
      }),
    ),
  );
}

/** Payments of a shared wallet on an EVM chain (Safe), drawn. One with no signature yet is not noted: that another
 *  owner signed it would be news. */
export function useSeenSafe(chainKey: string, address: string, payments: readonly { hash: string; signed: readonly unknown[] }[]): void {
  useSaw(
    'safe',
    payments.filter((p) => p.signed.length > 0).map((p) => p.hash),
    (a) => a.chain === chainKey && a.addresses[0]?.toLowerCase() === address.toLowerCase(),
  );
}
