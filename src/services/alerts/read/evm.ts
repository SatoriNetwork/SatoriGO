// EVM chains: the balances in one batch, as the wallet reads them; only when one
// moved is the chain's history source asked, which names each payment. A rise it
// never names (a transfer made inside a contract) is told as a difference. What
// a transaction the person sent themselves brings back (a swap, a claim) is not
// money received.

import { loadEvmModules } from '../../chain/engine';
import type { EtherscanIndexer } from '../../chain/evm/indexer/etherscan';
import type { EvmRpcClient } from '../../chain/evm/rpc';
import { needsHistory, type AccountState, type Balance, type BalancesReading, type Incoming } from '../rule';
import type { WatchAccount, WatchToken } from '../watch';
import type { Read, ReadContext } from './types';

export interface EvmSource {
  chain: { displayName: string; nativeTicker: string; nativeDecimals: number; defaultTokens?: readonly Partial<WatchToken>[] };
  rpc: Pick<EvmRpcClient, 'batch'>;
  indexer: Pick<EtherscanIndexer, 'listTransactions' | 'listTokenTransfers'> | null;
}

/** Runs a rise waits to be named before it is told as a difference. */
const PATIENCE = 3;
/** Blocks under the last look the history is asked from. */
const HISTORY_BACK = 2000;
/** From a history refused for speed to its second and last ask. */
const HISTORY_WAIT_MS = 2_000;

/** The history is asked only of an account whose balance moved, and without it a payment waits `PATIENCE` looks to be
 *  told: where it is refused for speed it is asked once more, while the account has time. Once is enough: on five of
 *  the six networks it goes by the node's route, where rpc.ts has already tried it three times. */
async function unhurried<T>(deadline: number, ask: () => Promise<T>): Promise<T> {
  try {
    return await ask();
  } catch (err) {
    if ((err as { reason?: string }).reason !== 'rate-limited' || Date.now() + HISTORY_WAIT_MS >= deadline) throw err;
    await new Promise((done) => setTimeout(done, HISTORY_WAIT_MS));
    return ask();
  }
}

export async function readEvm(account: WatchAccount, state: AccountState | undefined, source: EvmSource, ctx: ReadContext): Promise<Read> {
  const evm = await loadEvmModules();
  if (!evm) throw new Error('this build has no such EVM chain');
  const { decodeUint256, encodeBalanceOf, fromQuantity } = evm;
  const { chain, rpc, indexer } = source;
  const me = account.addresses[0].toLowerCase();
  const tokens = new Map<string, WatchToken>();
  // A default token with no decimals on record cannot be written as an amount.
  const defaults = (chain.defaultTokens ?? []).filter((t): t is WatchToken => !!t.address && !!t.symbol && t.decimals !== undefined);
  for (const t of [...defaults, ...(account.tokens ?? [])]) {
    if (/^0x[0-9a-fA-F]{40}$/.test(t.address)) tokens.set(t.address.toLowerCase(), t);
  }
  const list = [...tokens.values()];
  const answers = await ctx.first(
    rpc.batch([
      { method: 'eth_blockNumber' },
      { method: 'eth_getBalance', params: [account.addresses[0], 'latest'] },
      ...list.map((t) => ({ method: 'eth_call', params: [{ to: t.address, data: encodeBalanceOf(account.addresses[0]) }, 'latest'] })),
    ]),
  );
  const [head, native] = answers;
  if (!head?.ok || !native?.ok) throw new Error('the node did not answer');
  const block = Number(fromQuantity(head.result));
  if (!Number.isSafeInteger(block) || block <= 0) throw new Error('the node gave no height');

  const balances: Balance[] = [{ asset: '', base: fromQuantity(native.result), decimals: chain.nativeDecimals }];
  list.forEach((t, i) => {
    const answer = answers[i + 2];
    if (!answer?.ok) return;
    try {
      balances.push({ asset: t.address.toLowerCase(), base: decodeUint256(answer.result as string), decimals: t.decimals });
    } catch {
      // No answer for this token: what was known of it stays.
    }
  });

  const reading: BalancesReading = { kind: 'balances', block, balances, patience: indexer ? PATIENCE : 0 };
  if (indexer && state?.kind === 'balances' && needsHistory(state, reading)) {
    try {
      const since = { sinceBlock: BigInt(Math.max(state.floor, state.block - HISTORY_BACK)) };
      const txs = await unhurried(ctx.deadline, () => indexer.listTransactions(account.addresses[0], since));
      const moves = await unhurried(ctx.deadline, () => indexer.listTokenTransfers(account.addresses[0], since));
      const sent = txs.filter((t) => t.from.toLowerCase() === me);
      const own = new Set(sent.map((t) => t.hash.toLowerCase()));
      const rows = new Map<string, Incoming>();
      const add = (id: string, asset: string, base: bigint, height: bigint) => {
        const key = `${id}:${asset}`;
        const row: Incoming = { id, asset, base: (rows.get(key)?.base ?? 0n) + base, height: Number(height) };
        if (own.has(id.toLowerCase())) row.own = true;
        rows.set(key, row);
      };
      const toMe = (row: { from: string; to: string | null }) => row.to?.toLowerCase() === me && row.from.toLowerCase() !== me;
      for (const t of txs) if (toMe(t) && !t.isError && t.value > 0n) add(t.hash, '', t.value, t.blockNumber);
      for (const m of moves) {
        const asset = m.contractAddress.toLowerCase();
        if (toMe(m) && tokens.has(asset) && m.value > 0n) add(m.hash, asset, m.value, m.blockNumber);
      }
      reading.incoming = [...rows.values()];
      reading.calls = sent.filter((t) => !t.isError && t.value === 0n).map((t) => ({ id: t.hash, height: Number(t.blockNumber) }));
    } catch {
      // The history source is down: the rise is still told, as a difference.
    }
  }
  const words = { chainName: chain.displayName, coin: chain.nativeTicker, tokens: defaults };
  return { reading, words };
}
