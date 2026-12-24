// An Electrum server's answers, given by an Evrmore node's own RPC (regtestNode.ts, a regtest started with
// -txindex -addressindex -assetindex): for what is proved on a real node. The wallet's code reads through an
// Electrum client and the node speaks RPC; this stands between them, for any feature. The node files by address,
// so each script read through it is named first with watch().
//
// As the real server does, it counts the mempool, from the waiting transactions themselves: the node's own list
// of them by address (getaddressmempool) gives an asset that arrives as a spend of no transaction.

import { bytesToHex } from '@noble/hashes/utils';
import type { ElectrumClient } from '../services/chain/electrumTypes';
import { scriptToElectrumScripthash } from '../services/chain/keys';
import { ELECTRUM_METHODS } from '../services/chain/network';
import { node, nodeLater } from './regtestNode';

interface NodeUtxo {
  txid: string;
  outputIndex: number;
  satoshis: number;
  height: number;
  assetName: string;
}

/** A transaction as the node decodes it. `height` once it is in a block; an input of a coinbase names no output. */
interface NodeTx {
  txid: string;
  height?: number;
  vin: { txid?: string; vout?: number }[];
  vout: { n: number; valueSat: number; scriptPubKey: { hex: string; asset?: { name: string; amount: number } } }[];
}

interface Watched {
  address: string;
  /** The output script that pays it, in hex: an asset's output is this and the asset after it. */
  lock: string;
}

const at = (txid: unknown, vout: unknown) => `${String(txid)}:${String(vout)}`;
const decoded = (txid: string) => nodeLater<NodeTx>('getrawtransaction', txid, 1);
async function decodedAll(txids: string[]) {
  const txs: NodeTx[] = [];
  for (const txid of txids) txs.push(await decoded(txid));
  return txs;
}
const waiting = async () => decodedAll(await nodeLater<string[]>('getrawmempool'));
const pays = (lock: string) => (output: NodeTx['vout'][number]) => output.scriptPubKey.hex.startsWith(lock);

/** What blocks hold unspent on an address: the coin, then every asset. The node keeps the two apart, and does
 *  not take a waiting spend off either. */
const mined = async (address: string) => [
  ...(await nodeLater<NodeUtxo[]>('getaddressutxos', { addresses: [address] })),
  ...(await nodeLater<NodeUtxo[]>('getaddressutxos', { addresses: [address], assetName: '*' })),
];

/** blockchain.scripthash.listunspent: `asset` true is the coin and every asset, a name that asset, else the coin. */
async function unspent({ address, lock }: Watched, asset: unknown) {
  const pool = await waiting();
  const spent = new Set(pool.flatMap((tx) => tx.vin.map((input) => at(input.txid, input.vout))));
  const inBlocks = (await mined(address))
    .map((u) => ({ tx_hash: u.txid, tx_pos: u.outputIndex, height: u.height, asset: u.assetName === 'EVR' ? null : u.assetName, value: u.satoshis }))
    .sort((a, b) => a.height - b.height);
  const coming = pool.flatMap((tx) =>
    tx.vout.filter(pays(lock)).map(({ n, valueSat, scriptPubKey: { asset: held } }) => ({
      tx_hash: tx.txid,
      tx_pos: n,
      height: 0,
      asset: held?.name ?? null,
      // The node gives a waiting asset's amount in units only.
      value: held ? Math.round(held.amount * 1e8) : valueSat,
    })),
  );
  return [...inBlocks, ...coming].filter((u) => !spent.has(at(u.tx_hash, u.tx_pos)) && (asset === true || u.asset === (typeof asset === 'string' ? asset : null)));
}

/** blockchain.scripthash.get_history: what is in blocks, oldest first, then what waits, at height 0, or -1 when it
 *  spends what waits itself. */
async function history({ address, lock }: Watched) {
  const txids = await nodeLater<string[]>('getaddresstxids', { addresses: [address] }, true);
  const inBlocks = (await decodedAll(txids)).map((tx) => ({ tx_hash: tx.txid, height: tx.height! }));
  const pool = await waiting();
  const ids = new Set(pool.map((tx) => tx.txid));
  const own = new Set([
    ...(await mined(address)).map((u) => at(u.txid, u.outputIndex)),
    ...pool.flatMap((tx) => tx.vout.filter(pays(lock)).map((output) => at(tx.txid, output.n))),
  ]);
  const coming = pool
    .filter((tx) => tx.vout.some(pays(lock)) || tx.vin.some((input) => own.has(at(input.txid, input.vout))))
    .map((tx) => ({ tx_hash: tx.txid, height: tx.vin.some((input) => ids.has(input.txid ?? '')) ? -1 : 0 }));
  return [...inBlocks, ...coming];
}

