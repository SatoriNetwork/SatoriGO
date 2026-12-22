// For the list of shared wallets on Evrmore (store/groupList.ts): a relay with the routes of the Satori app's own
// server behind fetch, a server that holds coins on script addresses, and wallets and records to put on them. The
// keys are made here.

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
import { SATORI_RELAY_URL } from '../services/chain/satoriRelay';
import { serializeSignedTx, unsignedTx, type TxOut } from '../services/chain/txBuilder';

/** What follows the address in an output on Evrmore's main chain (533ff7b3caab0e5dfe161fdb56afe42902219d805da417e644dd4c6652804ebd,
 *  output 3, height 1225402): 0.04 SATORI, with a second length byte before "evrt". The node counts it as SATORI;
 *  this wallet's decoder does not read it. */
export const UNREADABLE_ASSET = 'c0141365767274065341544f524900093d000000000075';

export interface FakeKey {
  privateKey: Uint8Array;
  publicKey: Uint8Array;
  hex: string;
}

export function fakeKey(name: string): FakeKey {
  const privateKey = sha256(utf8ToBytes(`group list test ${name}`));
  const publicKey = secp256k1.getPublicKey(privateKey, true);
  return { privateKey, publicKey, hex: bytesToHex(publicKey) };
}

/** A wallet's keys, the first one first. */
export const fakeKeys = (name: string, count = 3) => Array.from({ length: count }, (_, i) => fakeKey(`${name} ${i}`));

/** A group's record as a member's phone gives it to the relay. */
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

export interface RelayCall {
  method: string;
  path: string;
  body: unknown;
}

/** What the relay files a record by; the rest of it is kept unread. */
interface Filed {
  p2shAddress: string;
  participantPubkeys: string[];
}

/** The relay: it takes any record and files it under each key it names; asked for keys, it answers every record
 *  filed under one of them, in the order they came. */
export function fakeRelay() {
  const records = new Map<string, Filed>();
  const byKey = new Map<string, Set<string>>();
  const answer = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
  const relay = {
    calls: [] as RelayCall[],
    /** `down`: no answer. A number: that HTTP status. A text: that, as its answer. */
    fault: null as null | 'down' | number | string,
    /** Each answer waits for this. */
    hold: Promise.resolve() as Promise<unknown>,
    /** Called as a request arrives, before it is answered. */
    onCall: (() => undefined) as (call: RelayCall) => unknown,
    records: () => [...records.values()] as unknown[],
    /** What another member's phone does. */
    register<T extends Filed>(record: T) {
      records.set(record.p2shAddress, record);
      for (const key of record.participantPubkeys) {
        if (!byKey.has(key)) byKey.set(key, new Set());
        byKey.get(key)!.add(record.p2shAddress);
      }
    },
    fetch: async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      if (!url.startsWith(SATORI_RELAY_URL)) throw new Error(`not the relay: ${url}`);
      const call = { method: init?.method ?? 'GET', path: url.slice(SATORI_RELAY_URL.length), body: init?.body ? JSON.parse(String(init.body)) : undefined };
      relay.calls.push(call);
      const { fault } = relay;
      await relay.onCall(call);
      await relay.hold;
      if (fault === 'down') throw new TypeError('fetch failed');
      if (typeof fault === 'number') return new Response('{"error":"no"}', { status: fault });
      if (typeof fault === 'string') return new Response(fault, { status: 200 });
      if (call.method === 'POST' && call.path === '/multisig/address') {
        relay.register(call.body);
        return answer({ ok: true });
      }
      if (call.method === 'POST' && call.path === '/multisig/addresses/batch') {
        const seen = new Set<string>();
        for (const key of (call.body as { pubkeys?: string[] }).pubkeys ?? []) for (const a of byKey.get(key) ?? []) seen.add(a);
        return answer([...seen].map((a) => records.get(a)));
      }
      return new Response('{"error":"Not found"}', { status: 404 });
    },
  };
  return relay;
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
