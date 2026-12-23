// Home's one line about SATORI that lies on Base for the Evrmore addresses of the words (services/magicUsed.ts).
// The move lands a person on their Evrmore wallet, where less SATORI can show than they had, and nothing
// else there tells them to look on Base. It says no amount: the sum stands on Rewards, where its button
// leads. Gone once Rewards has shown it (SatoriOnEvrmore), and not while an Evrmore wallet of the words
// still owes its scan.

import { useEffect, useState } from 'react';
import { EVRMORE_MAINNET } from '../../services/chain/chainParams';
import { walletFamily } from '../../services/chain/engine';
import { lookUpMagicSatori, magicSatoriOf, type MagicSatori } from '../../services/magicUsed';
import { evmChainTarget } from '../../store/evmChains';
import { activeChainTarget, useLiveStore, walletOnChain, walletsOnChain } from '../../store/liveStore';
import { openAddChain } from './ChainSwitcher';
import { useNav } from './LiveNav';

const BASE = evmChainTarget('base');

/** One look-up for each wallet in a run of the app, however often its home is shown. */
const lookUps = new Map<string, Promise<void>>();

export function resetMagicSatoriLineForTests(): void {
  lookUps.clear();
}

export function MagicSatoriLine({ onRewards }: { onRewards?(): void }) {
  const wallets = useLiveStore((s) => s.wallets);
  const activeWalletId = useLiveStore((s) => s.activeWalletId);
  const address = useLiveStore((s) => s.address);
  const allotments = useLiveStore((s) => s.satoriRewards.allotments);
  // A change of chain within an account shows nothing else of its own.
  useLiveStore((s) => s.evm.activeChainKey);
  // Home's own first sync is over, and the scan it owes: until then not every used address is known.
  const synced = useLiveStore(
    (s) => s.lastSyncAt !== null && s.syncing !== 'initial' && !s.addressScan.scanning && s.addressScan.owed === undefined,
  );
  const { tab, openTab } = useNav();
  const [kept, setKept] = useState<(MagicSatori & { walletId: string }) | null>(null);
  const [error, setError] = useState('');

  const active = wallets.find((w) => w.id === activeWalletId);
  const onEvrmore = walletsOnChain(wallets, EVRMORE_MAINNET.chainId).some((w) => w.id === activeWalletId);
  const onBase = activeChainTarget() === BASE;

  // What See it said of one wallet is not said of the next.
  useEffect(() => setError(''), [activeWalletId]);

  useEffect(() => {
    if (!active || !(onEvrmore || onBase)) return undefined;
    let left = false;
    const read = async () => {
      const found = await magicSatoriOf(active);
      if (!left) setKept(found && { ...found, walletId: active.id });
      return found;
    };
    void read().then((found) => {
      // On Base the account's own read of its allotments answers: nothing is asked here.
      if (!found || found.found || !onEvrmore || !synced) return;
      const lookUp = lookUps.get(active.id) ?? lookUpMagicSatori(active.id);
      lookUps.set(active.id, lookUp);
      void lookUp.then(read);
    });
    return () => {
      left = true;
    };
  }, [active, onEvrmore, onBase, synced]);

  // `kept` is read after the screen has changed: it can still be of the wallet left.
  if (!active || !kept || kept.walletId !== active.id || !(onEvrmore || onBase)) return null;
  const here = onBase && allotments?.mainAddress === address ? allotments : null;
  const whole = !!here && here.unread === 0 && here.unscanned.length === 0;
  const there = here?.places.some((p) => p.outcome === 'something') || (kept.found && !whole);
  if (!there) return null;

  /** The Base account of these words is opened, made first where there is none, and Rewards on it. */
  const open = async () => {
    setError('');
    if (onBase) return onRewards?.();
    const words = kept.base.toLowerCase();
    // By its address alone, never by a name: two sets of words can be named alike.
    const ofWords = () => useLiveStore.getState().wallets.filter((w) => walletFamily(w) === 'evm' && w.seedGroup === words);
    const rewards = () => {
      const { phase, activeWalletId: now } = useLiveStore.getState();
      if (phase === 'ready' && ofWords().some((w) => w.id === now) && activeChainTarget() === BASE) onRewards?.();
    };
    // As the list of wallets does: a wallet switched to is shown on its own tab.
    if (tab !== 'assets') openTab('assets');
    const { openWalletOnChain, enableChain, wallets: all } = useLiveStore.getState();
    const account = ofWords().sort((a, b) => (a.hdIndex ?? 0) - (b.hdIndex ?? 0))[0];
    if (account) {
      await openWalletOnChain(account.id, BASE);
    } else if (walletOnChain(all, BASE)) {
      // The words have no Base account, so this is another's, paired with this wallet by their one name
      // (sameSeed): enableChain would say this person has one, and the list of chains would open it.
      return setError('Another account already has this wallet’s name. Give this wallet another name, then tap See it.');
    } else {
      // A password of its own, or the app's key gone from this session: then it takes the password, and the
      // list of chains asks for it, as for any chain added.
      const own = !active.passwordless && !active.appProtected;
      const made = own ? null : await enableChain(BASE, '');
      if (!made || made.needsPassword) return openAddChain(BASE, rewards);
      if (!made.ok) return setError(made.error ?? '');
    }
    rewards();
  };

  return (
    <div className="banner info" style={{ marginBottom: 10 }} data-testid="live-satori-on-base">
      <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
        Some of your SATORI is waiting on Base.{error && ` ${error}`}
      </span>
      <button type="button" className="btn btn-sm btn-secondary" style={{ flexShrink: 0 }} onClick={() => void open()}>
        See it
      </button>
    </div>
  );
}
