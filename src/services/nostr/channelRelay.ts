// A channel's payment on the relays: one note, from the payer's channel key to the receiver's, under the channel's
// address, so that each payment takes the place of the one before. Before the first, the note says the script alone,
// so that the payer's words find the channel again. Its sealing is note.ts, the writing and reading
// relays.ts. What the relays do not do comes out as their NostrError.
//
// A note says the channel's script and the half-signed payment, and nothing of what it pays: that is read from the
// transaction (chain/channel.ts). It counts only when the script's payer is the key that wrote it. A relay may give
// an older payment, or none: which one to keep is the store's to judge, by what each pays and never by its time.
//
// Only its writer can take a note back, so a claimed payment stays: it spends coins that are gone.

import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import * as secp256k1 from '@noble/secp256k1';
import type { ChainNetwork } from '../chain/chainParams';
import { readChannelScript, type Commitment } from '../chain/channel';
import { p2shAddress, txFromHex } from '../chain/p2sh';
import { eachAtOnce, paced } from '../eachAtOnce';
import { NostrError } from './errors';
import { NAMED_AT_ONCE, type Query } from './filters';
import { hear } from './heard';
import { KIND } from './kinds';
import { LONGEST_SIGNATURE, nameOnRelays, noteOpener, recordName, sealNote, sharedKeys, type Mine, type Note } from './note';
import { publish, readNotes, type NotesRead } from './relays';

export interface ChannelPayment extends Commitment {
  /** The channel's redeem script, hex. */
  script: string;
}

/** What a payer says of a channel: a payment on it, or its script alone while there is none. */
export type ChannelSaid = (ChannelPayment | { script: string; partialTxHex?: undefined; senderSigs?: undefined }) & {
  /** The payer's word to another phone with the same words: no further payment is to be made on it. */
  noMore?: true;
};

export type SaidRead = ChannelSaid & {
  /** The time its note carries, in seconds. */
  at: number;
};

const VERSION = 1;
/** How many of the questions that name channels are out at once. */
const QUESTIONS_AT_ONCE = 4;
const HEX = /^(?:[0-9a-f]{2})+$/;
const isHex = (value: unknown): value is string => typeof value === 'string' && HEX.test(value);

/** The chain, named as in the notes of a shared wallet. */
const chainName = (net: ChainNetwork) => net.chainId.replace('-', '_');

function sealed({ script, partialTxHex, senderSigs, noMore }: ChannelSaid, net: ChainNetwork, secretKey: Uint8Array, at?: number): Note {
  const bytes = hexToBytes(script);
  const terms = readChannelScript(bytes);
  if (!terms) throw new Error('not a channel');
  const content = JSON.stringify({ v: VERSION, blockchain: chainName(net), script, partialTxHex, senderSigs, noMore });
  return sealNote({ kind: KIND.CHANNEL_PAYMENT, name: p2shAddress(bytes, net), to: bytesToHex(terms.receiverPubkey), content, at }, secretKey);
}

/** Gives the relays a payment, or a script alone, its note dated `at`. A relay keeps the newest by that time, so the
 *  store dates each payment it gives after the one before, whatever the phone's clock says, and a script before any. */
export async function publishPayment(payment: ChannelSaid, at: number, net: ChainNetwork, mine: Mine): Promise<void> {
  await publish([sealed(payment, net, mine.privateKey, at)]);
}

/** Whether the relays can be given a payment of this transaction, before it is signed: the layer makes the note or
 *  says it is too large. A note is as long whoever writes it, so a key made for this writes it. */
export function fits(script: string, partialTxHex: string, net: ChainNetwork): boolean {
  const senderSigs = txFromHex(partialTxHex).inputs.map(() => LONGEST_SIGNATURE);
  try {
    sealed({ script, partialTxHex, senderSigs }, net, secp256k1.utils.randomPrivateKey());
    return true;
  } catch (err) {
    if (err instanceof NostrError && err.kind === 'too-large') return false;
    throw err;
  }
}

