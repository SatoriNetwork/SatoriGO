// Home's one line about another of the old app's wallets that was used (services/magicUsed.ts). The move
// lands a person on one Evrmore wallet, whose home shows that wallet alone. The line points to the other
// and says no amount, as history is not a balance. A wallet that has been opened, by any way, is not told
// of again.

import { useEffect, useState } from 'react';
import { EVRMORE_MAINNET, networkFor, RAVENCOIN_MAINNET } from '../../services/chain/chainParams';
import type { LiveNetworkId, WalletSummary } from '../../services/chain/liveWallet';
import { withoutChainTag } from '../../services/chain/siblings';
import { forgetMagicUsed, lookUpMagicUsed, magicUsedFound } from '../../services/magicUsed';
import { sameSeed, useLiveStore, walletsOnChain } from '../../store/liveStore';
import { useNav } from './LiveNav';
import { apartFromNamesake } from './walletGroups';

/** One look-up for a run of the app, however often home is shown. */
let lookUp: Promise<void> | null = null;

export function resetMagicUsedLineForTests(): void {
  lookUp = null;
}

export function MagicUsedLine() {
  const wallets = useLiveStore((s) => s.wallets);
  const activeWalletId = useLiveStore((s) => s.activeWalletId);
  const switchWallet = useLiveStore((s) => s.switchWallet);
  const { tab, openTab } = useNav();
  const [found, setFound] = useState<WalletSummary[]>([]);

  useEffect(() => {
    let left = false;
    const read = () =>
      magicUsedFound(wallets).then((now) => {
        if (!left) setFound(now);
      });
    // The wallet home shows is opened, whether or not a server has answered for it.
    const opened = activeWalletId ? forgetMagicUsed(activeWalletId) : Promise.resolve();
    // After it: the wallet on screen is not asked about.
    lookUp ??= opened.then(lookUpMagicUsed);
    // What an earlier run found is said at once, the rest when the servers have answered.
    void opened.then(read);
    void lookUp.then(read);
    return () => {
      left = true;
    };
  }, [wallets, activeWalletId]);

  const evrmore = walletsOnChain(wallets, EVRMORE_MAINNET.chainId);
  // `found` is read after the screen has changed: it can still hold the wallet now on it.
  const there = evrmore.some((w) => w.id === activeWalletId) ? found.find((w) => w.id !== activeWalletId) : undefined;
  if (!there) return null;
  const chain = networkFor(there.network as LiveNetworkId).displayName;
  // A Ravencoin wallet is called by the name its Evrmore one has now.
  const onEvrmore = evrmore.find((w) => w.id === there.id) ?? evrmore.find((w) => sameSeed(wallets, there, w));
  const named = onEvrmore ?? { ...there, name: withoutChainTag(there.name, [RAVENCOIN_MAINNET.displayName]) };

  const open = () => {
    // As the list of wallets does: a wallet switched to is shown on its own tab.
    if (tab !== 'assets') openTab('assets');
    void switchWallet(there.id);
  };

  return (
    <div className="banner info" style={{ marginBottom: 10 }} data-testid="live-used-too">
      <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
        {named.name}
        {apartFromNamesake(named, evrmore)} was used on {chain} too.
      </span>
      <button type="button" className="btn btn-sm btn-secondary" style={{ flexShrink: 0 }} onClick={open}>
        Open
      </button>
    </div>
  );
}
