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
const idOf = ({ writer, d }: Waiting) => bytesToHex(sha256(utf8ToBytes(`${writer}:${d}`)));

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

  // One signing is one notice. A writer signs to each key of a shared wallet, so this wallet may get it twice: of a
  // writer's new notes one is told, and the others are only marked seen.
  const ids = signed.map(idOf);
  const unseen = new Set(untold(state, ids));
  const oneEach = new Map(signed.map((s) => [s.writer, idOf(s)] as const).filter(([, id]) => unseen.has(id)));
  const told = new Set(oneEach.values());
  const quiet = ids.filter((id) => unseen.has(id) && !told.has(id));
  return { reading: { kind: 'waiting', ids, quiet }, words: { chainName: net.displayName, coin: net.ticker } };
}
