// For the list of shared wallets on Evrmore (store/groupList.ts): what other members' phones leave on the relays
// (fakeRelays.ts, for the test's vi.mock of services/nostr/relays), a server that holds coins on script addresses,
// and wallets and records to put on them. The keys are made here.

import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from '@noble/hashes/utils';
import { base58check } from '@scure/base';
import * as secp256k1 from '@noble/secp256k1';
import { EVRMORE_MAINNET, type ChainNetwork } from '../services/chain/chainParams';
import type { ElectrumClient } from '../services/chain/electrumTypes';
import { hash160, scriptToElectrumScripthash } from '../services/chain/keys';
import { groupRecord, makeGroup, relayChain, type GroupRecord } from '../services/chain/multisig';
import { ELECTRUM_METHODS } from '../services/chain/network';
import { p2shAssetScript, p2shOutputScript } from '../services/chain/p2sh';
import { serializeSignedTx, unsignedTx, type TxOut } from '../services/chain/txBuilder';
import { walletLetters, walletsFrom, type Opened } from '../services/nostr/groupNotes';
import { KIND } from '../services/nostr/kinds';
import { nameOnRelays, openNote, sealNote, type Draft, type Note } from '../services/nostr/note';
import { fakeRelays, type RelayCall } from './fakeRelays';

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

/** `count` notes of a stranger to `to`, dated now. Nothing in them opens, or is even signed right, and a relay
 *  gives them before what is older all the same. `mark` keeps two floods apart. */
export const flood = (to: string, count = 500, mark = 'a', kind: number = KIND.SHARED_WALLET): Note[] => {
  const at = Math.floor(Date.now() / 1000);
  return Array.from({ length: count }, (_, i) => ({
    id: bytesToHex(sha256(utf8ToBytes(`flood ${mark} ${i}`))),
    pubkey: 'f'.repeat(64),
    created_at: at,
    kind,
    tags: [['d', `${mark} ${i}`], ['p', nameOnRelays(to)]],
    content: 'x',
    sig: '0'.repeat(128),
  }));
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

/** An Electrum server that knows what was paid to script addresses. */
export function fakeChain(net: ChainNetwork = EVRMORE_MAINNET) {
  const raws = new Map<string, string>();
  const unspent = new Map<string, { tx_hash: string; tx_pos: number; height: number; value: number }[]>();
  let paid = 0;
  const chain = {
    /** The script hashes whose coins were asked for. */
    asked: [] as string[],
    /** No answer to anything. */
    down: false,
    scripthash: (script: Uint8Array) => scriptToElectrumScripthash(p2shOutputScript(script)),
    /** One transaction that pays the address of `script`: coins, each asset by its name, and `unreadable`
     *  outputs this wallet cannot read. */
    pay(script: Uint8Array, coin: bigint, assets: Record<string, bigint> = {}, unreadable = 0) {
      const outs: TxOut[] = [
        { valueSats: coin, scriptPubKey: p2shOutputScript(script) },
        ...Object.entries(assets).map(([name, amount]) => ({ valueSats: 0n, scriptPubKey: p2shAssetScript(script, name, amount, net) })),
        ...Array.from({ length: unreadable }, () => ({ valueSats: 0n, scriptPubKey: concatBytes(p2shOutputScript(script), hexToBytes(UNREADABLE_ASSET)) })),
      ];
      const tx = serializeSignedTx(unsignedTx([{ txid: (++paid).toString(16).padStart(64, '0'), vout: 0 }], outs));
      raws.set(tx.txid, tx.rawHex);
      const rows = unspent.get(chain.scripthash(script)) ?? [];
      // The amounts the server says are not believed: each is read from its transaction.
      outs.forEach((_, tx_pos) => rows.push({ tx_hash: tx.txid, tx_pos, height: 100 + paid, value: 1 }));
      unspent.set(chain.scripthash(script), rows);
    },
    client: {
      connect: async () => {},
      isConnected: () => true,
      endpoint: () => 'wss://fake',
      close: () => {},
      request: async (method: string, params: unknown[] = []) => {
        if (chain.down) throw new Error('no answer');
        if (method === ELECTRUM_METHODS.listUnspent) {
          chain.asked.push(params[0] as string);
          return (unspent.get(params[0] as string) ?? []) as never;
        }
        if (method === ELECTRUM_METHODS.txGet) return raws.get(params[0] as string) as never;
        throw new Error(`unexpected method ${method}`);
      },
    } as ElectrumClient,
  };
  return chain;
}

export type FakeChain = ReturnType<typeof fakeChain>;
