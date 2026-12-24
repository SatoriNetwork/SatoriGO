// The Electrum servers and the price feed of a test: a client that is connected from the first, what a server answers
// for the coins it holds, and no prices. A test's vi.mock takes these by `await import`, since it runs before the
// file's own imports. What a test's server does besides (a read that fails, waits or is counted) is written in that
// test's `request`, before it hands the rest to `served`.

/** The history of a script hash that was used and has no coin to show. */
export const seen = () => [{ tx_hash: 'a'.repeat(64), height: 1 }];

/** A coin on a script hash: of the chain's own money, or of the asset named. */
export interface ServedCoin {
  tx_hash: string;
  tx_pos: number;
  height: number;
  value: number;
  asset?: string;
}

/** A client whose server answers by `request`. */
export function scriptedClient(
  request: (method: string, params?: unknown[]) => Promise<unknown>,
  setPoolChain: (chainId: string) => void = () => {},
) {
  return { connect: async () => {}, isConnected: () => true, endpoint: () => 'wss://fake', close: () => {}, setPoolChain, request };
}

/**
 * What a server answers when the script hash asked about holds `coins`, and it has the transactions `raws`.
 * A method it does not know is thrown back.
 */
export function served(method: string, params: unknown[], coins: ServedCoin[] = [], raws?: Map<string, string>): unknown {
  const [key, asset] = params as [string, string | true | undefined];
  // The coins of the asset named; with no name, the chain's own.
  const of = coins.filter((c) => c.asset === (typeof asset === 'string' ? asset : undefined));
  if (method === 'blockchain.scripthash.get_history') return coins.map((c) => ({ tx_hash: c.tx_hash, height: c.height }));
  if (method === 'blockchain.scripthash.get_balance') return { confirmed: of.reduce((n, c) => n + c.value, 0), unconfirmed: 0 };
  // Asked with `true` the server lists the assets too.
  if (method === 'blockchain.scripthash.listunspent') return asset === true ? coins : of;
  if (method === 'blockchain.transaction.get' && raws) return raws.get(key);
  if (method === 'blockchain.estimatefee') return 0.0001;
  throw new Error(`unexpected ${method}`);
}

/** The prices module with a feed that gives none, for the test's vi.mock of services/prices. */
export const withNoPrices = (prices: object) => ({ ...prices, fetchPrices: async () => ({ changes24h: {}, fetchedAt: 0 }) });
