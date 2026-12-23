// A chain and a relay for payment channels, both in memory: an Electrum server that keeps coins by
// their lock and takes what is broadcast, and the Satori relay's channel routes behind fetch. Neither
// judges a script or a signature: the strict node does that (channels.regtest.test.ts).

import { hexToBytes } from '@noble/hashes/utils';
import { decodeAssetScript } from '../services/chain/assetScript';
import type { ElectrumClient } from '../services/chain/electrumTypes';
import { p2pkhScript, scriptToElectrumScripthash } from '../services/chain/keys';
import { ELECTRUM_METHODS } from '../services/chain/network';
import { SATORI_RELAY_URL } from '../services/chain/satoriRelay';
import { txid as computeTxid } from '../services/chain/txBuilder';
import { parseTx } from '../services/chain/verifyUtxo';
import { makePrevoutRaw } from './prevout';

interface Held {
  txid: string;
  vout: number;
  scriptHex: string;
  value: bigint;
  /** 0 until it is in a block. */
  height: number;
  spent: boolean;
}

/** The lock an output is filed under: what an asset's script begins with. */
const bare = (scriptHex: string) =>
  scriptHex.startsWith('76a914') ? scriptHex.slice(0, 50) : scriptHex.startsWith('a914') ? scriptHex.slice(0, 46) : scriptHex;

function assetOf(scriptHex: string): { name: string; amount: bigint } | null {
  const lock = bare(scriptHex);
  if (scriptHex.length === lock.length) return null;
  const hash = hexToBytes(lock.startsWith('76a914') ? lock.slice(6, 46) : lock.slice(4, 44));
  const tail = hexToBytes(scriptHex.slice(lock.length));
  const decoded = decodeAssetScript(new Uint8Array([...p2pkhScript(hash), ...tail]));
  return decoded ? { name: decoded.transfer.name, amount: decoded.transfer.amount } : null;
}

const le32 = (n: number) => [0, 8, 16, 24].map((shift) => ((n >>> shift) & 0xff).toString(16).padStart(2, '0')).join('');

