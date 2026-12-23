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
import { node } from './regtestNode';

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
const decoded = (txid: string) => node<NodeTx>('getrawtransaction', txid, 1);
const waiting = () => node<string[]>('getrawmempool').map(decoded);
const pays = (lock: string) => (output: NodeTx['vout'][number]) => output.scriptPubKey.hex.startsWith(lock);

/** What blocks hold unspent on an address: the coin, then every asset. The node keeps the two apart, and does
 *  not take a waiting spend off either. */
const mined = (address: string) => [
  ...node<NodeUtxo[]>('getaddressutxos', { addresses: [address] }),
  ...node<NodeUtxo[]>('getaddressutxos', { addresses: [address], assetName: '*' }),
];

/** blockchain.scripthash.listunspent: `asset` true is the coin and every asset, a name that asset, else the coin. */
function unspent({ address, lock }: Watched, asset: unknown) {
  const pool = waiting();
  const spent = new Set(pool.flatMap((tx) => tx.vin.map((input) => at(input.txid, input.vout))));
  const inBlocks = mined(address)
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
function history({ address, lock }: Watched) {
  const inBlocks = node<string[]>('getaddresstxids', { addresses: [address] }, true).map((txid) => ({ tx_hash: txid, height: decoded(txid).height! }));
  const pool = waiting();
  const ids = new Set(pool.map((tx) => tx.txid));
  const own = new Set([
    ...mined(address).map((u) => at(u.txid, u.outputIndex)),
    ...pool.flatMap((tx) => tx.vout.filter(pays(lock)).map((output) => at(tx.txid, output.n))),
  ]);
  const coming = pool
    .filter((tx) => tx.vout.some(pays(lock)) || tx.vin.some((input) => own.has(at(input.txid, input.vout))))
    .map((tx) => ({ tx_hash: tx.txid, height: tx.vin.some((input) => ids.has(input.txid ?? '')) ? -1 : 0 }));
  return [...inBlocks, ...coming];
}

/** blockchain.asset.get_meta: nothing for a name the node does not know. */
function assetMeta(name: unknown) {
  const data = node<{ amount: number; units: number; reissuable: number; has_ipfs: number } | ''>('getassetdata', name);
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
  const of = (scripthash: unknown) => {
    const found = watched.get(scripthash as string);
    if (!found) throw new Error(`not watched here: ${String(scripthash)}`);
    return found;
  };

  function answer(method: string, params: unknown[]): unknown {
    switch (method) {
      case ELECTRUM_METHODS.listUnspent:
        return unspent(of(params[0]), params[1]);
      case ELECTRUM_METHODS.getHistory:
        return history(of(params[0]));
      case ELECTRUM_METHODS.txGet:
        return node('getrawtransaction', params[0]);
      case ELECTRUM_METHODS.txBroadcast:
        return node('sendrawtransaction', params[0]);
      case ELECTRUM_METHODS.headersSubscribe: {
        const hash = node('getbestblockhash');
        return { hex: node('getblockheader', hash, false), height: node<{ height: number }>('getblockheader', hash).height };
      }
      case 'blockchain.block.header':
        return node('getblockheader', node('getblockhash', params[0]), false);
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
        // Answered in a later turn, as a server's answer is. The node is asked without letting go of the thread:
        // a caller that reads on and on would keep every timer and every other answer waiting until it is done.
        await new Promise((resolve) => setImmediate(resolve));
        try {
          return answer(method, params) as never;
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

export type NodeElectrum = ReturnType<typeof nodeElectrum>;
