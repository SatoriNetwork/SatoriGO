// Zcash: the watch addresses' confirmed transactions since the last look, through
// the wallet's own gateway client. Unconfirmed ones are left until mined: the
// mempool answer may carry no inputs, and then change would read as money received.

import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { decodeZcashAddress } from '../../chain/zcash/address';
import { p2pkhScriptHexOfPubkey, scriptSigPubkey } from '../../chain/zcash/reader';
import { ZCASH_HISTORY_FLOOR, ZCASH_TXS_SPAN, type ZcashRpc } from '../../chain/zcash/rpc';
import { pacedZcashRpc } from '../../chain/zcash/scan';
import { parseZcashTx, type ZcashParsedTx } from '../../chain/zcash/tx';
import { MARGIN, unknownTxids, type AccountState, type PaymentsReading, type ReadTx } from '../rule';
import type { WatchAccount } from '../watch';
import type { Read, ReadContext } from './types';

const PAGES = 50;
const displayTxid = (internal: Uint8Array) => bytesToHex(Uint8Array.from(internal).reverse());

export async function readZcash(account: WatchAccount, state: AccountState | undefined, rpc: ZcashRpc, ctx: ReadContext): Promise<Read> {
  const paced = pacedZcashRpc(rpc);
  const tip = (await ctx.first(rpc.info(ctx.signal))).height;
  if (!(tip > ZCASH_HISTORY_FLOOR)) throw new Error('the server gave no height');
  const mine = new Set(account.addresses.map((a) => bytesToHex(decodeZcashAddress(a).script)));
  const last = state?.kind === 'payments' ? Math.min(state.tip, tip) : tip;

  const txs = new Map<string, ReadTx>();
  const parsed = new Map<string, ZcashParsedTx>();
  for (const address of account.addresses) {
    let start = Math.max(ZCASH_HISTORY_FLOOR, last - MARGIN);
    for (let page = 0; start <= tip; page++) {
      if (page >= PAGES) throw new Error('the Zcash list did not end');
      const end = Math.min(tip, start + ZCASH_TXS_SPAN);
      const answer = await paced.txs(address, start, end, ctx.signal);
      for (const t of answer.txs) {
        let tx: ZcashParsedTx;
        try {
          tx = parseZcashTx(hexToBytes(t.hex));
        } catch {
          continue;
        }
        if (!/^[0-9a-f]{64}$/.test(tx.txid)) continue;
        parsed.set(tx.txid, tx);
        const row = txs.get(tx.txid) ?? { id: tx.txid, height: t.height, addresses: [] };
        row.addresses.push(address);
        txs.set(tx.txid, row);
      }
      start = answer.truncated && answer.resumeFrom !== null ? Math.max(answer.resumeFrom, start + 1) : end + 1;
    }
  }

  const gainOf = async (tx: ZcashParsedTx) => {
    let net = 0n;
    for (const o of tx.vout) if (mine.has(bytesToHex(o.script))) net += o.value;
    for (const i of tx.coinbase ? [] : tx.vin) {
      const pub = scriptSigPubkey(i.scriptSig);
      if (!pub || !mine.has(p2pkhScriptHexOfPubkey(pub))) continue;
      const answer = await rpc.tx(displayTxid(i.prevTxid), ctx.signal);
      if (!answer) throw new Error('a spent transaction was not found');
      net -= parseZcashTx(hexToBytes(answer.hex)).vout[i.prevIndex].value;
    }
    return net > 0n ? [{ asset: '', base: net, decimals: 8 }] : [];
  };

  const reading: PaymentsReading = { kind: 'payments', tip, addresses: account.addresses, txs: [...txs.values()] };
  for (const id of unknownTxids(state, reading)) {
    if (Date.now() > ctx.deadline) break;
    try {
      txs.get(id)!.gains = await gainOf(parsed.get(id)!);
    } catch {
      // Left without: it stays new and is read on a later run.
    }
  }
  return { reading, words: { chainName: 'Zcash', coin: 'ZEC' } };
}
