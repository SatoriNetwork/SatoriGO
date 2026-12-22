// Bittensor: the balance alone. Its history lists only what was sent, so money
// received is the rise, one notice for all that came between two looks.

import { readTaoAccount } from '../../chain/substrate/reader';
import type { TaoRpc } from '../../chain/substrate/rpc';
import type { WatchAccount } from '../watch';
import type { Read, ReadContext } from './types';

export async function readTao(account: WatchAccount, rpc: TaoRpc, ctx: ReadContext): Promise<Read> {
  const now = await ctx.first(readTaoAccount(rpc, account.addresses[0], 0n, ctx.signal));
  if (!(now.finalizedNumber > 0)) throw new Error('the server gave no height');
  const base = now.info ? now.info.free + now.info.reserved : 0n;
  return {
    reading: { kind: 'balances', block: now.finalizedNumber, patience: 0, balances: [{ asset: '', base, decimals: 9 }] },
    words: { chainName: 'Bittensor', coin: 'TAO' },
  };
}
