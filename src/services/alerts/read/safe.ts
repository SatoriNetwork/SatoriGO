// A shared wallet (Safe) on an EVM chain: of the payments Safe's service lists for it, those that wait for this
// wallet's signature. The service only says where to look: owners, threshold and number are the chain's, and a
// signature counts once it verifies or the chain says the owner approved.
//
// One counts when the screen would offer Sign for it, the wallet is an owner that has not signed, it still needs
// signatures and another owner has signed it (anyone can be named an owner, only an owner can sign).

import { loadEvmModules } from '../../chain/engine';
import type { EvmRpcClient } from '../../chain/evm/rpc';
import type { waitingOnSafe } from '../../chain/evm/safeService';
import { safeSignable } from '../../chain/safeSignable';
import { untold, type AccountState } from '../rule';
import type { WatchAccount } from '../watch';
import type { Read, ReadContext } from './types';

export type SafeList = Awaited<ReturnType<typeof waitingOnSafe>>;

export async function readSafeWallet(
  account: WatchAccount,
  state: AccountState | undefined,
  rpc: EvmRpcClient,
  /** Safe's service takes few questions: every one goes through this, which counts it. */
  ask: (send: () => Promise<SafeList>) => Promise<SafeList>,
  ctx: ReadContext,
): Promise<Read> {
  const evm = await loadEvmModules();
  if (!evm) throw new Error('this build has no such EVM chain');
  const { owner, answered = [] } = account.safe!;
  // The chain first: with no answer from it, Safe is not asked.
  const safe = await ctx.first(evm.readSafe(rpc, account.addresses[0]));
  if (typeof safe === 'string') throw new Error(safe);
  const listed = await ask(() => evm.waitingOnSafe(account.chain, safe.address));
  if (!listed.ok) throw new Error(listed.why);

  const me = safe.owners.find((o) => o.toLowerCase() === owner.toLowerCase());
  const byId = new Map(listed.waiting.map((p) => [p.hash, p]));
  const here = new Set(answered.map((hash) => hash.toLowerCase()));
  const ids: string[] = [];
  for (const id of me ? untold(state, [...byId.keys()]) : []) {
    const { tx, signatures } = byId.get(id)!;
    if (here.has(id) || tx.nonce < safe.nonce || !safeSignable(safe.version, evm.describeSafeTx(safe.address, tx))) continue;
    const signed = (await evm.safeSignatures(rpc, safe, tx, signatures)).map((s) => s.owner);
    // `signed` does not hold this owner, so any one in it is another.
    if (signed.includes(me!) || signed.length === 0 || signed.length >= safe.threshold) continue;
    ids.push(id);
  }
  return { reading: { kind: 'waiting', ids }, words: { chainName: rpc.chain.displayName, coin: rpc.chain.nativeTicker } };
}