/** What a note says to `mine` of a channel it pays from or is paid from; null for anything else. */
function saidIn(note: Note, open: ReturnType<typeof noteOpener>, net: ChainNetwork, mine: Mine): SaidRead | null {
  const text = open(note);
  if (text === null) return null;
  try {
    const { v, blockchain, script, partialTxHex, senderSigs, noMore } = JSON.parse(text) as Record<string, unknown>;
    if (v !== VERSION || blockchain !== chainName(net) || !isHex(script)) return null;
    const terms = readChannelScript(hexToBytes(script));
    if (!terms) return null;
    const [payer, receiver, me] = [terms.senderPubkey, terms.receiverPubkey, mine.publicKey].map(bytesToHex);
    if (nameOnRelays(payer) !== note.pubkey || (payer !== me && receiver !== me)) return null;
    const rest = { at: note.created_at, ...(noMore === true ? { noMore: true as const } : {}) };
    if (partialTxHex === undefined && senderSigs === undefined) return { script, ...rest };
    // Half a payment is none, and not a script alone either.
    if (!isHex(partialTxHex) || !Array.isArray(senderSigs) || !senderSigs.every(isHex)) return null;
    return { script, partialTxHex, senderSigs, ...rest };
  } catch {
    return null;
  }
}

export interface PaymentsRead {
  payments: SaidRead[];
  /** Some relay answered each thing that was asked. */
  answered: boolean;
  /** Every relay answered for each of the channels that were named. False: one may hold a later payment on them. Of
   *  other channels it does not say that all was had. */
  whole: boolean;
  /** A relay had more of what anyone wrote to this key than it gives at once. Who wrote it is not known, so there is no
   *  reading on, and a channel of a payer not known may be behind a stranger's notes. */
  cut: boolean;
}

/** A channel known to pay this key. */
export interface PaidFrom {
  /** The payer's channel key. */
  payer: string;
  address: string;
}

/** What else is asked of the relays for a key, beside the channels that are named. */
export interface AlsoAsked {
  /** Whose notes to it are asked for whatever their name, for a new channel of theirs: else the payers of the channels
   *  named. A stranger's notes cannot hide one, and theirs or another payer's can. */
  payers?: readonly string[];
  /** What anyone wrote to it. */
  anyone?: boolean;
  /** What it wrote itself, as a payer. */
  own?: boolean;
}

/**
 * What the relays hold for this key: the payments made to it, and its own as a payer, for a phone that no longer has
 * them; of a channel nothing was paid on, the script. A relay that is behind gives an older one of a channel beside
 * the newer. The note of each channel known to pay it (`channels`) is asked for by its name, so that nobody's other notes
 * can crowd it out. What came is given whether or not the rest was answered.
 */
export async function paymentsFor(
  net: ChainNetwork,
  mine: Mine,
  channels: readonly PaidFrom[],
  { payers = [...new Set(channels.map(({ payer }) => payer))], anyone = true, own = true }: AlsoAsked = {},
): Promise<PaymentsRead> {
  const kinds = [KIND.CHANNEL_PAYMENT];
  const to = [bytesToHex(mine.publicKey)];
  const shared = sharedKeys(mine.privateKey);
  const names = channels.map(({ payer, address }) => ({ from: payer, d: recordName(shared(payer), KIND.CHANNEL_PAYMENT, address) }));
  const questions = Array.from({ length: Math.ceil(names.length / NAMED_AT_ONCE) }, (_, i) => names.slice(i * NAMED_AT_ONCE, (i + 1) * NAMED_AT_ONCE));
  // One that no relay answered is null.
  const ask = (query: Query) => readNotes(query).catch(() => null);
  const byName: (NotesRead | null)[] = [];
  const [, fromAnyone, ...others] = await Promise.all([
    eachAtOnce(questions, QUESTIONS_AT_ONCE, async (named) => byName.push(await ask({ kinds, to, named }))),
    anyone ? ask({ kinds, to }) : undefined,
    ...(own ? [ask({ kinds, from: to })] : []),
    ...(payers.length ? [ask({ kinds, to, from: payers })] : []),
  ]);
  const reads = [...byName, ...(fromAnyone === undefined ? [] : [fromAnyone]), ...others];
  const notes = new Map(reads.flatMap((read) => read?.notes ?? []).map((note) => [note.id, note]));
  const open = noteOpener(mine.privateKey, shared);
  const payments: SaidRead[] = [];
  const pause = paced();
  for (const note of notes.values()) {
    // Each writer's takes a key of its own to open, and there can be thousands.
    await pause();
    const said = saidIn(note, open, net, mine);
    if (said) {
      payments.push(said);
      hear(p2shAddress(hexToBytes(said.script), net), note, said.partialTxHex);
    }
  }
  return {
    payments,
    answered: reads.every((read) => read !== null),
    whole: byName.every((read) => !!read?.whole),
    cut: !!fromAnyone?.cut,
  };
}
