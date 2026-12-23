// The addresses of one words wallet that the alerts watch while the app is
// closed (services/alerts): public keys and a server's answers, no secret.
//
// Per chain, up to the highest used address and the gap's unused ones after it,
// and never fewer than the wallet itself lists. The receive chain always; the
// change and legacy chains where used. The change chain is part of the account:
// left out, what the wallet sends itself would look like money received.

import type { AddressCounts } from './keys';
import type { ElectrumWalletDataProvider } from './electrumProvider';
import { hasHistory } from './electrumProvider';
import { walkGap } from './gapWalk';

/** One chain of an account, by index: keys.ts publicChain. */
export type PublicChain = (index: number) => { address: string; publicKey: Uint8Array };

export interface WordsChains {
  receive: PublicChain;
  change: PublicChain;
  /** On a chain whose wallets of the same words also used BIP-44 addresses. */
  legacy?: { receive: PublicChain; change: PublicChain };
}

export interface WatchedAddresses {
  addresses: string[];
  /** Hashes of the other scripts that pay these (block rewards paid to a bare key). */
  rewardScripthashes: string[];
  /** Every read was answered. False: ask again later. */
  complete: boolean;
}

export async function walkWatched(
  chains: WordsChains,
  /** How many addresses of each chain the wallet lists, as its entry keeps them. */
  listed: { receive: number; change: number; legacy?: AddressCounts },
  provider: ElectrumWalletDataProvider,
  limits: { gap: number; max: number; failures: number },
  stopped: () => boolean,
): Promise<WatchedAddresses> {
  const addresses: string[] = [];
  let complete = true;
  let cut = false;

  const derive = (chain: PublicChain, index: number) => {
    const { address, publicKey } = chain(index);
    provider.registerPubkey(address, publicKey);
    return address;
  };

  /** Walks one chain and takes its addresses. True when it has history. */
  const take = async (chain: PublicChain, count: number, always: boolean): Promise<boolean> => {
    let highest = -1;
    // A server that gave up on one chain is not asked for the next.
    if (!cut) {
      const walk = await walkGap(
        async (index) => {
          const address = derive(chain, index);
          try {
            return await hasHistory(() => provider.getAddressHistory(address));
          } catch {
            complete = false;
            return null;
          }
        },
        { gap: limits.gap, last: limits.max - 1, failures: limits.failures, stopped },
      );
      highest = walk.highestUsedIndex;
      cut = walk.cut;
    }
    const window = always || highest >= 0 ? highest + 1 + limits.gap : 0;
    for (let index = 0; index < Math.min(Math.max(window, count), limits.max); index++) addresses.push(derive(chain, index));
    return highest >= 0;
  };

  await take(chains.receive, listed.receive, true);
  await take(chains.change, listed.change, false);
  if (chains.legacy) {
    const used = await take(chains.legacy.receive, listed.legacy?.receive ?? 0, false);
    // As the scan: the legacy change chain is read only behind a used receive one.
    if (used) await take(chains.legacy.change, listed.legacy?.change ?? 0, false);
    else for (let index = 0; index < Math.min(listed.legacy?.change ?? 0, limits.max); index++) addresses.push(derive(chains.legacy.change, index));
  }
  return {
    addresses,
    rewardScripthashes: addresses.flatMap((a) => provider.extraScripthashes(a)),
    complete: complete && !cut,
  };
}
