// Root of the wallet UI — renders the correct screen based on the store phase.
// Mounted directly by App.tsx once display settings + branding have loaded.

import { Suspense, lazy, useEffect, useState } from 'react';
import { useLiveStore, activeEvmChain, computeDisplayedAssets, stakingSupported, evmStakingSupported, nativeTickerFor } from '../../store/liveStore';
import { satoriRowIsOfficial } from '../../store/satoriRewards';
import { LiveOnboarding } from './LiveOnboarding';
import { LiveLock } from './LiveLock';
import { LiveAppLock } from './LiveAppLock';
import { LiveForceAppPassword } from './LiveForceAppPassword';
import { LiveHome } from './LiveHome';
import { LiveSwitching } from './LiveSwitching';
import { LiveReceive } from './LiveReceive';
import { LiveSend } from './LiveSend';
import { LiveSendEvm } from './LiveSendEvm';
import { LiveAssetDetail } from './LiveAssetDetail';
import { LiveSettings } from './LiveSettings';
import { LiveTxDetail } from './LiveTxDetail';
import { LiveAddressBook } from './LiveAddressBook';
import { LiveStaking } from './LiveStaking';
import { LiveRewards } from './LiveRewards';
import { LiveSwap } from './LiveSwap';
import { LiveStakeEvm } from './LiveStakeEvm';
import { LiveChainTools } from './LiveChainTools';
// The Zcash and Bittensor screens are STATIC imports: neither engine has a
// build flag (their design notes §13), so nothing about them is code-split.
import { LiveSendZcash } from './LiveSendZcash';
import { LiveReceiveZcash } from './LiveReceiveZcash';
import { LiveSendTao } from './LiveSendTao';
import { LiveReceiveTao } from './LiveReceiveTao';
import { LiveSendNeb } from './LiveSendNeb';
import { LiveReceiveNeb } from './LiveReceiveNeb';
import { NavProvider, type HomeTab, type NavSection } from './LiveNav';
import { useAlertTap } from './useAlertTap';
import type { AlertPlace } from '../../platform/types';
import { inFront, joinAlerts } from '../../services/alerts/app';
import { phoneLockGuards } from '../../services/phoneLock';

// THE MONERO SCREENS ARE LAZY, AND ONLY BEHIND THE FLAG. LiveSendMonero (via
// store/moneroSend.ts) and LiveReceiveMonero import VALUES from
// src/services/chain/monero/ (address validation, XMR formatting), which a
// package built without --monero must not contain (vite.config.ts fails the
// build if a monero/ module reaches a chunk). `__MONERO_ENABLED__` is a
// literal after vite's define, so in a flagless build each of these is the
// constant null and Rollup drops the dynamic import with the dead branch; in
// a --monero build they are code-split chunks loaded on first use, the same
// way the engine itself is (engine.ts loadMoneroModules). A null here can
// never be reached at runtime: without the engine the store's `monero.chain`
// is null, so no Monero wallet can be added and no Monero route is offered.
const LiveSendMonero = __MONERO_ENABLED__
  ? lazy(() => import('./LiveSendMonero').then((m) => ({ default: m.LiveSendMonero })))
  : null;
const LiveReceiveMonero = __MONERO_ENABLED__
  ? lazy(() => import('./LiveReceiveMonero').then((m) => ({ default: m.LiveReceiveMonero })))
  : null;
const LiveImportMonero = __MONERO_ENABLED__
  ? lazy(() => import('./LiveImportMonero').then((m) => ({ default: m.LiveImportMonero })))
  : null;

/** The one loading frame every lazy Monero screen shows while its chunk
 *  arrives (a few hundred ms on first use, instant afterwards). */
function LazyFrame() {
  return (
    <div className="app-frame" data-testid="live-lazy-screen">
      <div className="result-screen">
        <span className="spinner lg" style={{ color: 'var(--accent)' }} />
      </div>
    </div>
  );
}

// Discriminated subview. `receive`/`send` carry the asset they were opened from
// (when launched from an asset-detail screen) so Back returns to that detail
// instead of dead-ending; absent means they were opened from home.
type LiveSubView =
  | { name: 'home' }
  | { name: 'asset'; asset: string }
  | { name: 'receive'; asset?: string }
  | { name: 'send'; asset?: string }
  | { name: 'settings' }
  | { name: 'addressbook' }
  // `from` only decides where Back lands: the staking screen itself is one
  // screen on one route, reached from the asset detail and (on a chain with
  // native staking) from the Home action row.
  | { name: 'staking'; from?: 'home' }
  | { name: 'rewards'; from?: 'staking' | 'home' }
  | { name: 'swap' }
  // `open`: the tool a notice's tap names; `tap` tells one tap from the next, to open it again.
  | { name: 'tools'; open?: AlertPlace; tap?: number }
  | { name: 'tx'; txid: string }
  // "Import Monero wallet" (25 words plus a restore height), reached from
  // Settings > Wallets on a ready wallet; the first-run entry lives in
  // LiveOnboarding. Only offered when this build carries the engine.
  | { name: 'xmr-import' };

