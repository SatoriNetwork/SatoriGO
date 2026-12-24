// What removing a wallet leaves in the Android app's Satori tab. The tab is the site, and what the site
// was given is in its own storage, which the app does not clear: a clear would take the wallets made
// inside the site with it. So the question before a removal says what stays.

import { useEffect, useState } from 'react';
import { EVM_APPROVED_ORIGINS_KEY, type EvmApprovedEntry } from '../../background/evmApprovals';
import { SATORI_ORIGIN } from '../../services/satoriOrigin';
import { getStorage } from '../../services/storage';
import { satoriSiteTab } from './SatoriSite';

const KEEPS =
  "The Satori tab goes on listing this wallet and keeps the keys Satori made from it, which can spend ETH you sent to Satori's own address but none of this wallet's money.";

/** The sentence to put after the question, with its space, where the tab is connected to this very
 *  wallet; '' for any other, and in a build with no such tab. */
export function useTabKeeps(walletId: string | undefined): string {
  const [connected, setConnected] = useState<string>();
  useEffect(() => {
    if (!satoriSiteTab || !walletId) return;
    void getStorage()
      .get<EvmApprovedEntry[]>(EVM_APPROVED_ORIGINS_KEY)
      .then((list) => {
        const to = Array.isArray(list) ? list.find((e) => e?.origin === SATORI_ORIGIN)?.walletId : undefined;
        setConnected(to);
      });
  }, [walletId]);
  return walletId && connected === walletId ? ` ${KEEPS}` : '';
}
