// A stand-in Electrum server for the tests: real serialized transactions, the
// answers the reader asks for, and nothing from the network.
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils';
import { buildTransferAssetScript } from '../../chain/assetScript';
import type { ElectrumClient } from '../../chain/electrumTypes';
import { addressToElectrumScripthash, addressToScript, scriptToElectrumScripthash } from '../../chain/keys';
import { txid } from '../../chain/txBuilder';

export const le = (v: bigint, bytes: number) => Array.from({ length: bytes }, (_, i) => Number((v >> BigInt(8 * i)) & 0xffn));
export const hex = (b: number[]) => bytesToHex(Uint8Array.from(b));
/** `lock` is an output script as it is, for a script no address helper writes. */
type Out = { to: string; value: bigint } | { to: string; asset: string; value: bigint } | { lock: Uint8Array; value: bigint };
const hashOf = (o: Out) => ('lock' in o ? scriptToElectrumScripthash(o.lock) : addressToElectrumScripthash(o.to));
/** A real serialized transaction and its id. */
export function makeTx(from: { txid: string; vout: number }[], outs: Out[], salt = 0) {
  const inputs = from.map((f) => bytesToHex(hexToBytes(f.txid).reverse()) + hex(le(BigInt(f.vout), 4)) + '00ffffffff').join('');
  const outputs = outs
    .map((o) => {
      const script = 'lock' in o ? o.lock : 'asset' in o ? buildTransferAssetScript(o.to, o.asset, o.value) : addressToScript(o.to);
      return hex(le('asset' in o ? 0n : o.value, 8)) + hex([script.length]) + bytesToHex(script);
    })
    .join('');
  const raw = '01000000' + hex([from.length]) + inputs + hex([outs.length]) + outputs + hex(le(BigInt(salt), 4));
  return { raw, id: txid(raw), outs, from };
}
export type Tx = ReturnType<typeof makeTx>;

/** An Electrum server holding `chain`: each with its height (0 = unconfirmed). */
export class Server {
  tip = 1000;
  /** A block's time is this and a minute a block: the median of the eleven ending at `h` is that of `h - 5`. */
  genesis = 1_800_000_000 - 60_000;
  down = false;
  /** Answers which coins an address holds: off, as the reader of payments is not to lean on it unless a test says. */
  listsCoins = false;
  refuses = new Set<string>();
  /** Addresses whose list fails for now, and with what. */
  fails = new Map<string, string>();
  /** Histories asked, the most out at once, and how many times they set out. */
  asked = 0;
  private out = 0;
  most = 0;
  waves = 0;
  /** How long the server takes to work out an address's list, at the first
   *  question about it on a connection: its status is made of the same list. */
  historyMs = 0;
  /** How long the server takes to hand out one transaction, and the most that
   *  were out at once. */
  txMs = 0;
  private txOut = 0;
  txMost = 0;
  /** Statuses asked, and the error given in place of one. */
  statuses = 0;
  noStatus?: string;
  /** Told each question as it comes in: a test changes the chain between two. */
  onAsk?: (method: string, params: unknown[]) => void;
  broken: Record<string, unknown> = {};
  chain: { tx: Tx; height: number }[] = [];
  all = new Map<string, Tx>();
  add(tx: Tx, height = 0) {
    this.chain.push({ tx, height });
    this.all.set(tx.id, tx);
    return tx;
  }
  private touches(tx: Tx, hash: string): boolean {
    if (tx.outs.some((o) => hashOf(o) === hash)) return true;
    return tx.from.some((f) => {
      const prev = this.all.get(f.txid)?.outs[f.vout];
      return prev !== undefined && hashOf(prev) === hash;
    });
  }
  timeOf(height: number) {
    return this.genesis + 60 * height;
  }
  /** The outputs to `hash` that nothing in the chain spends. */
  private unspent(hash: string) {
    const spent = new Set(this.chain.flatMap((e) => e.tx.from.map((f) => `${f.txid}:${f.vout}`)));
    return this.chain.flatMap(({ tx, height }) =>
      tx.outs.flatMap((o, vout) => (hashOf(o) === hash && !spent.has(`${tx.id}:${vout}`) ? [{ tx_hash: tx.id, tx_pos: vout, height, value: Number(o.value) }] : [])),
    );
  }
  private history(hash: string) {
    if (this.refuses.has(hash)) throw new Error('Electrum error: history too large');
    return this.chain.filter((e) => this.touches(e.tx, hash)).map((e) => ({ tx_hash: e.tx.id, height: e.height }));
  }
  client(): ElectrumClient {
    const worked = new Set<string>();
    const work = (hash: string) => new Promise((r) => setTimeout(r, worked.has(hash) ? 0 : (worked.add(hash), this.historyMs)));
    const request = async (method: string, params: unknown[] = []) => {
      this.onAsk?.(method, params);
      if (method in this.broken) return this.broken[method];
      if (method === 'blockchain.scripthash.subscribe') {
        // The status as the protocol makes it: the hash of the list, null for none.
        this.statuses++;
        if (this.noStatus) throw new Error(this.noStatus);
        const list = this.history(params[0] as string);
        await work(params[0] as string);
        return list.length ? bytesToHex(sha256(utf8ToBytes(list.map((h) => `${h.tx_hash}:${h.height}:`).join('')))) : null;
      }
      if (method === 'blockchain.headers.subscribe') return { height: this.tip };
      if (method === 'blockchain.scripthash.listunspent' && this.listsCoins) return this.unspent(params[0] as string);
      // Version, the two hashes, the time, bits and nonce.
      if (method === 'blockchain.block.header') return hex([...le(4n, 68), ...le(BigInt(this.timeOf(params[0] as number)), 4), ...le(0n, 8)]);
      if (method === 'blockchain.scripthash.get_history') {
        this.asked++;
        if (this.out++ === 0) this.waves++;
        this.most = Math.max(this.most, this.out);
        await work(params[0] as string);
        this.out--;
        const list = this.history(params[0] as string);
        const failure = this.fails.get(params[0] as string);
        if (failure) throw new Error(failure);
        return list;
      }
      if (method === 'blockchain.transaction.get') {
        this.txMost = Math.max(this.txMost, ++this.txOut);
        if (this.txMs) await new Promise((r) => setTimeout(r, this.txMs));
        this.txOut--;
        return this.all.get(params[0] as string)?.raw;
      }
      throw new Error(`unexpected ${method}`);
    };
    return {
      connect: async () => {
        if (this.down) throw new Error('down');
      },
      isConnected: () => true,
      endpoint: () => 'wss://fake',
      close: () => {},
      request,
    } as unknown as ElectrumClient;
  }
}
