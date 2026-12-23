// Which Evrmore addresses belong to the words of the open Base account, and the Base address of
// each one's key. SATORI's airdrop on Base gave each Evrmore address its own allotment, on that
// address's own key, so all of them are looked at and not only the first.
//
// No key is seen here: LiveWalletService derives them, and hands over what is public.

import { bytesToHex } from '@noble/hashes/utils';
import type { ChainId } from './chainParams';
import { networkFor } from './chainParams';
import { walletFamily } from './engine';
import type { EvrmoreAddressAsEvm } from './evm';
import { addressToHash160 } from './keys';
import type { WalletEntry } from './liveWallet';

/** One Evrmore address of the words: the path of its key, and that key's address on Base. */
export interface SatoriEvrKey {
  path: string;
  address: string;
}

/** The Evrmore addresses of the words, as far as they are known. */
export interface SatoriEvrKeys {
  keys: SatoriEvrKey[];
  /** The ids of their Evrmore wallets that still owe their scan (widerScanned false): not every
   *  address of theirs is known yet, so `keys` may not be all of them. */
  unscanned: string[];
}

export interface EvrmoreChain {
  account: number;
  change: 0 | 1;
}

/** Keys derived in one go. A phone's screen waits for a slice, never for the whole. */
const SLICE = 10;

const isEvrmoreWords = (w: WalletEntry) =>
  walletFamily(w) === 'utxo' && (w.kind ?? 'seed') === 'seed' && networkFor(w.network as ChainId).chainId === 'evrmore-mainnet';

function paysTo(address: string | undefined, pubKeyHash: string): boolean {
  try {
    return !!address && bytesToHex(addressToHash160(address).hash) === pubKeyHash;
  } catch {
    return false;
  }
}

/**
 * Every Evrmore address the records of these words cover, receive and change, and always the one
 * at `hdIndex`, the open account's own.
 *
 * A record is of these words when its first address pays to the key THEY have at its account. A
 * Base account and an Evrmore wallet of the same words share no other mark (their seed groups are
 * different), and a BIP39 passphrase makes other words of the same ones.
 *
 * `known` holds what is derived already, by chain, and grows. `derive` is refused once the wallet
 * is no longer the open one.
 */
export async function evrmoreAddressesOfWords(
  wallets: readonly WalletEntry[],
  hdIndex: number,
  known: Map<string, EvrmoreAddressAsEvm[]>,
  derive: (chain: EvrmoreChain, from: number, count: number) => EvrmoreAddressAsEvm[],
): Promise<SatoriEvrKeys> {
  const upTo = async (chain: EvrmoreChain, count: number): Promise<EvrmoreAddressAsEvm[]> => {
    const name = `${chain.account}/${chain.change}`;
    const held = known.get(name) ?? [];
    known.set(name, held);
    while (held.length < count) {
      held.push(...derive(chain, held.length, Math.min(SLICE, count - held.length)));
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    return held.slice(0, count);
  };

  const found = new Map<string, SatoriEvrKey>();
  const add = ({ path, address }: EvrmoreAddressAsEvm) => found.set(path, { path, address });
  const [own] = known.get('0/0')?.slice(hdIndex, hdIndex + 1) ?? [];
  add(own ?? derive({ account: 0, change: 0 }, hdIndex, 1)[0]);
  const unscanned: string[] = [];
  for (const wallet of wallets.filter(isEvrmoreWords)) {
    const account = wallet.account ?? 0;
    const [primary] = await upTo({ account, change: 0 }, 1);
    if (!paysTo(wallet.address, primary.pubKeyHash)) continue;
    if (wallet.widerScanned === false) unscanned.push(wallet.id);
    (await upTo({ account, change: 0 }, Math.max(1, wallet.addressCount ?? 1))).forEach(add);
    (await upTo({ account, change: 1 }, wallet.changeCount ?? 0)).forEach(add);
  }
  return { keys: [...found.values()], unscanned };
}
