// Electrum chains: the history of each address as the open app asks for it, then
// for each new transaction its bytes, so that amounts are exact base units.
// What a transaction gave is what it pays the account less what it spends of the
// account's own coins, so change and moves between own addresses come to nothing.

import { sha256 } from '@noble/hashes/sha256';
import { hexToBytes, bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import { decodeAssetScript } from '../../chain/assetScript';
import { assetMarkerPrefixOf, networkFor, supportsAssets, type ChainId } from '../../chain/chainParams';
import { electrumGetHistory, electrumGetRawTx } from '../../chain/electrumClient';
import { AddressHistoryRefusedError, ElectrumWalletDataProvider } from '../../chain/electrumProvider';
import type { ElectrumClient, ElectrumHistoryItem, ElectrumUtxo } from '../../chain/electrumTypes';
import { addressToElectrumScripthash, p2pkhScript, scriptToElectrumScripthash } from '../../chain/keys';
import { ELECTRUM_METHODS } from '../../chain/network';
import { txid as txidOf } from '../../chain/txBuilder';
import { parseTx, type ParsedTx, type TxOutput } from '../../chain/verifyUtxo';
import { sameList, short, unknownTxids, type AccountState, type Gain, type PaymentsReading, type ReadTx } from '../rule';
import type { WatchAccount } from '../watch';
import type { Read, ReadContext } from './types';

const TXID = /^[0-9a-f]{64}$/;
const SUBSCRIBE = 'blockchain.scripthash.subscribe';
const AT_ONCE = 6;
/** Asked together: the gateway answers lone requests about one a second, and
 *  many sent together in one. */
const TOGETHER = 20;

/** `ask` of each, TOGETHER at a time, the answers in the list's order. Nothing
 *  more is asked for an account given up on. */
async function together<T, R>(list: readonly T[], ctx: ReadContext, ask: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < list.length; i += TOGETHER) {
    if (ctx.signal.aborted) throw new Error('given up on');
    out.push(...(await Promise.all(list.slice(i, i + TOGETHER).map(ask))));
  }
  return out;
}

/** The outputs a transaction spends, from its witness-free bytes. */
export function spentBy(strippedHex: string): { txid: string; vout: number }[] {
  const b = hexToBytes(strippedHex);
  let o = 4;
  const uint = (n: number) => {
    let v = 0;
    for (let i = 0; i < n; i++) v += b[o++] * 256 ** i;
    return v;
  };
  const varint = () => {
    const first = uint(1);
    return first < 0xfd ? first : uint(first === 0xfd ? 2 : first === 0xfe ? 4 : 8);
  };
  const out = [];
  for (let i = varint(); i > 0; i--) {
    const txid = bytesToHex(b.slice(o, o + 32).reverse());
    o += 32;
    out.push({ txid, vout: uint(4) });
    const script = varint();
    o += script + 4;
  }
  return out;
}

class Unreadable extends Error {}

/** The status of a list, as the protocol makes it: what a server that holds
 *  this very list answers when asked for the address's status. */
export function statusOf(history: readonly ElectrumHistoryItem[]): string | null {
  if (history.length === 0) return null;
  return bytesToHex(sha256(utf8ToBytes(history.map((h) => `${h.tx_hash}:${h.height}:`).join(''))));
}

