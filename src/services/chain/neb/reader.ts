// Reads for a NEB account (the NEB engine design notes §7): the unspent
// outputs of the wallet's own lock, split into spendable and maturing, the tip
// they were judged against, and the lock state a send must see as `open`.
//
// Amounts are `bigint` base units from the first read (rpc.ts), never `number`.

import type { NebUtxo } from './builder';
import { NEB_COINBASE_MATURITY } from './fees';
import type { NebInfo, NebLockState, NebRpc } from './rpc';

export interface NebSnapshot {
  info: NebInfo;
  spendable: NebUtxo[];
  maturing: NebUtxo[];
  spendableTotal: bigint;
  maturingTotal: bigint;
  lock: NebLockState;
}

/**
 * §7: `spendable` = not coinbase, or coinbase with `tip - height + 1 >= 100`;
 * `maturing` = the younger coinbase outputs. An output of a lock type other
 * than 1 is in neither list (rpc.ts already drops them; this is the second
 * fence, the wallet only ever spends type 1).
 */
export function splitNebUtxos(utxos: readonly NebUtxo[], tipHeight: number): { spendable: NebUtxo[]; maturing: NebUtxo[] } {
  const spendable: NebUtxo[] = [];
  const maturing: NebUtxo[] = [];
  for (const u of utxos) {
    if (u.lockType !== 1) continue;
    if (!u.coinbase || tipHeight - u.height + 1 >= NEB_COINBASE_MATURITY) spendable.push(u);
    else maturing.push(u);
  }
  return { spendable, maturing };
}

function sum(utxos: readonly NebUtxo[]): bigint {
  let t = 0n;
  for (const u of utxos) t += u.amount;
  return t;
}

/** Tip, outputs and lock state of `lockHex`, read together. Any failure
 *  rejects (a NebRpcError from rpc.ts): no partial snapshot. */
export async function readNebAccount(rpc: NebRpc, lockHex: string, signal?: AbortSignal): Promise<NebSnapshot> {
  const [info, utxos, lock] = await Promise.all([rpc.info(signal), rpc.utxos(lockHex, signal), rpc.lockState(lockHex)]);
  const { spendable, maturing } = splitNebUtxos(utxos, info.blocks);
  return { info, spendable, maturing, spendableTotal: sum(spendable), maturingTotal: sum(maturing), lock };
}
