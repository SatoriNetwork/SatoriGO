// NEB as the STORE and the UI see it (docs/design/neb-engine.md section 10 and
// section 11). One fixed row, the same shape as taoChain.ts: plain data,
// no build flag, no async loader.

/** The chain id used everywhere a NEB row is addressed: the switcher, the
 *  picker, and WalletEntry.network on a NEB WalletEntry (engine.ts NEB_NETWORK,
 *  duplicated here as a literal so this file needs no import from engine.ts). */
export const NEB_TARGET = 'neb:mainnet' as const;
export type NebChainTarget = typeof NEB_TARGET;

export function isNebChainTarget(id: string | null | undefined): id is NebChainTarget {
  return id === NEB_TARGET;
}

export interface NebChainInfo {
  key: 'neb';
  displayName: 'NEB';
  nativeTicker: 'NEB';
  nativeDecimals: 8;
  /** The project's own site, shown under the name in the chain switcher. */
  homepage: string;
  /** '{txid}' replaced with the transaction id. null while no explorer is
   *  confirmed (design section 10): rows link nowhere, the txid can be copied. */
  explorerTxUrl: string | null;
  /** Gateway node-set names this build can pick from. */
  nodeSets: readonly string[];
  defaultNodeSet: string;
  /** A three-week-old chain: the thin/new-chain caution applies. */
  young: true;
  /** The "New" chip in the switcher. */
  recentlyAdded: true;
}

export const NEB_HOMEPAGE = 'https://neuralenginebyte.org';

export const NEB_CHAIN: NebChainInfo = {
  key: 'neb',
  displayName: 'NEB',
  nativeTicker: 'NEB',
  nativeDecimals: 8,
  homepage: NEB_HOMEPAGE,
  explorerTxUrl: null,
  nodeSets: ['main'],
  defaultNodeSet: 'main',
  young: true,
  recentlyAdded: true,
};

/** Explorer link for a transaction, or null while there is no confirmed
 *  explorer (the UI then shows the txid as copyable text only). */
export function nebExplorerTxUrl(txid: string): string | null {
  const template = NEB_CHAIN.explorerTxUrl;
  return template ? template.replace('{txid}', txid) : null;
}