/** blockchain.asset.get_meta: nothing for a name the node does not know. */
async function assetMeta(name: unknown) {
  // The node keeps no data of an owner token; the real server says of one that it moves whole.
  if (String(name).endsWith('!')) return { sats_in_circulation: 100_000_000, divisions: 0, reissuable: false, has_ipfs: false };
  const data = await nodeLater<{ amount: number; units: number; reissuable: number; has_ipfs: number } | ''>('getassetdata', name);
  if (!data) return {};
  return { sats_in_circulation: Math.round(data.amount * 1e8), divisions: data.units, reissuable: data.reissuable, has_ipfs: data.has_ipfs };
}

/** What the node said when it refused, as its command line prints it. */
function refusal(err: unknown) {
  const said = /^error code: (-?\d+)\s+error message:\s+([\s\S]*)$/.exec(String((err as { stderr?: unknown }).stderr ?? '').trim());
  return said && { code: said[1], message: said[2] };
}

/** An Electrum client over the node. A refusal by the node comes in the real server's words for it. */
export function nodeElectrum() {
  const watched = new Map<string, Watched>();
  /** Each asked of the node once: the chain here only grows, and a lock's clock reads the last eleven at every look. */
  const headers = new Map<unknown, string>();
  const of = (scripthash: unknown) => {
    const found = watched.get(scripthash as string);
    if (!found) throw new Error(`not watched here: ${String(scripthash)}`);
    return found;
  };

  async function answer(method: string, params: unknown[]): Promise<unknown> {
    switch (method) {
      case ELECTRUM_METHODS.listUnspent:
        return unspent(of(params[0]), params[1]);
      case ELECTRUM_METHODS.getHistory:
        return history(of(params[0]));
      case ELECTRUM_METHODS.txGet:
        return nodeLater('getrawtransaction', params[0]);
      case ELECTRUM_METHODS.txBroadcast:
        return nodeLater('sendrawtransaction', params[0]);
      case ELECTRUM_METHODS.headersSubscribe: {
        const hash = await nodeLater('getbestblockhash');
        return { hex: await nodeLater('getblockheader', hash, false), height: (await nodeLater<{ height: number }>('getblockheader', hash)).height };
      }
      case 'blockchain.block.header':
        if (!headers.has(params[0])) headers.set(params[0], await nodeLater('getblockheader', await nodeLater('getblockhash', params[0]), false));
        return headers.get(params[0]);
      case ELECTRUM_METHODS.assetGetMeta:
        return assetMeta(params[0]);
      default:
        throw new Error(`not answered here: ${method}`);
    }
  }

  return {
    /** Name a script that is read through here: `lock`, the output script that pays its address. */
    watch(lock: Uint8Array) {
      const [address] = node<{ addresses: string[] }>('decodescript', bytesToHex(lock)).addresses;
      watched.set(scriptToElectrumScripthash(lock), { address, lock: bytesToHex(lock) });
    },
    client: {
      connect: async () => {},
      isConnected: () => true,
      endpoint: () => 'node',
      close: () => {},
      request: async (method: string, params: unknown[] = []) => {
        // The node is asked without holding the thread, as a server is: timers and sockets go on meanwhile. A
        // relay hangs up on a socket that says nothing for two seconds.
        try {
          return (await answer(method, params)) as never;
        } catch (err) {
          const no = refusal(err);
          if (!no) throw err;
          throw new Error(
            method === ELECTRUM_METHODS.txBroadcast
              ? `Electrum error: the transaction was rejected by network rules.\n\n${no.message}\n[${String(params[0])}] (code 1)`
              : `Electrum error: daemon error: DaemonError({'code': ${no.code}, 'message': '${no.message}'}) (code 2)`,
          );
        }
      },
    } as ElectrumClient,
  };
}

/** The same server, each question asked of the node once. The node is asked by its command line here, which can take
 *  seconds on a busy machine: for what is timed, that is paid before. */
export function remembering(client: ElectrumClient): ElectrumClient {
  const answers = new Map<string, unknown>();
  return {
    ...client,
    async request<T>(method: string, params: unknown[] = []) {
      const question = JSON.stringify([method, params]);
      if (!answers.has(question)) answers.set(question, await client.request(method, params));
      return answers.get(question) as T;
    },
  };
}

export type NodeElectrum = ReturnType<typeof nodeElectrum>;