export async function readElectrum(
  account: WatchAccount,
  state: AccountState | undefined,
  client: ElectrumClient,
  ctx: ReadContext,
): Promise<Read> {
  const net = networkFor(account.chain as ChainId);
  const provider = new ElectrumWalletDataProvider(client, { network: net });
  const header = await ctx.first(client.connect().then(() => client.request<{ height?: number }>(ELECTRUM_METHODS.headersSubscribe)));
  const tip = header?.height;
  if (!Number.isSafeInteger(tip) || (tip as number) <= 0) throw new Error('the server gave no height');

  const txs = new Map<string, ReadTx>();
  const read: string[] = [];
  const status: Record<string, string | null> = {};
  const add = (under: string, history: ElectrumHistoryItem[]) => {
    if (!Array.isArray(history)) throw new Error('the server gave no list');
    for (const h of history) {
      if (!TXID.test(h?.tx_hash) || !Number.isSafeInteger(h.height)) throw new Error('the server gave a malformed list');
      const tx = txs.get(h.tx_hash) ?? { id: h.tx_hash, height: Math.max(0, h.height), addresses: [] };
      tx.addresses.push(under);
      txs.set(h.tx_hash, tx);
    }
    read.push(under);
    // Of the list read, not the one the server gave before it: the two may be
    // from different servers, a connection lost in between, and one be behind.
    status[under] = statusOf(history);
  };
  // Only what is new is fetched: the server's status of an address changes
  // whenever its list does, the unconfirmed part too. Where it is the status
  // of the list last read, that list is not asked for again. A server that
  // gives none is asked for the list, as is one in any doubt.
  const same: string[] = [];
  let refused = false;
  let unread = false;
  const changed = async (under: string, hash: string, list: () => Promise<ElectrumHistoryItem[]>) => {
    const now = await client.request<unknown>(SUBSCRIBE, [hash]).catch(() => undefined);
    if (sameList(state, under, now)) {
      same.push(under);
      return null;
    }
    try {
      return await list();
    } catch (err) {
      // Not read: the other addresses and scripts still are. Only too much
      // history is for good; a busy server, or one that hung up on this list,
      // may answer later. A script's refusal is not told apart: it is taken as
      // one that may answer later, so what it was paid meanwhile is told then.
      refused = true;
      unread ||= !(err instanceof AddressHistoryRefusedError && err.tooLarge);
      return null;
    }
  };
  const histories = await together(account.addresses, ctx, (address) =>
    changed(address, addressToElectrumScripthash(address), () => provider.getAddressHistory(address)),
  );
  histories.forEach((history, i) => history && add(account.addresses[i], history));
  const rewards = account.rewardScripthashes ?? [];
  const rewarded = await together(rewards, ctx, (hash) => changed(hash, hash, () => electrumGetHistory(client, hash)));
  rewarded.forEach((history, i) => history && add(rewards[i], history));
  if (read.length + same.length === 0) throw new Error('the server gave no address');

  const mine = new Set([...account.addresses.map((a) => addressToElectrumScripthash(a)), ...(account.rewardScripthashes ?? [])]);
  const hashOf = (scriptHex: string) => scriptToElectrumScripthash(hexToBytes(scriptHex));
  const prefix = supportsAssets(net) ? assetMarkerPrefixOf(net) : null;
  const paysMe = (out: TxOutput): Gain | null => {
    if (mine.has(hashOf(out.scriptHex))) return { asset: '', base: out.nValue, decimals: net.decimals };
    const decoded = prefix ? decodeAssetScript(out.scriptHex, prefix) : null;
    if (!decoded || !mine.has(scriptToElectrumScripthash(p2pkhScript(decoded.p2pkhHash160)))) return null;
    const { kind, name, amount } = decoded.transfer;
    // An owner token carries no amount and is one whole unit. Assets are 1e8.
    return { asset: name, base: kind === 'owner' ? 100_000_000n : amount, decimals: 8 };
  };

  const before = new Set(state?.kind === 'payments' ? state.seen : []);
  const parsed = new Map<string, Promise<ParsedTx>>();
  const bytesOf = (id: string) => {
    let p = parsed.get(id);
    if (!p) {
      p = electrumGetRawTx(client, id).then((raw) => {
        let tx: ParsedTx;
        try {
          tx = parseTx(raw);
        } catch {
          throw new Unreadable();
        }
        if (txidOf(tx.strippedHex) !== id) throw new Error('the server gave another transaction');
        return tx;
      });
      parsed.set(id, p);
    }
    return p;
  };

  /** For a transaction of a kind this wallet cannot parse: the coins of it that
   *  are still unspent on the account. */
  const unspentOf = async (id: string): Promise<Gain[]> => {
    const sums = new Map<string, bigint>();
    const lists = await together([...mine], ctx, (hash) =>
      client.request<ElectrumUtxo[]>(ELECTRUM_METHODS.listUnspent, prefix ? [hash, true] : [hash]),
    );
    for (const c of lists.flat()) {
      const asset = typeof c.asset === 'string' && c.asset.toUpperCase() !== net.ticker ? c.asset : '';
      if (c.tx_hash === id) sums.set(asset, (sums.get(asset) ?? 0n) + BigInt(c.value));
    }
    return [...sums].map(([asset, base]) => ({ asset, base, decimals: asset ? 8 : net.decimals }));
  };

  const gainsOf = async (id: string): Promise<Pick<ReadTx, 'gains' | 'spends'>> => {
    let tx: ParsedTx;
    try {
      tx = await bytesOf(id);
    } catch (err) {
      if (err instanceof Unreadable) return { gains: await unspentOf(id) };
      throw err;
    }
    const sums = new Map<string, Gain>();
    const count = (g: Gain | null, sign: 1n | -1n) => {
      if (g) sums.set(g.asset, { ...g, base: (sums.get(g.asset)?.base ?? 0n) + sign * g.base });
    };
    for (const out of tx.outputs) count(paysMe(out), 1n);
    // A coin of the account was made by a transaction in its own history: one
    // listed now, or one seen before, in a list not read again. With an address
    // refused that history has holes, and every input is looked at.
    const inputs = spentBy(tx.strippedHex).filter((s) => !/^0+$/.test(s.txid));
    const own = inputs.filter((s) => refused || txs.has(s.txid) || before.has(short(s.txid)));
    const coins = await together(own, ctx, async (spent) => {
      // Looked at as each batch sets out: past the time for details the rest
      // would cost the account its report, so the transaction is left for the
      // next run.
      if (Date.now() > ctx.deadline) throw new Error('out of time');
      return (await bytesOf(spent.txid)).outputs[spent.vout];
    });
    for (const out of coins) if (out) count(paysMe(out), -1n);
    return { gains: [...sums.values()].filter((g) => g.base > 0n), spends: inputs.map((s) => `${s.txid}:${s.vout}`) };
  };

  const reading: PaymentsReading = { kind: 'payments', tip: tip as number, addresses: read, txs: [...txs.values()], unread, status, same };
  const wanted = unknownTxids(state, reading);
  const next = async () => {
    for (let id = wanted.shift(); id !== undefined; id = wanted.shift()) {
      if (Date.now() > ctx.deadline || ctx.signal.aborted) return;
      try {
        Object.assign(txs.get(id)!, await gainsOf(id));
      } catch {
        // Left without: it stays new and is read on a later run.
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, next));
  return { reading, words: { chainName: net.displayName, coin: net.ticker } };
}
