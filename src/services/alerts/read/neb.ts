// NEB: the gateway's history of the account, which says what each transaction
// received and sent in base units.

import { decodeNebAddress } from '../../chain/neb/address';
import type { NebHistoryEntry, NebRpc } from '../../chain/neb/rpc';
import { bytesToHex } from '@noble/hashes/utils';
import { unknownTxids, type AccountState, type PaymentsReading, type ReadTx } from '../rule';
import type { WatchAccount } from '../watch';
import type { Read, ReadContext } from './types';

const PAGES = 10;

function readTx(entry: NebHistoryEntry, address: string, pending: boolean): ReadTx {
  const tx: ReadTx = { id: entry.txid, height: pending ? 0 : (entry.height ?? 0), addresses: [address] };
  // A pending row the indexer has not finished may hide what was spent.
  if (pending && entry.complete === false) return tx;
  const net = entry.received - entry.sent;
  tx.gains = net > 0n ? [{ asset: '', base: net, decimals: 8 }] : [];
  return tx;
}

export async function readNeb(account: WatchAccount, state: AccountState | undefined, rpc: NebRpc, ctx: ReadContext): Promise<Read> {
  const address = account.addresses[0];
  const lock = bytesToHex(decodeNebAddress(address).lockData);
  let page = await ctx.first(rpc.history(lock, { limit: 100 }));
  const tip = page.tip.height;
  if (!(tip > 0)) throw new Error('the server gave no height');
  const txs = [...page.pending.map((e) => readTx(e, address, true)), ...page.entries.map((e) => readTx(e, address, false))];
  const reading: PaymentsReading = { kind: 'payments', tip, addresses: [address], txs };
  // More than a page since the last look: go back until a known one.
  for (let n = 1; state && page.next && n < PAGES && Date.now() < ctx.deadline; n++) {
    const older = page.entries.map((e) => readTx(e, address, false));
    if (unknownTxids(state, { ...reading, txs: older }).length < older.length) break;
    page = await rpc.history(lock, { limit: 100, before: page.next });
    txs.push(...page.entries.map((e) => readTx(e, address, false)));
  }
  return { reading, words: { chainName: 'NEB', coin: 'NEB' } };
}
