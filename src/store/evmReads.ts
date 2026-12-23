// Many reads of one EVM chain in ONE request, through Multicall3. Reads only: nothing is
// ever sent to it. A request for each read is what a shared RPC allowance cannot carry.

import type { loadEvmModules } from '../services/chain/engine';
import type { EvmRpcBatchResult, EvmRpcCall } from '../services/chain/evm/rpc';

type EvmMods = NonNullable<Awaited<ReturnType<typeof loadEvmModules>>>;

export const ethCall = (to: string, data: string): EvmRpcCall => ({ method: 'eth_call', params: [{ to, data }, 'latest'] });

/** The chain's own clock, in seconds: read beside what is judged by it. A phone's can be hours off. */
export const chainClock = (evm: EvmMods) => ({ to: evm.MULTICALL3, data: evm.SATORI_SWEEP_SELECTORS.getCurrentBlockTimestamp });

/** Each read's return data in order, or null for one that failed inside. Null for all of
 *  them when the node refused the request or its answer does not decode. What `batch`
 *  throws, a node out of reach, is the caller's. */
export async function readTogether(
  evm: EvmMods,
  batch: (calls: EvmRpcCall[]) => Promise<EvmRpcBatchResult[]>,
  reads: ReadonlyArray<{ to: string; data: string }>,
): Promise<Array<string | null> | null> {
  if (reads.length === 0) return [];
  const [entry] = await batch([ethCall(evm.MULTICALL3, evm.encodeAggregate3(reads))]);
  return entry?.ok ? decoded(entry.result, (result) => evm.decodeAggregate3(result, reads.length)) : null;
}

/** One answer decoded, or null when there is none or it does not decode. */
export function decoded<A, T>(answer: A | null | undefined, decode: (result: A) => T): T | null {
  if (answer === null || answer === undefined) return null;
  try {
    return decode(answer);
  } catch {
    return null;
  }
}
