// Asking for the verdicts of the tokens not judged yet, for the store's two lists: those the person
// added and those the wallet found. A list with one left unjudged is asked about at every refresh.

import type { loadEvmModules } from '../services/chain/engine';
import type { TokenTrustChain } from '../services/chain/evm/tokenTrust';

/** Lists a pass is out on, by their storage key. */
const underWay = new Set<string>();

/** The verdicts that can be had for `pending`, asked four at a time and by lowercased address. The
 *  pass ends at the first four that bring none: the host is down, and the rest are asked at a later
 *  refresh. Null when a pass over this list is out already, or once `current` says another account
 *  or chain is open. */
export async function judgeTokens(
  evm: NonNullable<Awaited<ReturnType<typeof loadEvmModules>>>,
  chain: TokenTrustChain,
  list: string,
  pending: readonly { address: string }[],
  current: () => boolean,
): Promise<Map<string, { trusted: boolean; logo?: string }> | null> {
  if (underWay.has(list)) return null;
  underWay.add(list);
  try {
    // One token-list read for the whole pass.
    const lookup = await evm.openTokenListLookup(chain);
    if (!current()) return null;
    const verdicts = new Map<string, { trusted: boolean; logo?: string }>();
    for (let i = 0; i < pending.length; i += 4) {
      const got = await Promise.all(
        pending.slice(i, i + 4).map(async (t) => [t.address.toLowerCase(), await evm.probeTokenTrust(chain, t.address, lookup)] as const),
      );
      if (!current()) return null;
      // An undefined verdict is NOT recorded: the question could not be answered, so it is asked
      // again next time.
      for (const [address, v] of got) if (v.trusted !== undefined) verdicts.set(address, { trusted: v.trusted, logo: v.logo });
      if (got.every(([, v]) => v.trusted === undefined)) break;
    }
    return verdicts;
  } finally {
    underWay.delete(list);
  }
}
