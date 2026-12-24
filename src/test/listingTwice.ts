// For some seconds after a block an Evrmore server has a new coin in the block and still among what waits, and its list
// of unspent outputs names it both times: with its height, then with 0.
import type { ElectrumClient } from '../services/chain/electrumTypes';

/** The server behind `client` as it is in those seconds, for every coin it has in a block. */
export function listingTwice<C extends ElectrumClient>(client: C): C {
  return {
    ...client,
    request: async (method: string, params?: unknown[]) => {
      const result = await client.request(method, params);
      if (method !== 'blockchain.scripthash.listunspent') return result;
      return (result as { height: number }[]).flatMap((c) => (c.height > 0 ? [c, { ...c, height: 0 }] : [c]));
    },
  };
}
