// For the list of shared wallets on Evrmore (store/groupList.ts): what other members' phones leave on the relays
// (fakeRelays.ts, for the test's vi.mock of services/nostr/relays), and wallets and records to put there. The keys
// are made here. The server that holds their coins is fakeGroupPayments.ts's.

import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from '@noble/hashes/utils';
import { base58check } from '@scure/base';
import * as secp256k1 from '@noble/secp256k1';
import { EVRMORE_MAINNET, type ChainNetwork } from '../services/chain/chainParams';
import { hash160 } from '../services/chain/keys';
import { groupRecord, makeGroup, relayChain, type GroupRecord } from '../services/chain/multisig';
import { walletLetters, walletsFrom, type Opened } from '../services/nostr/groupNotes';
import { KIND } from '../services/nostr/kinds';
import { nameOnRelays, sealNote, type Draft, type Note } from '../services/nostr/note';
import { fakeRelays, type RelayCall } from './fakeRelays';
import { openNote } from './openNote';

/** What follows the address in an output that says "asset" where no asset is read: the marker two bytes later
 *  than its place, one further than the node looks. */
export const UNREADABLE_ASSET = 'c014131365767274065341544f524900093d000000000075';

export interface FakeKey {
  privateKey: Uint8Array;
  publicKey: Uint8Array;
  hex: string;
}

/** The private key of every key made here, by its 33 bytes in hex: another member's phone signs with it. */
const secrets = new Map<string, Uint8Array>();

export function fakeKey(name: string): FakeKey {
  const privateKey = sha256(utf8ToBytes(`group list test ${name}`));
  const publicKey = secp256k1.getPublicKey(privateKey, true);
  secrets.set(bytesToHex(publicKey), privateKey);
  return { privateKey, publicKey, hex: bytesToHex(publicKey) };
}

/** A wallet's keys, the first one first. */
export const fakeKeys = (name: string, count = 3) => Array.from({ length: count }, (_, i) => fakeKey(`${name} ${i}`));

/** A group's record as a member's phone gives it to the relays. */
export function recordOf(threshold: number, keys: readonly string[], proposer = keys[0], net: ChainNetwork = EVRMORE_MAINNET): GroupRecord {
  return groupRecord(makeGroup(threshold, keys, net), proposer, new Date('2026-03-04T05:06:07Z'), net);
}

/** The record of 16 keys Magic lets a person make: what is paid to it can never be spent. */
export function recordOfSixteen(keys: readonly string[], net: ChainNetwork = EVRMORE_MAINNET): GroupRecord {
  if (keys.length !== 16) throw new Error('sixteen keys');
  const script = concatBytes(
    Uint8Array.of(0x52),
    ...keys.map((key) => concatBytes(Uint8Array.of(33), hexToBytes(key))),
    Uint8Array.of(0x60, 0xae),
  );
  return {
    blockchain: relayChain(net),
    p2shAddress: base58check(sha256).encode(concatBytes(Uint8Array.of(net.scriptHash), hash160(script))),
    threshold: 2,
    participantPubkeys: [...keys],
    proposerPubkey: keys[0],
    createdAt: '2026-03-04T05:06:07.000Z',
  };
}

/** The notes the phone of `writer`, a key made here, made of these letters a minute ago. Dated now, what that
 *  phone tells again within the second would be refused half the time, as a relay keeps the lower id. */
export const writtenBy = (writer: string, letters: readonly Draft[]): Note[] => {
  const at = Math.floor(Date.now() / 1000) - 60;
  return letters.map((letter) => sealNote({ at, ...letter }, secrets.get(writer.toLowerCase())!));
};

/** A note of `from` to `to`, by their keys, under these names (its `d` tags; a relay keeps it by the first). Nothing in
 *  it opens, or is even signed right, and a relay gives it before what is older all the same. */
export const junkNote = (from: string, to: string, names: readonly string[], at: number, kind: number): Note => ({
  id: bytesToHex(sha256(utf8ToBytes(JSON.stringify([from, names, at])))),
  pubkey: nameOnRelays(from),
  created_at: at,
  kind,
  tags: [...names.map((name) => ['d', name]), ['p', nameOnRelays(to)]],
  content: 'x',
  sig: '0'.repeat(128),
});

/** `count` such notes of a stranger, dated now. `mark` keeps two floods apart. */
export const flood = (to: string, count = 500, mark = 'a', kind: number = KIND.SHARED_WALLET): Note[] => {
  const at = Math.floor(Date.now() / 1000);
  return Array.from({ length: count }, (_, i) => junkNote('f'.repeat(64), to, [`${mark} ${i}`], at, kind));
};

/** What a note says, read with whichever of its two keys was made here; none when neither was. */
export function openedNote(note: Note): Opened[] {
  const secretOf = (name: string | undefined) => [...secrets].find(([hex]) => nameOnRelays(hex) === name)?.[1];
  const key = secretOf(note.pubkey) ?? secretOf(note.tags.find((tag) => tag[0] === 'p')?.[1]);
  const content = key ? openNote(note, key) : null;
  return content === null ? [] : [{ kind: note.kind, writer: note.pubkey, createdAt: note.created_at, content }];
}

/** What a test sets and reads of the relays, whatever it keeps on them. */
export class RelaySettings {
  /** `down`: none answers. `refusing`: every one says no to what is written. */
  set fault(how: null | 'down' | 'refusing') {
    Object.assign(fakeRelays, { down: how === 'down', refusing: how === 'refusing' });
  }
  /** Each answer waits for this. */
  set hold(until: Promise<unknown>) {
    fakeRelays.hold = until;
  }
  /** Called as a call arrives, before it is answered. */
  set onCall(then: (call: RelayCall) => unknown) {
    fakeRelays.onCall = then;
  }
  get calls() {
    return fakeRelays.calls;
  }
  /** Nothing of a test reaches the network. */
  fetch = async (): Promise<Response> => {
    throw new TypeError('no network in a test');
  };
}

/** The relays as the list sees them: made anew, holding nothing. */
export function fakeRelay() {
  fakeRelays.reset();
  const wallets = (notes: readonly Note[]) => walletsFrom(notes.filter((note) => note.kind === KIND.SHARED_WALLET).flatMap(openedNote));
  return Object.assign(new RelaySettings(), {
    /** The keys each question about shared wallets was asked with. */
    asked: (): string[][] =>
      fakeRelays.calls.flatMap((call) => ('read' in call && call.read.kinds.includes(KIND.SHARED_WALLET) ? [[...(call.read.to ?? [])]] : [])),
    /** Each shared wallet this phone told, as a member reads it. */
    told: (): GroupRecord[] => fakeRelays.calls.flatMap((call) => ('publish' in call ? wallets(call.publish.slice(0, 1)) : [])),
    /** The shared wallets the relays hold, each once. */
    records: (): GroupRecord[] => [...new Map(wallets(fakeRelays.notes()).map((w) => [w.p2shAddress, w])).values()],
    /** What another member's phone does: the one `record` names as its proposer. */
    register(record: GroupRecord) {
      fakeRelays.given(writtenBy(record.proposerPubkey, walletLetters(record)));
    },
  });
}

export type FakeRelay = ReturnType<typeof fakeRelay>;
