// A chain for payment channels, in memory: an Electrum server that keeps coins by their lock and takes
// what is broadcast. It judges no script and no signature: the strict node does that
// (channel.regtest.test.ts). And what the tests of the channel store have beside it: wallets on that
// chain, their locks, and a phone's storage that can fail.

import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { decodeAssetScript } from '../services/chain/assetScript';
import type { ElectrumClient } from '../services/chain/electrumTypes';
import { addressToHash160, p2pkhScript, scriptToElectrumScripthash, type DerivedKey } from '../services/chain/keys';
import { LiveWalletService } from '../services/chain/liveWallet';
import { ELECTRUM_METHODS } from '../services/chain/network';
import { txid as computeTxid } from '../services/chain/txBuilder';
import { parseTx } from '../services/chain/verifyUtxo';
import { MemoryStorageAdapter } from '../services/storage';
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

// BIP39's own test vectors.
export const ONE_PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
export const OTHER_PHRASE = 'legal winner thank year wave sausage worth useful legal winner thank yellow';

/** Makes wallets, by their words, on the chain that is `chain()` when they ask: a test may put a new one in its place. */
export const walletsOn = (chain: () => FakeChain) => async (phrase: string): Promise<LiveWalletService> => {
  const client = { ...fakeChain().client, request: (method: string, params?: unknown[]) => chain().client.request(method, params) };
  const svc = new LiveWalletService(client as ElectrumClient, { broadcastPollDelaysMs: [] });
  await svc.import(phrase, 'pw');
  return svc;
};

/** The lock of a key's own address, in hex. */
export const lockOfKey = (key: DerivedKey) => bytesToHex(p2pkhScript(addressToHash160(key.address).hash));
/** The name `who`'s channels are kept under. */
export const nameOf = (who: LiveWalletService) => `channels:evrmore-mainnet:${bytesToHex(who.deriveKey(0).publicKey)}`;

/** Storage that can be made to fail a write. */
export class TestStorage extends MemoryStorageAdapter {
  failOn: string | null = null;
  /** Writes that still go through before it fails. */
  letThrough = 0;
  /** Nearly full: the longest value it still takes, in letters. */
  room = Infinity;
  async set(key: string, value: unknown): Promise<void> {
    if (JSON.stringify(value).length > this.room) throw new Error('disk full');
    if (this.failOn && key.startsWith(this.failOn) && this.letThrough-- <= 0) throw new Error('disk full');
    return super.set(key, value);
  }
}
