// A shared wallet and its payments on the relays: what each note says is groupNotes.ts, its sealing note.ts, the
// writing and reading relays.ts. A note is its writer's alone, so a phone writes only what its own keys say and
// nothing is taken off: each member's signature and no stand beside the others'. Keys are handed in for the one
// call and kept nowhere. What the relays do not do comes out as their NostrError.

import { bytesToHex } from '@noble/hashes/utils';
import * as secp256k1 from '@noble/secp256k1';
import type { GroupRecord, ProposalRecord } from '../chain/multisig';
import { txFromHex } from '../chain/p2sh';
import { NostrError } from './errors';
import { noLetters, paymentLetters, paymentsFrom, signatureLetters, walletLetters, walletsFrom, type Opened } from './groupNotes';
import { readGroup, readProposal, type ProposalToPublish } from './groupShapes';
import { hearSignature } from './heard';
import { KIND } from './kinds';
import { LONGEST_SIGNATURE, nameOnRelays, noteOpener, sealNote, type Draft, type Mine, type Note } from './note';
import { publish, readAllNotes, readNotes } from './relays';

const NOT_MEMBER = 'not a member of this shared wallet';

const written = (key: Mine) => bytesToHex(key.publicKey);
/** Those of `mine` that are among `members`, in the order of `mine`. */
const among = (members: readonly string[], mine: readonly Mine[]) => mine.filter((key) => members.includes(written(key)));
const sealed = (letters: readonly Draft[], by: Mine) => letters.map((letter) => sealNote(letter, by.privateKey));
/** The name of the key a note is to. */
const addressee = (note: Note) => note.tags.find((tag) => tag[0] === 'p')?.[1] ?? '';

/** Writes `notes`, those to a key of `mine` last. */
async function publishOwnLast(notes: readonly Note[], mine: readonly Mine[]): Promise<void> {
  const own = new Set(mine.map((key) => nameOnRelays(written(key))));
  // A phone reads only what is to itself: cut off before that went, it finds nothing of its own and tells all again.
  await publish([...notes].sort((a, b) => Number(own.has(addressee(a))) - Number(own.has(addressee(b)))));
}

/** What each note says, opened with the key of `mine` it is to. */
function opened(notes: readonly Note[], mine: readonly Mine[]): Opened[] {
  const openers = new Map(mine.map((key) => [nameOnRelays(written(key)), noteOpener(key.privateKey)]));
  return notes.flatMap((note) => {
    const content = openers.get(addressee(note))?.(note) ?? null;
    if (content !== null && note.kind === KIND.SHARED_SIGNATURE) hearSignature(note, content);
    return content === null ? [] : [{ kind: note.kind, writer: note.pubkey, createdAt: note.created_at, content }];
  });
}

export async function publishGroup(group: GroupRecord, mine: readonly Mine[]): Promise<void> {
  // Its keys in lowercase, as they are matched; Magic's records are not all written so.
  const record = readGroup(group);
  if (!record) throw new Error('not a shared wallet the relays may be given');
  const [writer] = among(record.participantPubkeys, mine);
  if (!writer) throw new Error(NOT_MEMBER);
  await publishOwnLast(sealed(walletLetters(record), writer), mine);
}

/** The shared wallets made with a key of `mine`. `cut`: a relay had more for these keys than it gives at once. Who
 *  wrote them is not known, so there is no reading on, and a wallet may be behind a stranger's notes. */
export async function groupsFor(mine: readonly Mine[]): Promise<{ groups: GroupRecord[]; cut: boolean }> {
  const { notes, cut = false } = await readNotes({ kinds: [KIND.SHARED_WALLET], to: mine.map(written) });
  return { groups: walletsFrom(opened(notes, mine)), cut };
}

/** Everything this phone has to say of a payment, at once: the payment, the signatures of its own keys, and a no
 *  for each of `no` that is its own. */
export async function publishProposal(proposal: ProposalToPublish, mine: readonly Mine[], no: readonly string[]): Promise<void> {
  const record = readProposal({ ...proposal, rejectorPubkeys: [] });
  if (!record) throw new Error('not a proposal the relays may be given');
  const members = among(record.participantPubkeys, mine);
  if (!members.length) throw new Error(NOT_MEMBER);
  const teller = members.find((key) => written(key) === record.proposerPubkey) ?? members[0];
  const notes = [
    ...sealed(paymentLetters(record), teller),
    ...members.flatMap((key) => sealed(signatureLetters(record, written(key)), key)),
    ...members.filter((key) => no.includes(written(key))).flatMap((key) => sealed(noLetters(record.id, record.participantPubkeys, written(key)), key)),
  ];
  await publishOwnLast(notes, mine);
}

/** The payments of one shared wallet, all the relays hold: one that waits may be older than any number sent. Only its
 *  members are asked about, so that nothing a stranger writes can crowd theirs out. `whole` is the read's (relays.ts):
 *  without it a payment, or a signature on one, may be missing. With no key of a member nothing is asked: not whole. */
export async function proposalsFor(
  group: Pick<GroupRecord, 'p2shAddress' | 'participantPubkeys'>,
  mine: readonly Mine[],
): Promise<{ payments: ProposalRecord[]; whole: boolean }> {
  const members = among(group.participantPubkeys, mine);
  if (!members.length) return { payments: [], whole: false };
  const { notes, whole } = await readAllNotes({
    kinds: [KIND.SHARED_PAYMENT, KIND.SHARED_SIGNATURE, KIND.SHARED_NO],
    to: members.map(written),
    from: group.participantPubkeys,
  });
  // Notes come in no order: a payment is listed as it was made, the oldest first.
  const payments = paymentsFrom(opened(notes, members))
    .filter((payment) => payment.p2shAddress === group.p2shAddress)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  return { payments, whole };
}

/** Whether a payment and a member's signatures on it can both be told: the layer makes each note or says it is too
 *  large. A note is as long whoever writes it, so a key made for this writes these two. */
export function fits(proposal: ProposalToPublish): boolean {
  const trial = secp256k1.utils.randomPrivateKey();
  const signer = bytesToHex(secp256k1.getPublicKey(trial, true));
  const signatures = txFromHex(proposal.partialTxHex).inputs.map(() => ({ [signer]: LONGEST_SIGNATURE }));
  try {
    for (const letter of [paymentLetters(proposal)[0], signatureLetters({ ...proposal, signatures }, signer)[0]]) sealNote(letter, trial);
    return true;
  } catch (err) {
    if (err instanceof NostrError && err.kind === 'too-large') return false;
    throw err;
  }
}
