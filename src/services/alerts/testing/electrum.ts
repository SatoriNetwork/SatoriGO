// A stand-in Electrum server for the tests: real serialized transactions, the
// answers the reader asks for, and nothing from the network.
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { buildTransferAssetScript } from '../../chain/assetScript';
import type { ElectrumClient } from '../../chain/electrumTypes';
import { addressToElectrumScripthash, addressToScript } from '../../chain/keys';
import { txid } from '../../chain/txBuilder';

export const le = (v: bigint, bytes: number) => Array.from({ length: bytes }, (_, i) => Number((v >> BigInt(8 * i)) & 0xffn));
export const hex = (b: number[]) => bytesToHex(Uint8Array.from(b));
type Out = { to: string; value: bigint } | { to: string; asset: string; value: bigint };
/** A real serialized transaction and its id. */
export function makeTx(from: { txid: string; vout: number }[], outs: Out[], salt = 0) {
  const inputs = from.map((f) => bytesToHex(hexToBytes(f.txid).reverse()) + hex(le(BigInt(f.vout), 4)) + '00ffffffff').join('');
  const outputs = outs
    .map((o) => {
      const script = 'asset' in o ? buildTransferAssetScript(o.to, o.asset, o.value) : addressToScript(o.to);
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
  down = false;
  refuses = new Set<string>();
  /** Addresses whose list fails for now, and with what. */
  fails = new Map<string, string>();
  /** Histories asked, the most out at once, and how many times they set out. */
  asked = 0;
  private out = 0;
  most = 0;
  waves = 0;
  historyMs = 0;
  broken: Record<string, unknown> = {};
  chain: { tx: Tx; height: number }[] = [];
  all = new Map<string, Tx>();
  add(tx: Tx, height = 0) {
    this.chain.push({ tx, height });
    this.all.set(tx.id, tx);
    return tx;
  }
  private touches(tx: Tx, hash: string): boolean {
    if (tx.outs.some((o) => addressToElectrumScripthash(o.to) === hash)) return true;
    return tx.from.some((f) => {
      const prev = this.all.get(f.txid)?.outs[f.vout];
      return prev !== undefined && addressToElectrumScripthash(prev.to) === hash;
    });
  }
  client(): ElectrumClient {
    const request = async (method: string, params: unknown[] = []) => {
      if (method in this.broken) return this.broken[method];
      if (method === 'blockchain.headers.subscribe') return { height: this.tip };
      if (method === 'blockchain.scripthash.get_history') {
        this.asked++;
        if (this.out++ === 0) this.waves++;
        this.most = Math.max(this.most, this.out);
        await new Promise((r) => setTimeout(r, this.historyMs));
        this.out--;
        if (this.refuses.has(params[0] as string)) throw new Error('Electrum error: history too large');
        const failure = this.fails.get(params[0] as string);
        if (failure) throw new Error(failure);
        return this.chain.filter((e) => this.touches(e.tx, params[0] as string)).map((e) => ({ tx_hash: e.tx.id, height: e.height }));
      }
      if (method === 'blockchain.transaction.get') return this.all.get(params[0] as string)?.raw;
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
