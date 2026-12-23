// What the notes of a shared wallet and of its payments say (kinds.ts), to and from the shapes the stores take
// (chain/satoriRelay.ts). Nothing here signs, seals or asks a relay: a letter is a Draft (note.ts) for the layer to
// seal to its one member and sign, and an Opened note is what comes back, verified and unsealed.
//
// A note is for one member, so each thing is written once for every member, its writer too: that copy is how the
// writer's own phone finds it again. Who wrote a note is proved, what it says is not: it counts only when a member
// of the shared wallet wrote it, and a signature or a no only when its writer is the member it is of.

import { EVRMORE_MAINNET, EVRMORE_TESTNET } from '../chain/chainParams';
import { proposalIdOf, readGroupRecord } from '../chain/multisig';
import { txFromHex } from '../chain/p2sh';
import { readGroup, readProposal, type ProposalToPublish, type RelayGroup, type RelayProposal } from '../chain/satoriRelay';
import { KIND } from './kinds';
import type { Draft } from './note';

export interface Opened {
  kind: number;
  /** The writer's name on the relays: its 33-byte key without the first byte. */
  writer: string;
  /** Seconds. */
  createdAt: number;
  content: string;
}

const VERSION = 1;

function letters(kind: Draft['kind'], members: readonly string[], name: string, says: object): Draft[] {
  const content = JSON.stringify({ v: VERSION, ...says });
  return members.map((to) => ({ kind, to, name, content }));
}

export function walletLetters({ blockchain, p2shAddress, threshold, participantPubkeys, createdAt }: RelayGroup): Draft[] {
  const says = { blockchain, p2shAddress, threshold, participantPubkeys, createdAt };
  return letters(KIND.SHARED_WALLET, participantPubkeys, p2shAddress, says);
}

/** The payment without its signatures: each is its signer's own note. */
export function paymentLetters(proposal: ProposalToPublish): Draft[] {
  const { id, blockchain, p2shAddress, partialTxHex, description, threshold, participantPubkeys, proposerPubkey, createdAt } = proposal;
  const says = { id, blockchain, p2shAddress, partialTxHex, description, threshold, participantPubkeys, proposerPubkey, createdAt };
  return letters(KIND.SHARED_PAYMENT, participantPubkeys, id, says);
}

/** The signer's own signatures and nobody else's; no letter when it has not signed every input. */
export function signatureLetters({ id, participantPubkeys, signatures }: ProposalToPublish, signer: string): Draft[] {
  const mine = signatures.map((input) => input[signer]);
  if (!mine.every(Boolean)) return [];
  return letters(KIND.SHARED_SIGNATURE, participantPubkeys, id, { id, pubkey: signer, signatures: mine });
}

export function noLetters(id: string, participantPubkeys: readonly string[], rejector: string): Draft[] {
  return letters(KIND.SHARED_NO, participantPubkeys, id, { id, pubkey: rejector });
}

/** The notes of `kind` that say something of this version. */
function ofKind(opened: readonly Opened[], kind: Draft['kind']) {
  return opened.flatMap((note) => {
    if (note.kind !== kind) return [];
    try {
      const says = JSON.parse(note.content) as Record<string, unknown> | null;
      return says?.v === VERSION ? [{ note, says }] : [];
    } catch {
      return [];
    }
  });
}

/** The one of `keys` that is the writer's. */
const writersKey = (keys: unknown, writer: string): string | undefined =>
  Array.isArray(keys) ? keys.find((key) => typeof key === 'string' && key.slice(2).toLowerCase() === writer) : undefined;

/** One a note, so a wallet two members told comes twice. Its proposer is who wrote the note: of one who is no member
 *  there is none, and it does not pass. */
export function walletsFrom(opened: readonly Opened[]): RelayGroup[] {
  return ofKind(opened, KIND.SHARED_WALLET).flatMap(({ note, says }) => {
    const proposerPubkey = writersKey(says.participantPubkeys, note.writer);
    return readGroup({ ...says, proposerPubkey }) ?? [];
  });
}

const NETS = new Map([
  ['evrmore_mainnet', EVRMORE_MAINNET],
  ['evrmore_testnet', EVRMORE_TESTNET],
]);

/** One telling of a payment, with nothing signed: null unless its writer is one of the keys it names, those keys give
 *  the shared wallet's address, and its bytes are those of its id. */
function telling({ note, says }: ReturnType<typeof ofKind>[number]) {
  const writer = writersKey(says.participantPubkeys, note.writer);
  let inputs: number;
  try {
    if (proposalIdOf(says.partialTxHex as string) !== says.id) return null;
    inputs = txFromHex(says.partialTxHex as string).inputs.length;
  } catch {
    return null;
  }
  const signatures = Array.from({ length: inputs }, () => ({}));
  const payment = readProposal({ ...says, proposerPubkey: writer, signatures, rejectorPubkeys: [] });
  const net = payment && NETS.get(payment.blockchain);
  if (!payment || !net || !readGroupRecord(payment, payment.participantPubkeys, net)) return null;
  const own = String(says.proposerPubkey).toLowerCase() === payment.proposerPubkey;
  return { payment, own, at: note.createdAt };
}

/** `pubkey`, when it is a member's and the note's writer's own. */
function ofWriter({ participantPubkeys }: RelayProposal, writer: string, pubkey: unknown): string | undefined {
  const key = String(pubkey).toLowerCase();
  return participantPubkeys.includes(key) && key.slice(2) === writer ? key : undefined;
}

export function paymentsFrom(opened: readonly Opened[]): RelayProposal[] {
  // A member may tell another's payment again, as its proposer in that note. The proposer's own telling is read
  // before any other, then the oldest.
  const told = new Map<string, NonNullable<ReturnType<typeof telling>>>();
  for (const note of ofKind(opened, KIND.SHARED_PAYMENT)) {
    const next = telling(note);
    if (!next) continue;
    const was = told.get(next.payment.id);
    if (!was || (next.own !== was.own ? next.own : next.at < was.at)) told.set(next.payment.id, next);
  }
  const paymentOf = (id: unknown) => told.get(String(id))?.payment;

  // Oldest first, so that a member's newest stands.
  for (const { note, says } of ofKind(opened, KIND.SHARED_SIGNATURE).sort((a, b) => a.note.createdAt - b.note.createdAt)) {
    const payment = paymentOf(says.id);
    const signer = payment && ofWriter(payment, note.writer, says.pubkey);
    const { signatures } = says;
    if (!signer || !Array.isArray(signatures) || signatures.length !== payment.signatures.length) continue;
    const read = readProposal({ ...payment, signatures: signatures.map((signature) => ({ [signer]: signature })) });
    read?.signatures.forEach((input, i) => Object.assign(payment.signatures[i], input));
  }
  for (const { note, says } of ofKind(opened, KIND.SHARED_NO)) {
    const payment = paymentOf(says.id);
    const rejector = payment && ofWriter(payment, note.writer, says.pubkey);
    if (rejector && !payment.rejectorPubkeys.includes(rejector)) payment.rejectorPubkeys.push(rejector);
  }
  return [...told.values()].map((t) => t.payment);
}