export function LiveApp() {
  const phase = useLiveStore((s) => s.phase);
  const satoriOfficial = useLiveStore((s) => satoriRowIsOfficial(activeEvmChain(s)?.defaultTokens, s.evmTokens));
  const syncing = useLiveStore((s) => s.syncing);
  const switchingTo = useLiveStore((s) => s.switchingTo);
  const init = useLiveStore((s) => s.init);
  const refresh = useLiveStore((s) => s.refresh);
  const startAutoRefresh = useLiveStore((s) => s.startAutoRefresh);
  const stopAutoRefresh = useLiveStore((s) => s.stopAutoRefresh);
  const lock = useLiveStore((s) => s.lock);
  const autoLockMinutes = useLiveStore((s) => s.autoLockMinutes);
  const wallets = useLiveStore((s) => s.wallets);
  const activeWalletId = useLiveStore((s) => s.activeWalletId);
  // Subscribed so the asset-detail balance stays fresh across background refreshes.
  const assets = useLiveStore((s) => s.assets);
  const pinnedAssets = useLiveStore((s) => s.pinnedAssets);
  const hiddenAssets = useLiveStore((s) => s.hiddenAssets);
  const [subView, setSubView] = useState<LiveSubView>({ name: 'home' });
  // The home screen's inner tab lives HERE, not in LiveHome: the bottom nav is shown
  // on every screen now, so pressing "Activity" from Settings has to be able to send
  // you home AND select the tab.
  const [tab, setTab] = useState<HomeTab>('assets');

  // A passwordless wallet has no password to re-enter, so auto-locking it would
  // just auto-unlock again on the next boot — pointless. Skip the idle timer for
  // it. Derived to a boolean so the effect below only re-runs when it flips.
  //
  // IN THE ANDROID APP it opens by the phone's own lock, which is something to
  // pass again: the timer runs there (phoneLockGuards), but on a phone with no lock.
  //
  // ONCE AN APP PASSWORD EXISTS this stops being true even for a passwordless
  // wallet: locking then returns to the APP lock screen, which is a real gate
  // and does have something to re-enter. So the skip is conditioned on there
  // being no app password at all.
  const appPasswordSet = useLiveStore((s) => s.appPasswordSet);
  const activePasswordless =
    !appPasswordSet && (wallets.find((w) => w.id === activeWalletId)?.passwordless ?? false);

  // Initialize on mount.
  useEffect(() => {
    void init();
  }, [init]);

  useAlertTap((to) => {
    setTab('assets');
    setSubView(to ? { name: 'tools', open: to, tap: Date.now() } : { name: 'home' });
  });
  // Money counts as shown to the person only while Home is the screen in front.
  useEffect(joinAlerts, []);
  useEffect(() => inFront(subView.name === 'home' ? tab : null), [subView.name, tab]);

  // Auto-refresh while the wallet is ready: a quiet 20s interval, plus a kick on
  // tab focus / visibility-change→visible. Everything is torn down when we leave
  // the ready phase or unmount. A light debounce avoids focus/visibility storms.
  useEffect(() => {
    if (phase !== 'ready') return;
    startAutoRefresh();

    let lastKick = 0;
    const kick = () => {
      const now = Date.now();
      if (now - lastKick < 2000) return; // debounce bursty focus/visibility events
      lastKick = now;
      void refresh({ silent: true });
    };
    const onVisible = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') kick();
    };
    const onFocus = () => kick();
    // The app: the phone's own code says it is active again (CapacitorView.swift,
    // MainActivity.java), which does not depend on the web view's own visibility state. Start the network
    // afresh after the sleep, then read.
    const onResume = () => {
      lastKick = Date.now();
      void useLiveStore.getState().wake();
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisible);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', onFocus);
      if (__NATIVE__) window.addEventListener('satori-resume', onResume);
    }

    return () => {
      stopAutoRefresh();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisible);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', onFocus);
        window.removeEventListener('satori-resume', onResume);
      }
    };
  }, [phase, refresh, startAutoRefresh, stopAutoRefresh]);

  // Auto-lock after inactivity: track user activity and lock() once
  // `autoLockMinutes` of idle time elapse. Skipped for a passwordless wallet
  // (nothing to re-enter) and when the timeout is 0 (never). Activity resets on
  // pointer/keyboard input and on regaining tab visibility.
  //
  // THE GATE IS "IS THERE A KEY IN MEMORY", NOT "IS A WALLET ON SCREEN". It used
  // to be `phase !== 'ready'`, which missed the state the app password creates:
  // after the app lock screen is passed, a wallet still on its own password
  // leaves the app UNLOCKED at phase 'locked'. The master key sat in page memory
  // behind a screen headed "Wallet Locked" with no timer running at all, so it
  // stayed there until the page was closed. `appUnlocked` is exactly "the master
  // key is in memory", so it arms the timer wherever that is true.
  const appUnlocked = useLiveStore((s) => s.appUnlocked);
  useEffect(() => {
    if (phase !== 'ready' && !appUnlocked) return;
    // A passwordless wallet has nothing to re-enter, but an unlocked APP does:
    // locking returns to the app lock screen, which is a real gate.
    if (activePasswordless && !appUnlocked && !phoneLockGuards()) return;
    if (autoLockMinutes <= 0) return;
    if (typeof document === 'undefined') return; // non-DOM env guard (jsdom-safe)

    const idleMs = autoLockMinutes * 60_000;
    let lastActivity = Date.now();
    const touch = () => {
      lastActivity = Date.now();
    };
    // In the app the phone also says when it is active again (satori-resume), which
    // does not depend on the web view's own visibility state.
    const onResume = () => {
      if (Date.now() - lastActivity >= idleMs) {
        lock();
        return;
      }
      touch();
    };
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      // A phone suspends this page in the background, so the timer below never
      // ran while the user was away. Coming back is not activity there: if the
      // idle time passed meanwhile, lock before anything is shown.
      if (__NATIVE__ && Date.now() - lastActivity >= idleMs) {
        lock();
        return;
      }
      touch();
    };

    document.addEventListener('pointerdown', touch);
    document.addEventListener('keydown', touch);
    document.addEventListener('visibilitychange', onVisible);
    if (__NATIVE__) window.addEventListener('satori-resume', onResume);
    const interval = setInterval(() => {
      // Hold the auto-lock while the wallet runs its FIRST full sync: that sync is
      // watch-only, and locking mid-sync clears address/txs and discards in-flight
      // progress — confusing for a user who is just passively waiting for the
      // balance to appear. Read the CURRENT store state (not a captured value, to
      // avoid a new effect dependency) and refresh activity so the idle timer
      // resumes cleanly once the sync completes. And while SATORI is brought in from
      // the Evrmore addresses, which takes minutes with nothing to press: a lock ends it.
      const { syncing: now, satoriRewards } = useLiveStore.getState();
      if (now === 'initial' || satoriRewards.sweep.sending) {
        lastActivity = Date.now();
        return;
      }
      if (Date.now() - lastActivity >= idleMs) lock();
    }, 10_000);

    return () => {
      document.removeEventListener('pointerdown', touch);
      document.removeEventListener('keydown', touch);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('satori-resume', onResume);
      clearInterval(interval);
    };
  }, [phase, appUnlocked, activePasswordless, autoLockMinutes, lock]);

  // Every screen is wrapped in `.live-scope` so global.css can trim the
  // wallet-surface font sizes without touching the base type scale.
  const section: NavSection =
    subView.name === 'home'
      ? 'home'
      : subView.name === 'settings' || subView.name === 'addressbook'
        ? 'settings'
        : 'other';

  const nav = {
    tab,
    section,
    openTab: (next: HomeTab) => {
      setTab(next);
      setSubView({ name: 'home' });
    },
    openSettings: () => setSubView({ name: 'settings' }),
  };

  const wrap = (node: React.ReactNode) => (
    <div className="live-scope">
      <NavProvider value={nav}>{node}</NavProvider>
    </div>
  );

  // Boot splash.
  if (phase === 'boot') {
    return wrap(
      <div className="app-frame">
        <div className="result-screen">
          <span className="spinner lg" style={{ color: 'var(--accent)' }} />
        </div>
      </div>,
    );
  }

  // THE FORCED APP-PASSWORD SETUP, and it comes before every other screen on
  // purpose (the app-password design notes §12).
  //
  // This user has a wallet whose seed is at rest under an EMPTY passphrase and
  // no app password to protect it with. The decision is that this must
  // stop being a state the wallet can be opened in, so the screen REPLACES the
  // whole app: there is no wallet behind it, no nav, no switcher, no settings,
  // and no branch below can render while the phase holds. It is entered only by
  // init(), so closing the window and opening it again lands right back here,
  // and it is left only by setting the password.
  //
  // It sits above `syncing === 'switching'` as well: that loading screen belongs
  // to a wallet switch, which is unreachable from here, and a phase this
  // absolute must not be something a stale `syncing` value can cover up.
  if (phase === 'force-app-password') {
    return wrap(<LiveForceAppPassword />);
  }

  // Wallet switch in progress. The outline of Home with the TARGET wallet's
  // name and address already in the header (LiveSwitching), instead of the
  // blank "Switching wallet…" spinner frame it was until 1.6.5: the eye lands
  // on the new wallet at once and the figures fill in under it. It still covers
  // the intermediate lock / empty-home states while the target spins up.
  if (syncing === 'switching') {
    return wrap(<LiveSwitching target={switchingTo} />);
  }

  if (phase === 'onboarding') {
    return wrap(<LiveOnboarding />);
  }

  // The APP lock screen: only reachable once an app password has been set.
  if (phase === 'app-locked') {
    return wrap(<LiveAppLock />);
  }

  if (phase === 'locked') {
    return wrap(<LiveLock />);
  }

  // phase === 'ready'
  const home = (
    <LiveHome
      onReceive={() => setSubView({ name: 'receive' })}
      onSend={() => setSubView({ name: 'send' })}
      onSelectAsset={(name) => setSubView({ name: 'asset', asset: name })}
      onSelectTx={(txid) => setSubView({ name: 'tx', txid })}
      // The route is the same one the asset detail uses; LiveHome offers the
      // action only on a chain that has native staking (its own capability
      // check), and this route degrades to home on a chain that has neither
      // kind of staking, so a stale navigation cannot dead-end.
      onStake={() => setSubView({ name: 'staking', from: 'home' })}
      onRewards={() => setSubView({ name: 'rewards', from: 'home' })}
      onSwap={() => setSubView({ name: 'swap' })}
      onTools={() => setSubView({ name: 'tools' })}
    />
  );

  // Family routing of Receive and Send (the Monero engine design notes §8):
  // a third branch beside UTXO and EVM, decided by the active wallet's family
  // and never by a chain name.
  const activeFamilyNow = wallets.find((w) => w.id === activeWalletId)?.family ?? 'utxo';
  const isMoneroActive = activeFamilyNow === 'monero';
  const isZcashActive = activeFamilyNow === 'zcash';
  const isTaoActive = activeFamilyNow === 'substrate';
  const isNebActive = activeFamilyNow === 'neb';

  if (subView.name === 'receive') {
    const asset = subView.asset;
    const onBack = () => setSubView(asset ? { name: 'asset', asset } : { name: 'home' });
    if (isMoneroActive && LiveReceiveMonero) {
      return wrap(
        <Suspense fallback={<LazyFrame />}>
          <LiveReceiveMonero onBack={onBack} />
        </Suspense>,
      );
    }
    if (isZcashActive) return wrap(<LiveReceiveZcash onBack={onBack} />);
    if (isTaoActive) return wrap(<LiveReceiveTao onBack={onBack} />);
    if (isNebActive) return wrap(<LiveReceiveNeb onBack={onBack} />);
    return wrap(<LiveReceive initialAsset={asset} onBack={onBack} />);
  }

  if (subView.name === 'send') {
    const asset = subView.asset;
    const onBack = () => setSubView(asset ? { name: 'asset', asset } : { name: 'home' });
    const onDone = () => setSubView({ name: 'home' });
    if (isMoneroActive && LiveSendMonero) {
      return wrap(
        <Suspense fallback={<LazyFrame />}>
          <LiveSendMonero onBack={onBack} onDone={onDone} />
        </Suspense>,
      );
    }
    if (isZcashActive) return wrap(<LiveSendZcash onBack={onBack} onDone={onDone} />);
    if (isTaoActive) return wrap(<LiveSendTao onBack={onBack} onDone={onDone} />);
    if (isNebActive) return wrap(<LiveSendNeb onBack={onBack} onDone={onDone} />);
    const SendScreen = activeFamilyNow === 'evm' ? LiveSendEvm : LiveSend;
    return wrap(<SendScreen asset={asset} onBack={onBack} onDone={onDone} />);
  }

  if (subView.name === 'settings') {
    return wrap(
      <LiveSettings
        onBack={() => setSubView({ name: 'home' })}
        onOpenAddressBook={() => setSubView({ name: 'addressbook' })}
        onImportMonero={LiveImportMonero ? () => setSubView({ name: 'xmr-import' }) : undefined}
      />,
    );
  }

  if (subView.name === 'xmr-import') {
    if (!LiveImportMonero) return wrap(home);
    return wrap(
      <Suspense fallback={<LazyFrame />}>
        <LiveImportMonero
          onBack={() => setSubView({ name: 'settings' })}
          // The service has already made the imported wallet active and
          // unlocked; the store lands on it (address, list, first scan).
          onImported={(id) => {
            setSubView({ name: 'home' });
            void useLiveStore.getState().openAddedMoneroWallet(id);
          }}
        />
      </Suspense>,
    );
  }

  if (subView.name === 'addressbook') {
    return wrap(<LiveAddressBook onBack={() => setSubView({ name: 'settings' })} />);
  }

  if (subView.name === 'staking') {
    // TWO staking screens, one route, chosen by what the ACTIVE CHAIN actually
    // has. Neither is a chain-name check:
    //   - stakingSupported()    Satori POOL staking (SATORI on Base), the
    //                           HTTP registration flow in LiveStaking.
    //   - evmStakingSupported() NATIVE staking on an EVM chain whose registry
    //                           row carries `staking` (Epix, cosmos/evm
    //                           precompiles), the transaction flow here.
    // A chain with neither degrades to home rather than rendering an inert
    // screen, exactly as before: the Stake action is never offered there, so
    // reaching this route means a stale navigation.
    // Back returns where the user came FROM: home when the Home action row
    // opened it, otherwise the asset detail that did.
    const fromHome = subView.from === 'home';
    if (evmStakingSupported()) {
      return wrap(
        <LiveStakeEvm
          onBack={() => setSubView(fromHome ? { name: 'home' } : { name: 'asset', asset: nativeTickerFor() })}
        />,
      );
    }
    if (!stakingSupported()) return wrap(home);
    return wrap(
      <LiveStaking
        onBack={() => setSubView(fromHome ? { name: 'home' } : { name: 'asset', asset: 'SATORI' })}
        onRewards={() => setSubView({ name: 'rewards', from: 'staking' })}
      />,
    );
  }

  if (subView.name === 'swap') {
    // The screen itself says so on a chain with no swap, so a stale route
    // (the chain switched under it) cannot dead-end.
    return wrap(<LiveSwap onBack={() => setSubView({ name: 'home' })} onDone={() => setSubView({ name: 'home' })} />);
  }

  if (subView.name === 'tools') {
    return wrap(<LiveChainTools key={subView.tap} open={subView.open} onBack={() => setSubView({ name: 'home' })} />);
  }

  if (subView.name === 'rewards') {
    if (!stakingSupported()) return wrap(home);
    const backTo = subView.from;
    return wrap(
      <LiveRewards
        onBack={() =>
          setSubView(
            backTo === 'home' ? { name: 'home' } : backTo === 'staking' ? { name: 'staking' } : { name: 'asset', asset: 'SATORI' },
          )
        }
      />,
    );
  }

  if (subView.name === 'tx') {
    return wrap(<LiveTxDetail txid={subView.txid} onBack={() => setSubView({ name: 'home' })} />);
  }

  if (subView.name === 'asset') {
    const displayAssets = computeDisplayedAssets(assets, pinnedAssets, hiddenAssets);
    const selected = displayAssets.find((a) => a.name === subView.asset);
    // If the asset is gone (e.g. removed while viewing), fall back to home.
    if (!selected) return wrap(home);
    // Which asset carries a Stake action depends on WHICH staking the chain
    // has, and the two answers differ:
    //   - Satori pool staking is a SATORI affordance (Base only);
    //   - native staking stakes the chain's own coin, so it belongs on the
    //     native asset (EPIX on Epix), never on a token row.
    // Both go through the store's own chain checks, so this can never drift
    // from the store's refusal, and a chain with neither shows no Stake button.
    const selectedIsSatori = selected.name === 'SATORI' && stakingSupported() && satoriOfficial;
    const canStake = evmStakingSupported()
      ? selected.isNative && selected.name === nativeTickerFor()
      : selectedIsSatori;
    return wrap(
      <LiveAssetDetail
        asset={selected}
        onBack={() => setSubView({ name: 'home' })}
        onReceive={() => setSubView({ name: 'receive', asset: selected.name })}
        onSend={() => setSubView({ name: 'send', asset: selected.name })}
        onSelectTx={(txid) => setSubView({ name: 'tx', txid })}
        onStake={canStake ? () => setSubView({ name: 'staking' }) : undefined}
        onRewards={selectedIsSatori ? () => setSubView({ name: 'rewards' }) : undefined}
      />,
    );
  }

  return wrap(home);
}
