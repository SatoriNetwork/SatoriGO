// Wallets of the same words on other chains: how one is named, and how two are
// known to be of the same words by their addresses alone.

import { bytesToHex } from '@noble/hashes/utils';
import { derivationPath, networkFor, type ChainId } from './chainParams';
import { walletFamily, type WalletFamily } from './engine';
import { addressToScript } from './keys';

const tag = (chain: string) => ` (${chain})`;

/** The words' wallet on another chain is named after them: "<name> (<chain>)". */
export const siblingName = (name: string, chain: string) => name + tag(chain);

/** `name` with that tag off again, for the first of `chains` it ends in (any
 *  case). A name that is nothing but the tag keeps it. */
export function withoutChainTag(name: string, chains: readonly string[]): string {
  for (const chain of chains) {
    const suffix = tag(chain);
    if (name.length > suffix.length && name.toLowerCase().endsWith(suffix.toLowerCase())) {
      return name.slice(0, name.length - suffix.length).trim();
    }
  }
  return name;
}

interface Addressed {
  kind: string;
  network: string;
  address: string;
  family?: WalletFamily;
  account?: number;
}

/** The path a wallet of words takes its first key from, on a chain of coins. */
function firstKeyPath(w: Addressed): string | null {
  if (walletFamily(w) !== 'utxo' || w.kind !== 'seed' || !w.address) return null;
  return derivationPath(networkFor(w.network as ChainId), w.account ?? 0, 0, 0);
}

/** Are these two wallets of the same words? Answered where their addresses can
 *  tell: two chains that take the first key from the same path (Evrmore and
 *  Ravencoin, both at coin type 175) give the same words the same key, so the
 *  two addresses pay to one key, or the words are not the same. null where they
 *  cannot tell: another path or account, a single key, no address kept. */
export function sameWordsByAddress(a: Addressed, b: Addressed): boolean | null {
  const path = firstKeyPath(a);
  if (path === null || path !== firstKeyPath(b)) return null;
  try {
    return bytesToHex(addressToScript(a.address)) === bytesToHex(addressToScript(b.address));
  } catch {
    return null;
  }
}