export function fakeChain() {
  const raws = new Map<string, string>();
  const held: Held[] = [];
  /** A block's time, by its height. */
  const times: number[] = [1_700_000_000];
  let seed = 0;

  const header = (height: number) => {
    if (times[height] === undefined) throw new Error('no such block');
    return '00'.repeat(68) + le32(times[height]) + '00'.repeat(8);
  };

  const chain = {
    /** No request is answered. */
    down: false,
    /** A broadcast is refused with this reason. */
    refuse: null as string | null,
    /** Every transaction taken, in order. */
    sent: [] as string[],
    asked: [] as string[],
    /** Runs when a broadcast arrives, before it is judged. */
    onBroadcast: null as null | ((rawHex: string) => Promise<void> | void),
    /** Divisions by asset name, as the server gives them; 8 when not said. */
    divisions: {} as Record<string, number>,

    get height() {
      return times.length - 1;
    },
    /** The time of the tip. */
    get clock() {
      return times[times.length - 1];
    },
    /** A block's median time: that of the eleven blocks ending with it. */
    medianTime(height: number) {
      return times.slice(Math.max(0, height - 10), height + 1).sort((a, b) => a - b)[Math.floor(Math.min(height + 1, 11) / 2)];
    },
    /** `blocks` more, each `seconds` after the one before; what waits goes into the first. */
    mine(blocks = 1, seconds = 60) {
      for (let i = 0; i < blocks; i++) {
        times.push(times[times.length - 1] + seconds);
        for (const coin of held) if (coin.height === 0) coin.height = times.length - 1;
      }
    },
    /** A coin of `valueSats` (or an asset, in its script) under `scriptHex`, from nowhere. */
    give(scriptHex: string, valueSats: bigint, confirmed = true): Held {
      const raw = makePrevoutRaw((++seed).toString(16).padStart(64, '0'), 1, 0, valueSats, scriptHex);
      const id = computeTxid(raw);
      raws.set(id, raw);
      const coin = { txid: id, vout: 0, scriptHex, value: valueSats, height: confirmed ? times.length - 1 : 0, spent: false };
      held.push(coin);
      return coin;
    },
    /** What is unspent under the lock of `scriptHex`. */
    unspent(scriptHex: string): Held[] {
      return held.filter((coin) => !coin.spent && bare(coin.scriptHex) === bare(scriptHex));
    },

    client: {
      connect: async () => {},
      isConnected: () => true,
      endpoint: () => 'wss://fake',
      close: () => {},
      request: async (method: string, params: unknown[] = []) => {
        chain.asked.push(method);
        if (method === ELECTRUM_METHODS.txBroadcast) await chain.onBroadcast?.(params[0] as string);
        if (chain.down) throw new Error('timeout');
        const answer = (): unknown => {
          if (method === ELECTRUM_METHODS.listUnspent) {
            const [scripthash, asset] = params as [string, string | boolean | undefined];
            return held
              .filter((coin) => !coin.spent && scriptToElectrumScripthash(hexToBytes(bare(coin.scriptHex))) === scripthash)
              .map((coin) => ({ coin, holds: assetOf(coin.scriptHex) }))
              .filter(({ holds }) => (asset === true ? true : asset === undefined ? !holds : holds?.name === asset))
              .map(({ coin, holds }) => ({
                tx_hash: coin.txid,
                tx_pos: coin.vout,
                height: coin.height,
                value: Number(holds ? holds.amount : coin.value),
                ...(holds ? { asset: holds.name } : {}),
              }));
          }
          // What the wallet's own sync asks: a lock's balance in the coin or in one asset, and its past.
          if (method === ELECTRUM_METHODS.getBalance) {
            const [scripthash, asset] = params as [string, string | undefined];
            const sum = (confirmed: boolean) =>
              held
                .filter((coin) => !coin.spent && coin.height > 0 === confirmed)
                .filter((coin) => scriptToElectrumScripthash(hexToBytes(bare(coin.scriptHex))) === scripthash)
                .map((coin) => ({ coin, holds: assetOf(coin.scriptHex) }))
                .filter(({ holds }) => (asset === undefined ? !holds : holds?.name === asset))
                .reduce((total, { coin, holds }) => total + Number(holds ? holds.amount : coin.value), 0);
            return { confirmed: sum(true), unconfirmed: sum(false) };
          }
          if (method === ELECTRUM_METHODS.getHistory) return [];
          if (method === ELECTRUM_METHODS.features) return {};
          if (method === ELECTRUM_METHODS.txGet) {
            const raw = raws.get(params[0] as string);
            if (!raw) throw new Error('No such mempool or blockchain transaction');
            return raw;
          }
          if (method === ELECTRUM_METHODS.headersSubscribe) return { height: chain.height, hex: header(chain.height) };
          if (method === 'blockchain.block.header') return header(params[0] as number);
          if (method === ELECTRUM_METHODS.estimateFee) return 0.01;
          if (method === ELECTRUM_METHODS.assetGetMeta) {
            return { sats_in_circulation: 21_000_000 * 1e8, divisions: chain.divisions[params[0] as string] ?? 8, reissuable: false, has_ipfs: false };
          }
          if (method === ELECTRUM_METHODS.txBroadcast) {
            const raw = params[0] as string;
            // As the wallet's server and its client word one: the whole transaction after the reason.
            const no = (why: string) => new Error(`the transaction was rejected by network rules.\n\n${why}\n[${raw}] (code 1)`);
            if (chain.refuse) throw no(chain.refuse);
            const tx = parseTx(raw);
            const spent = tx.inputs.map((input) => held.find((c) => !c.spent && c.txid === input.txid && c.vout === input.vout));
            if (spent.some((coin) => !coin)) throw no('bad-txns-inputs-missingorspent');
            const id = computeTxid(tx.strippedHex);
            spent.forEach((coin) => (coin!.spent = true));
            tx.outputs.forEach((out, vout) => held.push({ txid: id, vout, scriptHex: out.scriptHex, value: out.nValue, height: 0, spent: false }));
            raws.set(id, raw);
            chain.sent.push(raw);
            return id;
          }
          throw new Error(`unexpected method ${method}`);
        };
        return answer() as never;
      },
    } as ElectrumClient,
  };
  chain.mine(30);
  return chain;
}

export type FakeChain = ReturnType<typeof fakeChain>;

export function fakeRelay() {
  const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const relay = {
    /** One commitment a channel, by its address. */
    records: new Map<string, Record<string, unknown>>(),
    /** Nothing comes back. */
    down: false,
    /** Every request is answered 400. */
    refuse: false,
    /** Every publish that arrived, taken or not. */
    posts: [] as Record<string, unknown>[],
    deleted: [] as string[],
    /** Runs when a publish arrives, before it is answered. */
    onPost: null as null | (() => Promise<void> | void),

    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (!url.startsWith(SATORI_RELAY_URL)) throw new Error(`unexpected request ${url}`);
      const path = url.slice(SATORI_RELAY_URL.length);
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
      const publish = method === 'POST' && path === '/channel/commitment';
      if (publish) {
        relay.posts.push(body);
        await relay.onPost?.();
      }
      if (relay.down) throw new TypeError('network down');
      if (relay.refuse) return answer({ error: 'no' }, 400);
      if (publish) {
        relay.records.set(body.p2shAddress as string, body);
        return answer({ ok: true });
      }
      if (method === 'POST' && path === '/channel/commitments/batch') {
        const keys = body.receiverPubkeys as string[];
        return answer([...relay.records.values()].filter((record) => keys.includes(record.receiverPubkey as string)));
      }
      const one = /^\/channel\/commitment\/([^/]+)$/.exec(path);
      if (one && method === 'GET') return answer(relay.records.get(decodeURIComponent(one[1])) ?? null);
      if (one && method === 'DELETE') {
        relay.deleted.push(decodeURIComponent(one[1]));
        relay.records.delete(decodeURIComponent(one[1]));
        return answer({ ok: true });
      }
      throw new Error(`unexpected request ${method} ${path}`);
    }) as typeof fetch,
  };
  return relay;
}

export type FakeRelay = ReturnType<typeof fakeRelay>;
