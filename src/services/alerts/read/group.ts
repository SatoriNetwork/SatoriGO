// The shared wallets (multisig) a wallet is in: whether another member has signed a payment of one. Told from the
// signature notes on the Nostr relays by what stands in the clear, with public keys alone: who wrote a note, its
// kind and its `d`. What it says is sealed, so this never says that the person's own signature is wanted.

import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import { networkFor, type ChainId } from '../../chain/chainParams';
import { KIND } from '../../nostr/kinds';
import type { readNotes } from '../../nostr/relays';
import { waitingFrom, type Waiting } from '../../nostr/waiting';
import { untold, type AccountState } from '../rule';
import type { WatchAccount } from '../watch';
import type { Read, ReadContext } from './types';

/** One writer's one record (`d`), in hex all through: the state keeps only the start of an id. */
export const recordOf = ({ writer, d }: Pick<Waiting, 'writer' | 'd'>) => bytesToHex(sha256(utf8ToBytes(`${writer}:${d}`)));

/** Of a writer's new notes one is told, the last: the ids of those that are. The others are only marked seen. */
export const oneEach = (fresh: readonly Waiting[], idOf: (note: Waiting) => string) => new Set(new Map(fresh.map((note) => [note.writer, idOf(note)])).values());

export async function readGroup(
  account: WatchAccount,
  state: AccountState | undefined,
  notes: typeof readNotes,
  ctx: ReadContext,
): Promise<Read> {
  const net = networkFor(account.chain as ChainId);
  const { myKeys, members } = account.group!;
  // The members are named as writers, so that strangers' notes cannot crowd theirs out.
  const signed = waitingFrom((await ctx.first(notes({ kinds: [KIND.SHARED_SIGNATURE], to: myKeys, from: members }))).notes, myKeys);

  // One signing is one notice. A writer signs to each key of a shared wallet, so this wallet may get it twice.
  const ids = signed.map(recordOf);
  const unseen = new Set(untold(state, ids));
  const told = oneEach(signed.filter((note) => unseen.has(recordOf(note))), recordOf);
  return { reading: { kind: 'waiting', ids, quiet: ids.filter((id) => !told.has(id)) }, words: { chainName: net.displayName, coin: net.ticker } };
}
