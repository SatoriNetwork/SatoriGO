// Home's one line about what the old wallet left on Ravencoin (services/magicRavencoin.ts). The move
// lands a person on Evrmore, whose home lists its own wallets alone. The line points to the wallet and says
// no amount, as history is not a balance. A wallet that has been opened, by any way, is not told of again.

import { useEffect, useState } from 'react';
import { EVRMORE_MAINNET, RAVENCOIN_MAINNET } from '../../services/chain/chainParams';
import type { WalletSummary } from '../../services/chain/liveWallet';
import { withoutChainTag } from '../../services/chain/siblings';
import { forgetMagicRavencoin, lookUpMagicRavencoin, magicRavencoinFound } from '../../services/magicRavencoin';
import { sameSeed, useLiveStore, walletsOnChain } from '../../store/liveStore';
import { useNav } from './LiveNav';

/** One look-up for a run of the app, however often home is shown. */
let lookUp: Promise<void> | null = null;

export function resetMagicRavencoinLineForTests(): void {
  lookUp = null;
}

export function MagicRavencoinLine() {
  const wallets = useLiveStore((s) => s.wallets);
  const activeWalletId = useLiveStore((s) => s.activeWalletId);
  const switchWallet = useLiveStore((s) => s.switchWallet);
  const { tab, openTab } = useNav();
  const [found, setFound] = useState<WalletSummary[]>([]);
  const onRavencoin = walletsOnChain(wallets, RAVENCOIN_MAINNET.chainId).some((w) => w.id === activeWalletId);

  useEffect(() => {
    let left = false;
    const read = () =>
      magicRavencoinFound(wallets).then((now) => {
        if (!left) setFound(now);
      });
    lookUp ??= lookUpMagicRavencoin();
    // Home with a Ravencoin wallet on it is that wallet opened, whether or not a server has answered for it.
    const opened = onRavencoin && activeWalletId ? forgetMagicRavencoin(activeWalletId) : Promise.resolve();
    // What an earlier run found is said at once, the rest when the servers have answered.
    void opened.then(read);
    void lookUp.then(read);
    return () => {
      left = true;
    };
  }, [wallets, activeWalletId, onRavencoin]);

  const there = onRavencoin ? undefined : found[0];
  if (!there) return null;
  const here = walletsOnChain(wallets, EVRMORE_MAINNET.chainId).find((w) => sameSeed(wallets, there, w));
  const name = here?.name ?? withoutChainTag(there.name, [RAVENCOIN_MAINNET.displayName]);

  const open = () => {
    // As the list of wallets does: a wallet switched to is shown on its own tab.
    if (tab !== 'assets') openTab('assets');
    void switchWallet(there.id);
  };

  return (
    <div className="banner info" style={{ marginBottom: 10 }} data-testid="live-ravencoin-too">
      <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
        {name} was used on {RAVENCOIN_MAINNET.displayName} too.
      </span>
      <button type="button" className="btn btn-sm btn-secondary" style={{ flexShrink: 0 }} onClick={open}>
        Open
      </button>
    </div>
  );
}
