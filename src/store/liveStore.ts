// Live-network zustand store — wraps LiveWalletService and exposes clean state
// for the Live UI surface. All network errors are caught; they set `offline`
// rather than crashing. The service instance is module-level (singleton).

import { create, type StoreApi } from 'zustand';
import { parseAmount, formatAmount, formatListAmount, amountToNumber } from '../services/chain/amounts';
import { addCoins } from '../services/chain/coinFigures';
import { asMaking } from '../services/chain/madeRow';
import { dominantMove } from '../services/chain/dominantMove';
import {
  LiveWalletService,
  BroadcastGatedError,
  MAX_RECEIVE_ADDRESSES,
  MAX_ACCOUNTS,
  SESSION_KEY_UNAVAILABLE,
  type BackupPreview,
  type FeeEstimate,
  type LiveNetworkId,
  type LiveSendPlan,
  type WalletSummary,
} from '../services/chain/liveWallet';
import type { RestoreKey } from '../services/chain/restoreKey';
import { buildFeeEstimate } from '../services/chain/feePolicy';
import { forgetLeftPasswords, forgetSavedPasswords, passwordSlot, setBiometricUnlockEnabled } from '../services/biometricUnlock';
import { isStoreWriteFailed } from '../services/chain/storeWrite';
import { inApp } from '../platform/shell';
import { NotABackupFileError } from '../services/chain/backup';
import { getStorage } from '../services/storage';
import { unlockBegins, walletUnlockBegins } from './unlockAtWork';
import { noticeWallet } from './tappedNotice';
import { declineOffer, forgetPhoneLock, offerDeclined, opensByPhoneLock, passPhoneLock, phoneLockRefusal } from '../services/phoneLock';
import { fetchPrices, type PriceMap, type PriceQuote } from '../services/prices';
import { HAS_GATEWAY } from '../services/gateway';
import {
  capDismissedKeys,
  fetchNotificationsResult,
  migrateDismissedKeys,
  normalizeDismissalKey,
  NOTIF_REFRESH_MS,
  type NotificationItem,
} from '../services/notifications';
import { isValidAddress } from '../services/chain/keys';
import { sameSecretByAddress, sameSeed, siblingName, withoutChainTag } from '../services/chain/siblings';
import {
  feePolicyFor,
  isNewChain,
  isYoungChain,
  networkFor,
  supportsAssets,
} from '../services/chain/chainParams';
import {
  EVM_NETWORK,
  MONERO_NETWORK,
  ZCASH_NETWORK,
  TAO_NETWORK,
  NEB_NETWORK,
  loadEvmModules,
  loadMoneroModules,
  walletFamily,
  type WalletFamily,
} from '../services/chain/engine';
// The Zcash and Bittensor read and send paths (their design notes §8/§15).
// Neither engine has a build flag (§13): these are ordinary static imports,
// and the two rows are plain constants rather than flag-loaded mirrors.
import { refreshZcashWallet, zcashRpcClient } from './zcashBalances';
import { refreshZcashHistory, expiredZcashSends } from './zcashHistory';
import { broadcastZcashPlan, dropLocalZcashSends, ZcashSendError, type ZcashLocalSend, type ZcashSendPlan } from './zcashSend';
import { ZCASH_CHAIN, isZcashChainTarget, type ZcashChainInfo } from './zcashChain';
import { isValidZcashRecipient } from '../services/chain/zcash/address';
import { pacedZcashRpc } from '../services/chain/zcash/scan';
import type { ZcashSnapshot } from '../services/chain/zcash/reader';
import type { ZcashKeys } from '../services/chain/zcash/keys';
import { refreshTaoWallet, taoRpcClient } from './taoBalances';
import { refreshTaoHistory } from './taoHistory';
import {
  buildTaoSendPlan,
  broadcastTaoPlan,
  resumeTaoInclusionPolls,
  abortTaoInclusionPolls,
  TaoSendError,
  type TaoSendInput,
  type TaoSendPlan,
} from './taoSend';
import { TAO_CHAIN, isTaoChainTarget, type TaoChainInfo } from './taoChain';
import { NEB_CHAIN, isNebChainTarget, type NebChainInfo } from './nebChain';
import { whyCannotAdd } from './cannotAdd';
import { refreshNebWallet, nebRpcClient } from './nebBalances';
import { refreshNebHistory } from './nebHistory';
import { buildNebSendPlan, broadcastNebPlan, NebSendError, type NebSendInput, type NebSendPlan } from './nebSend';
import { isValidNebAddress, type NebSnapshot, type NebSendRecord } from '../services/chain/neb';
import { isValidTaoAddress } from '../services/chain/substrate/ss58';
import { zeroSubstrateAccount } from '../services/chain/substrate/keys';
import type { TaoAccountState } from '../services/chain/substrate/reader';
import type { ProfileVerdict } from '../services/chain/substrate/profile';
import type { TaoInclusion } from '../services/chain/substrate/sender';
import { evmProviderFor, readEvmDiscoveredBalances, refreshEvmWallet } from './evmBalances';
// The Monero read path. moneroBalances.ts and moneroChains.ts import only
// TYPES from src/services/chain/monero/ (plus the flag-guarded loader), so a
// static import here keeps a flagless build clean; moneroHistory.ts imports a
// VALUE (formatXmr) and is reached through a guarded dynamic import below.
import { moneroAtTip, moneroFailureWords, refreshMoneroWallet } from './moneroBalances';
import { isMoneroChainTarget, loadMoneroChainInfo, MONERO_EXPLORER_TX_URL, type MoneroChainInfo } from './moneroChains';
import type { MoneroBalance, MoneroSyncProgress, MoneroWalletHost } from '../services/chain/monero/scanner';
import { GATEWAY_CLIENT_TOKEN, gatewayUrl } from '../services/gateway';
import { clearBalanceCaches, loadBalanceCache, mergeBalanceRows, saveBalanceCache } from './balanceCache';
import { setTokenLogos } from './tokenLogoRegistry';
import { loadOlderEvmHistory, refreshEvmHistory } from './evmHistory';
import { loadEvmHistoryCache, mergeEvmHistory } from './evmHistoryCache';
import { withFound } from './evmFoundTokens';
import { judgeTokens } from './evmTokenVerdicts';
import {
  evmChainKeyOf,
  evmChainTarget,
  evmExplorerTxUrl,
  isEvmChainTarget,
  loadEvmChainInfos,
  type EvmChainInfo,
  type EvmChainTarget,
} from './evmChains';
import {
  broadcastEvmPlan,
  buildEvmSendPlan,
  withEvmFeeLevel,
  EvmSendError,
  EvmUnansweredSendError,
  settleUnansweredEvmSend,
  type EvmSendInput,
  type EvmSendPlan,
} from './evmSend';
import {
  buildEvmStakePlan,
  loadEvmStakingSnapshot,
  readExactDelegation,
  readUnbondingEntryCount,
  type EvmStakeAction,
  type EvmStakeInput,
  type EvmStakePlan,
  type EvmStakingSnapshot,
} from './evmStaking';
import {
  buildSatoriClaimPlan,
  buildSatoriMovePlan,
  evrKeyNativeBalance,
  loadSatoriEvrKeyAccount,
  loadSatoriRewards,
  EMPTY_SATORI_REWARDS,
  type SatoriClaimKind,
  type SatoriClaimPlan,
  type SatoriRewardsState,
} from './satoriRewards';
import { readSatoriAllotments, withKnown } from './satoriAllotments';
import { planSatoriSweep, runSatoriSweep, sweepFailure, type SatoriSweepPlan, type SatoriSweepState } from './satoriSweep';
import { withCallGasHeadroom, withEvmCallFeeLevel } from './evmCall';
import {
  buildSwapApprovePlan,
  buildSwapPlan,
  quoteSwap,
  swapAllowanceReady,
  SwapUnreachableError,
  swapPermitAvailable,
  swapNeedsImpactAck,
  SwapNeedsApprovalError,
  EMPTY_SWAP,
  SWAP_PLAN_MAX_AGE_MS,
  SWAP_FOLLOW_MAX_MS,
  SWAP_FOLLOW_POLL_MS,
  type SwapStatus,
  type SwapPlan,
  type SwapQuote,
  type SwapState,
  type SwapToken,
} from './evmSwap';
import type { EvmFeeLevel } from '../services/chain/evm/fees';
import type { EvmNonceTracker } from '../services/chain/evm/nonce';
import { checkElectrumServer } from '../services/chain/electrumClient';
import {
  DEFAULT_ELECTRUM_SERVER_URLS,
  ELECTRUM_SERVERS_STORAGE_KEY,
  electrumServersStorageKey,
  exampleServerUrl,
  defaultServerUrlsFor,
  isGatewayElectrumUrl,
  parseServerUrl,
  serverToUrl,
  setElectrumServers,
  withGatewayBridgeUrls,
  type ElectrumEndpoint,
} from '../services/chain/network';
import type {
  LiveAssetBalance,
  LiveAssetMeta,
  LiveTransaction,
} from '../services/chain/electrumProvider';
import type { StakingEvent } from '../services/activityFeed';
import { normalizeApprovals } from '../background/approvals';
import {
  clearTransactionCaches,
  getCachedTransactions,
  refreshTransactionCache,
  type HistoryFetchFailure,
  type TransactionCacheProvider,
} from '../services/chain/txCache';
import type { NetworkStatus } from '../types/domain';
import { SATORI_BASE_TOKEN } from '../services/assetNotes';
import { evmCodeIsContract } from '../services/recipientRisk';
import {
  fetchOpenPools,
  getLenderStatus,
  joinPool as joinSatoriPool,
  leavePool as leaveSatoriPool,
  type PoolInfo,
  type LenderStatus,
} from '../services/satoriPool';
import { fetchFeaturedPools } from '../services/featuredPools';
import { isAndroid, nativePhoneData, pageFreezesInBackground, picturesWereReadAsText } from '#platform-native';
import { normalizeAssetName } from '../services/chain/assetName';

// Module-level singleton — one service, one connection.
const svc = new LiveWalletService();
// Seed ids written behind the screen: the list shows them without a tap.
svc.onMarks = () =>
  void svc
    .listWallets()
    .then((wallets) => useLiveStore.setState({ wallets }))
    .catch(() => undefined);
const UNLOCK_BEFORE_ADDING = 'Unlock this wallet before adding an account.';

/** The page's one wallet service, for the dApp approval hosted in this page:
 *  once the user has unlocked the wallet here, a site's sign or send request
 *  is answered with THIS unlocked instance instead of asking for the password
 *  again in a fresh one (rule, 2026-09-07). Read-only handle; the
 *  store stays the only thing that unlocks, locks or switches it. */
export function liveService(): LiveWalletService {
  return svc;
}

/** Whose password opens `wallet`: the app's, its own, or null where there is none at all. A wallet with none is opened
 *  by the app password once one is set: the next lock moves it under. */
export function openingPassword(wallet: { appProtected?: boolean; passwordless?: boolean }, appPasswordSet: boolean): 'app' | 'own' | null {
  if (wallet.appProtected || (wallet.passwordless && appPasswordSet)) return 'app';
  return wallet.passwordless ? null : 'own';
}

/** The biometric's slot (services/biometricUnlock.ts) for the password that opens `wallet`, one that has one. */
export function openingSlot(wallet: { id: string; appProtected?: boolean }, appPasswordSet: boolean): string {
  return passwordSlot(openingPassword(wallet, appPasswordSet) === 'app' ? 'app' : { walletId: wallet.id });
}

/** Whether `password` is the one that opens `wallet`, the one in use. Ask this where the password is not for a send:
 *  verifyPassword is the rule for sending, and takes any word for a wallet set to send without its password. */
export function passwordOpens(wallet: { appProtected?: boolean; passwordless?: boolean }, password: string): Promise<boolean> {
  const app = openingPassword(wallet, useLiveStore.getState().appPasswordSet) === 'app';
  return app ? svc.verifyAppPassword(password) : svc.verifyPassword(password);
}

/** The active wallet's chain id (LiveNetworkId). Everything chain-dependent
 *  (native ticker, protected assets, server pool, explorer, price) reads this so
 *  it follows the active wallet. Exported so UI code (which chain is Send/Receive/
 *  Settings operating on right now) can read the same source of truth instead of
 *  re-deriving it from `wallets`/`activeWalletId` themselves. */
export function activeChainId(): LiveNetworkId {
  return svc.network();
}

/** Family of the ACTIVE wallet ('utxo' for every pre-EVM wallet). For an EVM
 *  account activeChainId() still names the LAST UTXO chain (the Electrum side
 *  is idle), so every chain-shaped read must consult this first. */
export function activeFamily(): WalletFamily {
  return svc.activeWalletFamily();
}

/** True when the ACTIVE chain pays rewards to a key the user does not choose
 *  (X Coin: the desktop wallet hands the lottery the next receive key of the
 *  same recovery phrase, and moves on to another one after a restart). Coins
 *  can then land on an address this wallet has not derived yet at ANY time,
 *  not only before the import, so the address scan has to be repeated. */
function rewardKeysRotate(): boolean {
  if (activeFamily() !== 'utxo') return false;
  try {
    return networkFor(activeChainId()).coinbaseToPubkey === true;
  } catch {
    return false; // an id this build does not know: nothing to scan for
  }
}

/** May a refresh run an owed scan again? One that did not end whole (the result says so, and
 *  needsWiderScan) runs at the next refresh that reads the balances. An open allows that once, and
 *  so does each refresh that could not read them: the server is back at the next that can. Running
 *  it uses that up, so an address the server never answers is not asked at every poll. Only ever
 *  the open wallet's own scan, so a lock or another wallet leaves nothing to take back. */
let owedScanMayRun = false;

/** The latest refreshSatoriAllotments: an earlier one still at it stops there. */
let allotmentsRun: object | null = null;

/** The newest claim made by whileOwed: an open whose claim it no longer is has been followed. */
let latestClaim: object | null = null;

/** The header says Syncing while `run` does (AddressScanState.owed). Only its own claim is ever
 *  taken back, so one that ends after another wallet was opened touches nothing of that one's. */
async function whileOwed(run: (claim: { latest: () => boolean; release: () => void }) => Promise<unknown>): Promise<void> {
  const owed = (latestClaim = {});
  const say = (next?: object) => useLiveStore.setState((s) => ({ addressScan: { ...s.addressScan, owed: next } }));
  const release = () => {
    if (useLiveStore.getState().addressScan.owed === owed) say(undefined);
  };
  say(owed);
  try {
    await run({ latest: () => latestClaim === owed, release });
  } finally {
    release();
  }
}

/** Whether what is read of the open wallet from now is only a part, its scan not yet ended whole
 *  (scanOwed): a part is never saved for the next cold open. Asked before the read goes out, as a
 *  scan that ends while it is on its way has not made it whole. A check that fails says part too.
 *  `?.`: a stand-in for the service may have none to ask. */
const readIsPart = (): Promise<boolean> => Promise.resolve(svc.scanOwed?.()).then(Boolean, () => true);

/** An open's first read, then the scan an unlock runs by itself: every time where the
 *  reward key moves, and once on a wallet that is owed it and has not had it whole
 *  (needsWiderScan). Only that one-time scan looks for further accounts, and none
 *  removed below the highest comes back. */
async function scanOnUnlock(read: () => Promise<unknown>, get: LiveGet): Promise<void> {
  // Claimed before anything is read: no balance of an owed wallet is shown as "Synced".
  await whileOwed(async ({ latest, release }) => {
    await Promise.all([
      read(),
      // Owed nothing: said at once, as Monero's, Zcash's and an EVM read go on past "Synced".
      // A check that fails here is asked again below.
      svc.needsWiderScan().then(
        (owed) => {
          if (!owed) release();
        },
        () => {},
      ),
    ]);
    const wider = await svc.needsWiderScan();
    // Another wallet was opened in between: its own open sees to it.
    if (!latest()) return;
    if (wider) owedScanMayRun = true;
    if (wider || rewardKeysRotate()) await get().scanForUsedAddresses({ accounts: wider, byItself: true });
  }).catch(() => {
    // A read of the storage failed: nothing is scanned, and the next open asks again.
  });
}

/** Told by each refresh whether it read the balances (owedScanMayRun). */
async function scanStillOwed(read: boolean, get: LiveGet): Promise<void> {
  if (!read) owedScanMayRun = true;
  // A scan of this open ended short. No result while one runs, nor after a lock or another wallet.
  else if (owedScanMayRun && get().addressScan.result?.complete === false) {
    owedScanMayRun = false;
    const { address } = get();
    if ((await svc.needsWiderScan()) && get().address === address) {
      await whileOwed(() => get().scanForUsedAddresses({ accounts: true, byItself: true }));
    }
  }
}

/** The chain id the UI should treat as active: the UTXO LiveNetworkId, or the
 *  `evm:<key>` target of the chain the active EVM account is showing. */
export function activeChainTarget(): string {
  const family = activeFamily();
  // A Monero wallet's target is its one fixed id (the entry's `network` and the
  // switcher id are the same string); activeChainId() would name the idle
  // UTXO chain, exactly as it does for an EVM account.
  if (family === 'monero') return MONERO_NETWORK;
  // Same for the Zcash and Bittensor targets: one fixed id each.
  if (family === 'zcash') return ZCASH_NETWORK;
  if (family === 'substrate') return TAO_NETWORK;
  if (family === 'neb') return NEB_NETWORK;
  const key = svc.evmChainKey();
  return family === 'evm' && key ? evmChainTarget(key) : activeChainId();
}

/** Display facts for ANY chain id the switcher/picker can name: a UTXO
 *  LiveNetworkId/ChainId, an `evm:<key>` target (resolved against the EVM
 *  chains this build knows), or the Monero target (resolved against the one
 *  Monero row, `moneroChain`, which defaults to the mirror init() filled and
 *  is null in a build without --monero). Null for a target this build does
 *  not carry. */
export function describeChain(
  id: string,
  evmChains: readonly EvmChainInfo[],
  moneroChain: MoneroChainInfo | null = moneroChainInfo,
): {
  id: string;
  family: WalletFamily;
  displayName: string;
  ticker: string;
  decimals: number;
  /** The project's own site. Both families carry one, so the chain list can
   *  show the domain that tells two similarly named chains apart. */
  homepage: string;
  /** A thin network: Home shows its caution notice. */
  young: boolean;
  /** Marked "New" beside the name in the chain list (added in the current release). */
  isNew: boolean;
} | null {
  if (id === MONERO_NETWORK) {
    return moneroChain
      ? {
          id,
          family: 'monero',
          displayName: moneroChain.displayName,
          ticker: moneroChain.nativeTicker,
          decimals: moneroChain.nativeDecimals,
          homepage: moneroChain.homepage,
          young: moneroChain.young,
          isNew: moneroChain.recentlyAdded,
        }
      : null;
  }
  // Zcash and Bittensor: one fixed row each, in every build (no flag, §13 of
  // their design notes), marked New in the chain list.
  if (id === ZCASH_NETWORK) {
    return {
      id,
      family: 'zcash',
      displayName: ZCASH_CHAIN.displayName,
      ticker: ZCASH_CHAIN.nativeTicker,
      decimals: ZCASH_CHAIN.nativeDecimals,
      homepage: ZCASH_CHAIN.homepage,
      young: ZCASH_CHAIN.young,
      isNew: ZCASH_CHAIN.recentlyAdded,
    };
  }
  if (id === TAO_NETWORK) {
    return {
      id,
      family: 'substrate',
      displayName: TAO_CHAIN.displayName,
      ticker: TAO_CHAIN.nativeTicker,
      decimals: TAO_CHAIN.nativeDecimals,
      homepage: TAO_CHAIN.homepage,
      young: TAO_CHAIN.young,
      isNew: TAO_CHAIN.recentlyAdded,
    };
  }
  if (id === NEB_NETWORK) {
    return {
      id,
      family: 'neb',
      displayName: NEB_CHAIN.displayName,
      ticker: NEB_CHAIN.nativeTicker,
      decimals: NEB_CHAIN.nativeDecimals,
      homepage: NEB_CHAIN.homepage,
      young: NEB_CHAIN.young,
      isNew: NEB_CHAIN.recentlyAdded,
    };
  }
  const key = evmChainKeyOf(id);
  if (key !== null) {
    const c = evmChains.find((x) => x.key === key);
    return c
      ? {
          id,
          family: 'evm',
          displayName: c.displayName,
          ticker: c.nativeTicker,
          decimals: c.nativeDecimals,
          homepage: c.homepage,
          young: c.young,
          isNew: c.recentlyAdded,
        }
      : null;
  }
  const net = networkFor(id as LiveNetworkId);
  return {
    id,
    family: 'utxo',
    displayName: net.displayName,
    ticker: net.ticker,
    decimals: net.decimals,
    homepage: net.homepage,
    young: isYoungChain(net),
    isNew: isNewChain(net),
  };
}

/**
 * Human name of a chain (default = active chain), straight from its params.
 *
 * USE THIS IN UI COPY. The pattern it replaces was
 * `nativeTicker === 'RVN' ? 'Ravencoin' : 'EVRmore'`, a two-chain ternary that
 * silently mislabels EVERY chain added since: sending BTC announced the
 * "EVRmore network". A ternary cannot grow with the chain list; a lookup can.
 */
export function chainDisplayName(chainId: string = activeChainTarget()): string {
  if (chainId === MONERO_NETWORK) return moneroChainInfo?.displayName ?? 'Monero';
  if (chainId === ZCASH_NETWORK) return ZCASH_CHAIN.displayName;
  if (chainId === TAO_NETWORK) return TAO_CHAIN.displayName;
  if (chainId === NEB_NETWORK) return NEB_CHAIN.displayName;
  const evm = evmChainInfoFor(chainId);
  if (evm) return evm.displayName;
  return networkFor(chainId as Parameters<typeof networkFor>[0]).displayName;
}

/** The EVM chains this build knows, mirrored here (module scope) so the pure
 *  chain helpers above the store can answer for `evm:<key>` ids without a
 *  store read. Filled by init() from loadEvmChainInfos(); empty without --evm. */
let evmChainInfos: readonly EvmChainInfo[] = [];

/** The one Monero row, mirrored the same way (filled by init() from
 *  loadMoneroChainInfo(); null without --monero). The ticker and decimals are
 *  fixed facts, so the helpers below answer them even before init() has run
 *  or in a build without the engine: a stored Monero wallet must still be
 *  NAMED correctly in a wallet list, whether or not it can be opened. */
let moneroChainInfo: MoneroChainInfo | null = null;
const MONERO_TICKER = 'XMR';
const MONERO_DECIMALS = 12;

/** The EVM chain an id names: an `evm:<key>` target, or the stored 'evm'
 *  sentinel of an EVM summary (which means "the chain the active account is
 *  showing"). Null for a UTXO id or an unknown key. */
function evmChainInfoFor(chainId: string): EvmChainInfo | null {
  if (chainId === EVM_NETWORK) {
    const key = svc.evmChainKey();
    return key ? (evmChainInfos.find((c) => c.key === key) ?? null) : null;
  }
  const key = evmChainKeyOf(chainId);
  if (key === null) return null;
  return evmChainInfos.find((c) => c.key === key) ?? null;
}

/** Native coin ticker ('EVR' / 'RVN' / 'ETH' / 'BNB') of a chain (default =
 *  the active chain, EVM-aware). Exported for chain-aware UI labels (fee
 *  notes, error text, unit suffixes). */
export function nativeTickerFor(chainId: string = activeChainTarget()): string {
  if (chainId === MONERO_NETWORK) return MONERO_TICKER;
  if (chainId === ZCASH_NETWORK) return ZCASH_CHAIN.nativeTicker;
  if (chainId === TAO_NETWORK) return TAO_CHAIN.nativeTicker;
  if (chainId === NEB_NETWORK) return NEB_CHAIN.nativeTicker;
  const evm = evmChainInfoFor(chainId);
  if (evm) return evm.nativeTicker;
  return networkFor(chainId as LiveNetworkId).ticker;
}

/** Native coin decimals of a chain (12 on Monero, 8 on Zcash, 9 on Bittensor,
 *  the registry's on EVM, the params' on UTXO). */
export function nativeDecimalsFor(chainId: string = activeChainTarget()): number {
  if (chainId === MONERO_NETWORK) return MONERO_DECIMALS;
  if (chainId === ZCASH_NETWORK) return ZCASH_CHAIN.nativeDecimals;
  if (chainId === TAO_NETWORK) return TAO_CHAIN.nativeDecimals;
  if (chainId === NEB_NETWORK) return NEB_CHAIN.nativeDecimals;
  const evm = evmChainInfoFor(chainId);
  if (evm) return evm.nativeDecimals;
  return networkFor(chainId as LiveNetworkId).decimals;
}

/** The identifier the notification targeting matches THIS wallet's active chain
 *  against (services/notifications.ts). A UTXO chain is its native ticker,
 *  upper-cased (EVR, RVN, BTGS, LTC, WJK, BTC, DOGE); an EVM chain is
 *  `EVM:<KEY>` upper-cased (EVM:BASE, EVM:BSC, EVM:ETHEREUM, EVM:EPIX). Built
 *  from the SAME chain helpers the rest of the UI uses, so a chain added later
 *  is targetable with no change here. */
export function activeChainIdentifier(): string {
  const target = activeChainTarget();
  const key = evmChainKeyOf(target);
  if (key !== null) return `EVM:${key.toUpperCase()}`;
  return nativeTickerFor(target).toUpperCase();
}

/** Whether `assetId` names the chain's NATIVE coin (EVR on Evrmore, RVN on
 *  Ravencoin) rather than an issued asset. Send dispatch MUST use this, never a
 *  hardcoded ticker: on a Ravencoin wallet the native coin arrives as 'RVN', and a
 *  literal `=== 'EVR'` check routed it down the ASSET path, asking the chain for
 *  an asset named "RVN" (which does not exist -> unknown-asset at review). */
export function isNativeAssetId(assetId: string, chainId: string = activeChainTarget()): boolean {
  return assetId.trim().toUpperCase() === nativeTickerFor(chainId).toUpperCase();
}

/** Wallets that live on the SAME chain as `chainId` (default = active chain).
 *
 *  RULE (applies to every future chain): cross-chain sends are impossible.
 *  An R... wallet cannot receive EVR and an E... wallet cannot receive RVN, so
 *  EVERY recipient picker (the My-wallets quick-pick, the address book, any
 *  future suggestion UI) must be scoped to the active wallet's chain with this
 *  helper, not shown unfiltered. */
export function walletsOnChain<T extends { network: string; family?: WalletFamily }>(
  wallets: T[],
  chainId: string = activeChainTarget(),
): T[] {
  // An EVM account is ONE address on every EVM chain, so every EVM wallet is
  // "on" every `evm:<key>` target: the recipient picker for a Base send may
  // offer the user's other EVM accounts, never a UTXO one.
  if (isEvmChainTarget(chainId)) return wallets.filter((w) => walletFamily(w) === 'evm');
  // Monero has one target and its wallets are exactly the 'monero' family.
  if (chainId === MONERO_NETWORK) return wallets.filter((w) => walletFamily(w) === 'monero');
  // Zcash and Bittensor likewise: one target, one family each.
  if (chainId === ZCASH_NETWORK) return wallets.filter((w) => walletFamily(w) === 'zcash');
  if (chainId === TAO_NETWORK) return wallets.filter((w) => walletFamily(w) === 'substrate');
  if (chainId === NEB_NETWORK) return wallets.filter((w) => walletFamily(w) === 'neb');
  const chain = networkFor(chainId as LiveNetworkId).chainId;
  // Family first: an EVM account has no UTXO `network`, so it must never reach
  // networkFor(). Absent family = utxo, so every existing wallet is unaffected.
  return wallets.filter(
    (w) => walletFamily(w) === 'utxo' && networkFor(w.network as LiveNetworkId).chainId === chain,
  );
}

/** True when two chain ids name the SAME chain. Compares the CANONICAL chainId,
 *  so the legacy alias 'mainnet' and 'evrmore-mainnet' are recognised as one
 *  chain (a stored WalletEntry.network is 'mainnet' for Evrmore). */
function sameChain(a: string, b: string): boolean {
  return networkFor(a as LiveNetworkId).chainId === networkFor(b as LiveNetworkId).chainId;
}

/** Every id string that names the same chain as `id`: the canonical ChainId plus
 *  the legacy electrum-role id when that role id resolves BACK to this chain.
 *
 *  Only Evrmore satisfies the round-trip (networkFor('mainnet') IS Evrmore
 *  mainnet), which is exactly the aliasing that exists in stored data and in the
 *  UI's chain lists. Ravencoin also carries `id:'mainnet'` as its ELECTRUM ROLE,
 *  but networkFor('mainnet') is not Ravencoin, so it contributes no alias — the
 *  round-trip check is what keeps this param-driven instead of chain-name based. */
function chainIdAliases(id: string): string[] {
  const net = networkFor(id as LiveNetworkId);
  const aliases: string[] = [net.chainId];
  if (networkFor(net.id).chainId === net.chainId) aliases.push(net.id);
  return aliases;
}

/** The chain ids the user already has at least one wallet on — the "enabled"
 *  set behind the header chain switcher (a chain NOT in here needs enableChain).
 *
 *  ALIASING: each enabled chain contributes EVERY id that names it, so both
 *  `.has('mainnet')` (the LiveNetworkId the UI's chain list uses, and the value
 *  actually stored on an Evrmore WalletEntry) and `.has('evrmore-mainnet')` (the
 *  canonical ChainId) answer true for one Evrmore wallet. Membership is the
 *  contract; `.size` is NOT a chain count. */
export function chainsWithWallets(wallets: WalletSummary[], evmChainKeys: readonly string[] = []): Set<string> {
  const out = new Set<string>();
  for (const w of wallets) {
    if (walletFamily(w) === 'evm') {
      // One EVM account enables EVERY EVM chain this build knows: same address
      // on all of them, so there is nothing to derive per chain.
      for (const key of evmChainKeys) out.add(evmChainTarget(key));
      continue;
    }
    if (walletFamily(w) === 'monero') {
      out.add(MONERO_NETWORK);
      continue;
    }
    if (walletFamily(w) === 'zcash') {
      out.add(ZCASH_NETWORK);
      continue;
    }
    if (walletFamily(w) === 'substrate') {
      out.add(TAO_NETWORK);
      continue;
    }
    if (walletFamily(w) === 'neb') {
      out.add(NEB_NETWORK);
      continue;
    }
    for (const alias of chainIdAliases(w.network)) out.add(alias);
  }
  return out;
}

/** A wallet's name with its OWN chain's tag stripped off the end, e.g.
 *  "Wallet 1 (Ravencoin)" -> "Wallet 1". enableChain names a derived sibling
 *  `<base> (<target chain>)`, so stripping the tag recovers the shared base name
 *  that groups one seed's wallets across chains. Param-driven (the chain's own
 *  displayName/ticker), so it never needs a table of chain names. */
function baseWalletName(w: { name: string; network: string; family?: WalletFamily }): string {
  const name = w.name.trim();
  // An EVM account is tagged with the family, not a chain (enableChain names
  // it "<base> (EVM)"), and has no UTXO params to consult. A Monero sibling is
  // "<base> (Monero)" and has none either.
  const family = walletFamily(w);
  const tags =
    family === 'evm'
      ? ['EVM']
      : family === 'monero'
        ? ['Monero', MONERO_TICKER]
        : family === 'zcash'
          ? [ZCASH_CHAIN.displayName, ZCASH_CHAIN.nativeTicker]
          : family === 'substrate'
            ? [TAO_CHAIN.displayName, TAO_CHAIN.nativeTicker]
            : family === 'neb'
              ? [NEB_CHAIN.displayName]
              : [networkFor(w.network as LiveNetworkId).displayName, networkFor(w.network as LiveNetworkId).ticker];
  return withoutChainTag(name, tags);
}

/** The wallet name the HEADER's wallet picker shows: the name with the chain
 *  tag enableChain appended to a derived sibling (" (EVM)", " (Bittensor)",
 *  " (Monero)", " (Ravencoin)"...) taken off, because the network button beside
 *  it already names the active chain. Only the wallet's OWN chain/family label
 *  (or its ticker) is stripped, the same rule siblingBaseName groups by, so a
 *  user's own name that merely ends in parentheses ("Savings (old)") is shown
 *  untouched. The wallet list and Settings keep the full name. */
export function headerWalletName(w: { name: string; network: string; family?: WalletFamily }): string {
  return baseWalletName(w) || w.name;
}

/** The base name a NEW sibling of `active` is named after: the SEED GROUP's,
 *  not the active wallet's own. The group is the set of wallets sharing
 *  `active.seedGroup` (a Monero sibling and its source, the accounts of one
 *  EVM seed); its earliest-created member is the wallet the user named first,
 *  so a Monero sibling renamed to "My XMR" no longer hands "My XMR (Bitcoin)"
 *  to the next chain added from it. Pure and exported for tests; a wallet with
 *  no group (a plain UTXO seed) keeps the old rule, its own tag-stripped name.
 *  Never renames anything that exists. */
export function siblingBaseName(
  wallets: ReadonlyArray<{ name: string; network: string; family?: WalletFamily; seedGroup?: string; createdAt: number }>,
  active: { name: string; network: string; family?: WalletFamily; seedGroup?: string; createdAt: number },
): string {
  const group = active.seedGroup;
  if (!group) return baseWalletName(active);
  const members = wallets.filter((w) => w.seedGroup === group);
  if (members.length === 0) return baseWalletName(active);
  const root = members.reduce((best, w) => (w.createdAt < best.createdAt ? w : best), members[0]);
  return baseWalletName(root);
}

/** The Monero mainnet address check, captured from the engine when init()
 *  loads it (null without --monero, when no Monero wallet can be active
 *  either). Synchronous so addContact can stay synchronous. */
let moneroAddressValidator: ((address: string) => boolean) | null = null;

/** '0x' plus 40 hex characters, any case: what every EVM chain accepts. Same
 *  check LiveSendEvm applies, kept local because the store must not import a
 *  VALUE from the EVM engine outside its flag-guarded loader. */
const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

/** Whether `address` can receive on `chainId`, scoped by FAMILY (the
 *  chain-scoping rule): a Monero wallet accepts only a mainnet Monero address,
 *  an EVM chain a 0x address, a UTXO chain an address that decodes under ITS
 *  params (a bc1q address is not an Evrmore contact, whatever it decodes to
 *  elsewhere). Pure; `moneroValid` is injectable for tests. */
export function isValidContactAddress(
  address: string,
  chainId: string = activeChainTarget(),
  moneroValid: ((address: string) => boolean) | null = moneroAddressValidator,
): boolean {
  if (chainId === MONERO_NETWORK) return moneroValid ? moneroValid(address) : false;
  // A Zcash contact is a transparent recipient (t1, t3, tex1; shielded and
  // unified addresses are refused, the Zcash engine design notes §3); a
  // Bittensor contact is an SS58 address under prefix 42 only.
  if (chainId === ZCASH_NETWORK) return isValidZcashRecipient(address);
  if (chainId === TAO_NETWORK) return isValidTaoAddress(address);
  // A NEB contact is a bech32m `neb1` address (key lock or post-quantum lock).
  if (chainId === NEB_NETWORK) return isValidNebAddress(address);
  if (isEvmChainTarget(chainId) || chainId === EVM_NETWORK) return EVM_ADDRESS_RE.test(address);
  return isValidAddress(address, networkFor(chainId as LiveNetworkId));
}

/** The contacts that can receive on `chainId` (default = the active chain):
 *  the address book LIST scoped by the same predicate that scopes SAVING
 *  (isValidContactAddress), so an Evrmore wallet never lists a Monero or a
 *  Bitcoin contact it could not send to. A filter, never a delete: every
 *  other chain's contacts stay in the book for when that chain is active.
 *  Pure; `moneroValid` is injectable for tests. */
export function contactsForChain<T extends { address: string }>(
  addressBook: readonly T[],
  chainId: string = activeChainTarget(),
  moneroValid: ((address: string) => boolean) | null = moneroAddressValidator,
): T[] {
  return addressBook.filter((c) => isValidContactAddress(c.address, chainId, moneroValid));
}

export { sameSeed };

/** `of`'s own among `candidates`, or undefined: the first of the same words or key (sameSeed). A single
 *  key's other form has its mark and is not its own: it pays to another address. */
export function ownOf(candidates: WalletSummary[], of: WalletSummary): WalletSummary | undefined {
  return candidates.find((c) => sameSeed(of, c) && !(of.kind === 'pk' && sameSecretByAddress(of, c) === false));
}

/** The wallet the chain switcher should switch to for `chainId`, or null where no wallet there is
 *  proven to be of the words or key on screen (the UI then offers enableChain, whoever else has that
 *  chain): nobody's wallet opens for somebody else's.
 *
 *  Selection is deterministic and stable in the list's order: the wallet on screen where it is on
 *  that chain, else the one of the same words or key (ownOf). */
export function walletOnChain(wallets: WalletSummary[], chainId: string): WalletSummary | null {
  const candidates = walletsOnChain(wallets, chainId);
  if (candidates.length === 0) return null;
  // `active` is carried on the summaries themselves, so this stays a pure
  // function of its arguments (no service/store read) and is safe in tests.
  const active = wallets.find((w) => w.active);
  if (!active) return candidates[0];
  // Switching to an EVM chain while an EVM account is active stays on THAT
  // account (the address is the same on every EVM chain).
  if (isEvmChainTarget(chainId) && walletFamily(active) === 'evm') return active;
  return candidates.find((c) => c.id === active.id) ?? ownOf(candidates, active) ?? null;
}

/** Whether Satori pool staking applies on this chain: the chain that lists the
 *  official SATORI token (Base). The central server keys every peer by its Base
 *  address, so it ended on Evrmore. Exported so the UI can hide/guard the Stake
 *  action; the capability is the registry row, never a chain name. */
export function stakingSupported(chainId: string = activeChainTarget()): boolean {
  const official = SATORI_BASE_TOKEN.toLowerCase();
  return (evmChainInfoFor(chainId)?.defaultTokens ?? []).some((t) => t.address.toLowerCase() === official);
}

/** Whether this chain has NATIVE staking, the kind a cosmos/evm chain exposes
 *  through precompiles (Epix). A different feature from Satori pool staking
 *  above, on a different family, with its own screen: the two are deliberately
 *  separate predicates so a chain can have either, both or neither, and no
 *  screen ever has to name a chain to decide.
 *
 *  Reads the registry mirror in state, so a build without the EVM engine (whose
 *  chain list is empty) answers false everywhere. */
export function evmStakingSupported(chainId: string = activeChainTarget()): boolean {
  return !!evmChainInfoFor(chainId)?.staking;
}

/** Whether this chain (default = active chain) implements the Ravencoin-style
 *  asset protocol at all, i.e. whether token/asset UI makes sense on it —
 *  "Add token", the Assets list chrome, asset sends. FALSE on a plain UTXO
 *  chain like Bitcoin Gold (BTGS), which has no asset layer. Every asset
 *  affordance in the UI MUST gate on this CAPABILITY, never on a hardcoded
 *  chain name or ticker (`=== 'BTGS'`) — that is what lets a future plain
 *  chain drop in with no UI edits. */
export function assetsSupported(chainId: string = activeChainTarget()): boolean {
  // Monero has no asset protocol at all (the Monero engine design notes §11).
  // Neither has transparent Zcash nor Bittensor in this wallet (their §11).
  if (chainId === MONERO_NETWORK || chainId === ZCASH_NETWORK || chainId === TAO_NETWORK || chainId === NEB_NETWORK) return false;
  // Every EVM chain has a token layer (ERC-20).
  if (evmChainInfoFor(chainId)) return true;
  return supportsAssets(networkFor(chainId as LiveNetworkId));
}


/** Structural view of the dynamic-asset API that LiveWalletService.getProvider()
 *  returns (the ElectrumWalletDataProvider). Declared locally so we depend only
 *  on the verified public method shapes, never on the provider's private fields.
 *  (We must not import the concrete class from src/services/chain for this.) */
interface DynamicAssetProvider {
  getNetworkStatus(): Promise<NetworkStatus>;
  getAllAssetBalances(address: string): Promise<LiveAssetBalance[]>;
  getAssetMeta(name: string): Promise<LiveAssetMeta | null>;
  getAssetBalance(address: string, name: string): Promise<number>;
}

function dynProvider(): DynamicAssetProvider {
  return svc.getProvider() as unknown as DynamicAssetProvider;
}

/** The provider view the transaction cache needs (getAddressHistory +
 *  classifyTxHash). The concrete ElectrumWalletDataProvider implements both;
 *  we only depend on the verified public shapes via TransactionCacheProvider. */
function cacheProvider(): TransactionCacheProvider {
  return svc.getProvider() as unknown as TransactionCacheProvider;
}

/**
 * 'app-locked' is the APP lock screen (the app-password design notes §5): it only
 * ever appears once the user has SET an app password, and it gates the whole
 * application, with the choice of wallet coming after it. Without an app
 * password the phase never occurs and the flow is 'locked' -> 'ready' exactly as
 * it has always been.
 *
 * 'force-app-password' is the FORCED SETUP screen (§12), and it is the inverse
 * situation: it appears only for a user who has a wallet that opens with NO
 * password and no app password to protect it with. It is the one phase with no
 * way out but forward, so it can only ever be entered from init() and can only
 * be left by setting the password.
 */
export type LivePhase =
  | 'boot'
  | 'unread' // Android alone: the phone's store refused a read at the start (App.tsx)
  | 'onboarding'
  | 'force-app-password'
  | 'app-locked'
  | 'locked'
  | 'ready';

/** A token this wallet reads on an EVM chain, identified by contract. */
export interface EvmTrackedToken {
  address: string;
  symbol: string;
  decimals: number;
  /** Its mark as a validated PNG data: URL (evm/tokenLogos.ts), once fetched;
   *  absent = not fetched yet, none exists, or the wallet will not vouch for
   *  the token (letter badge). A mark is kept ONLY for a token the trust rule
   *  says yes to: see evm/tokenTrust.ts. */
  logo?: string;
  /** Does the wallet vouch for this token (evm/tokenTrust.ts: in the chain's
   *  token list AND carrying a mark)? true = no warning, shown automatically
   *  while it holds a balance; false = drawn as unlisted, and a DISCOVERED one
   *  is kept out of the list (airdrop / spam) until the user imports it or adds
   *  it by contract; absent = not checked yet, no claim either way. */
  trusted?: boolean;
  /** Which version of the trust rule produced `trusted`. Absent means the
   *  pre-1.4.0 rule, which vouched for a token on a mark alone. See
   *  TOKEN_TRUST_RULE. */
  trustRule?: number;
}

/**
 * Version of the rule behind every persisted `trusted` verdict.
 *
 * 1 (implicit, pre-1.4.0): a mark existed for the contract. In a gateway build
 *   that read "the gateway returned a picture", which a hostile gateway can
 *   arrange for its own contract (2026-08-25 security review).
 * 2: evm/tokenTrust.ts, which also requires the contract to be in the chain's
 *   public token list.
 *
 * A stored verdict from an older rule that said TRUSTED is not one this build
 * will stand behind, so it is cleared on read and decided again. An older
 * `false` survives: "no mark" is untrusted under every rule, and re-asking
 * would cost a probe per spam token on every unlock.
 *
 * 3, in the Android app alone: rule 2 with its pictures whole. That app's early
 *   test builds read each picture as text, which damaged every one, so their
 *   `false` was no answer: there an older `false` is cleared too, once.
 */
export const TOKEN_TRUST_RULE = picturesWereReadAsText ? 3 : 2;

/** One row of the Add token search on an EVM chain: a token from the chain's
 *  public token list. `symbol`/`name` label the ROW only; adding the token
 *  still goes through addEvmToken(address), which reads symbol and decimals
 *  from the chain (see src/services/chain/evm/tokenSearch.ts, rule (a)). */
export interface TokenSearchHit {
  /** EIP-55 checksummed contract address. */
  address: string;
  name: string;
  symbol: string;
  decimals: number;
}

/** The history indexer is asked at most this often per (address, chain) on the
 *  20 s auto-refresh: public Blockscout rate-limits by IP and a wallet polling
 *  history six times a minute gets itself banned for a while. A MANUAL refresh
 *  (not silent) always asks. */
const EVM_HISTORY_MIN_INTERVAL_MS = 60_000;
const evmHistoryAskedAt = new Map<string, number>();

const evmTrackedKey = (walletId: string, chainKey: string) => `evmTokens:${walletId}:${chainKey}`;
const evmDiscoveredKey = (walletId: string, chainKey: string) => `evmDiscovered:${walletId}:${chainKey}`;

/** The tokens a wallet lists on a chain besides the defaults: those the user added, and the found ones it vouches for. */
export async function walletEvmTokens(walletId: string, chainKey: string): Promise<EvmTrackedToken[]> {
  const [tracked, found] = await Promise.all([
    readEvmTokens(evmTrackedKey(walletId, chainKey)),
    readEvmTokens(evmDiscoveredKey(walletId, chainKey)),
  ]);
  return [...tracked, ...found.filter((t) => t.trusted === true)];
}

/** Keep what a history read saw, for the account and chain it was asked of, open now or not. True
 *  when the open one has new tokens to judge. */
function keepFoundTokens(walletId: string, chainKey: string, seen: readonly EvmTrackedToken[] | undefined): boolean {
  if (!seen?.length) return false;
  const key = evmDiscoveredKey(walletId, chainKey);
  if (svc.activeWalletId() !== walletId || svc.evmChainKey() !== chainKey) {
    void Promise.all([readEvmTokens(evmTrackedKey(walletId, chainKey)), readEvmTokens(key)]).then(([tracked, found]) => {
      const next = withFound(tracked, found, seen);
      if (next) persistValue(key, next);
    });
    return false;
  }
  const { tracked, discovered } = useLiveStore.getState().evmTokens;
  const next = withFound(tracked, discovered, seen);
  if (!next) return false;
  persistValue(key, next);
  useLiveStore.setState((s) => ({ evmTokens: { ...s.evmTokens, discovered: next } }));
  return true;
}

/** Read a persisted token list; malformed entries are dropped. */
async function readEvmTokens(key: string): Promise<EvmTrackedToken[]> {
  try {
    const v = await getStorage().get<unknown>(key);
    if (!Array.isArray(v)) return [];
    return v
      .filter(
        (t): t is EvmTrackedToken =>
          typeof t === 'object' &&
          t !== null &&
          typeof (t as EvmTrackedToken).address === 'string' &&
          typeof (t as EvmTrackedToken).symbol === 'string' &&
          typeof (t as EvmTrackedToken).decimals === 'number',
      )
      .map(retireStaleTrust);
  } catch {
    return [];
  }
}

/** Drop a `trusted: true` (and the mark it came with) that an older, weaker
 *  rule recorded, so the current rule decides it again; in the Android app an
 *  older `false` as well. See TOKEN_TRUST_RULE.
 *  Until the re-check lands the token simply carries no claim: no vouching, and
 *  no warning it has not earned. */
export function retireStaleTrust(token: EvmTrackedToken): EvmTrackedToken {
  const asked = picturesWereReadAsText ? token.trusted !== undefined : token.trusted === true;
  if (!asked || token.trustRule === TOKEN_TRUST_RULE) return token;
  const next: EvmTrackedToken = { ...token };
  delete next.trusted;
  delete next.logo;
  delete next.trustRule;
  return next;
}

/** Transient sync feedback: 'initial' while a wallet with no cached history runs
 *  its first full refresh (slim banner on home), 'switching' while the active
 *  wallet is being swapped (full-frame loading screen). Never persisted. */
export type LiveSyncing = 'idle' | 'initial' | 'switching';

/** Lifecycle of this page's Monero wallet (the `monero` slice):
 *    closed   no wallet open (locked, or another family is active);
 *    opening  the worker is being spawned and the wallet created or reopened
 *             from its cache;
 *    syncing  a scan is running (`sync` carries the heights);
 *    synced   the last scan reached the tip (`balance` is current);
 *    error    the open or the scan failed (`error` says why);
 *    busy     another Satori GO window holds this wallet's lock (§6.3). */
export type MoneroStatus = 'closed' | 'opening' | 'syncing' | 'synced' | 'error' | 'busy';

const EMPTY_MONERO = { host: null, balance: null, sync: null, error: null, status: 'closed' as const };

/** Lifecycle of this page's Zcash read (the `zcash` slice): 'idle' before the
 *  first refresh, 'refreshing' while one runs, 'ready' with a snapshot,
 *  'error' when the gateway read failed (`error` says why). The Home body
 *  reports it on data-state of live-zec-home. */
export type ZcashStatus = 'idle' | 'refreshing' | 'ready' | 'error';
const EMPTY_ZCASH = { snapshot: null, expiredSends: [] as ZcashLocalSend[], error: null, status: 'idle' as const };

/** Same for the Bittensor read (the `tao` slice); `pending` is the inclusion
 *  state of the last send this page submitted (the Bittensor engine design
 *  notes §4.5 step 8), null when none is being watched. */
export type TaoStatus = 'idle' | 'refreshing' | 'ready' | 'error';
const EMPTY_TAO = { account: null, runtime: null, pending: null, error: null, status: 'idle' as const };

/** Same for the NEB read (the `neb` slice): the last snapshot (spendable and
 *  maturing outputs, lock state, node info), the one send still waiting for a
 *  block, and the history reader's own message (the balance does not depend
 *  on the indexer, so its trouble is reported apart from `error`). */
export type NebStatus = 'idle' | 'refreshing' | 'ready' | 'error';
const EMPTY_NEB = {
  snapshot: null,
  pendingSend: null,
  historyError: null,
  error: null,
  status: 'idle' as const,
};

/** Legacy GLOBAL pin/hide lists (pre-2.2). Kept only for one-time migration into
 *  the active wallet — they were shared across wallets, which is the bug we fix. */
const PINNED_ASSETS_KEY = 'pinnedAssets';
const HIDDEN_ASSETS_KEY = 'hiddenAssets';

/** Owner-authored notifications the user has dismissed: an array of DISMISSAL
 *  KEYS (`id@rev`, see services/notifications.ts dismissalKey). Global, not
 *  per-wallet: a dismissed notice stays dismissed on every account.
 *
 *  The storage key keeps its `.v1` name across the move from bare ids to
 *  `id@rev` on purpose: the shape is still an array of strings and the entries
 *  are migrated on READ (migrateDismissedKeys), so a user upgrading from a build
 *  that stored bare ids keeps every dismissal instead of having them all come
 *  back at once. A new key would have thrown that history away. */
const NOTIF_DISMISSED_KEY = 'notif.dismissed.v1';

/** Per-wallet pin/hide lists: each wallet curates its OWN tokens, so adding or
 *  removing an asset in one wallet never affects another. Keyed by wallet id. */
export const pinnedKey = (walletId: string) => `pinnedAssets:${walletId}`;
export const hiddenKey = (walletId: string) => `hiddenAssets:${walletId}`;

/** The user's manual row order, per wallet AND per chain. The chain is in the
 *  key because the ASSET SET is per chain: one EVM account holds a different
 *  list of tokens on Base than on BNB Chain, and an order shared between them
 *  would be a list of names that mostly do not exist on the other side. Same
 *  shape as the pin/hide keys, one segment longer. */
const assetOrderKey = (walletId: string, chainId: string) => `assetOrder:${walletId}:${chainId}`;

/** Per-wallet record of what the user has already SEEN in Activity. Anything not
 *  covered by it counts as "new" for the Activity badge. */
const seenTxKey = (walletId: string) => `activitySeen:${walletId}`;
/** The seen-record key for the ACTIVE chain. An EVM account is one wallet on
 *  every EVM chain, and the record's water mark is a BLOCK HEIGHT: one shared
 *  record compared Avalanche heights (~96M) against a mark set on BNB Chain
 *  (~125M), so every new Avalanche row read as already seen and the Activity
 *  badge never lit (2026-10-02). Each EVM chain now keeps its own;
 *  UTXO, Monero, Zcash and Bittensor wallets are one chain each and keep the
 *  original key. */
function activeSeenKey(walletId: string): string {
  const evmKey = activeFamily() === 'evm' ? svc.evmChainKey() : null;
  return evmKey ? `${seenTxKey(walletId)}:evm-${evmKey}` : seenTxKey(walletId);
}

/**
 * How much of Activity the user has already seen.
 *
 * A HIGH-WATER MARK plus a bounded boundary set, because a txid list ALONE
 * cannot work: it has to be capped (a pool-reward wallet has 40,000+ txs and the
 * whole extension shares a 10 MB quota), and the moment a wallet has more
 * transactions than the cap, the txs past it can never be marked seen. That was
 * the bug: the badge cleared to 0 on tap and came back as "9+" on the next 20s
 * refresh, forever, on exactly the wallets that are hardest to use.
 *
 *   height — the highest CONFIRMED block height the user has looked at.
 *            Everything at or below it is seen, no matter how much of it there
 *            is. This is what makes "mark as seen" stick on an unbounded history
 *            at a fixed storage cost. The trade: a genuinely old transaction that
 *            only classifies LATER (the first sync runs newest-first) lands below
 *            the mark and never raises the badge, which is the correct meaning of
 *            "new activity" anyway.
 *   txids  — the newest SEEN_TX_CAP txids. This is the boundary set that keeps
 *            the mark honest across the two ways a height moves under us:
 *              * a PENDING tx has no height at all, so it can only be remembered
 *                by txid — and when it later confirms ABOVE the mark it is still
 *                recognised as seen instead of re-arming the badge;
 *              * a REORG re-confirms recent txs at different heights; those txs
 *                are by definition the newest, so they are inside this set and
 *                stay seen even though their height jumped past the mark.
 */
export interface ActivitySeen {
  /** Highest confirmed height already seen. 0 = nothing seen yet. */
  height: number;
  /** Newest-first txids explicitly seen (pending + reorg boundary). */
  txids: string[];
}

/** Cap on the persisted boundary set. Matches STAKING_EVENTS_CAP / the tx cache
 *  in spirit: bounded storage. It is no longer load-bearing for correctness —
 *  `height` covers everything older — so it only has to be deep enough to span a
 *  realistic reorg, which it is by three orders of magnitude. */
const SEEN_TX_CAP = 400;

/** Nothing seen yet. */
function emptyActivitySeen(): ActivitySeen {
  return { height: 0, txids: [] };
}

/** "We have not asked how far back this source goes." Every wallet switch,
 *  chain switch and lock resets to it, because the answer belongs to ONE
 *  account on ONE chain. */
function emptyOlderHistory(): LiveState['olderHistory'] {
  return { canLoadOlder: null, cursor: null, loading: false, error: null };
}

/** Read + normalise the persisted seen-record for a wallet.
 *
 *  MIGRATION: builds before this stored a bare `string[]` of txids. That value
 *  is adopted as the boundary set with height 0, so the user's existing "seen"
 *  state survives the upgrade and the first mark-as-seen sets the water mark. */
async function readActivitySeen(walletId: string): Promise<ActivitySeen> {
  try {
    const raw = await getStorage().get<unknown>(activeSeenKey(walletId));
    if (Array.isArray(raw)) {
      return { height: 0, txids: raw.filter((x): x is string => typeof x === 'string') };
    }
    if (raw && typeof raw === 'object') {
      const rec = raw as Partial<ActivitySeen>;
      const height = typeof rec.height === 'number' && rec.height > 0 ? Math.floor(rec.height) : 0;
      const txids = Array.isArray(rec.txids)
        ? rec.txids.filter((x): x is string => typeof x === 'string')
        : [];
      return { height, txids };
    }
    return emptyActivitySeen();
  } catch {
    return emptyActivitySeen();
  }
}

/** Per-wallet list of locally-recorded Satori pool staking events (join/leave).
 *  These are real user actions but have no server history endpoint, so we append
 *  them here the moment they succeed. Newest-first; capped when persisted. */
const stakingEventsKey = (walletId: string) => `stakingEvents:${walletId}`;
const STAKING_EVENTS_CAP = 200;

/** Read the persisted staking events for a wallet; defensively coerced so the
 *  Activity feed always gets clean records (drops anything malformed). */
async function readStakingEvents(walletId: string): Promise<StakingEvent[]> {
  try {
    const v = await getStorage().get<unknown>(stakingEventsKey(walletId));
    if (!Array.isArray(v)) return [];
    return v.filter(
      (e): e is StakingEvent =>
        !!e &&
        typeof e === 'object' &&
        ((e as StakingEvent).type === 'pool-join' || (e as StakingEvent).type === 'pool-leave') &&
        typeof (e as StakingEvent).poolAddress === 'string' &&
        typeof (e as StakingEvent).timestamp === 'number',
    );
  } catch {
    return [];
  }
}

/**
 * Count txs not yet marked seen: those ABOVE the water mark that are not in the
 * boundary set. Pure + exported so the badge behaviour is testable directly.
 *
 * A pending tx has no height, so it is unread until its txid is in the set — the
 * only way to keep it seen once it confirms above the mark.
 */
export function countUnread(txs: LiveTransaction[], seen: ActivitySeen): number {
  const set = new Set(seen.txids);
  return txs.reduce((n, t) => {
    if (set.has(t.txid)) return n;
    const height = t.status === 'confirmed' ? (t.blockHeight ?? 0) : 0;
    // height > 0 guards a confirmed tx whose height we never learned: unknown is
    // not "old", so it stays unread rather than being silently swallowed.
    if (height > 0 && height <= seen.height) return n;
    return n + 1;
  }, 0);
}

/**
 * The seen-record after the user has looked at `txs`, given the previous one.
 *
 * The mark only ever moves FORWARD (a reorg that shortens the chain must not
 * un-see history), and the boundary set is rebuilt from what is on screen plus
 * whatever of the previous set is still relevant — so it cannot grow without
 * bound, and a dropped/replaced mempool tx falls out of it on the next mark.
 * Pure + exported for tests.
 */
export function markSeen(txs: LiveTransaction[], prev: ActivitySeen): ActivitySeen {
  // Nothing on screen yet (opened Activity mid-sync): there is nothing to mark,
  // and rebuilding the boundary set from an empty list would DISCARD ids that are
  // still doing their job.
  if (txs.length === 0) return prev;
  let height = prev.height;
  for (const t of txs) {
    if (t.status === 'confirmed' && (t.blockHeight ?? 0) > height) height = t.blockHeight ?? 0;
  }
  // Newest-first (the list already is), capped. Previous ids are kept only while
  // they still name a tx we can see, so replaced mempool txs do not accumulate.
  const onScreen = new Set(txs.map((t) => t.txid));
  const txids = Array.from(
    new Set([...txs.map((t) => t.txid), ...prev.txids.filter((id) => onScreen.has(id))]),
  ).slice(0, SEEN_TX_CAP);
  return { height, txids };
}

/** Persisted live-wallet settings. */
const REQUIRE_PW_KEY = 'requirePasswordToSend';

/**
 * The "Require password to send" value read back on load. A stored boolean
 * (the user's own choice in Settings) always wins; with nothing stored the
 * switch is OFF: the review screen's confirm button sends, and auto-lock is
 * what protects an unlocked wallet.
 */
export function resolveRequirePasswordToSend(stored: unknown): boolean {
  return typeof stored === 'boolean' ? stored : false;
}

const EXPLORER_URL_KEY = 'explorerUrlTemplate';
const AUTO_LOCK_MINUTES_KEY = 'autoLockMinutes';
const SETTINGS_MODE_KEY = 'settingsMode';
const HIDDEN_CHAINS_KEY = 'hiddenChains';
/** Home's "hide zero balances" toggle. GLOBAL, not per wallet or chain: it is a
 *  reading preference about lists, and someone who does not want to see empty
 *  rows does not want to see them on the next chain either. */
const HIDE_ZERO_BALANCES_KEY = 'ui:hideZeroBalances';
/** Privacy mode: amounts on Home are masked (2026-08-19: the eye on the
 *  main window should switch balances off, like MetaMask). */
const HIDE_BALANCES_KEY = 'ui:hideBalances';
/** Per seed + EVM chain: the account indexes known USED there (the EVM accounts
 *  design notes, per-chain visibility). Written by discovery and Add account;
 *  read into `evmAccountsOnChain` for the active chain. */
const evmSeenKey = (seedGroup: string, chainKey: string) => `evmAccountsSeen:${seedGroup}:${chainKey}`;

/** Chains the user has switched OFF in expert Settings, by canonical chainId.
 *
 *  Hiding is PRESENTATION ONLY. Nothing is deleted, no wallet is touched and no
 *  key is discarded: the chain simply stops appearing in the header switcher and
 *  in the chain picker at wallet creation, so it cannot be switched to or used
 *  for a new wallet. Un-hiding brings it, and any wallet on it, straight back.
 *
 *  STORED AS THE HIDDEN SET, NOT THE VISIBLE ONE, and that is the whole design:
 *  a chain shipped in a later version is then visible by default, with no
 *  migration and no user who silently never sees it. Storing the visible set
 *  would freeze the list at whatever existed the day it was written.
 *
 *  Two chains can never be hidden, enforced here rather than trusted from
 *  storage:
 *    - EVRMORE, the wallet's home chain. Staking lives there and it is the
 *      default every wallet falls back to, so it is not optional.
 *    - the chain currently IN USE. Hiding it would leave the user standing on a
 *      chain absent from their own switcher, with no way back to it. Switch away
 *      first, then hide it.
 */
export function isChainHideable(chainId: string, activeChain: string): boolean {
  return chainHideBlockedReason(chainId, activeChain) === null;
}

/** Why a chain cannot be hidden, or null when it can. The UI copy lives here so
 *  the reason shown and the rule enforced cannot drift apart. */
export function chainHideBlockedReason(chainId: string, activeChain: string): string | null {
  // An EVM chain (`evm:<key>`): hideable unless it is the one in use. There is
  // no "home" EVM chain; the account exists on every EVM chain regardless.
  if (isEvmChainTarget(chainId)) {
    return chainId === activeChain ? 'This is the network you are using. Switch to another one first.' : null;
  }
  // Monero (`xmr:mainnet`): the same rule as an EVM chain. It MUST be answered
  // before the networkFor() read below: that switch has no Monero case and
  // resolves an unknown id to Evrmore, which would call Monero "the home
  // network" and refuse to hide it.
  if (isMoneroChainTarget(chainId) || isZcashChainTarget(chainId) || isTaoChainTarget(chainId) || isNebChainTarget(chainId)) {
    return chainId === activeChain ? 'This is the network you are using. Switch to another one first.' : null;
  }
  if (networkFor(chainId as LiveNetworkId).ticker === 'EVR') {
    return 'The home network is always available.';
  }
  if (sameChain(chainId, activeChain)) {
    return 'This is the network you are using. Switch to another one first.';
  }
  return null;
}

/** The id a hidden chain is stored under: an `evm:<key>` target and the
 *  Monero, Zcash and Bittensor targets verbatim, a UTXO id in its canonical
 *  form. The engine and EVM targets must not reach networkFor(): with no
 *  case for them there, each would canonicalise to Evrmore, and hiding one
 *  would hide the home chain instead (or, on read, be filtered away). */
export function canonicalHiddenChainId(chainId: string): string {
  return isEvmChainTarget(chainId) ||
    isMoneroChainTarget(chainId) ||
    isZcashChainTarget(chainId) ||
    isTaoChainTarget(chainId) ||
    isNebChainTarget(chainId)
    ? chainId
    : networkFor(chainId as LiveNetworkId).chainId;
}

/** The persisted hidden-chain list as init() reads it back: every id through
 *  the SAME canonicaliser setChainHidden stores it with (so a hidden Zcash,
 *  Bittensor, Monero or EVM row survives a reload instead of collapsing to
 *  'evrmore-mainnet' and being dropped), the never-hideable home chain
 *  filtered out, duplicates removed. */
export function normalizeStoredHiddenChains(stored: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const raw of stored) {
    if (typeof raw !== 'string' || !raw) continue;
    const id = canonicalHiddenChainId(raw);
    if (!isEvmChainTarget(id) && !isMoneroChainTarget(id) && !isZcashChainTarget(id) && !isTaoChainTarget(id) && !isNebChainTarget(id)) {
      if (networkFor(id as LiveNetworkId).ticker === 'EVR') continue;
    }
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

/** Settings visibility: 'basic' hides the expert-only sections. */
export type SettingsMode = 'basic' | 'expert';
// Read by the background worker (same key) to gate incoming-funds notifications.
const NOTIFY_DEPOSITS_KEY = 'notifyDeposits';

/** Default idle timeout (minutes) before the live wallet auto-locks. 0 = never. */
export const DEFAULT_AUTO_LOCK_MINUTES = 5;

/** Persisted address book (label + address contacts). */
const ADDRESS_BOOK_KEY = 'addressBook';

/** dApp origins the user approved via window.evrmore. MUST mirror
 *  APPROVED_ORIGINS_KEY in src/background/index.ts — the background worker
 *  writes this list on approval and re-reads it on every dApp request, so
 *  removing an origin here revokes its access immediately. */
const DAPP_APPROVED_ORIGINS_KEY = 'dappApprovedOrigins';
/** window.ethereum connections, [{origin, walletId, chainKey}]. MUST mirror
 *  EVM_APPROVED_ORIGINS_KEY in src/background/evmApprovals.ts. */
const DAPP_EVM_APPROVED_ORIGINS_KEY = 'dappEvmApprovedOrigins';
/** "Default browser wallet": Satori GO takes window.ethereum even when another
 *  wallet is installed. Read by public/content.js as 'evrdemo:evmDefaultWallet'
 *  (the storage namespace + this key), so the two MUST stay in step. */
const EVM_DEFAULT_WALLET_KEY = 'evmDefaultWallet';

/** A saved recipient in the address book. */
export interface Contact {
  label: string;
  address: string;
}

/** One approved dApp connection for the Connected-sites UI: an origin bound to the
 *  wallet it was approved for (M2 fix — see src/background/approvals.ts). */
export interface ConnectedSite {
  origin: string;
  walletId: string;
  /** 'evm' for a window.ethereum connection; absent for window.evrmore. */
  family?: 'evm';
}

/** One derived receive address of the active wallet ([0] = primary). */
export interface ReceiveAddress {
  index: number;
  address: string;
  /** True for an address on the seed's CHANGE chain that another wallet of the
   *  same phrase used. Counted in balances and spendable, never offered for
   *  receiving. `index` is then the index on that chain. */
  change?: true;
  /** True for a BIP-44 legacy address another wallet of the same phrase used
   *  (EvrmoreNetwork.legacyBip44). Counted and spendable like `change`, never offered. */
  legacy?: true;
}

/** Live reachability of one Electrum server (for the online/offline dots). */
export interface ServerStatus {
  status: 'checking' | 'online' | 'offline';
  height?: number;
  latencyMs?: number;
  /** It answered, and holds another chain than the one it is listed for. */
  otherChain?: true;
}

/** Per-address Satori lender status: which pool (if any) this Base
 *  address is registered with. Aggregated to drive the staking UI honestly when
 *  addresses are in different states. */
/** A Satori claim is on its way to the node. */
let satoriClaimSending = false;
/** Bumped by each new review and by leaving one: a slower one must not land. */
let satoriPlanRun = 0;
/** The same for the review of a sweep. */
let satoriSweepRun = 0;
/** Bumped by each ask for that review and by leaving it: only the latest ask's answer lands, and none once
 *  it was left. A Confirm empties the review only while its number stands: past that, it was left or is a newer one. */
let evmSendRun = 0;
let evmStakeRun = 0;
let taoSendRun = 0;
let nebSendRun = 0;
/** The same two guards for a swap: one broadcast at a time, and a quote or plan
 *  that was overtaken by a newer one never lands. */
let swapSending = false;
let swapRun = 0;

export interface AddressLenderStatus {
  address: string;
  poolAddress: string | null;
  isPool?: boolean;
  /** The server did not answer: poolAddress says nothing. */
  unknown?: boolean;
}

/** Snapshot of the active wallet's Satori pool-staking state. Server truth is
 *  re-fetched whenever the staking screen opens (never persisted). */
export interface StakingState {
  /** Open pools to delegate to (sorted by commission ascending). */
  pools: PoolInfo[];
  /** Featured pool addresses from the gateway (lowercase, in display order);
   *  empty when the gateway has none or could not be read. */
  featured: string[];
  /** Lender status of the active Base account (empty until loaded). */
  addressStatuses: AddressLenderStatus[];
  /** True while pools + statuses are (re)loading. */
  loading: boolean;
  /** True while a join/leave is in flight (disables the action buttons). */
  submitting: boolean;
  /** Last staking error (offline / server-rejected / partial failure), or null. */
  error: string | null;
  /** True once a refresh has completed at least once this session (drives the
   *  empty-vs-loading distinction). */
  loaded: boolean;
}

/** What the last (or running) gap-limit address scan is doing / found. Session
 *  only, never persisted: the addresses it discovers ARE the persisted part. */
export interface AddressScanState {
  /** True while a scan is in flight (drives the spinner + disables the button). */
  scanning: boolean;
  /** Receive indices examined so far this run, out of at most MAX_SCAN_INDEX+1. */
  scanned: number;
  /** Result of the last finished scan, or null when none has run this session. */
  result: {
    /** Further addresses the scan found used (0 = none). Zcash's walk cannot
     *  tell which were used: there it is every address added, and no screen
     *  says it. */
    found: number;
    /** The wallet's address count after the scan. */
    addressCount: number;
    /** False when the answer is only a lower bound (see AddressScanResult). */
    complete: boolean;
    /** Addresses whose history could not be read (never counted as empty). */
    failedReads: number;
    /** Used wrapped and taproot addresses the scan ADDED (watched only). */
    watched: number;
    /** Wallets the scan created for further accounts. */
    accountsAdded: number;
  } | null;
  /** Last scan error (locked wallet, no wallet), or null. */
  error: string | null;
  /** Set from before an open's first read until the one scan the wallet is owed has run and what
   *  it found is read: the balance may be a part of the whole, so the header says Syncing. The
   *  value tells one claim from another (whileOwed); a wallet owed nothing drops it at once. */
  owed?: object;
}

/** Default EVRMORE block-explorer URL template. `{txid}` is replaced with the
 *  real txid. */
export const DEFAULT_EXPLORER_URL = 'https://cryptoscope.io/evrmore/tx/?txid={txid}';

/** Default RAVENCOIN block-explorer URL template. Sister site of the Evrmore
 *  default (cryptoscope.io). VERIFIED LIVE 2026-07-21 with curl against the real
 *  txid d88d5229636e92f6602ec9d9ed8496198721e048ea49b63a25ddfe5aa126f2f6 (block
 *  4463131): https://cryptoscope.io/rvn/tx/?txid=<txid> answers HTTP 200 and the
 *  page contains that txid and block height. (https://rvn.cryptoscope.io/tx/?txid=
 *  301-redirects to this canonical /rvn/ URL, so we use the canonical form.) */
export const DEFAULT_EXPLORER_URL_RVN = 'https://cryptoscope.io/rvn/tx/?txid={txid}';

/** Default BITCOIN GOLD block-explorer URL template. VERIFIED LIVE 2026-08-13
 *  with curl against the real txid
 *  afd0d91bfb71d20ef74ea515db18a637fdc59ce0e18547c58c740f2fe0ff033c (block
 *  14,008): https://explore.bitcoingold.site/tx/<txid> answers HTTP 200 and the
 *  page contains that txid. Same host family as the BTGS Electrum pool
 *  (electrum.bitcoingold.site — see network.ts), an Iquidus-style explorer. */
export const DEFAULT_EXPLORER_URL_BTGS = 'https://explore.bitcoingold.site/tx/{txid}';

/** Default LITECOIN block-explorer URL template. VERIFIED LIVE 2026-08-13 with
 *  curl against the real mainnet txid
 *  e8571baab028b63a8c8e9e6724063de6257b2bed0b535d4217b3a0aec8361f74 (block
 *  3,159,489, confirmed 2026-08-13): https://litecoinspace.org/tx/<txid> answers
 *  HTTP 200. litecoinspace.org is a mempool.space-style single-page app (the
 *  txid is rendered client-side, not present in the served HTML shell), so the
 *  verification instead cross-checked its own API
 *  (litecoinspace.org/api/tx/<txid>/status), which returned the SAME block
 *  height/hash against the live chain tip -- confirming a real, working
 *  Litecoin explorer rather than just a 200 on an empty shell. */
export const DEFAULT_EXPLORER_URL_LTC = 'https://litecoinspace.org/tx/{txid}';

/** Default BITCOIN block-explorer URL template. VERIFIED LIVE 2026-08-14
 *  against the real mainnet txid
 *  6869395002ec527371a67a23b82948121b74f066f3908f1cb881fde38af0a5f7 (block
 *  962,407, hash 000000000000000000011e7080a6ce52c8410ae39b714c52858bde9fa7c63517):
 *  https://mempool.space/tx/<txid> answers HTTP 200. mempool.space is a
 *  single-page app (the txid is rendered client-side, not present in the
 *  served HTML shell), so the verification instead cross-checked its own API
 *  (mempool.space/api/tx/<txid>/status), which returned {confirmed:true,
 *  block_height:962407, block_hash:<the same hash>} against the live chain --
 *  confirming a real, working Bitcoin explorer rather than just a 200 on an
 *  empty shell. Same verification methodology as the Litecoin explorer above. */
export const DEFAULT_EXPLORER_URL_BTC = 'https://mempool.space/tx/{txid}';

/** Default DOGECOIN block-explorer URL template. VERIFIED LIVE 2026-08-15
 *  against the real mainnet txid
 *  900e1fd60505f280d133eedf86604334501bd4f8687cae9f194713bd92d79f67 (the
 *  coinbase of block 6,333,404, obtained from the chain itself via
 *  blockchain.transaction.id_from_pos on the verified DOGE ElectrumX pool):
 *  https://3xpl.com/dogecoin/transaction/<txid> answered HTTP 200 with the
 *  SERVED HTML already containing that txid (12 times) AND the block height
 *  6,333,404 -- i.e. server-rendered real data cross-checked against the live
 *  chain, a stronger check than the SPA-shell cases above. The obvious
 *  candidate dogechain.info sits behind a Cloudflare challenge (HTTP 403), and
 *  blockchair (401) / blockcypher (403) / sochain (403) all refused automated
 *  verification, so per the "only verified URLs" rule none of them may be
 *  listed. */
export const DEFAULT_EXPLORER_URL_DOGE = 'https://3xpl.com/dogecoin/transaction/{txid}';

/**
 * WOJAKCOIN's explorer, confirmed 2026-08-15 from a
 * real transaction page:
 *   https://explorer.wojakcoin.cash/tx/8d393b5a304d2ba25b9a50aaf817a784b992025fa7aec173943e268120790356
 *
 * It could NOT be verified from here, and that is worth recording rather than
 * hiding: the host sits behind a Cloudflare challenge that returns 403 to curl
 * AND to a real headless Chromium ("Performing security verification"). A user's
 * own browser passes that challenge, and the wallet opens this in a real tab, so
 * the link works where it matters. The evidence is therefore human, not machine
 * (unlike the other chains, each confirmed here against a live txid).
 */
export const DEFAULT_EXPLORER_URL_WJK = 'https://explorer.wojakcoin.cash/tx/{txid}';

/** Default NEOXA block-explorer URL template. VERIFIED LIVE 2026-08-25 against
 *  the real mainnet txid
 *  6015158b4ed814d31a16dbdf9810e28a84c33b664b32474878a921dd315d2704 (the
 *  coinbase of block 2,231,300, hash
 *  0000000000448c8880a3a2273258fadbd3823738b03b298b587b1a6140ed99b8, read from
 *  the chain itself through the explorer's own getblockhash/getblock API):
 *  https://explorer.neoxa.net/tx/<txid> answered HTTP 200 with the SERVED HTML
 *  already containing that txid (3 times) AND the block height 2,231,300 — i.e.
 *  server-rendered real data cross-checked against the live chain, the stronger
 *  of the two verification methods used in this file (the SPA cases above had to
 *  fall back to the explorer's API). It is the project's own explorer, linked
 *  from neoxa.net.
 *
 *  explorers.test.ts pins that no two chains share a template, a check that
 *  exists because a WojakCoin transaction once opened on Evrmore's explorer. */
export const DEFAULT_EXPLORER_URL_NEOX = 'https://explorer.neoxa.net/tx/{txid}';

/** Default BITCOIN BLAKE2b block-explorer URL template. VERIFIED LIVE 2026-09-07:
 *  mempool.guide is a mempool.space-style explorer indexing the BLAKE2b chain
 *  (its tip and raw headers match electrum.bitcoinxor.org block for block, and
 *  /api/block/<hash> carries the fork's header_v2 fields). Same URL shape as
 *  mempool.space, so a txid resolves at https://mempool.guide/tx/<txid>. */
export const DEFAULT_EXPLORER_URL_BTCB2 = 'https://mempool.guide/tx/{txid}';

/** Default X COIN block-explorer URL template. VERIFIED LIVE 2026-11-13: the
 *  project's own explorer is a single-page app routed by hash, and its script
 *  builds links as `#/tx/<txid>`. Its API answered the same txid
 *  (45d2b5fb…78ec, the coinbase of block 1) with height 1 at
 *  https://explorer.xferchain.net/api/tx/<txid>, cross-checked against
 *  our own node. */
export const DEFAULT_EXPLORER_URL_XFER = 'https://explorer.xferchain.net/#/tx/{txid}';

/** Default BLOCK ZERO block-explorer URL template: the project's own
 *  btc-rpc-explorer, which serves a transaction at /tx/<txid>. */
export const DEFAULT_EXPLORER_URL_BLOZ = 'https://explorer.bloz.org/tx/{txid}';

/** Block-explorer template default for a chain (default = active chain). '' on
 *  a chain with no known explorer (see the WOJAKCOIN comment above) — callers
 *  must treat an empty template as "no explorer available", not fall through
 *  to another chain's URL.
 *
 *  This is the SINGLE place that knows which chains have an explorer; the
 *  absence of an entry IS the answer, so nothing else needs a chain check. */
function defaultExplorerFor(chainId: string = activeChainTarget()): string {
  if (chainId === MONERO_NETWORK) return moneroChainInfo?.explorerTxUrl ?? MONERO_EXPLORER_TX_URL;
  if (chainId === ZCASH_NETWORK) return ZCASH_CHAIN.explorerTxUrl;
  if (chainId === TAO_NETWORK) return TAO_CHAIN.explorerTxUrl;
  // NEB has no public explorer yet: '' is "no built-in explorer", the WojakCoin case.
  if (chainId === NEB_NETWORK) return NEB_CHAIN.explorerTxUrl ?? '';
  const evm = evmChainInfoFor(chainId);
  if (evm) return evm.explorerTxUrl;
  const ticker = nativeTickerFor(chainId);
  if (ticker === 'RVN') return DEFAULT_EXPLORER_URL_RVN;
  if (ticker === 'BTGS') return DEFAULT_EXPLORER_URL_BTGS;
  if (ticker === 'LTC') return DEFAULT_EXPLORER_URL_LTC;
  if (ticker === 'BTC') return DEFAULT_EXPLORER_URL_BTC;
  if (ticker === 'DOGE') return DEFAULT_EXPLORER_URL_DOGE;
  if (ticker === 'WJK') return DEFAULT_EXPLORER_URL_WJK;
  if (ticker === 'NEOX') return DEFAULT_EXPLORER_URL_NEOX;
  if (ticker === 'XBT') return DEFAULT_EXPLORER_URL_BTCB2;
  if (ticker === 'XFER') return DEFAULT_EXPLORER_URL_XFER;
  if (ticker === 'BLOZ') return DEFAULT_EXPLORER_URL_BLOZ;
  if (ticker === 'EVR') return DEFAULT_EXPLORER_URL;
  // A chain with no known explorer fails closed rather than borrowing another
  // chain's, which would resolve a foreign txid on the wrong chain and read to
  // the user as "not found". Every chain shipped today has one.
  return '';
}

/** True when the chain ships a built-in explorer template. DERIVED from
 *  defaultExplorerFor so a new chain never needs a second edit here, and a
 *  chain can never claim an explorer it does not have. */
export function hasDefaultExplorer(chainId: string = activeChainTarget()): boolean {
  return defaultExplorerFor(chainId) !== '';
}

/** Per-chain storage key for the user-editable explorer template. Evrmore keeps
 *  the legacy bare key ('explorerUrlTemplate'); Ravencoin, Bitcoin Gold,
 *  Litecoin, WojakCoin, Bitcoin and Dogecoin are each suffixed with their own
 *  canonical chainId (WojakCoin's key exists so a user who later types in their
 *  own explorer URL still gets a chain-isolated slot, even though there is no
 *  built-in default). */
function explorerKeyForChain(chainId: string = activeChainTarget()): string {
  if (chainId === MONERO_NETWORK) return `${EXPLORER_URL_KEY}:xmr-mainnet`;
  if (chainId === ZCASH_NETWORK) return `${EXPLORER_URL_KEY}:zec-mainnet`;
  if (chainId === TAO_NETWORK) return `${EXPLORER_URL_KEY}:tao-mainnet`;
  if (chainId === NEB_NETWORK) return `${EXPLORER_URL_KEY}:neb-mainnet`;
  // Every EVM chain gets its own slot. Without this an EVM target fell through
  // to Evrmore's legacy key, so a custom explorer saved on Base overwrote
  // Evrmore's (found 2026-09-29).
  const evmKey = evmChainKeyOf(chainId);
  if (evmKey !== null) return `${EXPLORER_URL_KEY}:evm-${evmKey}`;
  const ticker = nativeTickerFor(chainId);
  if (ticker === 'RVN') return `${EXPLORER_URL_KEY}:ravencoin-mainnet`;
  if (ticker === 'BTGS') return `${EXPLORER_URL_KEY}:bitcoingold-mainnet`;
  if (ticker === 'LTC') return `${EXPLORER_URL_KEY}:litecoin-mainnet`;
  if (ticker === 'WJK') return `${EXPLORER_URL_KEY}:wojakcoin-mainnet`;
  if (ticker === 'BTC') return `${EXPLORER_URL_KEY}:bitcoin-mainnet`;
  if (ticker === 'DOGE') return `${EXPLORER_URL_KEY}:dogecoin-mainnet`;
  if (ticker === 'NEOX') return `${EXPLORER_URL_KEY}:neoxa-mainnet`;
  // Bitcoin BLAKE2b (XBT) had no case either and shared Evrmore's slot the same way.
  if (ticker === 'XBT') return `${EXPLORER_URL_KEY}:bitcoinblake2b-mainnet`;
  if (ticker === 'XFER') return `${EXPLORER_URL_KEY}:xfer-mainnet`;
  if (ticker === 'BLOZ') return `${EXPLORER_URL_KEY}:blockzero-mainnet`;
  return EXPLORER_URL_KEY;
}

/** Auto-refresh cadence for the quiet background poll. */
const AUTO_REFRESH_MS = 20_000;

/** Best-effort persist of a string list (same wrapper the app uses elsewhere). */
function persistList(key: string, value: string[]): void {
  try {
    void getStorage().set(key, value).catch(() => {});
  } catch {
    // ignore — storage unavailable
  }
}

/** Parse a list of wss:// URLs and make them the given CHAIN's Electrum pool (an
 *  empty or all-invalid list falls back to that chain's built-in defaults).
 *  Applied synchronously so a following reconnect/refresh already uses the new
 *  pool (no storage race). Default chain = the active chain. */
function activateServerUrls(urls: string[], chainId: string = activeChainId()): void {
  const parsed = urls
    .map(parseServerUrl)
    .filter((ep): ep is ElectrumEndpoint => ep !== null);
  setElectrumServers(parsed.length > 0 ? parsed : null, chainId);
}

/** Read a persisted string list; empty array on a fresh install / error. */
async function readList(key: string): Promise<string[]> {
  try {
    const v = await getStorage().get<string[]>(key);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** Read the raw (possibly-legacy) dApp approvals list for migration by
 *  normalizeApprovals. Returns undefined on error/absence (treated as empty). */
async function readApprovalsRaw(): Promise<unknown> {
  try {
    return await getStorage().get<unknown>(DAPP_APPROVED_ORIGINS_KEY);
  } catch {
    return undefined;
  }
}

/** The window.ethereum connections, minus any for a wallet that is gone. The
 *  worker owns chain-key repair; this only reads and revokes. */
async function readEvmApprovals(validIds: ReadonlySet<string>): Promise<{ origin: string; walletId: string; chainKey: string }[]> {
  try {
    const raw = await getStorage().get<unknown>(DAPP_EVM_APPROVED_ORIGINS_KEY);
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (e): e is { origin: string; walletId: string; chainKey: string } =>
        !!e && typeof e.origin === 'string' && typeof e.walletId === 'string' && validIds.has(e.walletId),
    );
  } catch {
    return [];
  }
}

/** Best-effort persist of a single value (same wrapper the app uses elsewhere). */
function persistValue(key: string, value: unknown): void {
  try {
    void getStorage().set(key, value).catch(() => {});
  } catch {
    // ignore — storage unavailable
  }
}

/** Read a persisted value; undefined on a fresh install / error. */
async function readValue<T>(key: string): Promise<T | undefined> {
  try {
    return await getStorage().get<T>(key);
  } catch {
    return undefined;
  }
}

/** Read the persisted address book; empty array on a fresh install / error.
 *  Filters out any malformed entries so the UI always gets clean {label,address}. */
async function readAddressBook(): Promise<Contact[]> {
  try {
    const v = await getStorage().get<Contact[]>(ADDRESS_BOOK_KEY);
    if (!Array.isArray(v)) return [];
    return v.filter(
      (c): c is Contact =>
        !!c && typeof c === 'object' && typeof c.label === 'string' && typeof c.address === 'string',
    );
  } catch {
    return [];
  }
}

/**
 * The assets a wallet is FOR, per chain. Always shown, never removable:
 *  - Evrmore: EVR (pays every fee) + SATORIEVR (Satori GO is a Satori-Network
 *    wallet). Neither shows a remove control; `removeAsset` refuses them.
 *  - Ravencoin: RVN only (no SATORIEVR — that is an Evrmore asset).
 *  - A chain with no asset protocol at all (e.g. Bitcoin Gold / BTGS): just its
 *    native coin — nothing else can ever be pinned/held there, so there is
 *    nothing more to protect. Driven by the assetsSupported() CAPABILITY, so a
 *    future plain chain is covered with no edits here.
 * Default chain = Evrmore, so the exported constant/helpers keep their historical
 * behavior for every existing caller.
 */
export function protectedAssetsFor(chainId: string = activeChainTarget()): readonly string[] {
  const ticker = nativeTickerFor(chainId);
  // An EVM chain protects its native coin and its DEFAULT tokens: those rows
  // come from the provider, not from pins, and until token management for EVM
  // exists (add by contract address) a removed default could not be restored.
  const evm = evmChainInfoFor(chainId);
  if (evm) return [ticker, ...evm.defaultTokens.map((t) => t.symbol ?? '').filter(Boolean)];
  if (!assetsSupported(chainId)) return [ticker];
  return ticker === 'EVR' ? ['EVR', 'SATORIEVR'] : [ticker];
}

/** Evrmore protected assets (historical default; kept for back-compat callers). */
export const PROTECTED_ASSETS: readonly string[] = ['EVR', 'SATORIEVR'];

/** False for a protected asset of the given chain (default active). The single
 *  source of truth for every remove control. */
export function isRemovableAsset(name: string, chainId: string = activeChainTarget()): boolean {
  return !protectedAssetsFor(chainId).includes(name.trim().toUpperCase());
}

/** Assets pinned out of the box for a chain, so nobody has to "Add token" for the
 *  asset the wallet exists for. The native coin is never listed: it is always
 *  first, by construction. Evrmore pins SATORIEVR; Ravencoin pins nothing; a
 *  chain with no asset protocol (BTGS) pins nothing — there is nothing it could
 *  pin. */
export function defaultPinsFor(chainId: string = activeChainTarget()): readonly string[] {
  if (!assetsSupported(chainId) || evmChainInfoFor(chainId)) return [];
  return nativeTickerFor(chainId) === 'EVR' ? ['SATORIEVR'] : [];
}

/** Evrmore default pins (historical default; kept for back-compat callers). */
export const DEFAULT_PINNED_ASSETS = ['SATORIEVR'] as const;

/**
 * Drop pins that cannot exist on `chainId`: every pin on an EVM chain (tokens
 * there are tracked by contract, not by name), and SATORIEVR anywhere but on an
 * Evrmore-ticker chain. Same reference back when nothing changes.
 */
export function sanitizePins(pinned: string[], chainId: string = activeChainTarget()): string[] {
  if (evmChainInfoFor(chainId)) return pinned.length === 0 ? pinned : [];
  const evrmore = nativeTickerFor(chainId) === 'EVR';
  const kept = pinned.filter((n) => evrmore || n.toUpperCase() !== 'SATORIEVR');
  return kept.length === pinned.length ? pinned : kept;
}

/**
 * Ensure the chain's default assets are pinned. Returns the SAME array reference
 * when nothing changes, so callers can skip a pointless write to storage.
 */
export function applyDefaultPins(pinned: string[], chainId: string = activeChainTarget()): string[] {
  const missing = defaultPinsFor(chainId).filter((name) => !pinned.includes(name));
  return missing.length ? [...pinned, ...missing] : pinned;
}

/**
 * Drop protected assets from a hide-list.
 *
 * They are not removable now, but an EARLIER build let SATORIEVR be removed. Without
 * this, anyone who did that would keep an invisible SATORIEVR forever, with no
 * remove/restore control to undo it. Same reference back when there is nothing to do.
 */
export function unhideProtected(hidden: string[], chainId: string = activeChainTarget()): string[] {
  const kept = hidden.filter((n) => isRemovableAsset(n, chainId));
  return kept.length === hidden.length ? hidden : kept;
}

/**
 * Compute the DISPLAYED asset list = (held assets ∪ pinned) − hidden, with EVR
 * always first (never hidden/removed). A pinned-but-not-currently-held asset is
 * shown with amount 0. Pure + exported so the UI and tests can share it.
 */
export function computeDisplayedAssets(
  assets: LiveAssetBalance[],
  pinned: string[],
  hidden: string[],
  chainId: string = activeChainTarget(),
): LiveAssetBalance[] {
  // Native coin name for this chain (EVR / RVN / ETH) — always first, never hidden.
  const native = nativeTickerFor(chainId);
  const evmInfo = evmChainInfoFor(chainId);
  const nativeDecimals = evmInfo ? evmInfo.nativeDecimals : networkFor(chainId as LiveNetworkId).decimals;
  const nativeRow =
    assets.find((a) => a.isNative || a.name === native) ??
    ({
      name: native,
      amountBase: 0n,
      scale: nativeDecimals,
      decimals: evmInfo ? nativeDecimals : 8,
      isNative: true,
    } as LiveAssetBalance);

  // A protected asset can never be hidden, whatever the list says.
  const hiddenSet = new Set(hidden.filter((n) => isRemovableAsset(n, chainId)));

  // Held (non-native) assets keyed by name.
  const byName = new Map<string, LiveAssetBalance>();
  for (const a of assets) {
    if (a.isNative || a.name === native) continue;
    byName.set(a.name, a);
  }
  // Pinned-but-not-held show up with a 0 balance. (Not on an EVM chain: pins
  // are UTXO asset names; EVM tokens arrive as rows from the provider.)
  for (const name of evmInfo ? [] : pinned) {
    if (name === native) continue;
    if (!byName.has(name)) {
      // Pinned but not held: an ASSET row, so its scale is the on-chain asset
      // base unit (always 8), not the chain's own.
      byName.set(name, { name, amountBase: 0n, scale: 8, decimals: 8, isNative: false });
    }
  }

  const rest = Array.from(byName.values())
    .filter((a) => !hiddenSet.has(a.name))
    .sort((a, b) => a.name.localeCompare(b.name));

  return [{ ...nativeRow, name: native, isNative: true }, ...rest];
}

/**
 * Merge per-address balance lists into one aggregated list: amounts are summed
 * per asset name (decimals kept from the first sighting), EVR stays first and
 * the rest sort alphabetically. Pure + exported for tests.
 */
export function mergeAssetBalances(lists: LiveAssetBalance[][]): LiveAssetBalance[] {
  const byName = new Map<string, LiveAssetBalance>();
  for (const list of lists) {
    for (const a of list) {
      const prev = byName.get(a.name);
      // bigint addition: summing across addresses is exactly where the old
      // whole-unit floats accumulated error, one rounding per address.
      byName.set(a.name, prev ? { ...prev, amountBase: prev.amountBase + a.amountBase } : { ...a });
    }
  }
  // The native coin (flagged isNative — EVR or RVN) is always first; the rest
  // sort alphabetically. Chain-agnostic: never keys on a hardcoded 'EVR' name.
  const native = Array.from(byName.values()).find((a) => a.isNative);
  const rest = Array.from(byName.values())
    .filter((a) => !a.isNative)
    .sort((a, b) => a.name.localeCompare(b.name));
  return native ? [native, ...rest] : rest;
}

/** Sort classified txs: pending (mempool) first, then confirmed by height desc.
 *  (Mirrors the per-address cache ordering so the merged list matches it.) */
function compareLiveTx(a: LiveTransaction, b: LiveTransaction): number {
  const aPending = a.status === 'pending';
  const bPending = b.status === 'pending';
  if (aPending && !bPending) return -1;
  if (!aPending && bPending) return 1;
  return (b.blockHeight ?? 0) - (a.blockHeight ?? 0);
}

/**
 * Merge per-address transaction lists into ONE WALLET-LEVEL list, deduped by
 * txid and sorted.
 *
 * Each address classifies the same transaction independently and only ever sees
 * its own side of it. Picking one of those entries (the old behaviour) reported
 * that address's movement as if it were the wallet's: sending 1 EVR out of a
 * 100 EVR utxo with the change returning to another of our own addresses showed
 * "out 100". The wallet-level truth is the SUM of the per-address nets, so that
 * is what this computes. The same applies to the fee, which is per-address and
 * clamped at zero, hence the raw spentNative/totalOutNative fields.
 *
 * Amount keeps its existing meaning for a send: value that left the wallet,
 * fee included. A transfer between two of our OWN addresses therefore nets to
 * just the fee, which is what it actually cost.
 *
 * Pure + exported for tests.
 */
export function mergeTransactions(lists: LiveTransaction[][], coin = nativeTickerFor()): LiveTransaction[] {
  const groups = new Map<string, LiveTransaction[]>();
  for (const list of lists) {
    for (const tx of list) {
      const group = groups.get(tx.txid);
      if (group) group.push(tx);
      else groups.set(tx.txid, [tx]);
    }
  }

  const merged: LiveTransaction[] = [];
  for (const entries of groups.values()) {
    // One address, nothing to aggregate: the classifier's view IS the wallet's.
    if (entries.length === 1) {
      merged.push(asMaking(entries[0], entries));
      continue;
    }

    // Signed net per asset, and the coin's, across every one of our addresses in this tx. A coin row's amount is
    // its address's coin; an asset row says it in the raw fields. One saved before receivedNative was kept does
    // not, and then no coin figure is claimed until the cache has read it again.
    const netByAsset = new Map<string, number>();
    let coinNet: number | undefined = 0;
    for (const e of entries) {
      const signed = e.direction === 'in' ? e.amount : -e.amount;
      let moved: number | undefined = signed;
      if (e.asset !== coin) {
        netByAsset.set(e.asset, addCoins(netByAsset.get(e.asset) ?? 0, signed));
        moved = e.receivedNative === undefined ? undefined : addCoins(e.receivedNative, -(e.spentNative ?? 0));
      }
      coinNet = coinNet === undefined || moved === undefined ? undefined : addCoins(coinNet, moved);
    }
    // The reader's own rule (dominantMove.ts): an asset that moved is the row, the coin only where none did.
    const [asset, net] = dominantMove(netByAsset, coinNet ? [coin, coinNet] : [entries[0].asset, 0]);

    // Fee is a property of the whole transaction: our total inputs minus its
    // total outputs. Falls back to the largest per-address value when an older
    // cached entry has no raw fields, which is what it used to report anyway.
    const haveRaw = entries.every((e) => e.spentNative != null && e.totalOutNative != null);
    const feeEvr = haveRaw
      ? Math.max(
          0,
          addCoins(
            entries.reduce((sum, e) => addCoins(sum, e.spentNative ?? 0), 0),
            -(entries[0].totalOutNative ?? 0),
          ),
        )
      : Math.max(...entries.map((e) => e.feeEvr));

    // Keep the sender's view for the descriptive fields: its counterparty is the
    // external recipient, which is the useful one to show.
    const representative = entries.find((e) => e.direction === 'out') ?? entries[0];
    const row: LiveTransaction = {
      ...representative,
      asset,
      amount: Math.abs(net),
      direction: net >= 0 ? 'in' : 'out',
      feeEvr,
    };
    merged.push(asMaking(row, entries));
  }

  return merged.sort(compareLiveTx);
}

/** USD value of `amount` at `price` (both in the same asset unit), or null when
 *  no price is known for the asset. Pure + exported so the UI and tests share it. */
export function usdValue(amount: number, price?: number): number | null {
  return price != null ? amount * price : null;
}

/** A server REFUSAL of one of the wallet's addresses, ready to render.
 *
 *  Deliberately NOT the `offline` flag: the wallet is online, balances are
 *  live, sending works. Only the transaction history of this address is
 *  unavailable, and it will stay unavailable on this server however long the
 *  user waits — which is precisely what they need to be told. */
export interface HistoryIssue {
  /** Which of the wallet's addresses the server refused. */
  address: string;
  /** Short, non-technical line for the UI. */
  message: string;
  /** The server's own words, for the tooltip / diagnostics. */
  serverMessage: string;
}

/** Turn a cache-layer history failure into UI copy. Chain-agnostic wording: no
 *  chain name, no ticker, so it reads correctly on every chain. Pure + exported
 *  for tests. Returns null for a plain unreachable server, which is ordinary
 *  offline and already has its own indicator. */
export function describeHistoryIssue(failure: HistoryFetchFailure): HistoryIssue | null {
  if (failure.reason === 'unreachable') return null;
  return {
    address: failure.address,
    message:
      failure.reason === 'too-large'
        ? 'Activity is incomplete: this address has too much history for the server. Try another server in Settings.'
        : failure.reason === 'partial'
          ? 'Activity is incomplete: some payments could not be read from the server.'
          : 'Activity is incomplete: the server refused to return this address history.',
    serverMessage: failure.message,
  };
}

/**
 * Transactions this wallet just BROADCAST, held locally until a sync sees them.
 *
 * A send used to disappear into nothing: broadcast() fires refreshes at 0/3/8s,
 * but the tx-sync guard skips every one of them while a full classification is
 * running, so on a wallet with real history the user pressed Send and Activity
 * showed absolutely nothing until a sync that can take minutes finished. This is
 * the path that does not wait: the plan already knows the txid, asset, amount,
 * fee and recipient, so the pending row is built locally and shown immediately,
 * with no network call at all (it works even before the tx has propagated).
 *
 * Module scope (like txSyncRun) so it survives the `set` calls that replace
 * `txs` wholesale; keyed by the address that sent it and the network it was sent
 * on, so a switch can never show one wallet's send on another's screen, nor a
 * payment on a network where none was made.
 */
interface LocalPendingTx {
  /** Primary address of the wallet that broadcast it. */
  address: string;
  /** The network it was sent on, as activeChainTarget() names it. */
  chain: string;
  tx: LiveTransaction;
  /** When it was broadcast (for the expiry below). */
  at: number;
}
let localPendingTxs: LocalPendingTx[] = [];

/** How long an unconfirmed local entry is kept when no sync ever reports it.
 *  Long enough to cover a slow mempool and a long first sync, short enough that
 *  a tx the network genuinely dropped stops being displayed as pending. */
const LOCAL_PENDING_TTL_MS = 10 * 60_000;

/** Merge the local just-sent rows for `address` into a SERVER-DERIVED list
 *  (cache read or completed sync), dropping any the server now reports itself
 *  and any that expired. Never call this with a list that already contains them
 *  or an entry would retire itself on sight of its own row. */
function withLocalPending(address: string, txs: LiveTransaction[]): LiveTransaction[] {
  if (localPendingTxs.length === 0) return txs;
  const now = Date.now();
  const known = new Set(txs.map((t) => t.txid));
  localPendingTxs = localPendingTxs.filter(
    (p) => now - p.at < LOCAL_PENDING_TTL_MS && !(p.address === address && known.has(p.tx.txid)),
  );
  const chain = activeChainTarget();
  const mine = localPendingTxs.filter((p) => p.address === address && p.chain === chain).map((p) => p.tx);
  return mine.length > 0 ? [...mine, ...txs].sort(compareLiveTx) : txs;
}

/** List a payment `address` just sent on `chain`: at once while both are still the open ones, else when
 *  they are opened again. */
function listLocalPending(address: string, chain: string, tx: LiveTransaction): void {
  localPendingTxs = [{ address, chain, tx, at: Date.now() }, ...localPendingTxs.filter((p) => p.tx.txid !== tx.txid)];
  if (useLiveStore.getState().address !== address || activeChainTarget() !== chain) return;
  useLiveStore.setState((s) => ({ txs: [tx, ...s.txs.filter((t) => t.txid !== tx.txid)].sort(compareLiveTx) }));
}

/** Build the pending row for a just-broadcast plan, relative to the sending
 *  wallet. Mirrors what the classifier will report for the same transaction
 *  once the server has it, so the row does not visibly change when the real one
 *  replaces it: for a native send the amount is what LEFT the wallet (fee
 *  included, the per-address convention documented on mergeTransactions); for an
 *  asset send it is the asset amount, with the fee carried separately. Pure +
 *  exported for tests. */
export function localPendingFromPlan(plan: LiveSendPlan, chainId: string): LiveTransaction {
  // Display figures for the optimistic row. The chain's own scale for the fee
  // (always the native coin); an ASSET amount stays on the chain's on-chain base
  // unit, which is 1e8 for every Evrmore/Ravencoin asset regardless of that
  // asset's own `divisions` — see ASSET_BASE_UNIT in electrumProvider.
  const chainDecimals = networkFor(chainId as LiveNetworkId).decimals;
  const feeNative = amountToNumber(plan.feeSats, chainDecimals);
  const sent = amountToNumber(plan.amountSats, chainDecimals);
  const isAsset = !!plan.assetName;
  return {
    txid: plan.built.txid,
    asset: plan.assetName ?? nativeTickerFor(chainId),
    direction: 'out',
    amount: isAsset ? sent : amountToNumber(plan.amountSats + plan.feeSats, chainDecimals),
    feeEvr: feeNative,
    status: 'pending',
    timestamp: Date.now(),
    counterparty: plan.toAddress,
  };
}

interface LiveState {
  // --- wallet phase ---------------------------------------------------------
  phase: LivePhase;

  // --- app password (optional; the app-password design notes) ------------------
  /** True when an app password is configured on this device. False for every
   *  install that never opted in, which is what keeps the old flow intact. */
  appPasswordSet: boolean;
  /** True while the session holds the master key (page memory only). */
  appUnlocked: boolean;
  /** True when the chain switcher's "Enable <chain>" panel may skip the
   *  password: the active wallet is app-protected (v2), this page holds a
   *  master key PROVEN against the current app record, and that key opens the
   *  wallet (svc.sessionKeyOpensActive). A HINT for the UI only: enableChain
   *  re-proves all of it before anything is created, and answers
   *  `needsPassword` when it no longer holds. Recomputed by
   *  refreshEnableChainWithoutPassword (loadWallets, lock, panel open). */
  canEnableChainWithoutPassword: boolean;
  /** True when a recovery code exists on this device (the app-password design notes
   *  §13). Only ever true alongside `appPasswordSet`: the code is a second way
   *  to the app's master key, so there is nothing for it to open without one. */
  recoveryCodeSet: boolean;

  // --- wallet data ----------------------------------------------------------
  /** Primary receive address (= addresses[0].address) — kept for back-compat. */
  address: string;
  /** All derived receive addresses of the active wallet ([0] = primary). */
  addresses: ReceiveAddress[];
  /** Dynamically-detected balances aggregated across ALL addresses (EVR first). */
  assets: LiveAssetBalance[];
  /** User-added (pinned) asset names — persisted. MEMBERSHIP only: a pinned
   *  asset gets a row even at a zero balance. It has never meant "first", and
   *  `assetOrder` below is what owns position. */
  pinnedAssets: string[];
  /** User-removed (hidden) asset names — persisted. */
  hiddenAssets: string[];
  /** The user's own row order for the Home asset list, non-native names only,
   *  best first — persisted PER WALLET AND PER CHAIN (the asset set is). Empty
   *  = never arranged, so the automatic order decides everything. A name that
   *  is no longer displayed is ignored, not resurrected (applyManualOrder). */
  assetOrder: string[];
  txs: LiveTransaction[];
  /** Latest USD prices, keyed by ticker. Absent key = no price yet. NOT a closed
   *  set: the gateway publishes whatever tickers the owner configured sources
   *  for, so a chain added later shows fiat with no change here. */
  prices: PriceMap;
  /** 24h price move in PERCENT for the priced assets (2.4 = +2.4%), keyed by
   *  asset name. Kept exactly like `prices`: an absent key means "not known",
   *  and a failed fetch leaves the previous value in place rather than blanking
   *  it. Only the assets whose source publishes (or lets us derive) a 24h figure
   *  ever appear here. */
  priceChanges24h: Partial<Record<string, number>>;
  /** The FULL quote table as published (ticker -> { usd, eur, pln, change24h,
   *  source }). `prices` and `priceChanges24h` are the views of it the UI reads
   *  today; this is kept whole so a later currency switch or a "priced by"
   *  label needs no new plumbing, and so an unknown ticker is never dropped. */
  priceTable: Record<string, PriceQuote>;
  /** Owner-authored notifications from the gateway, ALREADY order-sorted (lowest
   *  first). Empty in a build with no gateway. Home picks the ones that apply to
   *  this wallet with selectNotifications and the banner rotates through them. */
  notifications: NotificationItem[];
  /** Epoch ms of the last SUCCESSFUL notifications fetch (0 = never). Drives the
   *  refetch throttle; a failed fetch leaves the list AND this untouched. */
  notificationsFetchedAt: number;
  /** Notifications the user dismissed, as DISMISSAL KEYS (`id@rev`, see
   *  services/notifications.ts dismissalKey), NOT bare ids: a notice the owner
   *  resubmits with a bumped rev is a key nobody has dismissed, so it comes back
   *  for everyone. Persisted, global across wallets; legacy bare ids from an
   *  older build are migrated to `id@0` when they are read. */
  dismissedNotificationKeys: string[];
  /** Number of transactions not yet viewed in Activity (drives the tab badge). */
  unreadActivity: number;
  /** What the active wallet has already seen in Activity (persisted per wallet):
   *  a height water mark plus the newest txids. See ActivitySeen. */
  activitySeen: ActivitySeen;
  /** Set when a server ANSWERED and refused one of this wallet's addresses (e.g.
   *  "history too large"), so Activity is knowingly incomplete. Null when every
   *  address's history was read. Never persisted: it is re-learned every sync. */
  historyIssue: HistoryIssue | null;
  /** True while the history source is being read (UTXO classification run or
   *  the EVM indexer). Activity shows a loading state instead of "No
   *  transactions yet" while this is on and nothing is listed (2026-08-19: for
   *  a while Activity showed nothing although it was fetching). */
  historyLoading: boolean;
  /**
   * How much further back this wallet's history source can go, for the "Load
   * older" control on Activity (live testing 2026-08-25: no pagination
   * in Activity, seen with USDT on EVM BNB).
   *
   * It is deliberately a THREE-state answer, because "we have not asked yet",
   * "there is more" and "that is everything this source has" are three
   * different things and only the last one may be shown as a full stop:
   *   - `canLoadOlder: null`  the question has not been settled yet.
   *   - `canLoadOlder: true`  there is another page to fetch.
   *   - `canLoadOlder: false` the source has nothing older, OR cannot page at
   *     all (a UTXO chain, where Electrum already served the WHOLE address
   *     history and there is nothing left to ask for).
   */
  olderHistory: {
    canLoadOlder: boolean | null;
    /** Opaque, source-specific; never read outside the history modules. */
    cursor: string | null;
    loading: boolean;
    /** Why the last "Load older" failed, in the wallet's own words. */
    error: string | null;
  };
  /** Locally-recorded Satori pool staking events for the active wallet (newest
   *  first; persisted per wallet). Merged into the Activity feed. */
  stakingEvents: StakingEvent[];
  network: NetworkStatus | null;

  // --- EVM (family 'evm') ------------------------------------------------------
  /** The EVM chains this build knows (EMPTY in a package built without --evm:
   *  every EVM affordance in the UI keys off this list) and the chain the
   *  ACTIVE EVM account is showing (null for a UTXO wallet). */
  evm: { chains: EvmChainInfo[]; activeChainKey: string | null };
  /** ERC-20 tokens of the ACTIVE account on the ACTIVE EVM chain, by CONTRACT:
   *  `tracked` = added by the user (always shown, even at 0), `discovered` =
   *  seen moving through the address by the history indexer (shown only while
   *  the balance is above 0). Both persisted per wallet and chain. */
  evmTokens: { tracked: EvmTrackedToken[]; discovered: EvmTrackedToken[] };
  /** The EVM send being reviewed (built by quoteEvmSend, sent by confirmEvmSend). */
  evmSend: EvmSendPlan | null;
  loadingEvmSend: boolean;
  /** Native staking on an EVM chain that has it (Epix): what the Stake screen
   *  shows, and the action under review. `snapshot` is null before the first
   *  read and on a chain with no staking; `plan` is the priced precompile call
   *  waiting for the arming gate, exactly as `evmSend` is for a send. */
  evmStaking: { snapshot: EvmStakingSnapshot | null; loading: boolean; plan: EvmStakePlan | null; planning: boolean };
  satoriRewards: SatoriRewardsState;
  /** The in-wallet Uniswap swap under way on the active EVM chain. */
  swap: SwapState;
  /** The swap just sent, until it is confirmed and dismissed. Null for none. */
  swapStatus: SwapStatus | null;

  // --- Monero (family 'monero', the Monero engine design notes §8/§15) ---------
  /** The open Monero wallet of THIS PAGE and what it last reported.
   *  `chain` is the one Monero row (null in a build without --monero, and
   *  every Monero affordance keys off that). `host` is the worker-backed
   *  wallet, opened on unlock and closed (worker terminated) on lock, wallet
   *  switch and window close; the view key exists only inside it. `balance`
   *  and `sync` are what the last sync answered; `status` is the lifecycle the
   *  Home screen reports (data-state on live-xmr-sync), `error` its message
   *  when 'error' or 'busy' (another window holds this wallet). */
  monero: {
    chain: MoneroChainInfo | null;
    host: MoneroWalletHost | null;
    balance: MoneroBalance | null;
    sync: MoneroSyncProgress | null;
    error: string | null;
    status: MoneroStatus;
  };

  // --- Zcash (family 'zcash', the Zcash engine design notes §8/§15) ------------
  /** What the last Zcash refresh of THIS PAGE answered. `chain` is the one
   *  Zcash row (always present: no build flag). `snapshot` is the reader's
   *  view (confirmed balance, spendable UTXOs, mempool, history); null before
   *  the first refresh and after a wallet switch. */
  zcash: {
    chain: ZcashChainInfo;
    snapshot: ZcashSnapshot | null;
    /** This wallet's own sends the chain let EXPIRE (the tip passed their
     *  expiry height unconfirmed, Zcash design §4.5/§6.5): the funds never
     *  left, and the home screen says so with "Send again" until the user
     *  dismisses them (dismissExpiredZcashSends). Activity's rows cannot
     *  carry a failed state, so this list is where they live. */
    expiredSends: ZcashLocalSend[];
    error: string | null;
    status: ZcashStatus;
  };

  // --- Bittensor (family 'substrate', the Bittensor engine design notes §8/§15)
  /** The last Bittensor read of THIS PAGE: the account (free, reserved,
   *  nonce, spendable), the runtime guard's verdict (Send is blocked on
   *  'layout-changed'), and the inclusion state of a send this page is
   *  watching. */
  tao: {
    chain: TaoChainInfo;
    account: TaoAccountState | null;
    runtime: ProfileVerdict | null;
    pending: TaoInclusion | null;
    error: string | null;
    status: TaoStatus;
  };
  /** The Bittensor send being reviewed (built by buildTaoSend, sent by
   *  confirmTaoSend), the `evmSend` shape. */
  taoSend: TaoSendPlan | null;
  loadingTaoSend: boolean;

  // --- NEB (family 'neb', docs/design/neb-engine.md §8/§10) -------------------
  /** The last NEB read of THIS PAGE. */
  neb: {
    chain: NebChainInfo;
    snapshot: NebSnapshot | null;
    pendingSend: NebSendRecord | null;
    historyError: string | null;
    error: string | null;
    status: NebStatus;
  };
  /** The NEB send being reviewed (built by buildNebSend, sent by confirmNebSend). */
  nebSend: NebSendPlan | null;
  loadingNebSend: boolean;

  // --- multi-wallet ---------------------------------------------------------
  /** All wallets (metadata only — never a secret). */
  wallets: WalletSummary[];
  /** Id of the currently-active wallet, or null when there are none. */
  activeWalletId: string | null;
  /** True while the "add wallet" onboarding flow is showing over a ready wallet. */
  addingWallet: boolean;

  // --- persisted live settings ----------------------------------------------
  /** When true, every confirm step asks for the wallet password and an "I
   *  understand" tick before it broadcasts. When false, the review screen's
   *  confirm button sends. TRUE until init() has read the stored value, so
   *  nothing can be sent with less than the strictest setting before then. */
  requirePasswordToSend: boolean;
  /** Block-explorer URL template with a `{txid}` placeholder. */
  explorerUrlTemplate: string;
  /** Idle timeout (minutes) before the live wallet auto-locks. 0 = never. */
  autoLockMinutes: number;
  /** How much of Settings to show. 'basic' hides the sections a normal user has
   *  no reason to touch (servers, raw addresses, diagnostics); 'expert' shows
   *  everything. A view filter only: it never changes what the wallet does. */
  settingsMode: SettingsMode;
  /** When true, the Home asset list leaves out every zero-balance row (the
   *  native coin excepted — it is the chain's own coin and always shows). A
   *  view filter only: nothing is unpinned, hidden or forgotten, and the count
   *  of what it left out is shown under the list so it is never a silent loss. */
  hideZeroBalances: boolean;
  /** Privacy mode: every amount on Home reads as dots. Persisted. */
  hideBalances: boolean;
  /** Canonical chainIds the user has hidden from the switcher and the chain
   *  picker. Presentation only: no wallet or key is affected. */
  hiddenChains: string[];
  /** When true, the background worker notifies on incoming funds to any wallet. */
  notifyDeposits: boolean;
  /** Satori GO takes window.ethereum even when another wallet is installed. */
  evmDefaultWallet: boolean;
  /** User-managed Electrum server pool as `wss://host:port` URLs (persisted). */
  electrumServers: string[];
  /** Live reachability of each server (keyed by URL) for the online/offline dots. */
  serverStatus: Record<string, ServerStatus>;

  // --- address book ---------------------------------------------------------
  /** Persisted list of saved recipients ({label, address}). */
  addressBook: Contact[];

  // --- connected dApp sites ---------------------------------------------------
  /** {origin, walletId} approvals granted via window.evrmore (written by the
   *  background worker). Each entry is only active while its wallet is active. */
  connectedSites: ConnectedSite[];

  // --- transient mnemonic (shown once after create, never persisted) ---------
  pendingMnemonic: string | null;
  /** Whether the wallet behind `pendingMnemonic` was created WITH a BIP39
   *  passphrase. The backup screen calls the words "the ONLY backup", which is
   *  false and dangerous for such a wallet, so it needs to know. Only meaningful
   *  while `pendingMnemonic` is set, and cleared everywhere that is. */
  pendingMnemonicHasPassphrase: boolean;

  // --- pending send plan ----------------------------------------------------
  sendPlan: LiveSendPlan | null;

  // --- Satori pool staking (SATORI on Base) ---------------------------------
  /** Live pool-staking state for the active wallet (server truth; not persisted). */
  staking: StakingState;

  // --- receive-address discovery (gap-limit scan) ---------------------------
  /** Progress + outcome of the last gap-limit scan for used receive addresses. */
  addressScan: AddressScanState;
  /** EVM accounts (the EVM accounts design notes): the last "discover accounts"
   *  run on the active seed. `added` = how many new account entries the last
   *  run created (null = no run yet / dismissed). */
  evmAccountScan: EvmAccountScanState;
  /** For the ACTIVE EVM chain: seedGroup -> hdIndexes known used there.
   *  A missing group means "no data yet" (everything shows). */
  evmAccountsOnChain: Record<string, number[] | undefined>;

  // --- flags ----------------------------------------------------------------
  loadingRefresh: boolean;
  loadingSend: boolean;
  offline: boolean;
  error: string | null;
  /** Transient sync feedback (never persisted) — see LiveSyncing. */
  syncing: LiveSyncing;
  /** The wallet a switch in progress is opening: its public identity from the
   *  wallet list, so the switching screen can already show WHO is being opened.
   *  Null whenever no switch is running. */
  switchingTo: { id: string; name: string; address: string } | null;
  /** Progress of the background tx-history classification for the active wallet.
   *  Non-null (with total > 0) while a sync has txs left to classify this run;
   *  null when idle / complete. Session-only, never persisted. */
  syncProgress: { done: number; total: number } | null;
  /** Wall-clock time the last background tx sync completed for the active
   *  address, or null if none has this session. Session-only, never persisted;
   *  cleared alongside `txs` on lock / wallet switch / unlock start. */
  lastSyncAt: number | null;

  // --- actions --------------------------------------------------------------
  exists(): Promise<boolean>;
  init(): Promise<void>;
  // The optional `network` selects the wallet's chain (default 'mainnet' = Evrmore).
  // Phase-3 UI will pass it; plumbed through now so the chain reaches the service.
  /** `passphrase` is the BIP39 passphrase (the "25th word"), the same trailing
   *  parameter importWallet() takes and with the same meaning: part of the seed
   *  derivation, NOT the wallet password. Empty = today's behaviour exactly. */
  createWallet(
    password: string,
    name?: string,
    /** A UTXO LiveNetworkId, or an `evm:<key>` target for ONE account that spans every EVM chain. */
    network?: LiveNetworkId | EvmChainTarget | typeof NEB_NETWORK,
    passphrase?: string,
  ): Promise<void>;
  clearPendingMnemonic(): void;
  /** `passphrase` is the BIP39 passphrase (the "25th word"), part of the seed
   *  derivation and NOT the wallet password. Empty = today's behaviour. */
  importWallet(
    mnemonic: string,
    password: string,
    name?: string,
    network?: LiveNetworkId | EvmChainTarget | typeof NEB_NETWORK,
    passphrase?: string,
  ): Promise<void>;
  importPrivateKeyWallet(
    input: string,
    password: string,
    name?: string,
    network?: LiveNetworkId | EvmChainTarget | typeof NEB_NETWORK,
  ): Promise<void>;
  /** Point the ACTIVE EVM account at another EVM chain (persisted); the address
   *  is unchanged, balances refresh for the new chain. No-op for a UTXO wallet. */
  switchEvmChain(key: string): Promise<void>;
  /** Load the ACTIVE account's tracked + discovered token lists for the ACTIVE
   *  EVM chain (empty for a UTXO wallet). */
  loadEvmTokens(): Promise<void>;
  /** Fetch marks (Trust Wallet assets, PNG data URLs) for tracked tokens that
   *  have none yet; best-effort, persisted, published to the icon registry. */
  fetchEvmTokenLogos(): Promise<void>;
  /** Decide, for discovered tokens not yet checked, whether they are listed
   *  in the Trust Wallet registry (trusted: shown automatically) or not
   *  (kept out until imported). Best-effort, persisted. */
  checkDiscoveredEvmTokens(): Promise<void>;
  /** Build an EVM send plan for review (fee quoted at every level, caps and
   *  balances checked). Sets `evmSend`; returns null and sets `error` on failure. */
  quoteEvmSend(input: EvmSendInput): Promise<EvmSendPlan | null>;
  /** Re-price the plan under review at another level (no new quote). */
  selectEvmFeeLevel(level: EvmFeeLevel): Promise<void>;
  /** The largest native amount that fits with the worst-case fee at `level`, as
   *  exact text for the amount field ('0' when nothing fits or unknown). Pass
   *  the recipient when known: gas differs for a contract recipient, and the
   *  quote at Review must see the same gas this figure was built with. */
  estimateEvmMax(level?: EvmFeeLevel, to?: string): Promise<{ maxText: string; feeText: string }>;
  /** True when the ACTIVE EVM chain has contract code at `address`
   *  (eth_getCode), false when it is a plain account, null when the question
   *  could not be answered (no engine, no EVM chain, RPC failure). A warning
   *  input only: the send screens never block on it, so "unknown" must stay
   *  distinguishable from "not a contract". Cached per chain and address. */
  isEvmContractAddress(address: string): Promise<boolean | null>;
  /** Sign and broadcast the plan under review (requires arm(true), exactly as
   *  the UTXO path). Resolves with the txid and its explorer link. */
  confirmEvmSend(): Promise<{ txid: string; explorerUrl: string; chainKey: string }>;
  clearEvmSend(): void;

  // --- EVM native staking (a chain whose registry row has `staking`) ---------
  /** Read validators, my delegations, my unbonding entries and my rewards for
   *  the active EVM account. Never throws: failures land in `snapshot.issue`. */
  refreshEvmStaking(): Promise<void>;
  /** Price one staking action for review (delegate / undelegate / redelegate /
   *  claim). Sets `evmStaking.plan`; returns null and sets `error` on failure,
   *  including the node's honest refusal to simulate. */
  planEvmStake(input: EvmStakeInput): Promise<EvmStakePlan | null>;
  /** Re-price the plan under review at another fee level (no new quote). */
  selectEvmStakeFeeLevel(level: EvmFeeLevel): Promise<void>;
  /** The largest amount this action can carry, as exact text: the balance minus
   *  the worst-case fee and a margin for delegate, the exact delegation read
   *  from the precompile for undelegate and redelegate. */
  estimateEvmStakeMax(action: EvmStakeAction, valoper: string, level?: EvmFeeLevel): Promise<string>;
  /** How many unbonding entries the account already has with `valoper`, or null
   *  when unknown. The chain refuses an undelegate past its max_entries. */
  countEvmUnbondingEntries(valoper: string): Promise<number | null>;
  /** Sign and broadcast the staking plan under review (requires arm(true)). */
  confirmEvmStake(): Promise<{ txid: string; explorerUrl: string; chainKey: string }>;
  clearEvmStake(): void;
  /** Read what the active Base account can claim from the Satori reward contracts.
   *  Never throws: failures land in `satoriRewards.snapshot.issue`. */
  refreshSatoriRewards(): Promise<void>;
  /** Read `satoriRewards.allotments`: started by each refreshSatoriRewards. Never throws. */
  refreshSatoriAllotments(): Promise<void>;
  /** Price one reward claim for review. Sets `satoriRewards.plan`, or `.error`. */
  planSatoriClaim(kind: SatoriClaimKind, fromEvrKey?: boolean): Promise<SatoriClaimPlan | null>;
  /** Price moving all SATORI from the Evrmore key's address to this account. */
  planSatoriMove(): Promise<SatoriClaimPlan | null>;
  selectSatoriClaimFeeLevel(level: EvmFeeLevel): Promise<void>;
  /** Sign and broadcast the claim under review (requires arm(true)). */
  confirmSatoriClaim(): Promise<{ txid: string; explorerUrl: string; chainKey: string }>;
  clearSatoriClaim(): void;
  /** Read and price bringing all SATORI of the Evrmore addresses to this account. Sets
   *  `satoriRewards.sweep.plan`, or `.error`. */
  planSatoriSweep(): Promise<SatoriSweepPlan | null>;
  /** Carry it out. Stops at the first failure; the next review goes on from what the chain shows.
   *  Gives back the SATORI seen to arrive (runSatoriSweep). */
  confirmSatoriSweep(): Promise<bigint>;
  clearSatoriSweep(): void;
  /** Read a token contract's own symbol and decimals from the chain, for a
   *  swap side picked by search or pasted address. Nothing is tracked. */
  resolveSwapToken(address: string): Promise<{ ok: true; token: SwapToken } | { ok: false; error: string }>;
  /** Find the best Uniswap route for an exact input on the active EVM chain.
   *  Sets `swap.quote`, or `swap.error`. */
  quoteSwap(tokenIn: SwapToken, tokenOut: SwapToken, amountIn: bigint): Promise<SwapQuote | null>;
  /** While an approval confirms: whether the router may now take the quoted
   *  amount. One small read; changes nothing. */
  swapAllowanceReady(): Promise<boolean>;
  /** Price the next step of the quoted swap for review: the exact-amount
   *  approval when the quote needs one, else the swap. Sets `swap.plan`.
   *
   *  A token that can take the allowance as a signed permit is never signed
   *  for unasked: the first call sets `swap.permitAsk` and plans nothing. The
   *  user's answer comes back as `permit`: 'sign' (one transaction, the permit
   *  signed now) or 'approve' (the ordinary approval first). */
  planSwap(slippageBps: number, permit?: 'sign' | 'approve'): Promise<SwapPlan | null>;
  selectSwapFeeLevel(level: EvmFeeLevel): Promise<void>;
  /** Sign and broadcast the step under review (requires arm(true)). A swap
   *  whose price impact is high or unmeasured also needs `ackImpact`. */
  confirmSwap(ackImpact?: boolean): Promise<{ txid: string; explorerUrl: string; chainKey: string; kind: SwapPlan['kind']; unsure?: boolean }>;
  /** Drop the plan under review and keep the quote (Back from the review). */
  clearSwapPlan(): void;
  clearSwap(): void;
  /** Close the bar that follows the last swap. */
  dismissSwapStatus(): void;
  /** Unlock the ACTIVE wallet. `password` is that wallet's own password on a v1
   *  vault and the APP password on a migrated one (ignored once the session
   *  holds the master key). `opts.migrate === false` declines the transitional
   *  move to the app password and leaves the wallet on v1. */
  unlock(password: string, opts?: { migrate?: boolean }): Promise<boolean>;
  lock(): void;

  // --- app password ---------------------------------------------------------
  /** Unlock the APP with the app password, then open the active wallet when it
   *  is already migrated (no second prompt) or show its own prompt when not. */
  unlockApp(password: string): Promise<boolean>;
  /** Set the app password for the first time, for the app's offer of one and for Settings: the phone's lock, the
   *  password written, every wallet that opens with no password moved under it, the list read again, every saved
   *  fingerprint password forgotten. Wallets with their own passwords are not touched: they migrate lazily, each
   *  asking its own password once. `migrated`/`kept` are the ids of the entries moved and not, for the pages to
   *  name. `ok` false with `written`: the password is set, and the move after it failed. */
  setAppPassword(
    password: string,
  ): Promise<{ ok: boolean; written?: boolean; error?: string; migrated: string[]; kept: string[] }>;
  /** Change it: re-wrap every migrated wallet, then lock (the design's rule). */
  changeAppPassword(oldPassword: string, newPassword: string): Promise<{ ok: boolean; error?: string }>;
  /** After the app password is accepted: open a migrated active wallet straight
   *  away, or fall through to its own transitional prompt when it is still v1. */
  openActiveWalletAfterAppUnlock(): Promise<void>;
  /** THE WAY OUT OF THE APP LOCK SCREEN (the app-password design notes §4 rule 5).
   *  Select a wallet that is still on its own password and show that wallet's
   *  own lock screen, so a forgotten app password never strands a wallet whose
   *  password still works. False when every wallet has already moved over. */
  openWithWalletPassword(): Promise<boolean>;
  /** Back to the app lock screen from a per-wallet one (the inverse route). It
   *  LOCKS: no seed and no master key are left behind that screen. */
  showAppLock(): void;

  // --- losing the app password (the app-password design notes §13) -------------
  /** Make a recovery code, replacing any existing one. The code comes back ONCE
   *  and is never retrievable again: show it, then let it go. */
  createRecoveryCode(appPassword: string): Promise<{ ok: true; code: string } | { ok: false; error: string }>;
  /** Drop the recovery code. Needs the app password, like making one. */
  removeRecoveryCode(appPassword: string): Promise<{ ok: boolean; error?: string }>;
  /** Open the app with the recovery code and set a new password in one act. */
  unlockWithRecoveryCode(code: string, newPassword: string): Promise<{ ok: boolean; error?: string }>;
  /** The whole store, encrypted under a password of the FILE's own. */
  exportBackup(
    filePassword: string,
  ): Promise<{ ok: true; text: string; fileName: string; oldVersionMissed?: boolean } | { ok: false; error: string }>;
  /** Open a backup file and describe what restoring it would do. Writes nothing. */
  readBackupFile(text: string, filePassword: string): Promise<{ ok: true; preview: BackupPreview } | { ok: false; error: string }>;
  /** Apply the backup that readBackupFile() decoded. With `key`, what its
   *  wallets open with, a replace is proved first and ends in the open wallet. */
  applyRestore(mode: 'replace' | 'merge', key?: RestoreKey): Promise<{ ok: boolean; error?: string }>;
  /** The wallets a restore brought from its file and that were not opened since: a password of their own
   *  is the one they had when it was saved, and the lock screen says so. */
  restoredWallets: string[];
  /** How many wallets a restore just done brought from its file, until a screen has said so (RestoredLine).
   *  Here because a Replace locks the app, which takes the screen that asked for it away. */
  restoredUntold: number;
  /** Forget a decoded backup that was never confirmed. */
  cancelRestore(): void;

  // --- forced app-password setup (the app-password design notes §12) -----------
  /** The recovery phrase (seed) or private key (pk) of ONE wallet that opens
   *  with NO password, for the "back it up first" step of the forced setup. Null
   *  for any wallet that is not in exactly that state. Reveals nothing that is
   *  not already reachable today with nothing typed, and does NOT switch the
   *  wallet this page is on. */
  revealPasswordlessBackup(
    walletId: string,
  ): Promise<{ kind: 'seed' | 'pk'; secret: string } | null>;
  /** Leave the forced setup screen once the password is set: open the active
   *  wallet, or fall through to its own prompt when it still has a password. */
  finishForcedAppPassword(): Promise<void>;
  /** The Android app alone, where the password is an offer (services/phoneLock.ts): "Not now". Kept, and
   *  the wallet opens by the phone's own lock. Does nothing in a build that requires the password. */
  declineAppPassword(): Promise<void>;
  /** Turn the ACTIVE wallet's "do not ask when sending" off or on (§6).
   *  Turning it ON switches off the pre-broadcast password check, so it costs
   *  the current app password; turning it off is free.
   *
   *  `{ok:false}` with no `error` means the app password given was wrong (the
   *  only thing the form can say about it); with an `error` it is a failure that
   *  is not about the password, and that string is what to show instead. */
  setNoSendPassword(
    enabled: boolean,
    password?: string,
  ): Promise<{ ok: boolean; error?: string }>;

  // --- address book actions -------------------------------------------------
  addContact(label: string, address: string): { ok: true } | { ok: false; error: string };
  renameContact(address: string, label: string): { ok: true } | { ok: false; error: string };
  removeContact(address: string): void;

  // --- connected dApp site actions --------------------------------------------
  /** Reload the {origin, walletId} approval list from storage into state. */
  loadConnectedSites(): Promise<void>;
  /** Revoke ONE {origin, walletId} approval — the worker re-reads the list per
   *  request, so that site+wallet pair loses access immediately until re-approved. */
  disconnectSite(origin: string, walletId: string): Promise<void>;
  /** Revoke every approval at once. */
  disconnectAllSites(): Promise<void>;

  // --- multi-address actions ------------------------------------------------
  /** Reload all receive addresses of the active wallet (requires unlocked). */
  loadAddresses(): Promise<void>;
  /** Derive + persist one more receive address (seed wallets only). */
  addReceiveAddress(): Promise<{ ok: boolean; error?: string }>;
  /** Gap-limit scan for receive addresses this seed has ALREADY used elsewhere,
   *  raising the wallet's address count to cover them (never lowering it) and
   *  refreshing balances when it found any. Requires an unlocked wallet; a 'pk'
   *  wallet is single-address and returns found:0. Never throws — failures land
   *  in addressScan.error and in the returned `error`. */
  scanForUsedAddresses(opts?: { accounts?: boolean; byItself?: boolean }): Promise<{ ok: boolean; found?: number; error?: string }>;
  /** Add the next account of the ACTIVE, unlocked UTXO seed wallet and switch
   *  to it without locking. */
  addUtxoAccount(): Promise<{ ok: true; id: string } | { ok: false; error: string }>;
  /** Add the next MetaMask-style account (next address index) on the ACTIVE,
   *  unlocked EVM seed wallet and switch to it without locking. */
  addEvmAccount(name?: string): Promise<{ ok: true; id: string } | { ok: false; error: string }>;
  /** Find used accounts (balance or nonce on any configured EVM chain) on the
   *  active EVM seed and create the missing entries up to the highest used. */
  discoverEvmAccounts(): Promise<{ ok: boolean; added: number; error?: string }>;
  /** Dismiss the "found N accounts" notice. */
  clearEvmAccountScan(): void;
  /** Load (and lazily probe) the active chain's per-seed account visibility. */
  loadEvmAccountVisibility(): Promise<void>;
  refreshEvmAccountsOnChain(seedGroup: string, chainKey: string): Promise<void>;

  // --- multi-wallet actions -------------------------------------------------
  loadWallets(): Promise<void>;
  switchWallet(id: string): Promise<void>;
  /** Nothing of a wallet stays on screen, where no lock or switch drops it: a restore that replaces the
   *  wallets, and the old version's wallets brought in again. The app password's key stays held. */
  leaveWallet(): void;

  // --- chain switching (MetaMask-style network switcher) --------------------
  /** Make `chainId` the active chain by switching to the wallet that lives on
   *  it (walletOnChain picks which). No-op when that chain is already active, or
   *  when it has no wallet yet — call enableChain for that. */
  switchChain(chainId: string): Promise<void>;
  /** Open ONE NAMED wallet that already lives on `chainId`: the switcher's
   *  "Open a wallet you already have" choice, for a chain the active wallet's
   *  own phrase has no wallet on. No-op when that wallet is not on the chain. */
  openWalletOnChain(walletId: string, chainId: string): Promise<void>;
  /** The recorded per-seed account visibility of ANY EVM chain (not only the
   *  active one): seedGroup -> account indexes known used there, undefined for
   *  a seed with no record. Read only; probes nothing and changes no state. */
  readEvmAccountsSeenOn(chainKey: string): Promise<Record<string, number[] | undefined>>;
  /** Derive a NEW wallet on `chainId` from the ACTIVE wallet's EXISTING secret,
   *  so the user never retypes their recovery phrase. `password` is the ACTIVE
   *  wallet's password ('' for a passwordless wallet). Returns {ok:false,error}
   *  on a wrong password, an already-enabled chain, or any failure, and creates
   *  nothing in those cases. A lock since the press answers {ok:false}, and
   *  what was written by then stays in the list.
   *  For the Monero target `opts.moneroUsedBefore` is the user's answer to "used with Monero before?" (the switcher's
   *  checkbox): true scans from the release floor, false from today's tip,
   *  absent lets the service decide from the phrase's origin (§6.6).
   *  `opts.moneroRestoreHeight` (from the switcher's optional "First used
   *  around" date) overrides both: the scan starts there. */
  enableChain(
    chainId: string,
    password: string,
    opts?: { moneroUsedBefore?: boolean; moneroRestoreHeight?: number },
  ): Promise<{ ok: boolean; error?: string; needsPassword?: boolean }>;
  /** Re-read `canEnableChainWithoutPassword` from the service. Never throws. */
  refreshEnableChainWithoutPassword(): Promise<boolean>;

  addWalletStart(): void;
  cancelAddWallet(): void;
  /** Both answer the line to say where the change did not happen, and nothing otherwise. */
  renameWallet(id: string, name: string): Promise<string | undefined>;
  removeWallet(id: string): Promise<string | undefined>;
  /** Open the ACTIVE Monero wallet in this page's worker (no-op when it is
   *  already open, when the active wallet is another family, or when this
   *  build has no Monero engine). Every Monero refresh starts here. */
  openMoneroHost(): Promise<void>;
  /** Close the open Monero wallet: save, close, terminate the worker (lock,
   *  wallet switch, window close). Safe to call when nothing is open. */
  closeMoneroHost(): Promise<void>;
  /** Land on the Monero wallet the SERVICE just made active and unlocked
   *  (addMoneroAccount from the chain switcher, importMoneroWallet from the
   *  import screen): the same on-screen reset importWallet does, then the
   *  wallet list and the first refresh, which opens the wallet and scans. */
  openAddedMoneroWallet(walletId: string): Promise<void>;

  // --- Zcash and Bittensor ----------------------------------------------------
  /** A COPY of the active Zcash wallet's keys for the transaction builder
   *  (zcashSend.ts zeroes it right after the build). Throws when locked or
   *  when the active wallet is not a Zcash wallet. A thin pass-through to the
   *  service, exposed here because Zcash has no open-host object the way
   *  Monero does to carry keys through this store privately. */
  zcashKeysOfActive(): ZcashKeys;
  /** Relay a reviewed Zcash plan behind the SAME arming gate every other
   *  family's broadcast honours (arm(true) first, exactly as confirmTaoSend
   *  and broadcastEvmPlan require): the plan is already signed at review
   *  time, so this gate, not a disabled button, is what stands between the
   *  review screen and the network. Throws ZcashSendError('broadcast-failed',
   *  'Confirm the send first.') when not armed; always closes the gate after. */
  confirmZcashSend(plan: ZcashSendPlan, opts?: { to?: string }): Promise<{ txid: string }>;
  /** Forget the expired sends the user has seen (their local records too). */
  dismissExpiredZcashSends(): Promise<void>;
  /** Build a Bittensor send for review (runtime guard, nonce, fee from the
   *  node, signed). Throws TaoSendError / TaoRuntimeChangedError for
   *  the screen to show inline; the plan lands in `taoSend`. */
  buildTaoSend(input: TaoSendInput): Promise<TaoSendPlan>;
  /** Pre-flight and submit the reviewed plan behind the arming gate, record
   *  the local send, and start watching for inclusion (`tao.pending`). */
  confirmTaoSend(): Promise<{ hash: string }>;
  clearTaoSend(): void;
  /** Build a NEB payment for review: fresh outputs, lock state and node info
   *  every time, signed and self-verified. Throws NebSendError for the screen
   *  to show inline; the plan lands in `nebSend`. */
  buildNebSend(input: NebSendInput): Promise<NebSendPlan>;
  /** Verify the reviewed plan once more and relay it behind the arming gate. */
  confirmNebSend(): Promise<{ txid: string }>;
  clearNebSend(): void;
  /** Import a NEB secret (64 hex) as a new single-address NEB wallet. Throws
   *  with a message the form can show. */
  importNebKeyWallet(secretHex: string, password: string, name?: string): Promise<void>;
  /** The active NEB wallet's 64-hex secret behind the password; null when the
   *  password is wrong. */
  revealNebSecret(password: string): Promise<string | null>;

  // --- reveal secrets (password-gated) --------------------------------------
  revealMnemonic(password: string): Promise<string | null>;
  revealPrivateKey(password: string): Promise<string | null>;
  refresh(opts?: { silent?: boolean }): Promise<void>;
  /** Start the network side afresh, then refresh: the app was just resumed
   *  (a phone wakes it after any length of sleep) or the user pulled to
   *  refresh. Whatever was in flight before may never report back, and an
   *  Electrum socket that slept with the phone is dead. */
  wake(): Promise<void>;
  /**
   * Fetch ONE page of Activity older than what is already listed, and append
   * it (see `olderHistory`). One request per call, never two at once: the
   * gateway rate-limits a burst, and paging must not become one. A no-op on a
   * source that cannot go deeper, which is exactly what `canLoadOlder: false`
   * tells the UI to say instead of showing an empty page.
   */
  loadOlderActivity(): Promise<void>;
  /** Fetch live USD prices and merge them into `prices` (best-effort, never throws). */
  loadPrices(): Promise<void>;
  /** Fetch owner-authored notifications from the gateway (best-effort, never
   *  throws). No-op on a build with no gateway; throttled to NOTIF_REFRESH_MS
   *  unless `force` is set (Home mount forces); a failed fetch leaves the last
   *  list. */
  loadNotifications(opts?: { force?: boolean }): Promise<void>;
  /** Dismiss a notification: add its DISMISSAL KEY (`id@rev`, from
   *  services/notifications.ts dismissalKey) to the persisted set, so the banner
   *  moves on to the next matching notice (or hides). A bare id is accepted and
   *  read as revision 0, which is both what the old build stored and what a
   *  notice with no `rev` parses to. */
  dismissNotification(key: string): Promise<void>;
  startAutoRefresh(): void;
  stopAutoRefresh(): void;
  addAsset(name: string): Promise<{ ok: true } | { ok: false; error: string }>;
  removeAsset(name: string): void;
  /** Remove SEVERAL assets from the list in one action (the list's edit mode).
   *  Exactly what removeAsset does, in one write per storage key instead of one
   *  per name — removeAsset itself is a call to this with a single name, so the
   *  two can never drift apart. Protected assets in the list are ignored. */
  removeAssets(names: readonly string[]): void;
  /** Persist the user's manual row order for the ACTIVE wallet on the ACTIVE
   *  chain. `names` is the full non-native display order. */
  setAssetOrder(names: readonly string[]): void;
  /** Read the manual row order for the active wallet + chain into state. Called
   *  wherever either of those changes. */
  loadAssetOrder(): Promise<void>;
  /** Add an ERC-20 by CONTRACT ADDRESS on the active EVM chain: symbol and
   *  decimals are read from the chain (never trusted from the input), the token
   *  is tracked for this account and chain, and balances refresh. */
  addEvmToken(contractAddress: string): Promise<{ ok: true } | { ok: false; error: string }>;
  /** Import EVERY ERC-20 the active account holds on the active EVM chain (via
   *  the provider's token index; needs a keyed provider, see `evm.chains[].alchemy`)
   *  as tracked tokens; the user removes what they do not want. Returns how
   *  many were added and how many the index listed without usable metadata. */
  importEvmTokens(opts?: {
    /** Only tokens with a Trust Wallet assets entry (a community-listed mark):
     *  airdrop/spam tokens have none. Their marks come along for free. */
    trustedOnly?: boolean;
  }): Promise<{ ok: true; added: number; skipped: number; untrusted: number } | { ok: false; error: string }>;
  /** Find tokens by name or symbol (or an address prefix) in the active EVM
   *  chain's public token list, for the Add token field. Purely a lookup: the
   *  caller adds a hit with addEvmToken(hit.address) like any pasted address. */
  searchEvmTokens(query: string): Promise<{ ok: true; results: TokenSearchHit[] } | { ok: false; error: string }>;
  loadWalletAssets(): Promise<void>;
  /** Mark all current activity as seen (clears the badge); persists per wallet. */
  markActivitySeen(): void;
  // --- Satori pool staking (SATORI on Base) ---------------------------------
  /** Reload open pools + per-address lender status for all SATORIEVR-holding
   *  addresses of the active wallet. Errors set staking.error (never throw). */
  refreshStaking(): Promise<void>;
  /** Register every SATORIEVR-holding address as a lender of `poolAddress`
   *  (leave-then-join handled server-side). Refreshes status after. */
  joinPool(poolAddress: string): Promise<{ ok: boolean; error?: string }>;
  /** Deregister every SATORIEVR-holding address from its pool. Refreshes after. */
  leavePool(): Promise<{ ok: boolean; error?: string }>;
  /** Append a staking event to the active wallet's persisted list (newest first,
   *  capped) and to in-memory state. Called on a successful join/leave. */
  recordStakingEvent(event: StakingEvent): void;

  /** Build a send plan. `feeRateSatPerByte` is the user's chosen rate from
   *  estimateFeeOptions() (option or custom); omitted = the wallet probes the
   *  server itself. The service re-clamps ANY passed rate into the chain's
   *  [floor, ceiling] policy band, so this can never drain funds or undercut
   *  the relay floor even with a poisoned value. */
  buildSend(
    /** The amount AS TYPED. Deliberately text, not a number: parsing it here
     *  with the chain's own `decimals` keeps the value off a float entirely,
     *  which is what the old parseFloat -> multiply path could not do. */
    amountText: string,
    to: string,
    assetId: string,
    feeRateSatPerByte?: bigint,
  ): Promise<LiveSendPlan | null>;
  estimateMaxEvr(
    feeRateSatPerByte?: bigint,
  ): Promise<{
    maxDecimal: number;
    feeDecimal: number;
    /** The same maximum as EXACT text, for putting straight into the amount
     *  field. maxDecimal is for arithmetic and display only. */
    maxText: string;
  }>;
  /** Fee options for the ACTIVE chain (speed curve where the chain really has
   *  one, plus floor/ceiling/default for display and custom-rate validation).
   *  NEVER rejects: if even the service's own degraded path throws, this
   *  resolves to the chain's static policy defaults (differentiated: false),
   *  so the send screen is never blocked and never silently unbounded. */
  estimateFeeOptions(): Promise<FeeEstimate>;
  clearSendPlan(): void;
  arm(on: boolean): void;
  broadcast(rawHex: string): Promise<string>;
  verifyPassword(password: string): Promise<boolean>;
  /** Change the ACTIVE wallet's own password. `{ok:false}` with no `error` means
   *  the current password was wrong (the only thing the form can say about it);
   *  with an `error` it is a failure that is NOT about the password, and that
   *  string is what the user must be shown instead. */
  changePassword(
    oldPassword: string,
    newPassword: string,
  ): Promise<{ ok: boolean; error?: string }>;
  setRequirePasswordToSend(on: boolean): void;
  /** Empty is the chain's own explorer. False, and nothing changed, for any other text that is no https://
   *  address with {txid} in it. */
  setExplorerUrlTemplate(url: string): boolean;
  setAutoLockMinutes(minutes: number): void;
  setSettingsMode(mode: SettingsMode): void;
  /** Hide (or show again) the zero-balance rows on Home. Persisted globally. */
  setHideZeroBalances(hide: boolean): void;
  setHideBalances(hide: boolean): void;
  /** Show or hide a chain. Refuses silently for a chain that must stay visible
   *  (see chainHideBlockedReason), so a stale UI cannot force a bad state. */
  setChainHidden(chainId: string, hidden: boolean): void;
  setNotifyDeposits(on: boolean): void;
  setEvmDefaultWallet(on: boolean): void;
  // --- Electrum server pool (user-managed) ----------------------------------
  /** `unanswered` is the address as listed, when the server did not answer. */
  addElectrumServer(url: string): Promise<{ ok: true; unanswered?: string } | { ok: false; error: string }>;
  removeElectrumServer(url: string): void;
  resetElectrumServers(): void;
  /** Ping every configured server (wss connect + block height) and set the dots. */
  checkServers(): Promise<void>;
  resetLiveWallet(): Promise<void>;
}

/** Fresh (unloaded) staking snapshot — used to reset `staking` on lock/switch/
 *  remove so one wallet's server-truth staking data never leaks onto another's
 *  screen (the same reasoning as clearing pinnedAssets/hiddenAssets/txs there). */
function emptyStaking(): StakingState {
  return { pools: [], featured: [], addressStatuses: [], loading: false, submitting: false, error: null, loaded: false };
}

/** Fresh (never-run) address-scan snapshot. Reset alongside `staking` on lock /
 *  switch / remove so one wallet's "found 3 addresses" never shows on another's. */
export interface EvmAccountScanState {
  scanning: boolean;
  added: number | null;
  error: string | null;
}

function emptyEvmAccountScan(): EvmAccountScanState {
  return { scanning: false, added: null, error: null };
}

/** The scan the screen is waiting for. Emptying addressScan (a lock, another
 *  wallet) disowns a scan still running. */
let addressScanRun: object | null = null;

function emptyAddressScan(): AddressScanState {
  addressScanRun = null;
  return { scanning: false, scanned: 0, result: null, error: null };
}

/** What the screens of one wallet had read and planned, emptied: the next one's start without it. Made at
 *  each call: emptyAddressScan disowns a scan. */
function emptiedOfWallet() {
  latestClaim = null; // and a scan an unlock still owes is not started
  return {
    assets: [],
    txs: [],
    // The badge and any history warning belong to the wallet being left.
    activitySeen: emptyActivitySeen(),
    unreadActivity: 0,
    historyIssue: null,
    historyLoading: false,
    olderHistory: emptyOlderHistory(),
    stakingEvents: [],
    network: null,
    offline: false,
    sendPlan: null,
    evmSend: null,
    // Staking is per account AND per chain, exactly like the token lists.
    evmStaking: { snapshot: null, loading: false, plan: null, planning: false },
    satoriRewards: EMPTY_SATORI_REWARDS,
    swap: EMPTY_SWAP,
    swapStatus: null,
    // Token lists are per wallet AND per chain; loadWalletAssets reads the new account's own, so the old
    // account's must not show meanwhile.
    evmTokens: { tracked: [], discovered: [] },
    // Same reasoning for the manual row order (loadWalletAssets reads it).
    assetOrder: [],
    pendingMnemonic: null,
    pendingMnemonicHasPassphrase: false,
    addingWallet: false,
    error: null,
    syncProgress: null,
    lastSyncAt: null,
    staking: emptyStaking(),
    addressScan: emptyAddressScan(),
  };
}

// PRICES: every ticker (EVR, SATORI, RVN, LTC, BTC, DOGE, the EVM natives,
// and whatever else the gateway is configured to publish) comes from ONE call
// in services/prices.ts. The LTC/BTC/DOGE CoinEx fetchers that used to live
// here went with it: a store build now talks to the Satori GO gateway like
// every other build, so there is no second price path to keep in step.

// Auto-refresh lives at module scope (not in state) so it never triggers a
// re-render and survives store selector churn. Guarded so it can't stack.
let autoRefreshTimer: ReturnType<typeof setInterval> | null = null;

/** The Monero open in flight, if any (openMoneroHost): a second caller waits
 *  for it instead of spawning a second worker for the same wallet. */
let moneroOpening: Promise<void> | null = null;
/** Whose it is, while there is one. */
let moneroOpeningId = '';
let silentRefreshInFlight = false;
/** When the quiet refresh in flight began. One that started before a phone
 *  slept may never report back; past SILENT_REFRESH_STALE_MS the next tick
 *  stops waiting for it, so the poll can never stop for good. */
let silentRefreshSince = 0;
const SILENT_REFRESH_STALE_MS = 60_000;

// The FULL background tx classification currently running (identified by the
// run OBJECT, not just its address). Both auto-refresh ticks and manual
// refreshes check this so they never start a second concurrent classification
// for the SAME wallet (which would just double the work). A refresh for a
// DIFFERENT address (wallet switch) is allowed to start — the old run's results
// are then discarded by its own address guard. Identity (not address) matters
// for the cleanup: after lock -> unlock of the SAME wallet, a late-finishing old
// run must not clear the marker owned by the newer run, or a third concurrent
// sync could start against the same address.
let txSyncRun: { address: string; reader: TransactionCacheProvider } | null = null;

// Which wallet on which chain (its provider) flipped `syncing` to 'initial'. A
// late-finishing refresh for a PREVIOUS wallet or chain must never clear (or
// leave stuck) the banner of the one now active, so clearing is guarded by this
// module-level marker. The address alone cannot say: two chains can share it.
let initialSync: { address: string; reader: TransactionCacheProvider } | null = null;

/** The EVM chain the ACTIVE EVM account is showing, from state (pure), or null
 *  for a UTXO wallet / a build without the engine. */
export function activeEvmChain(state: Pick<LiveState, 'evm'>): EvmChainInfo | null {
  const key = state.evm.activeChainKey;
  return key ? (state.evm.chains.find((c) => c.key === key) ?? null) : null;
}

/** Said when a review and the wallet now open are not of one wallet. */
const WALLET_CHANGED = 'The wallet changed. Start the payment again.';

/** Taken before a wait on the node: tells, after it, whether the same wallet, account and network are
 *  still the open ones. What a node answers for others must never land on this page. */
function evmStillOpen(get: () => LiveState): () => boolean {
  const open = () => [svc.activeWalletId(), get().address, get().evm.activeChainKey].join();
  const before = open();
  return () => open() === before;
}

/** One nonce tracker for the session (keyed by chain and account inside),
 *  created lazily through the flag-guarded modules on the first EVM send. */
let evmNonces: EvmNonceTracker | null = null;
/** That tracker, for a send made outside this store (a shared wallet's payment). */
export function liveEvmNonces(evm: { EvmNonceTracker: new () => EvmNonceTracker }): EvmNonceTracker {
  return (evmNonces ??= new evm.EvmNonceTracker());
}

/** eth_getCode answers, keyed `${chainKey}:${lowercased address}`. The send
 *  form asks on every recipient it sees, so without this a corrected typo
 *  re-asks the node for an address it already resolved. Only definitive
 *  answers are cached: a failure stays uncached so the next look retries.
 *  An address that HAS code keeps it forever (self-destruct was removed by
 *  EIP-6780), and an address that has none can only gain some through a
 *  deployment, which is not a change this wallet must catch mid-form. */
const evmCodeCache = new Map<string, boolean>();

type LiveSet = StoreApi<LiveState>['setState'];

/** Bumped by every lock(). What waits for a password key or a write compares it before it goes on. A lock that
 *  came meanwhile wins: nothing is opened over it, and nothing of a session opened since is taken away. */
let lockGeneration = 0;

/** True where what a door made is not to be landed on. A lock since `generationAtStart`: the page is left to
 *  whoever unlocked since (the service, asked after its own count, took nothing). The app's key gone with no
 *  lock of ours (another page changed the app password): the page locks. */
function landedAfterLock(get: LiveGet, generationAtStart: number, appWasUnlocked: boolean): boolean {
  if (lockGeneration !== generationAtStart) return true;
  if (!appWasUnlocked || svc.appUnlocked()) return false;
  get().lock();
  return true;
}
type LiveGet = StoreApi<LiveState>['getState'];

/** `press`, told the count of locks at the press. Where a lock came since, its answer is no, whatever its work said. */
function noAfterLock<A extends unknown[], R>(press: (generationAtPress: number, ...args: A) => Promise<R>) {
  return async (...args: A): Promise<R | { ok: false }> => {
    const generationAtPress = lockGeneration;
    const answer = await press(generationAtPress, ...args);
    return lockGeneration === generationAtPress ? answer : { ok: false };
  };
}

/** The end of work a lock came over: the list is read again, so the lock screen names what its password opens. */
function leftByLock(get: LiveGet) {
  void get().loadWallets();
  return { ok: false as const, error: '' };
}

/** A lock since `generation`, and the service holds what was opened after it: the page is that session's, and work
 *  begun before the lock leaves it as it is. */
function openedSinceLock(generation: number): boolean {
  return lockGeneration !== generation && (svc.isUnlocked() || svc.appUnlocked());
}

/** A lock came before the words or the key typed into the add-wallet form were handed to the service: the form
 *  is gone, so the lock screen says they were not saved, while one stands (LiveImportMonero's sentence). Once the
 *  service has them they are saved, lock or not. */
function sayUnsaved(set: LiveSet, get: LiveGet) {
  const { phase } = get();
  if (phase === 'locked' || phase === 'app-locked') set({ error: 'The app locked before this wallet was saved. Unlock and import it again.' });
}

/**
 * What a SEED import does around the service call: close the Monero worker of
 * the wallet being left, run `doImport`, then land on the new wallet (active,
 * unlocked, on-screen data reset, first refresh, the one-time account/gap scan).
 * importWallet and enableChain's no-password sibling path share it, so a sibling
 * made either way lands byte-for-byte the same. Throws (after setting `error`)
 * when `doImport` throws, so nothing is landed on.
 */
async function landSeedImport(set: LiveSet, get: LiveGet, evmKey: string | null, doImport: () => Promise<void>) {
  set({ error: null });
  const generation = lockGeneration;
  const typed = get().phase === 'onboarding';
  try {
    // enableChain lands here too (a UTXO or EVM sibling derived from the
    // active phrase): a Monero wallet that was active a moment ago keeps
    // its worker, and with it the view and spend keys, unless it is closed
    // here. svc.import zeroes the page copy of the keys but knows nothing
    // about the worker. See createWallet.
    await get().closeMoneroHost();
    // A lock since the press: the service, asked after it, would open what it makes. It is not asked.
    if (lockGeneration !== generation) return typed ? sayUnsaved(set, get) : undefined;
    const appWasUnlocked = svc.appUnlocked();
    await doImport();
    if (landedAfterLock(get, generation, appWasUnlocked)) {
      void get().loadWallets();
      return;
    }
    const address = svc.getAddress(0);
    set({
      phase: 'ready',
      address,
      addresses: [{ index: 0, address }],
      assets: [],
      txs: [],
      network: null,
      offline: false,
      addingWallet: false,
      syncProgress: null,
      lastSyncAt: null,
      addressScan: emptyAddressScan(),
      // Staking figures belong to the account that was active a moment ago,
      // exactly like the balances cleared above. Home now shows a staked
      // total under the hero, so a leftover snapshot here would print another
      // account's stake under this one's balance.
      evmStaking: { snapshot: null, loading: false, plan: null, planning: false },
      satoriRewards: EMPTY_SATORI_REWARDS,
      swap: EMPTY_SWAP,
      swapStatus: null,
    });
    void get().loadWallets();
    void get().loadWalletAssets();
    // IMPORT is the one moment a gap-limit scan is worth its cost: the seed
    // may already have been used in another wallet, on addresses this one has
    // never derived, which is exactly the "my imported wallet shows a smaller
    // balance than I expect" case. Deliberately NOT run on every refresh (up to
    // GAP_LIMIT+ sequential round-trips, and several of these chains run on
    // small volunteer servers), on unlock only where the reward key moves (see
    // rewardKeysRotate), and NOT on create: a freshly generated seed has no
    // history anywhere to find.
    //
    // Fire-and-forget and AFTER the first balance refresh. An EVM or NEB account
    // is one address, whole at that first read. Other words may hold coins on
    // more, so until the scan has looked, what is read of them is only a part:
    // the claim an open makes (whileOwed) says Syncing and shows no amount.
    const readThenLook = () =>
      get()
        .loadAddresses()
        .then(() => get().refresh())
        // An EVM account is ONE address, so there is no gap to scan -- but the
        // same words may already carry Account 2, 3, ... in MetaMask, which is
        // the EVM shape of the exact same "my imported wallet is missing funds"
        // problem. One batched probe per chain, on import only, for the same
        // reason (the EVM accounts design notes).
        // A NEB wallet is one address: nothing to scan for.
        .then(() =>
          evmKey !== null ? get().discoverEvmAccounts() : activeFamily() === 'neb' ? undefined : get().scanForUsedAddresses(),
        );
    void (evmKey !== null || activeFamily() === 'neb' ? readThenLook() : whileOwed(readThenLook));
  } catch (err) {
    // After a lock the old work's error is nobody's to read.
    if (lockGeneration === generation) set({ error: err instanceof Error ? err.message : String(err) });
    throw err; // re-throw so the UI form can detect failure
  }
}

/** "Add" met an entry of the address it would make (the service's 'already-added' carries it): it is
 *  marked and opened in place of a second one. False where the error is another. A lock since
 *  `generationAtStart`: marked, and not opened. */
async function openAlreadyAdded(get: LiveGet, generationAtStart: number, chainId: string, err: unknown): Promise<boolean> {
  const { walletId, seedId } = err as { walletId?: string; seedId?: string };
  if (!walletId) return false;
  if (seedId) await svc.markEntry(walletId, seedId);
  await openThere(get, generationAtStart, chainId, walletId);
  return true;
}

async function openThere(get: LiveGet, generationAtStart: number, chainId: string, walletId: string): Promise<void> {
  await get().loadWallets();
  if (lockGeneration !== generationAtStart) return;
  await get().openWalletOnChain(walletId, chainId);
}

/** Words brought in on a chain the import scans: owed that scan until one has ended whole, so an app
 *  closed before then looks again at its next open (needsWiderScan). */
const OWES_SCAN = { owesScan: true } as const;

/** The private-key twin of landSeedImport (importPrivateKeyWallet's landing). */
async function landPkImport(set: LiveSet, get: LiveGet, doImport: () => Promise<void>) {
  set({ error: null });
  const generation = lockGeneration;
  const typed = get().phase === 'onboarding';
  try {
    // See createWallet: the Monero worker of the wallet being left goes first.
    await get().closeMoneroHost();
    // A lock since the press: the service, asked after it, would open what it makes. It is not asked.
    if (lockGeneration !== generation) return typed ? sayUnsaved(set, get) : undefined;
    const appWasUnlocked = svc.appUnlocked();
    await doImport();
    if (landedAfterLock(get, generation, appWasUnlocked)) {
      void get().loadWallets();
      return;
    }
    const address = svc.getAddress(0);
    set({
      phase: 'ready',
      address,
      addresses: [{ index: 0, address }],
      assets: [],
      txs: [],
      network: null,
      offline: false,
      addingWallet: false,
      syncProgress: null,
      lastSyncAt: null,
      addressScan: emptyAddressScan(),
    });
    void get().loadWallets();
    void get().loadWalletAssets();
    void get()
      .loadAddresses()
      .then(() => get().refresh());
  } catch (err) {
    // After a lock the old work's error is nobody's to read.
    if (lockGeneration === generation) set({ error: err instanceof Error ? err.message : String(err) });
    throw err; // re-throw so the UI form can detect failure
  }
}

/** What enableChain says when the no-password path cannot be proven (no key,
 *  a stale key, a vault the key does not open). Not an error: the switcher
 *  shows the password field with this line, and the next attempt carries the
 *  password the way it always did. */
export const ENABLE_CHAIN_ENTER_PASSWORD = 'Enter your password to continue.';

function enableChainNeedsPassword(set: LiveSet): { ok: false; error: string; needsPassword: true } {
  set({ canEnableChainWithoutPassword: false, error: null });
  return { ok: false, error: ENABLE_CHAIN_ENTER_PASSWORD, needsPassword: true };
}

/** The app password's screen stands at a launch: one is required, and "Not now" (Android) has not been said. */
async function passwordOfferStands(): Promise<boolean> {
  return (await svc.appPasswordRequired()) && !(await offerDeclined());
}

/** The Android app: what copies a wallet with no password into a file, or puts it under a password just
 *  chosen, passes the phone's lock first, also while a wallet with a password of its own is the open one. */
async function passPhoneLockForNoPasswordWallets(): Promise<boolean> {
  return !useLiveStore.getState().wallets.some((w) => w.passwordless) || passPhoneLock();
}

/** Where the app lands with no app password: that screen while it stands; else the wallet, opened with
 *  nothing typed (on Android after the phone's lock); else its lock screen. `generation` is that of the press. */
async function landWithNoAppPassword(generation = lockGeneration): Promise<void> {
  const offered = await passwordOfferStands();
  if (openedSinceLock(generation)) return;
  if (offered) {
    useLiveStore.setState({ phase: 'force-app-password' });
    return;
  }
  const { wallets, activeWalletId, unlock } = useLiveStore.getState();
  const active = wallets.find((w) => w.id === activeWalletId);
  // A tapped notice of a wallet with a password leads past this one: the phone's lock is not asked on the way.
  const to = active?.passwordless ? await noticeWallet() : undefined;
  if (openedSinceLock(generation)) return;
  const past = wallets.some((w) => w.id === to && !w.passwordless);
  if (active?.passwordless && !past && (await unlock(''))) return;
  // After a lock its screen stands.
  if (lockGeneration === generation) useLiveStore.setState({ phase: 'locked' });
}

/** `error` where unlock() or unlockApp() was refused the password: both answer false for any other failure too. */
export const WRONG_PASSWORD = 'Incorrect password';

export const useLiveStore = create<LiveState>((set, get) => ({
  // --- initial state --------------------------------------------------------
  phase: 'boot',
  appPasswordSet: false,
  appUnlocked: false,
  canEnableChainWithoutPassword: false,
  recoveryCodeSet: false,
  restoredWallets: [],
  restoredUntold: 0,
  address: '',
  addresses: [],
  assets: [],
  pinnedAssets: [],
  hiddenAssets: [],
  assetOrder: [],
  txs: [],
  prices: {},
  priceChanges24h: {},
  priceTable: {},
  notifications: [],
  notificationsFetchedAt: 0,
  dismissedNotificationKeys: [],
  unreadActivity: 0,
  activitySeen: emptyActivitySeen(),
  historyIssue: null,
  historyLoading: false,
  olderHistory: emptyOlderHistory(),
  stakingEvents: [],
  network: null,
  evm: { chains: [], activeChainKey: null },
  evmTokens: { tracked: [], discovered: [] },
  evmSend: null,
  loadingEvmSend: false,
  evmStaking: { snapshot: null, loading: false, plan: null, planning: false },
  satoriRewards: EMPTY_SATORI_REWARDS,
  swap: EMPTY_SWAP,
  swapStatus: null,
  monero: { chain: null, ...EMPTY_MONERO },
  zcash: { chain: ZCASH_CHAIN, ...EMPTY_ZCASH },
  tao: { chain: TAO_CHAIN, ...EMPTY_TAO },
  taoSend: null,
  loadingTaoSend: false,
  neb: { chain: NEB_CHAIN, ...EMPTY_NEB },
  nebSend: null,
  loadingNebSend: false,
  wallets: [],
  activeWalletId: null,
  addingWallet: false,
  requirePasswordToSend: true,
  explorerUrlTemplate: DEFAULT_EXPLORER_URL,
  autoLockMinutes: DEFAULT_AUTO_LOCK_MINUTES,
  settingsMode: 'basic',
  hideZeroBalances: false,
  hideBalances: false,
  hiddenChains: [],
  notifyDeposits: true,
  evmDefaultWallet: false,
  electrumServers: [...DEFAULT_ELECTRUM_SERVER_URLS],
  serverStatus: {},
  addressBook: [],
  connectedSites: [],
  pendingMnemonic: null,
  pendingMnemonicHasPassphrase: false,
  sendPlan: null,
  staking: {
    pools: [],
    featured: [],
    addressStatuses: [],
    loading: false,
    submitting: false,
    error: null,
    loaded: false,
  },
  addressScan: emptyAddressScan(),
  evmAccountScan: emptyEvmAccountScan(),
  evmAccountsOnChain: {},
  loadingRefresh: false,
  loadingSend: false,
  offline: false,
  error: null,
  syncing: 'idle',
  switchingTo: null,
  syncProgress: null,
  lastSyncAt: null,

  // --- vault presence -------------------------------------------------------
  async exists() {
    try {
      return await svc.exists();
    } catch {
      return false;
    }
  },

  // --- init -----------------------------------------------------------------
  async init() {
    set({ phase: 'boot', error: null });
    const generation = lockGeneration;
    // Kick a price fetch immediately (non-blocking) — prices are independent of the
    // wallet phase, so they can start loading before any unlock/refresh happens.
    void get().loadPrices();
    // The EVM chains this build carries (an empty list without --evm). Loaded
    // once here so every screen can key its EVM affordances off state and never
    // import the registry directly.
    void loadEvmChainInfos().then((chains) => {
      evmChainInfos = chains;
      set((s) => ({ evm: { ...s.evm, chains } }));
    });
    // The Monero row (null without --monero), same discipline: loaded once so
    // the switcher, the picker and Settings key their Monero affordances off
    // state and never import the engine directly.
    void loadMoneroChainInfo().then((chain) => {
      moneroChainInfo = chain;
      set((s) => ({ monero: { ...s.monero, chain } }));
    });
    // The address book's Monero check rides on the same flag-guarded loader:
    // a plain build never sees the engine, and can never have a Monero wallet
    // active to add a Monero contact to.
    void loadMoneroModules().then((monero) => {
      moneroAddressValidator = monero ? (address: string) => monero.isValidMoneroAddress(address, 'mainnet') : null;
    });
    // Load the persisted pin/hide lists + live settings up-front so the first
    // refresh already reflects the user's curated set and preferences.
    const [
      storedRequirePw,
      storedExplorer,
      storedAutoLock,
      storedNotify,
      storedServers,
      addressBook,
      storedSettingsMode,
      storedHiddenChains,
      storedHideZeroBalances,
      storedHideBalances,
      storedDismissedNotifs,
      storedEvmDefault,
    ] = await Promise.all([
      readValue<boolean>(REQUIRE_PW_KEY),
      readValue<string>(EXPLORER_URL_KEY),
      readValue<number>(AUTO_LOCK_MINUTES_KEY),
      readValue<boolean>(NOTIFY_DEPOSITS_KEY),
      readList(ELECTRUM_SERVERS_STORAGE_KEY),
      readAddressBook(),
      readValue<string>(SETTINGS_MODE_KEY),
      readList(HIDDEN_CHAINS_KEY),
      readValue<boolean>(HIDE_ZERO_BALANCES_KEY),
      readValue<boolean>(HIDE_BALANCES_KEY),
      readList(NOTIF_DISMISSED_KEY),
      readValue<boolean>(EVM_DEFAULT_WALLET_KEY),
    ]);
    set({
      addressBook,
      // Default FALSE: another installed wallet keeps window.ethereum unless the
      // user makes Satori GO the default.
      evmDefaultWallet: storedEvmDefault === true,
      // Default FALSE: a stored choice wins, otherwise no password and no tick.
      requirePasswordToSend: resolveRequirePasswordToSend(storedRequirePw),
      // Default BASIC: the expert sections (servers, diagnostics, raw addresses)
      // are the ones where a wrong move costs something, so they are opt-in.
      settingsMode: storedSettingsMode === 'expert' ? 'expert' : 'basic',
      // Default FALSE — nothing is hidden until the user asks for it. A wallet
      // that quietly drops rows on first run would be lying about what it holds.
      hideZeroBalances: storedHideZeroBalances === true,
      hideBalances: storedHideBalances === true,
      // Normalised the same way setChainHidden stores them (a UTXO id through
      // networkFor, an engine or EVM target verbatim) so a stale or renamed id
      // cannot hide a chain by accident, and the home-chain rule is re-applied
      // on read rather than trusted from disk.
      hiddenChains: normalizeStoredHiddenChains(storedHiddenChains),
      // Default TRUE — notify on incoming funds unless the user turned it off.
      notifyDeposits: typeof storedNotify === 'boolean' ? storedNotify : true,
      explorerUrlTemplate:
        typeof storedExplorer === 'string' && storedExplorer.trim()
          ? storedExplorer
          : DEFAULT_EXPLORER_URL,
      // Default 5 minutes; 0 means never. Guard against malformed stored values.
      autoLockMinutes:
        typeof storedAutoLock === 'number' && Number.isFinite(storedAutoLock) && storedAutoLock >= 0
          ? storedAutoLock
          : DEFAULT_AUTO_LOCK_MINUTES,
      // User-managed server pool (falls back to the built-in defaults).
      electrumServers:
        storedServers.length > 0 ? storedServers : [...DEFAULT_ELECTRUM_SERVER_URLS],
      // Notifications the user has already dismissed (global across wallets).
      // MIGRATED on read: a bare id written by a build from before revisions
      // existed becomes `id@0`, so an upgrade does not bring every closed notice
      // back. The migrated shape is written back on the next dismissal.
      dismissedNotificationKeys: migrateDismissedKeys(storedDismissedNotifs),
    });
    // The active chain's server pool + explorer template are loaded and applied
    // by loadWallets() below (it knows the active wallet's chain), BEFORE the
    // first connect/refresh, so the wallet honours the user's servers from the
    // start on whichever chain is active.
    try {
      const exists = await svc.exists();
      await get().loadWallets();
      // Load THIS wallet's own pin/hide lists (per-wallet; migrates any legacy
      // global list into the active wallet exactly once).
      await get().loadWalletAssets();
      // Is there an app password, and does this session already hold its key?
      // FALSE on every install that never set one, and then nothing below this
      // line differs from what it has always done.
      const appPasswordSet = await svc.hasAppPassword();
      const recoveryCodeSet = appPasswordSet && (await svc.hasRecoveryCode());
      // Asked after the last wait: a lock and an unlock may have come during it.
      set({ appPasswordSet, appUnlocked: svc.appUnlocked(), recoveryCodeSet });
      // Does this device still have a wallet that opens with NO password, and no
      // app password to protect it with (the app-password design notes §12)? False
      // on every install that has neither, and then nothing below this line
      // differs from what it has always done.
      // The Android app: an offer, not made again once "Not now" was said (services/phoneLock.ts).
      const forceAppPassword = exists && (await passwordOfferStands());
      if (openedSinceLock(generation)) return;
      if (!exists) {
        set({ phase: 'onboarding' });
      } else if (forceAppPassword) {
        // BEFORE every other branch, deliberately, including `svc.isUnlocked()`:
        // a page whose service already holds a seed from earlier in its own
        // session must not walk past the screen either. The only way out of it
        // is setting the password (or Android's "Not now"), so "closed the
        // window" means "asked again at the next launch", which is what forced
        // has to mean.
        set({ phase: 'force-app-password' });
      } else if (svc.isUnlocked()) {
        // Wallet was already unlocked in this session (re-open).
        const address = svc.getAddress(0);
        set({ phase: 'ready', address });
        await get().loadAddresses();
        await get().refresh();
      } else if (appPasswordSet && !svc.appUnlocked()) {
        // §5: the app password gates the application; choosing a wallet comes
        // after it. Nothing about any individual wallet is decided here.
        set({ phase: 'app-locked' });
      } else if (appPasswordSet) {
        // The app is already open in this session (the popup was re-created but
        // the service instance survived): go straight to the per-wallet step.
        await get().openActiveWalletAfterAppUnlock();
      } else {
        // A passwordless active wallet has no password to ask for — auto-unlock
        // it with the empty passphrase and go straight to the ready wallet
        // instead of showing a lock screen.
        //
        // DELIBERATELY KEPT. Reaching here with a passwordless wallet means the
        // forced-setup branch above declined: on Android after "Not now", and
        // elsewhere only in the one damaged state where an app password CANNOT
        // be set (§12). Opening the wallet as it has always opened is the right answer
        // there: the alternative is a lock screen for a password that does not
        // exist, which is the brick this whole flow is written to avoid.
        await landWithNoAppPassword();
      }
    } catch (err) {
      if (!openedSinceLock(generation)) set({ phase: isAndroid ? 'unread' : 'onboarding', error: String(err) });
    }
  },

  // --- create ---------------------------------------------------------------
  async createWallet(
    password: string,
    name?: string,
    network: LiveNetworkId | EvmChainTarget | typeof NEB_NETWORK = 'mainnet',
    passphrase = '',
  ) {
    set({ error: null });
    const generation = lockGeneration;
    try {
      // The wallet being left may be a Monero wallet with its worker open (an
      // "Add wallet" from a Monero sibling): close it BEFORE the service
      // changes the active secret, so its keys never outlive the wallet that
      // owned them and another window can open it. Every path that makes a
      // different wallet active in this page does this (switchWallet,
      // importWallet, importPrivateKeyWallet, openAddedMoneroWallet, lock).
      await get().closeMoneroHost();
      if (lockGeneration !== generation) return;
      const evmKey = evmChainKeyOf(network);
      const isNeb = network === NEB_NETWORK;
      const { mnemonic } = await svc.create(password, {
        network: evmKey !== null || isNeb ? 'mainnet' : (network as LiveNetworkId),
        ...(evmKey !== null ? { family: 'evm' as const, evmChainKey: evmKey } : {}),
        // A NEB wallet with a phrase of its own (family 'neb'; the `network`
        // above is ignored for it, as it is for an EVM account).
        ...(isNeb ? { family: 'neb' as const } : {}),
        ...(name?.trim() ? { name: name.trim() } : {}),
        // Spread rather than always-present, so a create WITHOUT a passphrase
        // hands the service the exact same options object it got before this
        // existed. The service treats absent and '' identically; this keeps the
        // no-passphrase path provably untouched instead of merely equivalent.
        ...(passphrase ? { passphrase } : {}),
      });
      // Written and left shut: its recovery phrase is in Settings.
      if (landedAfterLock(get, generation, false)) {
        void get().loadWallets();
        return;
      }
      const address = svc.getAddress(0);
      // Stay in `onboarding` so LiveOnboarding renders the one-time recovery-phrase
      // backup screen (MnemonicView shows while pendingMnemonic is set). Advancing
      // to `ready` happens in clearPendingMnemonic ("I saved it — Continue").
      set({
        phase: 'onboarding',
        address,
        addresses: [{ index: 0, address }],
        pendingMnemonic: mnemonic,
        pendingMnemonicHasPassphrase: !!passphrase,
        assets: [],
        txs: [],
        network: null,
        offline: false,
        addingWallet: false,
        syncProgress: null,
        lastSyncAt: null,
        addressScan: emptyAddressScan(),
      });
      void get().loadWallets();
      void get().loadWalletAssets();
      // Fire-and-forget refresh; the mnemonic backup screen is shown first.
      void get()
        .loadAddresses()
        .then(() => get().refresh());
    } catch (err) {
      if (lockGeneration === generation) set({ error: err instanceof Error ? err.message : String(err) });
    }
  },

  clearPendingMnemonic() {
    // The user acknowledged their backup — now enter the ready wallet.
    set({ pendingMnemonic: null, pendingMnemonicHasPassphrase: false, phase: 'ready' });
  },

  // --- import ---------------------------------------------------------------
  async importWallet(
    mnemonic: string,
    password: string,
    name?: string,
    network: LiveNetworkId | EvmChainTarget | typeof NEB_NETWORK = 'mainnet',
    passphrase = '',
  ) {
    const evmKey = evmChainKeyOf(network);
    const isNeb = network === NEB_NETWORK;
    await landSeedImport(set, get, evmKey, () =>
      svc.import(
        mnemonic,
        password,
        evmKey !== null || isNeb ? 'mainnet' : (network as LiveNetworkId),
        name?.trim() || undefined,
        passphrase,
        evmKey !== null ? { family: 'evm', evmChainKey: evmKey } : isNeb ? { family: 'neb' } : OWES_SCAN,
      ),
    );
  },

  // --- import a single private key (Satori-style single-address wallet) ------
  async importPrivateKeyWallet(
    input: string,
    password: string,
    name?: string,
    network: LiveNetworkId | EvmChainTarget = 'mainnet',
  ) {
    // A single WIF/hex key becomes a one-address 'pk' wallet (how Satori-network
    // wallets are generated). An empty password makes it passwordless. On an
    // `evm:<key>` target either form becomes a single-address EVM account.
    const evmKey = evmChainKeyOf(network);
    await landPkImport(set, get, () =>
      svc.importPrivateKey(
        input.trim(),
        password,
        evmKey !== null ? 'mainnet' : (network as LiveNetworkId),
        name?.trim() || undefined,
        evmKey !== null ? { family: 'evm', evmChainKey: evmKey } : undefined,
      ),
    );
  },

  // --- address book ---------------------------------------------------------
  addContact(label: string, address: string) {
    const trimmedLabel = label.trim();
    const trimmedAddr = address.trim();
    if (!trimmedLabel) return { ok: false, error: 'Enter a name for this contact.' } as const;
    // Scoped to the ACTIVE chain (isValidContactAddress): the book used to
    // accept anything base58check/bech32-shaped, so a bc1q address was saved
    // as an "Evrmore" contact and a Monero address was refused outright.
    if (!isValidContactAddress(trimmedAddr)) {
      // Name the chain from its params, never from a ticker ladder: a hardcoded
      // list silently goes stale on the next chain (and on a rename), leaving the
      // user an error that points at the wrong network.
      return { ok: false, error: `Invalid ${chainDisplayName()} address.` } as const;
    }
    const { addressBook } = get();
    // Replace any existing contact with the same address, then sort by label.
    const next = [
      ...addressBook.filter((c) => c.address !== trimmedAddr),
      { label: trimmedLabel, address: trimmedAddr },
    ].sort((a, b) => a.label.localeCompare(b.label));
    persistValue(ADDRESS_BOOK_KEY, next);
    set({ addressBook: next });
    return { ok: true } as const;
  },

  renameContact(address: string, label: string) {
    const trimmedLabel = label.trim();
    if (!trimmedLabel) return { ok: false, error: 'Enter a name for this contact.' } as const;
    const { addressBook } = get();
    if (!addressBook.some((c) => c.address === address)) {
      return { ok: false, error: 'Contact not found.' } as const;
    }
    // Rename in place (address unchanged, already validated when added), re-sort.
    const next = addressBook
      .map((c) => (c.address === address ? { ...c, label: trimmedLabel } : c))
      .sort((a, b) => a.label.localeCompare(b.label));
    persistValue(ADDRESS_BOOK_KEY, next);
    set({ addressBook: next });
    return { ok: true } as const;
  },

  removeContact(address: string) {
    const next = get().addressBook.filter((c) => c.address !== address);
    persistValue(ADDRESS_BOOK_KEY, next);
    set({ addressBook: next });
  },

  // --- connected dApp sites ---------------------------------------------------
  // The background worker owns writes on approval; the UI here only reads and
  // revokes. Because the worker re-reads the key on EVERY dApp request, a
  // removal below takes effect immediately — no worker round-trip needed.
  // Entries are {origin, walletId} (M2 fix). Legacy bare-string entries are
  // migrated on read via the same normalizeApprovals used by the worker, binding
  // them to the current active wallet and pruning approvals for deleted wallets.
  async loadConnectedSites() {
    const raw = await readApprovalsRaw();
    const validIds = new Set(get().wallets.map((w) => w.id));
    const activeId = get().activeWalletId ?? '';
    const { entries, changed } = normalizeApprovals(raw, activeId, validIds);
    // Persist the migrated form so the store converges to the new shape.
    if (changed) persistValue(DAPP_APPROVED_ORIGINS_KEY, entries);
    const evmEntries = await readEvmApprovals(validIds);
    set({
      connectedSites: [
        ...entries,
        ...evmEntries.map((e) => ({ origin: e.origin, walletId: e.walletId, family: 'evm' as const })),
      ],
    });
  },

  async disconnectSite(origin: string, walletId: string) {
    // Re-read + migrate from storage first so a just-approved entry (added by the
    // worker after our last load) is never clobbered by stale in-memory state. The
    // write is awaited (best-effort — errors swallowed) so the UI only shows
    // "disconnected" once the revocation is actually persisted.
    const raw = await readApprovalsRaw();
    const validIds = new Set(get().wallets.map((w) => w.id));
    const activeId = get().activeWalletId ?? '';
    const { entries } = normalizeApprovals(raw, activeId, validIds);
    const next = entries.filter((e) => !(e.origin === origin && e.walletId === walletId));
    const evmEntries = await readEvmApprovals(validIds);
    const evmNext = evmEntries.filter((e) => !(e.origin === origin && e.walletId === walletId));
    try {
      await getStorage().set(DAPP_APPROVED_ORIGINS_KEY, next);
      if (evmNext.length !== evmEntries.length) await getStorage().set(DAPP_EVM_APPROVED_ORIGINS_KEY, evmNext);
    } catch {
      // ignore — storage unavailable
    }
    set({
      connectedSites: [
        ...next,
        ...evmNext.map((e) => ({ origin: e.origin, walletId: e.walletId, family: 'evm' as const })),
      ],
    });
  },

  async disconnectAllSites() {
    try {
      await getStorage().set(DAPP_APPROVED_ORIGINS_KEY, []);
      await getStorage().set(DAPP_EVM_APPROVED_ORIGINS_KEY, []);
    } catch {
      // ignore — storage unavailable
    }
    set({ connectedSites: [] });
  },

  // --- multi-address ----------------------------------------------------------
  async loadAddresses() {
    try {
      const addresses = await svc.listAddresses();
      if (addresses.length > 0) {
        set({ addresses, address: addresses[0].address });
      }
    } catch {
      // ignore — keep the primary address already in state (e.g. locked mid-call)
    }
  },

  async addReceiveAddress() {
    try {
      await svc.addReceiveAddress();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === 'address-limit-reached') {
        // The number comes from the constant, so the copy cannot go stale the
        // next time the cap moves.
        return {
          ok: false,
          error: `Address limit reached. This wallet already has ${MAX_RECEIVE_ADDRESSES} addresses.`,
        };
      }
      if (msg === 'single-address-wallet') {
        return { ok: false, error: 'This wallet uses a single fixed address.' };
      }
      return { ok: false, error: msg };
    }
    await get().loadAddresses();
    void get().refresh();
    return { ok: true };
  },

  async scanForUsedAddresses(opts) {
    // One scan at a time: it can be hundreds of sequential round-trips, and two
    // in parallel would double that load on servers that are often one
    // volunteer's machine, for no extra information.
    if (get().addressScan.scanning) {
      return { ok: false, error: 'A scan is already running.' };
    }
    set({ addressScan: { scanning: true, scanned: 0, result: null, error: null, owed: get().addressScan.owed } });
    const run = {};
    addressScanRun = run;
    // This scan may end on a locked screen or on another wallet's: neither is told.
    const tell = (next: (s: AddressScanState) => AddressScanState) => {
      if (addressScanRun === run) set((s) => ({ addressScan: next(s.addressScan) }));
    };
    try {
      const res = await svc.discoverUsedAddresses({
        accounts: opts?.accounts,
        byItself: opts?.byItself,
        ...(activeFamily() === 'zcash' ? { zcash: pacedZcashRpc(zcashRpcClient()) } : {}),
        onProgress: ({ scanned }) => {
          tell((s) => ({ ...s, scanned }));
        },
        // The account's own addresses are in: read them now, the scan goes on.
        onOwnAddresses: () => {
          if (addressScanRun !== run) return;
          void get()
            .loadAddresses()
            .then(() => get().refresh());
        },
      });
      const found =
        Math.max(0, res.addressCountAfter - res.addressCountBefore) +
        Math.max(0, res.changeCountAfter - res.changeCountBefore) +
        Math.max(0, res.legacyCountAfter - res.legacyCountBefore);
      tell((s) => ({
        ...s,
        scanning: false,
        scanned: res.scanned,
        result: {
          found: res.usedFurther ?? found,
          addressCount: res.addressCountAfter,
          complete: res.complete,
          failedReads: res.failedReads,
          watched: Math.max(0, res.watchedCountAfter - res.watchedCountBefore),
          accountsAdded: res.accountsAdded,
        },
        error: null,
      }));
      // Before the refresh: a Zcash one reads its watch list from the wallets.
      if (res.accountsAdded > 0 || (found > 0 && activeFamily() === 'zcash')) await get().loadWallets();
      // Left while the servers were asked: what is on screen by now is not this scan's to read.
      if (found > 0 && addressScanRun === run) {
        // Only when the address set actually GREW is there anything new to
        // fetch: a scan that found nothing leaves the wallet deriving exactly
        // the addresses it already had, so a refresh here would be pure load.
        await get().loadAddresses();
        // Waited for: a read begun before these addresses may still come back and end the
        // loading this one began, so the owed claim is not over until this one is.
        await get().refresh();
      }
      return { ok: true, found };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const error =
        msg === 'Live wallet is locked'
          ? 'Unlock this wallet before scanning.'
          : msg === 'no-active-wallet'
            ? 'No wallet is active.'
            : msg;
      tell((s) => ({ ...s, scanning: false, error }));
      return { ok: false, error };
    }
  },

  // --- unlock ---------------------------------------------------------------
  async unlock(password: string, opts?: { migrate?: boolean }) {
    set({ error: null });
    const unlockEnds = walletUnlockBegins();
    // Taken again below, after the phone's prompt: one passed after a lock is itself the proof that opens.
    let generation = lockGeneration;
    try {
      // Nothing typed and no app password held: only a wallet with NO password opens so, and in
      // the Android app it opens by the phone's own lock (services/phoneLock.ts).
      if (password === '' && opensByPhoneLock && !svc.appUnlocked() && !(await passPhoneLock())) {
        set({ error: phoneLockRefusal() });
        return false;
      }
      generation = lockGeneration;
      const locks = svc.lockCount();
      const ok = await svc.unlock(password, opts);
      // A lock since wins, whatever the answer: the store's, or one the service made itself (a restore that replaces
      // the wallets). A yes is then of a wallet shut since, and a no refused no password. The wallet may have moved
      // under the app password before the lock came, so the list is read again.
      if (lockGeneration !== generation || svc.lockCount() !== locks) return (void get().loadWallets(), false);
      if (ok) {
        const address = svc.getAddress(0);
        set({
          // Unlocking a v1 wallet with an app password set may have just derived
          // the master key from it (a fresh session), so re-read both flags.
          appUnlocked: svc.appUnlocked(),
          restoredWallets: get().restoredWallets.filter((id) => id !== svc.activeWalletId()),
          phase: 'ready',
          address,
          addresses: [{ index: 0, address }],
          assets: [],
          txs: [],
          network: null,
          offline: false,
          syncProgress: null,
          lastSyncAt: null,
        });
        void get().loadWallets();
        void get().loadWalletAssets();
        // See scanOnUnlock. The scan comes after the first refresh, so the known
        // balance paints first and the scan only ever adds to it.
        // scanForUsedAddresses never throws.
        void scanOnUnlock(() => get().loadAddresses().then(() => get().refresh()), get);
        return true;
      }
      set({ error: WRONG_PASSWORD });
      return false;
    } catch (err) {
      if (lockGeneration === generation) set({ error: err instanceof Error ? err.message : String(err) });
      return false;
    } finally {
      unlockEnds();
    }
  },

  // --- lock -----------------------------------------------------------------
  lock() {
    lockGeneration++;
    forgetPhoneLock();
    get().stopAutoRefresh();
    // Abandon any in-flight background classification: the address guard would
    // discard its results anyway, but clear the marker so the next wallet's sync
    // can start immediately.
    txSyncRun = null;
    // This is the USER-FACING lock (the header lock button, the idle auto-lock),
    // so it drops the app master key too — leaving it would let the app lock
    // screen be walked straight past. A wallet SWITCH takes svc.lock() instead,
    // which deliberately keeps the master key so a migrated wallet opens without
    // asking again.
    svc.lockApp();
    // The Monero worker holds the view and spend keys in its WASM heap: lock
    // closes the wallet and terminates it (the Monero engine design notes
    // §6.5). Detached: lock() is synchronous and the save inside close() is
    // best effort (the scan checkpoints anyway); the slot is cleared at once.
    void get().closeMoneroHost();
    set({
      appUnlocked: false,
      // The master key is gone: adding a network asks for the password again.
      canEnableChainWithoutPassword: false,
      phase: get().appPasswordSet ? 'app-locked' : 'locked',
      address: '',
      addresses: [],
      assets: [],
      // Clear the previous wallet's curated tokens so nothing leaks on-screen.
      pinnedAssets: [],
      hiddenAssets: [],
      assetOrder: [],
      txs: [],
      activitySeen: emptyActivitySeen(),
      unreadActivity: 0,
      historyIssue: null,
      historyLoading: false,
      olderHistory: emptyOlderHistory(),
      network: null,
      sendPlan: null,
      evmSend: null,
      evmStaking: { snapshot: null, loading: false, plan: null, planning: false },
      satoriRewards: EMPTY_SATORI_REWARDS,
      swap: EMPTY_SWAP,
      swapStatus: null,
      evmTokens: { tracked: [], discovered: [] },
      error: null,
      syncing: 'idle',
      syncProgress: null,
      lastSyncAt: null,
      staking: emptyStaking(),
      addressScan: emptyAddressScan(),
    });
  },

  // --- multi-wallet ---------------------------------------------------------
  async loadWallets() {
    try {
      const wallets = await svc.listWallets();
      // A wallet an unlock moved to the app password, or one left from before, has no saved password of its own.
      void forgetLeftPasswords(wallets);
      const active = wallets.find((w) => w.id === svc.activeWalletId());
      set((s) => ({
        wallets,
        activeWalletId: svc.activeWalletId(),
        // The chain the active EVM account is showing follows the wallet list.
        evm: { ...s.evm, activeChainKey: active && walletFamily(active) === 'evm' ? (active.evmChainKey ?? null) : null },
      }));
      // Unlock, switch, import, app-password changes all route through here, so
      // the switcher's no-password hint follows the wallet. Detached and never
      // throws (see refreshEnableChainWithoutPassword).
      void get().refreshEnableChainWithoutPassword();
      // The active chain may have just changed (init / switch / unlock / create /
      // import / remove all route through here). Load THIS chain's own server pool
      // + explorer template (per-chain storage keys; Evrmore uses the legacy keys)
      // and apply the pool to the network module so the next connect uses it.
      const chainId = activeChainId();
      // Per-chain account visibility follows the wallet list (init, switch,
      // unlock, chain switch all route through here). Detached: it may probe.
      void get().loadEvmAccountVisibility();
      // The explorer follows the active TARGET (an EVM chain has its own); the
      // Electrum pool is UTXO-only and follows the last UTXO chain.
      const explorerChain = activeChainTarget();
      const [servers, explorer] = await Promise.all([
        readList(electrumServersStorageKey(chainId)),
        readValue<string>(explorerKeyForChain(explorerChain)),
      ]);
      // A pool persisted BEFORE this build has a gateway would have no bridge in
      // it, which would quietly leave that chain talking to the public nodes
      // direct. withGatewayBridgeUrls re-asserts it at the head (a no-op in a
      // build with no gateway, and on the chains that have no bridge), keeping
      // the user's own servers after it as extra fallbacks.
      const serverUrls = withGatewayBridgeUrls(
        servers.length > 0 ? servers : defaultServerUrlsFor(chainId),
        chainId,
      );
      activateServerUrls(serverUrls, chainId);
      set({
        electrumServers: serverUrls,
        explorerUrlTemplate:
          typeof explorer === 'string' && explorer.trim() ? explorer : defaultExplorerFor(explorerChain),
      });
    } catch (err) {
      // Best-effort, but at the Android app's start: no screen is drawn from a list that was not read.
      if (isAndroid && get().phase === 'boot') throw err;
    }
  },

  leaveWallet() {
    txSyncRun = null;
    set({ address: '', addresses: [], ...emptiedOfWallet() });
  },

  // Switch the active wallet. The newly-active wallet starts LOCKED (the service
  // clears the in-memory seed): we drop the previous wallet's on-screen data and
  // move to 'locked' so LiveApp renders LiveLock for the new wallet's password.
  async switchWallet(id: string) {
    if (id === get().activeWalletId) return;
    // 'switching' drives a full-frame loading screen until the target wallet is
    // ready (passwordless auto-unlock) or locked (needs its own password). The
    // finally below guarantees it can never get stuck on errors.
    // WHO is being opened, from the public wallet list: a name and an address,
    // nothing that needs a key. The switching screen draws its header from it.
    const target = get().wallets.find((w) => w.id === id);
    set({
      error: null,
      syncing: 'switching',
      switchingTo: target ? { id: target.id, name: target.name, address: target.address ?? '' } : null,
    });
    const generation = lockGeneration;
    try {
      try {
        await svc.switchWallet(id);
      } catch (err) {
        // An unknown id means the wallet is already gone from the list the user
        // clicked, and there is nothing to say. A write that could not land is
        // the switch NOT HAVING HAPPENED, which this used to leave looking like
        // it had, on a screen that then belonged to the other wallet.
        if (isStoreWriteFailed(err) && lockGeneration === generation) set({ error: err.message });
        return;
      }
      // Kept open (another account of one seed), the screen stays 'ready' and
      // would not start a stopped poll again.
      // A lock since the pick: its screen stands, or whoever unlocked since has the page.
      if (lockGeneration !== generation) return void get().loadWallets();
      if (!svc.isUnlocked()) get().stopAutoRefresh();
      txSyncRun = null;
      // The wallet being left may be a Monero wallet with its worker open:
      // close it (save, terminate) BEFORE the reset, so its keys never outlive
      // the switch and the next wallet's open cannot race a closing one.
      await get().closeMoneroHost();
      // A lock since the pick: its screen stands.
      if (lockGeneration !== generation) return void get().loadWallets();
      // TWO ACCOUNTS OF ONE SEED (the EVM accounts design notes): the service kept
      // the words in memory because the target account decrypts with the very
      // password this session already used. So there is nothing to unlock, and
      // the switch lands on `ready` with the new account's address instead of on
      // a lock screen. Everything else below still resets: every piece of it
      // belongs to the account being left.
      let keptUnlocked = svc.isUnlocked();
      let address = '';
      if (keptUnlocked) {
        try {
          address = svc.getAddress(0);
        } catch {
          // Cannot derive the target account's address: lock rather than show a
          // ready wallet with no address on it.
          svc.lock();
          keptUnlocked = false;
        }
      }
      set({
        phase: keptUnlocked ? 'ready' : 'locked',
        // A wallet SWITCH keeps the master key on purpose (§5: choosing another
        // migrated wallet must not ask again), so 'locked' here can mean "the
        // app is still open". Report that honestly: LiveApp's idle auto-lock and
        // LiveLock's Lock button both read this flag, and a stale `false` is
        // what left the master key sitting behind a lock screen with no timer
        // running and no way to lock it.
        appUnlocked: svc.appUnlocked(),
        address,
        addresses: keptUnlocked ? [{ index: 0, address }] : [],
        ...emptiedOfWallet(),
      });
      await get().loadWallets();
      // Load the newly-active wallet's OWN token lists (isolated per wallet).
      await get().loadWalletAssets();
      if (keptUnlocked) {
        await get().loadAddresses();
        // Landing on a wallet with no password prompt is this wallet's unlock,
        // so the same repeat scan applies (see unlock()).
        void scanOnUnlock(() => get().refresh(), get);
        return;
      }
      if (lockGeneration !== generation) return;
      // A passwordless wallet needs no password — auto-unlock it (skip the lock
      // screen) so switching to it lands straight on its ready home.
      // A MIGRATED wallet is the same case for a different reason: the session
      // still holds the master key (svc.lock() keeps it), so its own vault opens
      // with nothing typed. §5: "wallet already migrated -> opens, no second
      // prompt". A wallet still on v1 falls through to the lock screen, which
      // shows the transitional prompt.
      const active = get().wallets.find((w) => w.id === get().activeWalletId);
      if (active?.appProtected && svc.appUnlocked()) {
        await get().unlock('');
      } else if (active?.passwordless && !get().appPasswordSet) {
        // ...but ONLY while there is no app password. Once there is one, opening
        // this wallet is what moves it to the app key, and §6 requires the user
        // to be told and allowed to decline. Falling through to the lock screen
        // is what shows them that prompt. Caught by the live smoke, which found
        // this branch migrating a passwordless wallet silently on a switch.
        await get().unlock('');
      }
    } finally {
      // Only clear our own marker — unlock() may already have started an
      // 'initial' first-sync for the freshly switched wallet.
      if (get().syncing === 'switching') set({ syncing: 'idle' });
      set({ switchingTo: null });
    }
  },

  // --- chain switching --------------------------------------------------------
  // Switch the ACTIVE CHAIN by switching to a wallet that already lives on it.
  // The lightweight multi-chain model keeps ONE wallet entry per chain, so
  // "switch chain" is "switch wallet, chosen by chain" — all the existing
  // switchWallet plumbing (lock, per-chain server pool + explorer, per-wallet
  // token lists, passwordless auto-unlock, refresh) is reused unchanged.
  async switchChain(chainId: string) {
    const generation = lockGeneration;
    const evmKey = evmChainKeyOf(chainId);
    if (evmKey !== null) {
      // An EVM chain: stay on the active EVM account (one address on every
      // chain) and only change what it shows; otherwise land on the EVM
      // account derived from the active seed, then point it at the chain.
      if (get().wallets.length === 0) await get().loadWallets();
      if (activeFamily() === 'evm') {
        await get().switchEvmChain(evmKey);
        return;
      }
      const target = walletOnChain(get().wallets, chainId);
      if (!target) return; // enableChain's job (needs the password)
      await get().switchWallet(target.id);
      // A lock since the pick: the network of whoever unlocked since is theirs.
      if (lockGeneration === generation && get().activeWalletId === target.id && svc.evmChainKey() !== evmKey) {
        await get().switchEvmChain(evmKey);
      }
      return;
    }
    // Monero: one target, one family. Switching there is switching to the
    // Monero wallet derived from the active seed; creating one is
    // enableChain's job. Guarded BEFORE sameChain, which would feed the
    // Monero id to networkFor().
    if (chainId === MONERO_NETWORK) {
      if (activeFamily() === 'monero') return;
      if (get().wallets.length === 0) await get().loadWallets();
      const target = walletOnChain(get().wallets, chainId);
      if (!target || target.id === get().activeWalletId) return;
      await get().switchWallet(target.id);
      return;
    }
    // Zcash and Bittensor: the same one-target, one-family rule as Monero.
    if (chainId === ZCASH_NETWORK || chainId === TAO_NETWORK || chainId === NEB_NETWORK) {
      if (activeChainTarget() === chainId) return;
      if (get().wallets.length === 0) await get().loadWallets();
      const target = walletOnChain(get().wallets, chainId);
      if (!target || target.id === get().activeWalletId) return;
      await get().switchWallet(target.id);
      return;
    }
    // Already on this chain: nothing to do. Canonical compare, so the legacy
    // 'mainnet' alias and 'evrmore-mainnet' are correctly seen as one chain.
    // Family first: for an active EVM account activeChainId() names an idle
    // UTXO chain, which must not read as "already there".
    if (activeFamily() === 'utxo' && sameChain(activeChainId(), chainId)) return;
    // The switcher may be the first thing touched after a cold open; make sure
    // we are choosing from a real list rather than an empty initial state.
    if (get().wallets.length === 0) await get().loadWallets();
    const target = walletOnChain(get().wallets, chainId);
    // No wallet on that chain yet -> no-op. Creating one is enableChain's job
    // (it needs the user's password), never a silent side effect of switching.
    if (!target) return;
    if (target.id === get().activeWalletId) return;
    await get().switchWallet(target.id);
  },

  // The user's own pick among the wallets already on `chainId`. switchChain
  // never crosses to another recovery phrase by itself (walletOnChain); this
  // is that crossing made explicitly, by wallet id. Creates nothing and needs
  // no secret: it is switchWallet, plus the chain within an EVM account.
  async openWalletOnChain(walletId: string, chainId: string) {
    const generation = lockGeneration;
    if (get().wallets.length === 0) await get().loadWallets();
    // Fail closed: only a wallet that IS on that chain, never an arbitrary id.
    const target = walletsOnChain(get().wallets, chainId).find((w) => w.id === walletId);
    if (!target) return;
    if (target.id !== get().activeWalletId) await get().switchWallet(target.id);
    const evmKey = evmChainKeyOf(chainId);
    // A lock since the pick: the network of whoever unlocked since is theirs.
    if (evmKey !== null && lockGeneration === generation && get().activeWalletId === target.id && svc.evmChainKey() !== evmKey) {
      await get().switchEvmChain(evmKey);
    }
  },

  async readEvmAccountsSeenOn(chainKey: string) {
    const groups = [...new Set(get().wallets.filter((w) => w.seedGroup).map((w) => w.seedGroup as string))];
    const out: Record<string, number[] | undefined> = {};
    await Promise.all(
      groups.map(async (g) => {
        const v = await readValue<number[]>(evmSeenKey(g, chainKey));
        out[g] = Array.isArray(v) && v.every((n) => typeof n === 'number') ? v : undefined;
      }),
    );
    return out;
  },

  // --- EVM chain within the active account ------------------------------------
  async switchEvmChain(key: string) {
    if (activeFamily() !== 'evm') return;
    if (svc.evmChainKey() === key) return;
    if (!get().evm.chains.some((c) => c.key === key)) return;
    try {
      await svc.setEvmChainKey(key);
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
      return;
    }
    // Same address, different chain: balances and the send under review belong
    // to the old chain and go; the address and the wallet list stay.
    set((s) => ({
      evm: { ...s.evm, activeChainKey: key },
      assets: [],
      txs: [],
      historyIssue: null,
      olderHistory: emptyOlderHistory(),
      unreadActivity: 0,
      network: null,
      offline: false,
      evmSend: null,
      evmStaking: { snapshot: null, loading: false, plan: null, planning: false },
      satoriRewards: EMPTY_SATORI_REWARDS,
      swap: EMPTY_SWAP,
      swapStatus: null,
      // The manual row order belongs to the chain being left; the new chain's
      // own is read below. Cleared first so the old arrangement cannot briefly
      // reorder the new chain's rows.
      assetOrder: [],
      error: null,
    }));
    svc.allowBroadcast = false;
    await get().loadWallets();
    await get().loadAssetOrder();
    await get().loadEvmTokens();
    // This chain's own seen-record (see activeSeenKey), before the refresh
    // counts its rows against it.
    const seenId = svc.activeWalletId();
    if (seenId) set({ activitySeen: await readActivitySeen(seenId) });
    await get().refresh();
  },

  // Enable a chain the user has no wallet on yet by DERIVING one from the
  // ACTIVE wallet's existing secret, so the recovery phrase is never retyped.
  //
  // SECRET HANDLING (safety-critical, see the per-step comments):
  //   * the plaintext is obtained from the password-gated reveal path only,
  //   * it lives in ONE narrowly scoped local, is never logged, never put in
  //     store state, and never persisted anywhere except the NEW wallet's own
  //     AES-GCM vault (which svc.import/importPrivateKey writes),
  //   * the reference is dropped in `finally` the moment the import returns.
  enableChain: noAfterLock(async (generation, chainId: string, password: string, opts?: { moneroUsedBefore?: boolean; moneroRestoreHeight?: number }) => {
    if (get().wallets.length === 0) await get().loadWallets();
    const wallets = get().wallets;
    const activeId = get().activeWalletId;
    const active = wallets.find((w) => w.id === activeId) ?? wallets.find((w) => w.active);
    if (!active) return { ok: false, error: 'No wallet to derive from.' };
    const targetInfo = describeChain(chainId, get().evm.chains);
    if (!targetInfo) return { ok: false, error: 'This build does not carry that chain.' };
    // What this wallet was made of may rule the network out. Said plainly here, where the reveal path
    // below would answer "Incorrect password".
    const cannot = whyCannotAdd(active, targetInfo);
    if (cannot) return { ok: false, error: cannot };
    // Fail CLOSED when the chain is already enabled: deriving again would create
    // a second entry with an identical address (same secret, same chain), which
    // the user never asked for. Switching there is switchChain's job. For an
    // EVM target ANY existing EVM account already covers it (one address on
    // every EVM chain).
    if (walletOnChain(wallets, chainId)) {
      return {
        ok: false,
        error:
          targetInfo.family === 'evm'
            ? 'You already have an EVM account; it works on every EVM chain.'
            : `You already have a wallet on ${targetInfo.displayName}.`,
      };
    }

    // A passwordless wallet's vault is keyed by the EMPTY passphrase, and its
    // derived sibling must stay passwordless too — so the vault password is a
    // property of the source wallet, not of whatever the caller passed in.
    const pw = active.passwordless ? '' : password;
    // A lock that comes while the password is turned into a key, or while a wallet already there is looked for,
    // wins: nothing is added or opened.
    const locked = () => lockGeneration !== generation;
    // Where the service has been asked: what it wrote stays, so the list is read again, and no more.
    const left = () => leftByLock(get);

    // NO PASSWORD ON AN OPEN APP-PROTECTED WALLET (2026-10-04).
    // The switcher sends '' when canEnableChainWithoutPassword told it the
    // field could be skipped. That flag is only a hint: the service re-proves
    // everything here (this page's wallet, unlocked, v2, master key proven
    // against the CURRENT app record, and opening this vault), and every path
    // below re-proves the key again at the moment it writes. When any of it
    // fails the answer is "type the password", never an error dead-end and
    // never a write. A wallet with its own (v1) password never gets here (it is
    // not appProtected), and a passwordless one keeps its own path above.
    let sessionKey = false;
    if (!active.passwordless && active.appProtected === true && password === '') {
      // Bound to THIS wallet: the service answers no when its own session is
      // on any other wallet than the one this store calls active.
      sessionKey = await svc.sessionKeyOpensActive(active.id).catch(() => false);
      if (!sessionKey) return locked() ? left() : enableChainNeedsPassword(set);
    }
    // An EVM account is tagged with the family, not a chain: it spans them all.
    // The base comes from the SEED GROUP (siblingBaseName), so a renamed Monero
    // sibling does not lend its name to the next chain added from it.
    const name = siblingName(siblingBaseName(wallets, active), targetInfo.family === 'evm' ? 'EVM' : targetInfo.displayName);

    // "ADD MONERO" (the Monero engine design notes §9, §10): a vault-copy
    // sibling of the ACTIVE seed wallet, keys re-derived from its phrase, no
    // secret retyped and none re-encrypted. The service derives from the seed
    // in memory, or from the vault where the open wallet keeps none (Zcash,
    // Bittensor, NEB), so no plaintext passes through here at all; the
    // password is still checked first, because enabling a chain is the same
    // deliberate act on every row of the switcher. The new wallet lands active
    // and unlocked, exactly as an import does, and the first refresh opens it.
    if (targetInfo.family === 'monero') {
      if (!get().monero.chain) return { ok: false, error: 'This build does not carry Monero.' };
      if (activeFamily() === 'monero') return { ok: false, error: 'You already have a Monero wallet.' };
      if (!active.passwordless && !sessionKey && !(await passwordOpens(active, pw))) {
        return { ok: false, error: 'Incorrect password.' };
      }
      if (locked()) return { ok: false };
      let added: string;
      try {
        ({ id: added } = await svc.addMoneroAccount(active.id, name, {
          usedBefore: opts?.moneroUsedBefore,
          restoreHeight: opts?.moneroRestoreHeight,
          password: pw,
        }));
      } catch (err) {
        if (locked()) return left();
        const msg = err instanceof Error ? err.message : String(err);
        if (sessionKey && msg === 'wrong-password') return enableChainNeedsPassword(set);
        if (await openAlreadyAdded(get, generation, chainId, err)) return { ok: true };
        const error =
          msg === 'locked'
            ? 'Unlock this wallet before adding Monero.'
            : msg === 'already-added'
              ? 'You already have a Monero wallet for this recovery phrase.'
              : msg === 'wrong-password'
                ? 'Incorrect password.'
                : msg;
        return { ok: false, error };
      }
      if (locked()) return left();
      await get().openAddedMoneroWallet(added);
      return { ok: true };
    }

    // "ADD ZCASH" (the Zcash engine design notes §9, §10): a vault-copy
    // sibling, keys re-derived from the seed already in memory (or, when the
    // active wallet is itself a Monero or Bittensor sibling that kept no seed,
    // from the vault with the password checked just below). Same landing as
    // Monero: active, unlocked, first refresh reads the balance.
    if (targetInfo.family === 'zcash') {
      if (activeFamily() === 'zcash') return { ok: false, error: 'You already have a Zcash wallet.' };
      if (!active.passwordless && !sessionKey && !(await passwordOpens(active, pw))) {
        return { ok: false, error: 'Incorrect password.' };
      }
      if (locked()) return { ok: false };
      let added: string;
      try {
        // In session mode `pw` is '': the source vault (read only when no seed
        // is in memory) opens with the proven master key, and a key that went
        // stale since the check fails as 'wrong-password', handled below.
        ({ id: added } = await svc.addZcashAccount(active.id, name, { password: pw }));
      } catch (err) {
        if (locked()) return left();
        const msg = err instanceof Error ? err.message : String(err);
        if (sessionKey && msg === 'wrong-password') return enableChainNeedsPassword(set);
        if (await openAlreadyAdded(get, generation, chainId, err)) return { ok: true };
        const error =
          msg === 'locked'
            ? 'Unlock this wallet before adding Zcash.'
            : msg === 'already-added'
              ? 'You already have a Zcash wallet for this recovery phrase.'
              : msg === 'wrong-password'
                ? 'Incorrect password.'
                : msg;
        return { ok: false, error };
      }
      if (locked()) return left();
      await get().openAddedMoneroWallet(added);
      return { ok: true };
    }

    // "ADD BITTENSOR" (the Bittensor engine design notes §9, §10): the same
    // vault-copy sibling, but the account needs the WORDS (entropy route), so
    // the service decrypts the source vault with the password the switcher
    // collected and drops the words at once.
    if (targetInfo.family === 'substrate') {
      if (activeFamily() === 'substrate') return { ok: false, error: 'You already have a Bittensor wallet.' };
      if (!active.passwordless && !sessionKey && !(await passwordOpens(active, pw))) {
        return { ok: false, error: 'Incorrect password.' };
      }
      if (locked()) return { ok: false };
      let added: string;
      try {
        // Same as Zcash: '' in session mode, the vault opens with the proven key.
        ({ id: added } = await svc.addSubstrateAccount(active.id, pw, name));
      } catch (err) {
        if (locked()) return left();
        const msg = err instanceof Error ? err.message : String(err);
        if (sessionKey && msg === 'wrong-password') return enableChainNeedsPassword(set);
        if (await openAlreadyAdded(get, generation, chainId, err)) return { ok: true };
        const error =
          msg === 'locked'
            ? 'Unlock this wallet before adding Bittensor.'
            : msg === 'already-added'
              ? 'You already have a Bittensor wallet for this recovery phrase.'
              : msg === 'wrong-password'
                ? 'Incorrect password.'
                : msg;
        return { ok: false, error };
      }
      if (locked()) return left();
      await get().openAddedMoneroWallet(added);
      return { ok: true };
    }

    // "ADD NEB" (docs/design/neb-engine.md §8): the Zcash shape. A vault-copy
    // sibling; the one Ed25519 account is derived from the seed in memory, or
    // from the vault with the password checked just below when the active
    // wallet is a sibling that kept no seed.
    if (targetInfo.family === 'neb') {
      if (activeFamily() === 'neb') return { ok: false, error: 'You already have a NEB wallet.' };
      if (!active.passwordless && !sessionKey && !(await passwordOpens(active, pw))) {
        return { ok: false, error: 'Incorrect password.' };
      }
      if (locked()) return { ok: false };
      let added: string;
      try {
        ({ id: added } = await svc.addNebAccount(active.id, name, { password: pw }));
      } catch (err) {
        if (locked()) return left();
        const msg = err instanceof Error ? err.message : String(err);
        if (sessionKey && msg === 'wrong-password') return enableChainNeedsPassword(set);
        if (await openAlreadyAdded(get, generation, chainId, err)) return { ok: true };
        const error =
          msg === 'locked'
            ? 'Unlock this wallet before adding NEB.'
            : msg === 'already-added'
              ? 'You already have a NEB wallet for this recovery phrase.'
              : msg === 'wrong-password'
                ? 'Incorrect password.'
                : msg;
        return { ok: false, error };
      }
      if (locked()) return left();
      await get().openAddedMoneroWallet(added);
      return { ok: true };
    }

    // UTXO / EVM in session mode: the service decrypts the active secret with
    // the proven master key and writes the sibling as a v2 record sealed under
    // that key, inside ONE CAS write (addSiblingWithSessionKey). No plaintext
    // passes through the store at all on this path. The landing is the one the
    // password path's import actions use (landSeedImport / landPkImport).
    if (sessionKey) {
      const evmKey = evmChainKeyOf(chainId);
      const network = evmKey !== null ? 'mainnet' : (chainId as LiveNetworkId);
      const family = evmKey !== null ? { family: 'evm' as const, evmChainKey: evmKey } : OWES_SCAN;
      // PREPARE FIRST, before anything is torn down: prove the key for THIS
      // wallet and read its secret. A failure here leaves everything as it was
      // (an active Monero wallet keeps its worker) and asks for the password.
      let prepared: Awaited<ReturnType<LiveWalletService['prepareSiblingWithSessionKey']>>;
      try {
        prepared = await svc.prepareSiblingWithSessionKey(active.id);
      } catch (err) {
        if (locked()) return left();
        const msg = err instanceof Error ? err.message : String(err);
        if (msg === SESSION_KEY_UNAVAILABLE) return enableChainNeedsPassword(set);
        return { ok: false, error: msg };
      }
      // Neither mark nor address may have told that it is there (walletOnChain, above): the words or
      // key are in hand now.
      try {
        const there = await prepared.there(evmKey !== null ? 'evm' : network);
        if (locked()) {
          prepared.discard();
          return left();
        }
        if (there) {
          prepared.discard();
          await openThere(get, generation, chainId, there);
          return { ok: true };
        }
      } catch (err) {
        prepared.discard();
        if (locked()) return left();
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
      const doImport = () => prepared.commit(network, name.trim() || undefined, family);
      try {
        if (active.kind === 'pk') await landPkImport(set, get, doImport);
        else await landSeedImport(set, get, evmKey, doImport);
      } catch (err) {
        prepared.discard();
        if (locked()) return left();
        // The landing closed an active Monero wallet's worker before the write
        // failed (the write-time proof refuses a key that went stale since the
        // prepare). Nothing was created and the service is still on that
        // wallet, so it gets its worker back. A no-op for any other family.
        void get().openMoneroHost();
        const msg = err instanceof Error ? err.message : String(err);
        if (msg === SESSION_KEY_UNAVAILABLE) return enableChainNeedsPassword(set);
        return { ok: false, error: msg };
      }
      // Under way when a lock came, the landing made nothing of it.
      prepared.discard();
      await get().loadWallets();
      if (!locked()) set({ error: null });
      return { ok: true };
    }

    // The ONLY variable that ever holds the plaintext. Typed nullable so it can
    // be released in `finally` (JS strings are immutable, so dropping the last
    // reference and letting GC reclaim it is the strongest available guarantee —
    // there is no buffer to zero, unlike the seed bytes the service wipes).
    let secret: string | null = null;
    let seedPassphrase = '';
    try {
      // Password-gated reveal of the ACTIVE wallet's own secret. Both calls
      // return null (never throw) on a wrong password, so a failed unlock can
      // never fall through into an import. A 'pk' wallet has no recovery phrase,
      // so its single WIF is what gets re-imported — capability of the wallet,
      // not a chain-specific branch. (decodeWif ignores the version byte, so a
      // WIF from one chain re-encodes cleanly under the target chain's params.)
      //
      // A seed wallet reveals its BIP39 passphrase alongside the words, and the
      // re-import below passes it on. Deriving the sibling without it would
      // produce a DIFFERENT wallet at a different address while looking like it
      // worked, which is the worst possible outcome here.
      if (active.kind === 'pk') {
        secret = await svc.revealPrivateKeyWif(pw);
      } else {
        const revealed = await svc.revealSeedSecret(pw);
        secret = revealed ? revealed.mnemonic : null;
        seedPassphrase = revealed ? revealed.passphrase : '';
      }
      if (!secret) return { ok: false, error: 'Incorrect password.' };

      // Neither mark nor address may have told that it is there (walletOnChain, above): the words or
      // key are in hand now.
      const there = await svc.openEntryMadeBy(
        active.kind === 'pk' ? { key: secret } : { words: { mnemonic: secret, passphrase: seedPassphrase } },
        evmChainKeyOf(chainId) !== null ? 'evm' : (chainId as LiveNetworkId),
      );
      if (locked()) return { ok: false };
      if (there) {
        await openThere(get, generation, chainId, there);
        return { ok: true };
      }

      // Reuse the normal import actions so the new chain's wallet goes through
      // exactly the same, already-tested path (encrypt vault, become active +
      // unlocked, reset on-screen data, load the chain's servers/explorer,
      // refresh). They throw on failure, leaving NOTHING created.
      if (active.kind === 'pk') {
        await get().importPrivateKeyWallet(secret, pw, name, chainId as LiveNetworkId | EvmChainTarget);
      } else {
        await get().importWallet(secret, pw, name, chainId as LiveNetworkId | EvmChainTarget, seedPassphrase);
      }
    } catch (err) {
      if (locked()) return left();
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    } finally {
      // Drop the plaintext as early as possible — before the awaits below, and
      // on every exit path including the error returns above.
      secret = null;
      seedPassphrase = '';
    }

    // Make the newly derived wallet visible to the caller synchronously (the
    // import actions only fire loadWallets off).
    await get().loadWallets();
    if (!locked()) set({ error: null });
    return { ok: true };
  }),

  async refreshEnableChainWithoutPassword() {
    let ok = false;
    try {
      ok = await svc.sessionKeyOpensActive(get().activeWalletId);
      // A lock() that landed while the check ran has dropped the key: the
      // answer computed before it is stale.
      if (ok && !svc.appUnlocked()) ok = false;
    } catch {
      ok = false;
    }
    set({ canEnableChainWithoutPassword: ok });
    return ok;
  },

  // --- EVM accounts on one seed (the EVM accounts design notes) ----------------

  // Add the next account of the active seed and land on it. The switch runs
  // through switchWallet on purpose: the service has already made the new entry
  // active WITHOUT locking, so switchWallet takes its kept-unlocked branch and
  // the on-screen reset is byte-for-byte the one a same-seed switch does. One
  // path, one behaviour, one set of tests.
  async addEvmAccount(name?: string) {
    const generation = lockGeneration;
    try {
      const chainKey = svc.evmChainKey();
      const active = get().wallets.find((w) => w.id === get().activeWalletId);
      const group = active?.seedGroup;
      // "Add account" on a chain where some of this seed's accounts are not
      // yet SHOWN surfaces the lowest hidden one (same entry, same address as
      // on the other chains) instead of minting a new index; only when every
      // existing account is already on this chain does a new index get made.
      if (chainKey && group) {
        const seen = get().evmAccountsOnChain[group];
        if (seen !== undefined) {
          const hidden = get()
            .wallets.filter((w) => w.seedGroup === group && (w.hdIndex ?? 0) !== 0 && !seen.includes(w.hdIndex ?? 0))
            .sort((a, b) => (a.hdIndex ?? 0) - (b.hdIndex ?? 0));
          if (hidden.length > 0) {
            const target = hidden[0];
            const next = [...seen, target.hdIndex ?? 0].sort((a, b) => a - b);
            persistValue(evmSeenKey(group, chainKey), next);
            set((s) => ({ evmAccountsOnChain: { ...s.evmAccountsOnChain, [group]: next } }));
            await get().switchWallet(target.id);
            return { ok: true as const, id: target.id };
          }
        }
      }
      const { id } = await svc.addEvmAccount(name);
      if (chainKey && group) {
        const created = (await svc.listWallets()).find((w) => w.id === id);
        const idx = created?.hdIndex ?? 0;
        const seen = get().evmAccountsOnChain[group] ?? [];
        if (!seen.includes(idx)) {
          const next = [...seen, idx].sort((a, b) => a - b);
          persistValue(evmSeenKey(group, chainKey), next);
          set((s) => ({ evmAccountsOnChain: { ...s.evmAccountsOnChain, [group]: next } }));
        }
      }
      // A lock since the press: made, and not switched to.
      if (lockGeneration !== generation) return leftByLock(get);
      await get().switchWallet(id);
      return { ok: true as const, id };
    } catch (err) {
      if (lockGeneration !== generation) return leftByLock(get);
      const msg = err instanceof Error ? err.message : String(err);
      const error =
        msg === 'locked'
          ? UNLOCK_BEFORE_ADDING
          : msg === 'not-evm-seed'
            ? 'Accounts can only be added to a wallet made from a recovery phrase on an EVM chain.'
            : msg;
      set({ error });
      return { ok: false as const, error };
    }
  },

  async addUtxoAccount() {
    const generation = lockGeneration;
    try {
      const { id } = await svc.addUtxoAccount();
      // A lock since the press: made, and not switched to.
      if (lockGeneration !== generation) return leftByLock(get);
      await get().switchWallet(id);
      return { ok: true as const, id };
    } catch (err) {
      if (lockGeneration !== generation) return leftByLock(get);
      const msg = err instanceof Error ? err.message : String(err);
      const error =
        msg === 'locked'
          ? UNLOCK_BEFORE_ADDING
          : msg === 'account-unused'
            ? 'Your last account has not been used yet. Receive something on it first, so a later scan finds every account.'
            : msg === 'account-check-failed'
              ? 'Could not check your last account. Try again when the connection is back.'
              : msg === 'account-limit-reached'
                ? `A recovery phrase holds at most ${MAX_ACCOUNTS} accounts.`
                : msg;
      set({ error });
      return { ok: false as const, error };
    }
  },

  // Ask every configured EVM chain which of this seed's next accounts are
  // already in use, and create the entries for the ones that are. The verdict
  // rule and the merge live in the engine (evm/accountDiscovery.ts) so they can
  // be tested against fixed answers; this action only supplies one batch
  // function per chain and reports the outcome.
  async discoverEvmAccounts() {
    if (get().evmAccountScan.scanning) {
      return { ok: false, added: 0, error: 'A scan is already running.' };
    }
    if (activeFamily() !== 'evm') {
      return { ok: false, added: 0, error: 'This is not an EVM wallet.' };
    }
    const evm = await loadEvmModules();
    if (!evm) return { ok: false, added: 0, error: 'This build has no EVM engine.' };
    const chains = get().evm.chains;
    set({ evmAccountScan: { scanning: true, added: null, error: null } });
    // Set by the probe when NO chain answered: the difference between "these
    // accounts are unused" and "nothing could be read" is the whole point.
    let unreachable = false;
    // Per-chain verdicts, recorded as that chain's visibility set (index 0 is
    // always in): the switcher on BNB Chain then lists the accounts used on
    // BNB Chain, not every account the seed has anywhere.
    const group = get().wallets.find((w) => w.id === get().activeWalletId)?.seedGroup ?? null;
    const probe = async (addresses: string[]): Promise<boolean[]> => {
      const providers = await Promise.all(chains.map((c) => evmProviderFor(c.key)));
      // One chain at a time, with a short gap: every chain is one 40-item
      // batch, and through the gateway they all come from ONE client IP, so
      // four chains at once tripped the per-IP burst limiter (and Alchemy's
      // compute-units-per-second) and reported "could not reach any network".
      // Sequential costs ~1 s more on import and stays under both limits.
      const perChain: Array<Awaited<ReturnType<typeof evm.probeEvmAccountsUsed>> | null> = [];
      for (let i = 0; i < chains.length; i++) {
        const p = providers[i];
        if (!p) {
          perChain.push(null);
          continue;
        }
        if (i > 0) await new Promise((r) => setTimeout(r, 350));
        perChain.push(await evm.probeEvmAccountsUsed(addresses, [(calls) => p.rpc.batch(calls)]));
      }
      if (group) {
        chains.forEach((c, i) => {
          const outcome = perChain[i];
          if (!outcome || !outcome.answered) return;
          // Probe address k is hdIndex k+1 (discovery scans 1..MAX).
          const seen = outcome.used.flatMap((u, k) => (u ? [k + 1] : []));
          const withMain = [0, ...seen];
          persistValue(evmSeenKey(group, c.key), withMain);
          if (activeFamily() === 'evm' && svc.evmChainKey() === c.key) {
            set((s) => ({ evmAccountsOnChain: { ...s.evmAccountsOnChain, [group]: withMain } }));
          }
        });
      }
      const answered = perChain.filter((o): o is NonNullable<typeof o> => o !== null && o.answered);
      unreachable = answered.length === 0;
      const used = addresses.map((_, k) => answered.some((o) => o.used[k]));
      return used;
    };
    try {
      const { added } = await svc.discoverEvmAccounts(probe);
      if (unreachable) {
        const error = 'Could not reach any EVM network to look for accounts.';
        set({ evmAccountScan: { scanning: false, added: null, error } });
        return { ok: false, added: 0, error };
      }
      set({ evmAccountScan: { scanning: false, added, error: null } });
      // New entries are new wallets in the list; the active account is unchanged.
      if (added > 0) await get().loadWallets();
      return { ok: true, added };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const error =
        msg === 'locked'
          ? 'Unlock this wallet before looking for accounts.'
          : msg === 'not-evm-seed'
            ? 'Only a wallet made from a recovery phrase on an EVM chain has accounts to find.'
            : msg;
      set({ evmAccountScan: { scanning: false, added: null, error } });
      return { ok: false, added: 0, error };
    }
  },

  async loadEvmAccountVisibility() {
    // UTXO chain (or no wallets): nothing to scope; clear the map.
    const chainKey = activeFamily() === 'evm' ? svc.evmChainKey() : null;
    if (!chainKey) {
      if (Object.keys(get().evmAccountsOnChain).length > 0) set({ evmAccountsOnChain: {} });
      return;
    }
    const groups = [...new Set(get().wallets.filter((w) => w.seedGroup).map((w) => w.seedGroup as string))];
    const next: Record<string, number[] | undefined> = {};
    await Promise.all(
      groups.map(async (g) => {
        const v = await readValue<number[]>(evmSeenKey(g, chainKey));
        next[g] = Array.isArray(v) && v.every((n) => typeof n === 'number') ? v : undefined;
      }),
    );
    if (svc.evmChainKey() !== chainKey) return;
    set({ evmAccountsOnChain: next });
    // A group with no record yet: ask THIS chain which of the existing
    // accounts are used (balance or nonce), once, in the background. Until it
    // answers everything shows (no data is not evidence of absence).
    for (const g of groups) {
      if (next[g] === undefined) void get().refreshEvmAccountsOnChain(g, chainKey);
    }
  },

  /** Probe the given chain for which EXISTING accounts of `seedGroup` are used
   *  there, and persist the answer. Creates no entries; display data only. */
  async refreshEvmAccountsOnChain(seedGroup: string, chainKey: string) {
    const evm = await loadEvmModules();
    if (!evm) return;
    const members = get()
      .wallets.filter((w) => w.seedGroup === seedGroup && w.address)
      .sort((a, b) => (a.hdIndex ?? 0) - (b.hdIndex ?? 0));
    if (members.length === 0) return;
    const provider = await evmProviderFor(chainKey);
    if (!provider) return;
    const outcome = await evm.probeEvmAccountsUsed(
      members.map((w) => w.address),
      [(calls) => provider.rpc.batch(calls)],
    );
    // An unanswered probe records NOTHING: better to keep showing everything
    // than to hide accounts because a node was down.
    if (!outcome.answered) return;
    const seen = members.filter((_, i) => outcome.used[i]).map((w) => w.hdIndex ?? 0);
    if (!seen.includes(0)) seen.unshift(0);
    seen.sort((a, b) => a - b);
    persistValue(evmSeenKey(seedGroup, chainKey), seen);
    if (activeFamily() === 'evm' && svc.evmChainKey() === chainKey) {
      set((s) => ({ evmAccountsOnChain: { ...s.evmAccountsOnChain, [seedGroup]: seen } }));
    }
  },

  clearEvmAccountScan() {
    set({ evmAccountScan: emptyEvmAccountScan() });
  },

  // Show the onboarding flow in "add" mode over the still-unlocked active wallet.
  addWalletStart() {
    set({ addingWallet: true, phase: 'onboarding', pendingMnemonic: null, pendingMnemonicHasPassphrase: false, error: null });
  },

  // Abandon the add-wallet flow and return to the (still-unlocked) active wallet.
  cancelAddWallet() {
    set({
      addingWallet: false,
      pendingMnemonic: null,
      pendingMnemonicHasPassphrase: false,
      error: null,
      phase: svc.isUnlocked() ? 'ready' : 'locked',
    });
  },

  async renameWallet(id: string, name: string) {
    let failed: string | undefined;
    try {
      await svc.renameWallet(id, name);
    } catch (err) {
      // An unknown id keeps the old name, and saying so would be noise. Anything else is a rename that did
      // not happen: a write that lost to another, or on a phone the key store or the disk refusing it.
      if (!(err instanceof Error && err.message === 'unknown-wallet')) {
        failed = isStoreWriteFailed(err) ? err.message : 'The new name was not saved. Nothing was changed, please try again.';
        set({ error: failed });
      }
    }
    await get().loadWallets();
    return failed;
  },

  async removeWallet(id: string) {
    const wasActive = get().activeWalletId === id;

    // Which cached histories this wallet owns, read BEFORE the entry is deleted
    // (afterwards its chain and addresses are unrecoverable). Its primary address
    // is on the summary; the derived ones are only knowable while the wallet is
    // unlocked, which is exactly the case when it is the active one. Read from
    // the service rather than from state so a stale store list cannot make the
    // cleanup silently skip.
    const listed = await svc.listWallets().catch(() => []);
    const doomed = listed.find((w) => w.id === id);
    const doomedAddresses = new Set<string>();
    if (doomed?.address) doomedAddresses.add(doomed.address);
    if (wasActive) for (const a of get().addresses) doomedAddresses.add(a.address);
    // A Monero wallet open in this page is closed (worker terminated) BEFORE
    // its record and its cache go; the service deletes the cache itself.
    const closedMonero = get().monero.host?.walletId === id;
    if (closedMonero) await get().closeMoneroHost();

    try {
      await svc.removeWallet(id);
    } catch (err) {
      // The service returns for an unknown id, so whatever it throws is a removal that did not happen (a
      // write that lost to another, or on a phone the key store or the disk refusing it): THE WALLET IS
      // STILL THERE, and nothing below is true of it.
      const failed = isStoreWriteFailed(err) ? err.message : 'The wallet was not removed. Nothing was changed, please try again.';
      set({ error: failed });
      await get().loadWallets();
      if (closedMonero) void get().refresh({ silent: true });
      return failed;
    }

    const wallets = await svc.listWallets();
    await forgetLeftPasswords(wallets, !!doomed && listed.length === 1);

    // Reclaim the removed wallet's transaction caches. These are by far the
    // biggest values the extension writes (thousands of classified txs per
    // address) and nothing else ever deleted them, so a removed wallet used to
    // hold part of the shared 10 MB quota forever, with no way to get it back.
    //
    // Both spellings of the chain are swept: a stored WalletEntry.network is the
    // legacy electrum-role id ('mainnet') while the canonical ChainId is what
    // other paths key on. chainIdAliases keeps that param-driven, never a table
    // of chain names. Addresses a SURVIVING wallet still uses are excluded, so a
    // twice-imported secret cannot cost the remaining copy its cache.
    if (doomed && doomedAddresses.size > 0) {
      const kept = new Set(
        wallets.filter((w) => sameChain(w.network, doomed.network)).map((w) => w.address),
      );
      const addresses = Array.from(doomedAddresses).filter((a) => !kept.has(a));
      if (addresses.length > 0) {
        await clearTransactionCaches({ chainIds: chainIdAliases(doomed.network), addresses });
        // The saved balance rows for those addresses go with them. Swept by
        // address on every chain: one EVM account is the same address on all of
        // them, so a per-chain sweep would leave entries behind.
        await clearBalanceCaches(addresses);
      }
    }

    // Removing the LAST wallet returns to onboarding (nothing left to unlock).
    if (wallets.length === 0) {
      get().stopAutoRefresh();
      txSyncRun = null;
      // Phone data's switch is in Settings, which no longer opens: left on, the phone would go on
      // sending its location. forget() stops that and deletes the neuron's code.
      await nativePhoneData?.forget().catch(() => undefined);
      set({
        phase: 'onboarding',
        // The service dropped the app-password record with the last wallet (an
        // app password with no wallets to open is only a lock on the next
        // wallet the user creates), so the UI must stop believing in one.
        appPasswordSet: false,
        appUnlocked: false,
        wallets: [],
        activeWalletId: null,
        address: '',
        addresses: [],
        assets: [],
        txs: [],
        activitySeen: emptyActivitySeen(),
        unreadActivity: 0,
        historyIssue: null,
        historyLoading: false,
        olderHistory: emptyOlderHistory(),
        stakingEvents: [],
        network: null,
        sendPlan: null,
        pendingMnemonic: null,
        pendingMnemonicHasPassphrase: false,
        addingWallet: false,
        error: null,
        syncing: 'idle',
        syncProgress: null,
        lastSyncAt: null,
        staking: emptyStaking(),
        addressScan: emptyAddressScan(),
      });
      return undefined;
    }

    // Removing the ACTIVE wallet: the service promoted a new active one and
    // cleared the seed, so it is now locked and needs its own password. One
    // open again by now was opened during the waits above, and keeps its page. After a lock the app's lock screen
    // stands.
    if (wasActive && !svc.isUnlocked() && get().phase !== 'app-locked') {
      get().stopAutoRefresh();
      txSyncRun = null;
      set({
        phase: 'locked',
        address: '',
        addresses: [],
        assets: [],
        txs: [],
        activitySeen: emptyActivitySeen(),
        unreadActivity: 0,
        historyIssue: null,
        historyLoading: false,
        olderHistory: emptyOlderHistory(),
        stakingEvents: [],
        network: null,
        sendPlan: null,
        pendingMnemonic: null,
        pendingMnemonicHasPassphrase: false,
        error: null,
        syncing: 'idle',
        syncProgress: null,
        lastSyncAt: null,
        staking: emptyStaking(),
        addressScan: emptyAddressScan(),
      });
    }
    set({ wallets, activeWalletId: svc.activeWalletId() });
    return undefined;
  },

  // --- Monero host lifecycle (the Monero engine design notes §6.3, §6.5) ------
  async openMoneroHost() {
    if (activeFamily() !== 'monero') return;
    const walletId = svc.activeWalletId();
    if (!walletId) return;
    if (get().monero.host?.walletId === walletId) return;
    // One open at a time: a refresh fired while the first open is still
    // spawning the worker must wait for it, not spawn a second.
    if (moneroOpening) {
      // A lock since it began cleared the slice; this wallet is still opening.
      if (moneroOpeningId === walletId) set((s) => ({ monero: { ...s.monero, status: 'opening' } }));
      await moneroOpening;
      return;
    }
    moneroOpeningId = walletId;
    moneroOpening = (async () => {
      const monero = await loadMoneroModules();
      if (!monero) {
        set((s) => ({
          monero: { ...s.monero, ...EMPTY_MONERO, status: 'error', error: 'This build of Satori GO has no Monero engine.' },
        }));
        return;
      }
      let keys: ReturnType<typeof svc.moneroKeysOfActive>;
      try {
        keys = svc.moneroKeysOfActive();
      } catch {
        return; // locked meanwhile: nothing to open
      }
      // The entry's restore height and node set, read from the SERVICE: the
      // `wallets` summaries in state load asynchronously (unlock() fires
      // loadWallets off and refreshes right after), and a refresh that ran
      // ahead of them would fall back to the release height and rescan
      // 28,000 blocks it never needed to.
      const entry = (await svc.listWallets().catch(() => [] as WalletSummary[])).find((w) => w.id === walletId);
      set((s) => ({ monero: { ...s.monero, ...EMPTY_MONERO, status: 'opening' } }));
      try {
        const host = await monero.openMoneroWallet({
          walletId,
          keys,
          restoreHeight: entry?.restoreHeight ?? monero.MONERO_RELEASE_HEIGHT,
          gatewayUrl: gatewayUrl(),
          clientToken: GATEWAY_CLIENT_TOKEN,
          nodeSet: entry?.moneroNodeSet ?? 'main',
          // Decision 2026-09-28: the gateway node set is trusted (0.1 MB
          // per open instead of 18 MB; the node only ever sees the gateway).
          trustedDaemon: true,
          // Before every cache write the host asks whether the wallet still
          // exists, from the SERVICE (the shared store, not this page's
          // state): a wallet removed in another window must not have its
          // history written back by this window's next checkpoint.
          walletExists: async () => (await svc.listWallets()).some((w) => w.id === walletId),
        });
        // Locked or switched while the worker was spawning: the wallet this
        // host holds is no longer the one on screen. Close it, keep nothing.
        if (svc.activeWalletId() !== walletId || activeFamily() !== 'monero' || !svc.isUnlocked()) {
          await host.close().catch(() => {});
          return;
        }
        set((s) => ({ monero: { ...s.monero, host, status: 'opening', error: null } }));
      } catch (err) {
        const code = (err as { code?: string } | null)?.code;
        set((s) => ({
          monero: {
            ...s.monero,
            ...EMPTY_MONERO,
            status: code === 'busy' ? 'busy' : 'error',
            error:
              code === 'busy'
                ? 'This Monero wallet is open in another Satori GO window. Close it there to sync here.'
                : moneroFailureWords(err),
          },
        }));
      } finally {
        // The host copied what it needs at open; this copy is done.
        monero.zeroMoneroKeys(keys);
      }
    })().finally(() => {
      moneroOpening = null;
    });
    await moneroOpening;
  },

  async closeMoneroHost() {
    const host = get().monero.host;
    // Leaving the wallet stops its inclusion polls too (each writes its
    // resume point back and exits 'pending'; the next refresh of that wallet
    // resumes them).
    abortTaoInclusionPolls();
    // This is the "leaving the wallet" hook every caller already runs (lock,
    // switch, remove, backup replace, window close): the Zcash and Bittensor
    // slices belong to the wallet being left just as the Monero host does, so
    // they are reset here too, in one place.
    set((s) => ({
      monero: { ...s.monero, ...EMPTY_MONERO },
      zcash: { ...s.zcash, ...EMPTY_ZCASH },
      tao: { ...s.tao, ...EMPTY_TAO },
      taoSend: null,
      loadingTaoSend: false,
      neb: { ...s.neb, ...EMPTY_NEB },
      nebSend: null,
      loadingNebSend: false,
    }));
    if (!host) return;
    try {
      await host.close();
    } catch {
      // A close that failed still terminated the worker (close() does that on
      // every path); there is nothing more to do with it.
    }
  },

  async openAddedMoneroWallet(walletId: string) {
    // Landed on only while the service is on it, open. After a lock since the press it is not, and the page is
    // whoever's has unlocked since.
    const there = () => svc.isUnlocked() && svc.activeWalletId() === walletId;
    if (!there()) return void get().loadWallets();
    txSyncRun = null;
    await get().closeMoneroHost();
    if (!there()) return void get().loadWallets();
    const address = svc.getAddress(0);
    set({
      phase: 'ready',
      appUnlocked: svc.appUnlocked(),
      address,
      addresses: [{ index: 0, address }],
      assets: [],
      txs: [],
      activitySeen: emptyActivitySeen(),
      unreadActivity: 0,
      historyIssue: null,
      historyLoading: false,
      olderHistory: emptyOlderHistory(),
      stakingEvents: [],
      network: null,
      offline: false,
      sendPlan: null,
      evmSend: null,
      evmStaking: { snapshot: null, loading: false, plan: null, planning: false },
      satoriRewards: EMPTY_SATORI_REWARDS,
      swap: EMPTY_SWAP,
      swapStatus: null,
      evmTokens: { tracked: [], discovered: [] },
      assetOrder: [],
      pendingMnemonic: null,
      pendingMnemonicHasPassphrase: false,
      addingWallet: false,
      error: null,
      syncing: 'idle',
      syncProgress: null,
      lastSyncAt: null,
      staking: emptyStaking(),
      addressScan: emptyAddressScan(),
    });
    await get().loadWallets();
    await get().loadWalletAssets();
    // See scanOnUnlock: the words of an added Zcash wallet may have been used by
    // another wallet. A no-op for the other families that land here.
    void scanOnUnlock(() => get().refresh(), get);
  },

  // --- reveal secrets (password-gated; never logged or persisted) -----------
  async revealMnemonic(password: string) {
    try {
      return await svc.revealMnemonic(password);
    } catch {
      return null;
    }
  },

  async revealPrivateKey(password: string) {
    try {
      return await svc.revealPrivateKeyWif(password);
    } catch {
      return null;
    }
  },

  // --- refresh --------------------------------------------------------------
  // Manual refresh flips the `loadingRefresh` skeleton; the auto-refresh poll
  // passes { silent: true } so periodic updates don't flash skeletons.
  async refresh(opts?: { silent?: boolean }) {
    const { address } = get();
    if (!address) return;
    const silent = opts?.silent === true;
    if (!silent) set({ loadingRefresh: true, error: null });
    // A refresh the user asked for may try the chain once at once; the silent
    // poll keeps to the client's reconnect backoff. Optional call: a service
    // stand-in without the method simply skips it.
    if (!silent) svc.retryConnectionNow?.();

    // LAST KNOWN BALANCES FIRST (2026-08-25: not all the tokens that were
    // there always loaded, sometimes only the one main coin). The popup is
    // a fresh page every time it opens, so `assets` starts EMPTY and every
    // "keep what we had" fallback below was keeping nothing on the first read
    // of a session: one 429 from the gateway and the list collapsed to the
    // single synthesized native row. The saved rows are put on screen before
    // the network is asked, exactly as the tx cache already does for Activity,
    // so a failed read now leaves the tokens where they were.
    //
    // `balanceCacheChain` doubles as the CHAIN half of the staleness guard
    // below. Every commit in this function used to check the address alone,
    // which is enough on UTXO (a chain switch there switches wallets) but not
    // on EVM: one EVM account is the SAME address on every chain, so a read
    // still in flight when the user switched chains passed the address check
    // and landed the old chain's balances on the new chain's screen.
    const balanceCacheChain = activeChainTarget();
    const stillCurrent = () => get().address === address && activeChainTarget() === balanceCacheChain;
    if (get().assets.length === 0) {
      void loadBalanceCache(balanceCacheChain, address).then((cached) => {
        if (!cached) return;
        // Only while nothing better has landed: a read that finished first
        // must never be overwritten by the cache behind it.
        if (!stillCurrent() || get().assets.length > 0) return;
        set({ assets: cached.rows });
      });
    }

    // FAMILY FIRST. An EVM account is one address across every EVM chain and is
    // read over JSON-RPC (src/store/evmBalances.ts), never over Electrum: none
    // of the UTXO machinery below (address scan, UTXO balances, tx cache) has a
    // meaning for it. Absent family = utxo, so every existing wallet takes the
    // path it always took. History for EVM arrives in phase 4; until then an
    // EVM refresh is balances + network status only, and `txs` is left alone.
    // Asked of the SERVICE, not of `wallets` in state: the summaries load
    // asynchronously and a refresh fired right after create/import/unlock must
    // not race them into the UTXO path.
    //
    // MONERO FIRST, for the same reason. A Monero wallet is read by wallet2 in
    // this page's worker (src/store/moneroBalances.ts): no address list, no
    // Electrum, no indexer. The refresh opens the wallet if this page has not
    // yet, runs one scan (a second caller shares a running one, see
    // MoneroWalletHost.sync), then reads the history from the same scan.
    if (activeFamily() === 'monero') {
      const walletId = svc.activeWalletId();
      if (!walletId) return;
      await get().openMoneroHost();
      const host = get().monero.host;
      // Opened by another page, refused by this build, or failed: the slice
      // already says which; Home shows it. Offline is the honest network state.
      if (!host || host.walletId !== walletId) {
        set({ loadingRefresh: false, offline: true });
        return;
      }
      const stillCurrent = () => svc.activeWalletId() === walletId && get().monero.host === host;
      // A synced wallet is looked at every 20 s, and stays 'synced' while there is no block to
      // read: it says 'syncing' when it is behind the node, or when a report has blocks in it.
      const atTip = get().monero.status === 'synced' && (await moneroAtTip(walletId));
      if (!stillCurrent()) return;
      set((s) => ({
        monero: { ...s.monero, status: atTip ? 'synced' : 'syncing', error: null },
        historyLoading: s.txs.length === 0,
      }));
      const result = await refreshMoneroWallet(walletId, (p) => {
        // At the tip wallet2 still reports, a scan of 0 of 0 blocks.
        if (stillCurrent() && p.endHeight > p.startHeight) set((s) => ({ monero: { ...s.monero, status: 'syncing', sync: p } }));
      });
      if (!stillCurrent()) return;
      const ok = result.error === null;
      // A failed scan of a wallet never scanned answers 0, which nobody has read.
      const known = ok || result.balance.total > 0n;
      set((s) => ({
        loadingRefresh: false,
        offline: !ok,
        ...(known ? { assets: result.assets } : {}),
        network: {
          networkId: 'mainnet',
          state: ok ? 'connected' : 'offline',
          latencyMs: 0,
          blockHeight: result.balance.daemonHeight,
          serverVersion: 'monerod',
          updatedAt: Date.now(),
          tipTime: null,
        },
        monero: {
          ...s.monero,
          balance: known ? result.balance : s.monero.balance,
          sync: null,
          status: ok ? 'synced' : 'error',
          error: result.error,
        },
        ...(ok ? { lastSyncAt: Date.now() } : {}),
      }));
      // History straight from the scan (design §10). The module imports a
      // VALUE from the engine, so it is reached only behind the flag.
      if (__MONERO_ENABLED__) {
        try {
          const { refreshMoneroHistory } = await import('./moneroHistory');
          const txs = await refreshMoneroHistory(walletId);
          if (!stillCurrent()) return;
          set({ txs, historyLoading: false, unreadActivity: countUnread(txs, get().activitySeen) });
        } catch {
          if (stillCurrent()) set({ historyLoading: false });
        }
      } else {
        set({ historyLoading: false });
      }
      return;
    }
    // ZCASH (the Zcash engine design notes §6): one refresh is /info, /balance,
    // /utxos, /mempool and the incremental /txs scan through the gateway, from
    // the public watch set on the entry; no key is touched. The reader hands
    // back the balance, the spendable set and the history in one snapshot.
    if (activeFamily() === 'zcash') {
      const walletId = svc.activeWalletId();
      if (!walletId) return;
      const stillCurrent = () => svc.activeWalletId() === walletId && get().address === address;
      const part = readIsPart();
      set((s) => ({
        zcash: { ...s.zcash, status: 'refreshing', error: null },
        historyLoading: s.txs.length === 0,
      }));
      try {
        const result = await refreshZcashWallet(walletId);
        if (!stillCurrent()) return;
        set((s) => ({
          loadingRefresh: false,
          offline: false,
          assets: result.assets,
          network: {
            networkId: 'mainnet',
            state: 'connected',
            latencyMs: 0,
            blockHeight: result.snapshot.info.height,
            serverVersion: 'lightwalletd',
            updatedAt: Date.now(),
            tipTime: null,
          },
          zcash: { ...s.zcash, snapshot: result.snapshot, status: 'ready', error: null },
          lastSyncAt: Date.now(),
        }));
        void part.then((p) => (p ? undefined : saveBalanceCache(balanceCacheChain, address, result.assets)));
      } catch (err) {
        if (!stillCurrent()) return;
        const message = err instanceof Error && err.message ? err.message : 'Could not reach Zcash through the gateway.';
        // The last snapshot stays: a failed read is not an empty wallet.
        set((s) => ({
          loadingRefresh: false,
          offline: true,
          network: s.network ? { ...s.network, state: 'offline', updatedAt: Date.now() } : null,
          zcash: { ...s.zcash, status: 'error', error: message },
        }));
      }
      try {
        const txs = await refreshZcashHistory(walletId);
        if (!stillCurrent()) return;
        set({ txs, historyLoading: false, unreadActivity: countUnread(txs, get().activitySeen) });
        // A send of ours the tip let expire is not a row (no failed state
        // there); it is the "not sent, send again" notice on Home.
        const expiredSends = await expiredZcashSends(walletId);
        if (!stillCurrent()) return;
        set((s) => ({ zcash: { ...s.zcash, expiredSends } }));
      } catch {
        if (stillCurrent()) set({ historyLoading: false });
      }
      return;
    }
    // BITTENSOR (the Bittensor engine design notes §5): the account's
    // System.Account at the finalized head plus the runtime guard, through the
    // gateway. History is the local send list (the no-Taostats rule).
    if (activeFamily() === 'substrate') {
      const walletId = svc.activeWalletId();
      if (!walletId) return;
      const stillCurrent = () => svc.activeWalletId() === walletId && get().address === address;
      set((s) => ({
        tao: { ...s.tao, status: 'refreshing', error: null },
        historyLoading: s.txs.length === 0,
      }));
      const result = await refreshTaoWallet(walletId);
      if (!stillCurrent()) return;
      const ok = result.error === null;
      set((s) => ({
        loadingRefresh: false,
        offline: !ok,
        // A failed read keeps the last known account and rows (refreshTaoWallet
        // answers the offline shape with `error` set, never throws).
        ...(ok ? { assets: result.assets } : {}),
        network: ok
          ? {
              networkId: 'mainnet',
              state: 'connected',
              latencyMs: 0,
              blockHeight: result.account.finalizedNumber,
              serverVersion: 'subtensor',
              updatedAt: Date.now(),
              tipTime: null,
            }
          : s.network
            ? { ...s.network, state: 'offline', updatedAt: Date.now() }
            : null,
        tao: {
          ...s.tao,
          account: ok ? result.account : s.tao.account,
          runtime: ok ? result.runtime : s.tao.runtime,
          status: ok ? 'ready' : 'error',
          error: result.error,
        },
        ...(ok ? { lastSyncAt: Date.now() } : {}),
      }));
      if (ok) void saveBalanceCache(balanceCacheChain, address, result.assets);
      try {
        const txs = await refreshTaoHistory(walletId);
        if (!stillCurrent()) return;
        set({ txs, historyLoading: false, unreadActivity: countUnread(txs, get().activitySeen) });
      } catch {
        if (stillCurrent()) set({ historyLoading: false });
      }
      // A send still 'pending' in the local list is polled to its final state
      // from THIS page: the poll broadcastTaoPlan started died with the popup
      // that sent it (any click outside closes one), and without a resume the
      // row stayed pending forever and an expired era was never reported as
      // "not included, send again" (design §4.5 step 8). Polls already
      // running here are left alone; nothing is started when nothing is
      // pending.
      if (ok) {
        void resumeTaoInclusionPolls({ rpc: taoRpcClient(), walletId, address }, (_hash, inclusion) => {
          if (svc.activeWalletId() !== walletId) return;
          set((s) => ({ tao: { ...s.tao, pending: inclusion } }));
          if (inclusion.state === 'pending') return;
          // The row's state changed on disk: re-read the list so Activity
          // shows it without waiting for the next tick.
          void refreshTaoHistory(walletId).then((txs) => {
            if (svc.activeWalletId() !== walletId) return;
            set({ txs, unreadActivity: countUnread(txs, get().activitySeen) });
          });
        });
      }
      return;
    }
    // NEB (docs/design/neb-engine.md §7): the account's unspent outputs, lock
    // state and node info through the gateway's own node; Activity from the
    // gateway's history index. The balance never depends on the index.
    if (activeFamily() === 'neb') {
      const walletId = svc.activeWalletId();
      if (!walletId) return;
      const stillCurrent = () => svc.activeWalletId() === walletId && get().address === address;
      // The reader finds the wallet's public address in the store's wallet
      // list. Right after a create or an import that list is still being
      // loaded (the landing fires both without waiting), so make sure the
      // wallet is in it before reading: otherwise the first refresh of a new
      // NEB wallet reported "no address" and showed Offline.
      if (!get().wallets.some((w) => w.id === walletId)) {
        await get().loadWallets();
        if (!stillCurrent()) return;
      }
      set((s) => ({
        neb: { ...s.neb, status: 'refreshing', error: null },
        historyLoading: s.txs.length === 0,
      }));
      const result = await refreshNebWallet(walletId);
      if (!stillCurrent()) return;
      const snap = result.snapshot;
      const ok = result.error === null && snap !== null;
      set((s) => ({
        loadingRefresh: false,
        offline: !ok,
        // A failed read keeps the last known snapshot and rows.
        ...(ok ? { assets: result.assets } : {}),
        network:
          ok && snap
            ? {
                networkId: 'mainnet',
                state: 'connected',
                latencyMs: 0,
                blockHeight: snap.info.blocks,
                serverVersion: `neb-node ${snap.info.version}`,
                updatedAt: Date.now(),
                tipTime: null,
              }
            : s.network
              ? { ...s.network, state: 'offline', updatedAt: Date.now() }
              : null,
        neb: {
          ...s.neb,
          snapshot: ok ? snap : s.neb.snapshot,
          pendingSend: ok ? result.pendingSend : s.neb.pendingSend,
          status: ok ? 'ready' : 'error',
          error: ok ? null : (result.error ?? 'NEB is unavailable right now.'),
        },
        ...(ok ? { lastSyncAt: Date.now() } : {}),
      }));
      if (ok) void saveBalanceCache(balanceCacheChain, address, result.assets);
      try {
        const history = await refreshNebHistory(walletId);
        if (!stillCurrent()) return;
        // A history failure keeps the rows already shown (rows [] with an
        // error is "could not read", not "no activity").
        const txs = history.error === null ? history.rows : get().txs;
        set((s) => ({
          txs,
          historyLoading: false,
          unreadActivity: countUnread(txs, get().activitySeen),
          neb: { ...s.neb, historyError: history.error },
        }));
      } catch {
        if (stillCurrent()) set({ historyLoading: false });
      }
      return;
    }
    if (activeFamily() === 'evm') {
      const chainKey = svc.evmChainKey() ?? undefined;
      const { tracked, discovered } = get().evmTokens;
      // The main read: native + default + user-tracked tokens (a short list).
      // Discovered tokens are read afterwards, best-effort and chunked.
      const result = await refreshEvmWallet(address, chainKey, tracked);
      // A wallet OR chain switch mid-flight must not clobber the new state
      // (see stillCurrent above: the address alone cannot tell EVM chains
      // apart, because the account is the same address on all of them).
      if (!stillCurrent()) return;
      if (!result) {
        // This build carries no EVM engine (flag off): the account cannot be
        // read here. Offline is the honest state; nothing else is touched.
        set({ loadingRefresh: false, offline: true });
        return;
      }
      const ok = result.network.state !== 'offline' && result.assets !== null;
      // Discovered tokens (seen by the indexer, never added by the user): a
      // separate, chunked, best-effort read; shown automatically ONLY when
      // TRUSTED (listed in the Trust Wallet registry) and holding a balance.
      // Airdrop/spam contracts also move through an address, and without the
      // trust check they filled the list with tokens the user never asked for
      // (2026-08-19: scam-looking tokens kept appearing). Untrusted ones
      // stay remembered for "Import all". Tracked and default tokens always
      // show. Skips contracts the user tracks or the chain lists by default.
      let discoveredRows: LiveAssetBalance[] = [];
      // A discovered token whose balance did not answer is MISSING from the
      // rows, not known to be gone: tracked separately so the merge below can
      // keep its last figure rather than dropping the row.
      let discoveredComplete = true;
      if (ok && discovered.length > 0) {
        const mainAddrs = new Set([
          ...tracked.map((t) => t.address.toLowerCase()),
          ...(activeEvmChain(get())?.defaultTokens ?? []).map((t) => t.address.toLowerCase()),
        ]);
        const extra = discovered.filter((d) => d.trusted === true && !mainAddrs.has(d.address.toLowerCase()));
        const read = await readEvmDiscoveredBalances(address, chainKey, extra);
        discoveredRows = read.rows.filter((r) => r.amountBase > 0n);
        discoveredComplete = read.complete;
        if (!stillCurrent()) return;
        // Trust check for discovered tokens not yet checked (best-effort,
        // detached): the mark fetch doubles as the listing check.
        if (discovered.some((d) => d.trusted === undefined)) void get().checkDiscoveredEvmTokens();
      }
      // An added token whose verdict could not be asked for is asked about again: its rows stay
      // folded until it is judged.
      if (ok && silent && tracked.some((t) => t.trusted === undefined)) void get().fetchEvmTokenLogos();
      // THE RULE: a failed or partial read never blanks a token the wallet
      // already knew about (src/store/balanceCache.ts). `complete` says whether
      // this read is authoritative about every asset it was asked for; only
      // then does a missing row mean the balance is gone.
      const complete = result.complete && discoveredComplete;
      const nextAssets = result.assets
        ? mergeBalanceRows(get().assets, [...result.assets, ...discoveredRows], complete)
        : get().assets;
      set({
        loadingRefresh: false,
        offline: !ok,
        network: result.network,
        assets: nextAssets,
        // Balances are the sync on this family; a successful read is "Synced".
        ...(ok ? { lastSyncAt: Date.now() } : {}),
      });
      // Save what is on screen so the next popup opens with it, even if that
      // open is answered with a 429. Only when the read actually answered:
      // persisting a list built entirely from the cache would just rewrite it.
      if (ok && result.assets) void saveBalanceCache(balanceCacheChain, address, nextAssets);
      // History (phase 4): the indexer, when the chain has one, else the honest
      // "cannot list" notice. Detached, like the UTXO classification: it must
      // never gate the balance appearing. Local pending sends ride on top and
      // retire when the indexer reports them.
      const chain = activeEvmChain(get());
      const historyKey = `${chain?.key ?? ''}:${address.toLowerCase()}`;
      const historyDue =
        !silent || Date.now() - (evmHistoryAskedAt.get(historyKey) ?? 0) >= EVM_HISTORY_MIN_INTERVAL_MS;
      if (chain && historyDue) {
        evmHistoryAskedAt.set(historyKey, Date.now());
        set({ historyLoading: true });
        // Saved history first: a fresh popup or a just-switched account shows
        // what the indexer last answered at once, and the incremental read
        // below only adds to it. Skipped when rows are already on screen.
        if (get().txs.length === 0) {
          void loadEvmHistoryCache(chain.key, address).then((cached) => {
            if (!cached || cached.rows.length === 0) return;
            if (!stillCurrent() || get().txs.length > 0) return;
            set({ txs: withLocalPending(address, cached.rows), unreadActivity: countUnread(cached.rows, get().activitySeen) });
          });
        }
        const walletId = svc.activeWalletId();
        void refreshEvmHistory(chain, address, result.network.blockHeight || undefined).then((history) => {
          if (stillCurrent()) set({ historyLoading: false });
          if (!history) return;
          // Token discovery: contracts the indexer saw move through this address. Kept although
          // another account is open by now: this one's rows are saved, and its next read asks only
          // for newer ones.
          const found = !!walletId && !!chainKey && keepFoundTokens(walletId, chainKey, history.tokensSeen);
          if (!stillCurrent()) return;
          const next: Partial<LiveState> = {
            historyIssue: history.issue
              ? { address, message: history.issue.message, serverMessage: history.issue.detail }
              : null,
          };
          if (history.txs !== null) {
            // The list on screen can hold more than the saved file does (a long
            // first read, older pages loaded by hand), so the read is MERGED
            // over it (fresh wins on identity, exactly as over the file): a row
            // once listed does not leave. A just-sent row is left out here, and
            // put back or retired by withLocalPending.
            const listed = get().txs.filter((t) => t.status !== 'pending');
            const rows = mergeEvmHistory(listed, history.txs, Infinity);
            next.txs = withLocalPending(address, rows);
            next.unreadActivity = countUnread(rows, get().activitySeen);
            // Can this account go further back than the page just read? The
            // source knows only by being asked, so what is settled here is the
            // CAPABILITY: a chain with a history source can be paged, a chain
            // without one cannot and says so instead of offering the control.
            // A click that comes back with no cursor turns this to false.
            if (get().olderHistory.canLoadOlder === null) {
              const pageable = chain.alchemy || chain.indexer !== null;
              next.olderHistory = { ...get().olderHistory, canLoadOlder: pageable && rows.length > 0 };
            }
          }
          set(next);
          // Read the new ones' balances now, so a token that arrived shows without anyone having to
          // type its contract address.
          if (found) void get().refresh({ silent: true });
        });
      }
      return;
    }

    // Every derived receive address of the active wallet — balances and activity
    // are aggregated across all of them (falls back to the primary alone until
    // loadAddresses has run).
    const part = readIsPart();
    const addrs =
      get().addresses.length > 0 ? get().addresses.map((a) => a.address) : [address];

    // The cache is keyed per chain, so read it once here rather than at each use:
    // a chain switch mid-refresh must not mix one chain's key with another's.
    const chainId = activeChainId();
    // A sync belongs to the chain it began on. Its provider is that chain's alone, taken here before the first
    // wait, and once the chain has changed nothing of it is drawn.
    const provider = dynProvider();
    const reader = cacheProvider();
    // Beside stillCurrent: a chain left and come back to reads the same by name, but its provider is new and a run
    // begun before the move can ask nothing. Only this Electrum path reads a provider; an EVM account's does not.
    const stillThis = () => get().address === address && cacheProvider() === reader;

    // Fast path: when we have no transactions on screen yet (first load, or right
    // after a wallet switch/unlock), show the persisted caches INSTANTLY so the
    // list appears without waiting for the network round-trip below.
    if (get().txs.length === 0) {
      let cached: LiveTransaction[] = [];
      try {
        const cachedLists = await Promise.all(
          addrs.map((a) => getCachedTransactions(chainId, a)),
        );
        cached = mergeTransactions(cachedLists, nativeTickerFor(chainId));
        if (cached.length > 0 && stillThis()) {
          // A just-sent tx the network has not reported yet must survive the
          // cache render, or a send would blink out of Activity on the next tick.
          // The badge counts SERVER activity only: your own send is not news.
          set({
            txs: withLocalPending(address, cached),
            unreadActivity: countUnread(cached, get().activitySeen),
          });
        }
      } catch {
        // ignore — cache read is best-effort
      }
      // An UNSEEN wallet (no cached history at all — fresh import/create/first
      // unlock on this device) is about to run its first full chain sync, which
      // can take a while for wallets with history. Surface a non-blocking
      // 'initial' sync banner until this refresh completes.
      if (!silent && cached.length === 0 && get().phase === 'ready' && get().syncing === 'idle') {
        initialSync = { address, reader };
        set({ syncing: 'initial' });
      }
    }

    // Clears the 'initial' banner, but only the one THIS refresh raised — a
    // late-finishing refresh of a previous wallet must not clear (or race) the
    // banner of the wallet that is active now.
    const clearInitial = () => {
      if (get().syncing === 'initial' && initialSync?.address === address && initialSync.reader === reader) {
        initialSync = null;
        set({ syncing: 'idle' });
      }
    };

    // BALANCE-FIRST: await ONLY the cheap network status + per-address balances
    // (one listunspent each), then commit them immediately so the balance shows
    // within seconds no matter how large the transaction history is. The full
    // history classification runs detached below — it must never gate the
    // balance appearing.
    try {
      const [networkStatus, assets] = await Promise.allSettled([
        provider.getNetworkStatus(),
        // Per-address balances fetched in parallel, then summed per asset name.
        Promise.all(addrs.map((a) => provider.getAllAssetBalances(a))).then(mergeAssetBalances),
      ]);

      // A wallet or chain switch mid-flight must not clobber the new one's state
      // with the previous one's stale results.
      if (!stillThis()) {
        clearInitial();
        return;
      }

      const netOk = networkStatus.status === 'fulfilled';
      // Electrum answers a balance read whole or not at all (one rejected
      // address rejects the Promise.all above), so a FULFILLED read here is
      // always complete: it may drop a token, and that is the truth about it.
      // Not from a read that comes back after the wallet found more addresses: its sum is a part.
      const whole = assets.status === 'fulfilled' && addrs.length >= get().addresses.length;
      const nextAssets = whole ? assets.value : get().assets;
      set({
        loadingRefresh: false,
        // A balances rejection still marks the wallet offline (as before); a
        // tx-sync failure alone never does (handled in the background block).
        offline: !netOk || networkStatus.value.state === 'offline' || assets.status === 'rejected',
        network: netOk ? networkStatus.value : get().network,
        assets: nextAssets,
      });
      // Saved for the next cold open, exactly as on the EVM path above.
      if (whole) void part.then((p) => (p ? undefined : saveBalanceCache(balanceCacheChain, address, nextAssets)));
      void scanStillOwed(assets.status === 'fulfilled', get);
    } catch {
      clearInitial();
      if (get().address !== address) return;
      set({ loadingRefresh: false, offline: true });
      return;
    }

    // BACKGROUND tx-history sync (detached). Only one full classification runs
    // per wallet at a time: an overlapping tick (auto-refresh or manual) for the
    // SAME wallet is skipped — the already-running sync will finish and update
    // txs + clear the banner. A different wallet (switch) is allowed to start.
    if (txSyncRun?.address === address && txSyncRun.reader === reader) return;
    const run = { address, reader };
    txSyncRun = run;
    set({ historyLoading: true });

    // Per-address classification progress, summed for a single overall bar.
    const progressByAddr = new Map<string, { done: number; total: number }>();
    const reportProgress = () => {
      if (!stillThis()) return;
      let done = 0;
      let total = 0;
      for (const p of progressByAddr.values()) {
        done += p.done;
        total += p.total;
      }
      set({ syncProgress: total > 0 ? { done, total } : null });
    };

    // Per-address history outcomes: the first failure of any kind, and the
    // first that has words of its own (a refusal, or payments left unread).
    const historyOutcome: { issue: HistoryIssue | null; failure: HistoryFetchFailure | null } = {
      issue: null,
      failure: null,
    };
    const noteHistoryFailure = (failure: HistoryFetchFailure) => {
      historyOutcome.failure ??= failure;
      historyOutcome.issue ??= describeHistoryIssue(failure);
    };

    void (async () => {
      try {
        // Incremental + checkpointed: only NEW / changed txs are classified; the
        // rest are reused from the per-address caches. The merged view dedupes
        // txs that touch several of our own addresses.
        const lists = await Promise.all(
          addrs.map((a) =>
            refreshTransactionCache(
              chainId,
              a,
              reader,
              (done, total) => {
                progressByAddr.set(a, { done, total });
                reportProgress();
              },
              noteHistoryFailure,
            ),
          ),
        );
        // Discard stale results if the wallet or chain changed while we classified.
        if (!stillThis()) return;
        const nextTxs = mergeTransactions(lists, nativeTickerFor(chainId));
        // Rows may be missing. A wallet that is offline says so already; an
        // online one is told that Activity is incomplete.
        const { failure } = historyOutcome;
        const issue =
          historyOutcome.issue ??
          (failure && !get().offline ? describeHistoryIssue({ ...failure, reason: 'partial' }) : null);
        set({
          // Just-sent rows the server has not reported yet stay on top; the badge
          // still counts only what the network told us (see the cache path above).
          txs: withLocalPending(address, nextTxs),
          unreadActivity: countUnread(nextTxs, get().activitySeen),
          lastSyncAt: Date.now(),
          syncProgress: null,
          // NOTHING OLDER EXISTS on this family. Electrum's
          // blockchain.scripthash.get_history answers with the address's WHOLE
          // history in one call (a server that will not is the
          // AddressHistoryRefusedError above, not a page boundary). So when this
          // run also read all of it, Activity is complete and the UI says so,
          // rather than offering a "Load older" that has nowhere to go; after
          // any failure the question stays open (null) and nothing is claimed.
          olderHistory: { canLoadOlder: failure ? null : false, cursor: null, loading: false, error: null },
          // Clear the warning ONLY when everything was read. A run that failed
          // while offline proves nothing, so the existing warning stands.
          ...(issue ? { historyIssue: issue } : failure ? {} : { historyIssue: null }),
        });
      } catch {
        // A tx-sync failure must NOT flip the wallet offline or wipe cached txs:
        // keep whatever is on screen and retry on the next tick. Just clear the
        // transient progress so the UI doesn't hang on it.
        if (get().address === address) set({ syncProgress: null });
      } finally {
        // However it ended, and whether or not it drew: the banner this wallet on this chain raised comes down.
        clearInitial();
        // Only clear the marker if it still points at THIS run (a wallet switch
        // or lock/unlock cycle may have started a newer sync that now owns it).
        if (txSyncRun === run) {
          txSyncRun = null;
          set({ historyLoading: false });
        }
      }
    })();
  },

  // --- older Activity -------------------------------------------------------
  //
  // "There is no pagination in activities, I checked for USDT on EVM BNB"
  // (live testing 2026-08-25). Verified live against the gateway the
  // same day for his address on BNB Chain: the newest page is 100 transfers
  // per direction and the API had a second page of 100 more, reaching back
  // from block 109,745,356 to 34,208,015. All of it existed; none of it was
  // reachable, because nothing ever asked for a second page.
  //
  // ONE request per click, never two at once, and the answer is honest in both
  // directions: a page that comes back with no cursor sets `canLoadOlder` to
  // false, which is what makes the UI say "that is the whole history" rather
  // than keep offering a button that returns nothing.
  async loadOlderActivity() {
    const { address, olderHistory } = get();
    if (!address) return;
    // Rate-limit discipline: one page in flight at a time, and nothing at all
    // once the source has said it has no more.
    if (olderHistory.loading || olderHistory.canLoadOlder === false) return;

    if (activeFamily() !== 'evm') {
      // A UTXO chain has already served everything (see the sync commit
      // above). Settling the flag here too keeps the control correct even if
      // it is reached before the first sync has finished.
      set((s) => ({ olderHistory: { ...s.olderHistory, canLoadOlder: false, loading: false, error: null } }));
      return;
    }

    const chain = activeEvmChain(get());
    if (!chain) return;
    const chainTarget = activeChainTarget();
    const stillCurrent = () => get().address === address && activeChainTarget() === chainTarget;
    set((s) => ({ olderHistory: { ...s.olderHistory, loading: true, error: null } }));
    const walletId = svc.activeWalletId();
    const result = await loadOlderEvmHistory(
      chain,
      address,
      olderHistory.cursor ?? undefined,
      get().network?.blockHeight || undefined,
      get().txs,
    );
    if (!stillCurrent()) return;
    if (!result) {
      // No EVM engine in this build: there is nothing to page.
      set((s) => ({ olderHistory: { ...s.olderHistory, loading: false, canLoadOlder: false } }));
      return;
    }
    // Before the failure's return: the pages read before the one that failed are not read again.
    const chainKey = svc.evmChainKey();
    if (walletId && chainKey && keepFoundTokens(walletId, chainKey, result.tokensSeen)) void get().refresh({ silent: true });
    if (result.rows === null) {
      // The read failed. The cursor is the failed page's, so a retry resumes
      // there, and the rows on screen are left alone.
      set((s) => ({
        olderHistory: { ...s.olderHistory, cursor: result.cursor, loading: false, error: result.issue?.message ?? null },
      }));
      return;
    }
    // Older rows are APPENDED to what is on screen (mergeEvmHistory dedupes: a
    // walk from the newest page passes over rows already listed). They are NOT
    // written to the history cache: paging back through years of transfers must
    // not grow the extension's stored footprint, so they last for the session.
    // What is listed wins over a page's copy of it: a page can hold a token
    // transfer without the transaction that paid its fee.
    const listed = get().txs.filter((t) => t.status !== 'pending');
    const merged = mergeEvmHistory(result.rows, listed, Infinity);
    set({
      txs: withLocalPending(address, merged),
      olderHistory: { canLoadOlder: result.hasMore, cursor: result.cursor, loading: false, error: null },
    });
  },

  // --- prices ---------------------------------------------------------------
  // Best-effort USD price feed — never blocks or breaks a wallet flow. Merges so
  // an asset whose fetch failed this round keeps its previous value (a transient
  // blip must not blank a price already on screen). fetchPrices() self-caches for
  // 60s, so calling this on every auto-refresh tick still fetches at most once/min.
  async loadPrices() {
    try {
      // ONE call. A gateway build gets every configured ticker back in a single
      // document; a dev build with no gateway falls back to the direct sources
      // and only asks for the optional ticker the ACTIVE chain needs, so a user
      // who never touches RVN/LTC/BTC/DOGE adds no ticker chatter there.
      const ticker = nativeTickerFor();
      const next = await fetchPrices({
        includeRvn: ticker === 'RVN',
        includeLtc: ticker === 'LTC',
        includeBtc: ticker === 'BTC',
        includeDoge: ticker === 'DOGE',
      });
      // MERGE, never replace: a ticker this round could not fill keeps whatever
      // was on screen, so a transient blip never blanks a price or makes a
      // change chip flicker away. Driven by the quote TABLE, not a fixed field
      // list, so a ticker the gateway starts publishing needs no code here.
      const prices: PriceMap = { ...get().prices };
      const priceTable: Record<string, PriceQuote> = { ...get().priceTable };
      const priceChanges24h = { ...get().priceChanges24h, ...next.changes24h };
      for (const [name, quote] of Object.entries(next.quotes)) {
        // A new price carries its own time (undated: the read's), so one the
        // gateway stops answering for grows old on screen (services/priceAge).
        priceTable[name] = { ...priceTable[name], ...quote, ...(quote.usd !== undefined && { asOf: quote.asOf ?? next.fetchedAt }) };
        if (quote.usd !== undefined) prices[name] = quote.usd;
      }
      set({ prices, priceTable, priceChanges24h });
    } catch {
      // ignore — prices are decorative; never surface as a wallet error
    }
  },

  // --- notifications --------------------------------------------------------
  // Owner-authored notices from the gateway. Best-effort, exactly like prices:
  // never blocks or breaks a wallet flow. A build with NO gateway makes no
  // request and has no notifications at all (HAS_GATEWAY folds to a literal, so
  // the fetch code is dropped from that bundle).
  async loadNotifications(opts) {
    // Dev build: no gateway, no request, no notifications. Guarding here (not
    // only in the service) is what the "non-gateway build never fetches" test
    // pins — the store never even reaches the fetch.
    if (!HAS_GATEWAY) return;
    // Throttle: the auto-refresh tick fires every 20s, but a notice changes
    // rarely and the gateway caches, so refetch at most once per NOTIF_REFRESH_MS
    // (60s). `force` bypasses it: Home mount forces, so opening the popup right
    // after the owner edits a notice shows the change at once.
    if (!opts?.force && Date.now() - get().notificationsFetchedAt < NOTIF_REFRESH_MS) return;
    const res = await fetchNotificationsResult();
    // Only a SUCCESSFUL fetch replaces the list (and stamps the throttle clock):
    // a transient failure leaves the last list on screen rather than blanking
    // the banner.
    if (res.ok) set({ notifications: res.notifications, notificationsFetchedAt: Date.now() });
  },

  async dismissNotification(key) {
    // Normalised so a caller that still hands over a bare id (and every entry
    // already in state) is recorded in the one `id@rev` format the selection
    // compares against.
    const entry = normalizeDismissalKey(key);
    const current = get().dismissedNotificationKeys;
    if (current.includes(entry)) return;
    // Bounded (MAX_DISMISSED_KEYS, oldest dropped): every entry is a string the
    // feed chose, and this list used to grow forever.
    const next = capDismissedKeys([...current, entry]);
    set({ dismissedNotificationKeys: next });
    // This write is also what persists the migration: `current` is already the
    // migrated list, so the legacy bare ids are replaced on disk here.
    persistValue(NOTIF_DISMISSED_KEY, next);
  },

  // --- auto-refresh ---------------------------------------------------------
  startAutoRefresh() {
    if (autoRefreshTimer !== null) return; // already running — don't stack
    if (typeof setInterval === 'undefined') return; // non-DOM env guard
    autoRefreshTimer = setInterval(() => {
      // A hidden page (a detached window behind others, a background tab) has
      // nobody looking: skip the tick rather than spend metered provider calls
      // and public-node goodwill on a screen no one sees. The next visible tick
      // refreshes as usual.
      // Not in the iOS app: iOS pauses the whole page in the background, so a
      // tick only ever runs on screen, and a web view that still says "hidden"
      // after the phone wakes must not stop the poll for good. Android keeps
      // the page running in the background and says "visible" again on return.
      if (!(__NATIVE__ && pageFreezesInBackground) && typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      // Piggyback the price refresh on the poll tick (self-throttled to 60s).
      void get().loadPrices();
      // Notifications ride the same tick (self-throttled to NOTIF_REFRESH_MS,
      // and a no-op on a build with no gateway).
      void get().loadNotifications();
      // Don't overlap slow polls, but don't wait forever on one that slept.
      if (silentRefreshInFlight && Date.now() - silentRefreshSince < SILENT_REFRESH_STALE_MS) return;
      silentRefreshInFlight = true;
      silentRefreshSince = Date.now();
      void get()
        .refresh({ silent: true })
        .finally(() => {
          silentRefreshInFlight = false;
        });
    }, AUTO_REFRESH_MS);
  },

  async wake() {
    silentRefreshInFlight = false;
    svc.reconnect();
    await get().refresh({ silent: true });
  },

  stopAutoRefresh() {
    if (autoRefreshTimer !== null) {
      clearInterval(autoRefreshTimer);
      autoRefreshTimer = null;
    }
  },

  // --- add / remove asset (MetaMask-style pin/hide) -------------------------
  async addAsset(name: string) {
    const nativeTicker = nativeTickerFor();
    if (activeFamily() === 'evm') return get().addEvmToken(name);
    // Refuse outright on a chain with no asset protocol (e.g. Bitcoin Gold):
    // the UI already hides the "Add token" action, but the store refuses too
    // in case it is ever reached another way (same belt-and-suspenders pattern
    // as joinPool/leavePool refusing off-Evrmore).
    if (!assetsSupported()) {
      return { ok: false, error: `${nativeTicker} has no token support.` };
    }
    const normalized = normalizeAssetName(name);
    // Reject the active chain's native coin (it is always shown first). Both 'EVR'
    // and 'RVN' are rejected defensively regardless of the active chain.
    if (!normalized || normalized === 'EVR' || normalized === 'RVN' || normalized === nativeTicker) {
      return { ok: false, error: `Enter an asset name other than ${nativeTicker}.` };
    }

    let meta: LiveAssetMeta | null;
    try {
      meta = await dynProvider().getAssetMeta(normalized);
    } catch {
      return { ok: false, error: 'Could not reach the network. Please try again.' };
    }
    if (!meta || !meta.exists) {
      return { ok: false, error: `Asset "${normalized}" was not found on the network.` };
    }

    const id = svc.activeWalletId();
    const { pinnedAssets, hiddenAssets } = get();
    const nextPinned = pinnedAssets.includes(normalized) ? pinnedAssets : [...pinnedAssets, normalized];
    const nextHidden = hiddenAssets.filter((n) => n !== normalized);
    // Persist to the ACTIVE wallet's OWN lists (per-wallet, not global).
    if (id) {
      persistList(pinnedKey(id), nextPinned);
      persistList(hiddenKey(id), nextHidden);
    }
    set({ pinnedAssets: nextPinned, hiddenAssets: nextHidden });
    await get().refresh();
    return { ok: true };
  },

  async addEvmToken(contractAddress: string) {
    const chain = activeEvmChain(get());
    const id = svc.activeWalletId();
    if (!chain || !id || activeFamily() !== 'evm') {
      return { ok: false as const, error: 'The active wallet is not an EVM account.' };
    }
    const evm = await loadEvmModules();
    const provider = await evmProviderFor(chain.key);
    if (!evm || !provider) return { ok: false as const, error: 'This build of Satori GO has no EVM engine.' };
    const input = contractAddress.trim();
    if (!evm.isEvmAddress(input)) {
      return {
        ok: false as const,
        error: 'Enter the token contract address: 0x followed by 40 hex characters (mixed case must carry a valid checksum).',
      };
    }
    const address = evm.normalizeEvmAddress(input);
    if (chain.defaultTokens.some((t) => t.address.toLowerCase() === address.toLowerCase())) {
      return { ok: false as const, error: 'That token is already shown by default.' };
    }
    let ref: { address: string; symbol: string; decimals: number } | null;
    try {
      const resolved = await provider.resolveToken(address);
      ref = resolved && resolved.symbol && resolved.decimals !== undefined
        ? { address: resolved.address, symbol: resolved.symbol, decimals: resolved.decimals }
        : null;
    } catch {
      return { ok: false as const, error: `${chain.displayName} is unreachable right now; try again.` };
    }
    if (!ref) {
      return { ok: false as const, error: `No ERC-20 token answers at ${address} on ${chain.displayName}.` };
    }
    const { tracked, discovered } = get().evmTokens;
    const nextTracked = tracked.some((t) => t.address.toLowerCase() === ref.address.toLowerCase())
      ? tracked
      : [...tracked, ref];
    persistValue(evmTrackedKey(id, chain.key), nextTracked);
    // A user-added token is shown even at 0, and un-hidden if it was hidden by symbol.
    const nextHidden = get().hiddenAssets.filter((n) => n !== ref.symbol.toUpperCase() && n !== ref.symbol);
    persistList(hiddenKey(id), nextHidden);
    set({ evmTokens: { tracked: nextTracked, discovered }, hiddenAssets: nextHidden });
    setTokenLogos(nextTracked);
    void get().fetchEvmTokenLogos();
    await get().refresh();
    return { ok: true as const };
  },

  async searchEvmTokens(query: string) {
    const chain = activeEvmChain(get());
    if (!chain || activeFamily() !== 'evm') {
      return { ok: false as const, error: 'The active wallet is not an EVM account.' };
    }
    if (!chain.tokenListSlug) return { ok: false as const, error: 'No token list for this chain' };
    const evm = await loadEvmModules();
    if (!evm) return { ok: false as const, error: 'This build of Satori GO has no EVM engine.' };
    const list = await evm.fetchTokenList(chain.tokenListSlug);
    if (!list.ok) return { ok: false as const, error: list.error };
    return { ok: true as const, results: evm.searchTokenList(list.entries, query) };
  },

  async importEvmTokens(opts?: { trustedOnly?: boolean }) {
    const chain = activeEvmChain(get());
    const id = svc.activeWalletId();
    const address = get().address;
    if (!chain || !id || !address || activeFamily() !== 'evm') {
      return { ok: false as const, error: 'The active wallet is not an EVM account.' };
    }
    if (!chain.alchemy) {
      return {
        ok: false as const,
        error: `Importing tokens on ${chain.displayName} needs a token index this build's endpoint does not offer; add tokens by contract address instead.`,
      };
    }
    const evm = await loadEvmModules();
    const provider = await evmProviderFor(chain.key);
    if (!evm || !provider) return { ok: false as const, error: 'This build of Satori GO has no EVM engine.' };
    let held: { tokens: Array<{ address: string; symbol: string; decimals: number }>; skipped: number };
    try {
      held = await evm.listHeldTokens(provider.rpc, address);
    } catch (err) {
      const reason = err instanceof evm.EvmTokenApiError ? err.reason : 'unavailable';
      const text =
        reason === 'unsupported'
          ? `Importing tokens on ${chain.displayName} needs a token index this build's endpoint does not offer; add tokens by contract address instead.`
          : reason === 'rate-limited'
            ? `${chain.displayName} token index is rate-limiting this wallet; try again in a moment.`
            : `${chain.displayName} token index is unreachable right now; try again.`;
      return { ok: false as const, error: text };
    }
    const defaults = new Set(chain.defaultTokens.map((t) => t.address.toLowerCase()));
    const { tracked, discovered } = get().evmTokens;
    const known = new Set(tracked.map((t) => t.address.toLowerCase()));
    let fresh: EvmTrackedToken[] = held.tokens
      .filter((t) => !defaults.has(t.address.toLowerCase()) && !known.has(t.address.toLowerCase()))
      .map((t) => ({ address: t.address, symbol: t.symbol, decimals: t.decimals }));
    let untrusted = 0;
    if (opts?.trustedOnly) {
      // "Trusted" here means exactly what the unlisted badge means everywhere
      // else: the wallet is willing to vouch for the token under the rule in
      // evm/tokenTrust.ts. Importing on a weaker test than the one the warning
      // uses is how a button ends up adding tokens its own UI then warns about.
      if (!evm.canVouchOnChain(chain)) {
        return {
          ok: false as const,
          error: `Satori GO cannot vouch for tokens on ${chain.displayName} in this build; use Import all, or add a token by its contract address.`,
        };
      }
      const lookup = await evm.openTokenListLookup(chain);
      if (lookup.kind === 'unavailable') {
        return {
          ok: false as const,
          error: `The ${chain.displayName} token list is unreachable right now, so this cannot tell a listed token from an airdrop; try again, or use Import all.`,
        };
      }
      const vouched: EvmTrackedToken[] = [];
      for (let i = 0; i < fresh.length; i += 4) {
        const chunk = fresh.slice(i, i + 4);
        const got = await Promise.all(
          chunk.map(async (t) => {
            const v = await evm.probeTokenTrust(chain, t.address, lookup);
            return v.trusted === true ? { ...t, logo: v.logo, trusted: true, trustRule: TOKEN_TRUST_RULE } : null;
          }),
        );
        for (const t of got) if (t) vouched.push(t);
      }
      untrusted = fresh.length - vouched.length;
      fresh = vouched;
    }
    if (fresh.length > 0) {
      const nextTracked = [...tracked, ...fresh];
      persistValue(evmTrackedKey(id, chain.key), nextTracked);
      // Imported tokens are shown even if they were hidden by symbol before.
      const freshSymbols = new Set(fresh.map((t) => t.symbol.toUpperCase()));
      const nextHidden = get().hiddenAssets.filter((n) => !freshSymbols.has(n.toUpperCase()));
      persistList(hiddenKey(id), nextHidden);
      set({ evmTokens: { tracked: nextTracked, discovered }, hiddenAssets: nextHidden });
      setTokenLogos(nextTracked);
      void get().fetchEvmTokenLogos();
      await get().refresh();
    }
    return { ok: true as const, added: fresh.length, skipped: held.skipped, untrusted };
  },

  // ONE removal path. The asset detail screen's "Remove from list" and the
  // list's own multi-select both land here, so "removed" means exactly the same
  // thing wherever it is asked for.
  removeAsset(name: string) {
    get().removeAssets([name]);
  },

  removeAssets(names: readonly string[]) {
    const chainId = activeChainTarget();
    // The active chain's protected assets are never removable (Evrmore: EVR +
    // SATORIEVR; Ravencoin: RVN; an EVM chain: its coin and default tokens). The
    // UI hides their remove controls; this refuses them regardless.
    // An EVM token is known by its symbol in any case; a chain asset by its name's own rule.
    const clean = activeFamily() === 'evm' ? (n: string) => n.trim().toUpperCase() : normalizeAssetName;
    const targets = [...new Set(names.map(clean).filter(Boolean))].filter((n) =>
      isRemovableAsset(n, chainId),
    );
    if (targets.length === 0) return;
    const removed = new Set(targets);
    const id = svc.activeWalletId();
    // On an EVM chain the row is a token known by contract: forget it in the
    // tracked and discovered lists too, so it does not come back on the next
    // read (hiding by symbol alone would still cost a balanceOf per refresh).
    const chainKey = svc.evmChainKey();
    if (activeFamily() === 'evm' && id && chainKey) {
      const { tracked, discovered } = get().evmTokens;
      const keep = (t: EvmTrackedToken) => !removed.has(t.symbol.toUpperCase());
      const nextTracked = tracked.filter(keep);
      const nextDiscovered = discovered.filter(keep);
      persistValue(evmTrackedKey(id, chainKey), nextTracked);
      persistValue(evmDiscoveredKey(id, chainKey), nextDiscovered);
      set({ evmTokens: { tracked: nextTracked, discovered: nextDiscovered } });
      setTokenLogos(nextTracked);
      set((s) => ({ assets: s.assets.filter((a) => a.isNative || !removed.has(a.name.toUpperCase())) }));
      return;
    }
    const { pinnedAssets, hiddenAssets } = get();
    const nextHidden = [...hiddenAssets, ...targets.filter((n) => !hiddenAssets.includes(n))];
    const nextPinned = pinnedAssets.filter((n) => !removed.has(n));
    if (id) {
      persistList(hiddenKey(id), nextHidden);
      persistList(pinnedKey(id), nextPinned);
    }
    set({ hiddenAssets: nextHidden, pinnedAssets: nextPinned });
  },

  setAssetOrder(names: readonly string[]) {
    const next = [...new Set(names)];
    const id = svc.activeWalletId();
    if (id) persistValue(assetOrderKey(id, activeChainTarget()), next);
    set({ assetOrder: next });
  },

  async loadAssetOrder() {
    const id = svc.activeWalletId();
    if (!id) {
      set({ assetOrder: [] });
      return;
    }
    const chainId = activeChainTarget();
    const order = await readList(assetOrderKey(id, chainId));
    // Guard against a wallet or chain switch that landed while the read was in
    // flight: the answer belongs to ONE account on ONE chain (the same guard
    // loadEvmTokens uses).
    if (svc.activeWalletId() !== id || activeChainTarget() !== chainId) return;
    set({ assetOrder: order });
  },

  // Load the ACTIVE wallet's own pin/hide lists. Migrates the legacy GLOBAL lists
  // (shared across wallets — the bug) into the active wallet exactly once, then
  // deletes the global keys so they can never leak into another wallet again.
  async loadWalletAssets() {
    const id = svc.activeWalletId();
    if (!id) {
      set({
        pinnedAssets: [],
        hiddenAssets: [],
        assetOrder: [],
        activitySeen: emptyActivitySeen(),
        unreadActivity: 0,
        stakingEvents: [],
      });
      return;
    }
    // Load THIS wallet's seen-activity record (for the Activity badge) + its
    // locally recorded staking events (merged into the feed, newest first).
    const [activitySeen, stakingEvents] = await Promise.all([
      readActivitySeen(id),
      readStakingEvents(id),
    ]);
    set({ activitySeen, unreadActivity: countUnread(get().txs, activitySeen), stakingEvents });
    let pinned = await readList(pinnedKey(id));
    let hidden = await readList(hiddenKey(id));
    const legacyPinned = await readList(PINNED_ASSETS_KEY);
    const legacyHidden = await readList(HIDDEN_ASSETS_KEY);
    if (legacyPinned.length || legacyHidden.length) {
      if (!pinned.length && !hidden.length) {
        pinned = legacyPinned;
        hidden = legacyHidden;
        persistList(pinnedKey(id), pinned);
        persistList(hiddenKey(id), hidden);
      }
      try {
        await getStorage().remove(PINNED_ASSETS_KEY);
        await getStorage().remove(HIDDEN_ASSETS_KEY);
      } catch {
        // ignore — best-effort cleanup
      }
    }
    // On Evrmore, SATORIEVR is pinned out of the box (nobody should have to "Add
    // token" for the one asset the wallet exists for). On Ravencoin there are no
    // default pins. Applied only when the user has expressed NO opinion about it:
    // removeAsset() moves a name into `hidden`, so a deleted asset is never
    // resurrected. Keyed to the ACTIVE chain (family-aware: an EVM chain has no
    // default pins and protects only its native coin).
    const chainId = activeChainTarget();
    // Pins are UTXO asset NAMES. An EVM account has none (its tokens are the
    // contract-keyed lists in evmTokens), and SATORIEVR is an Evrmore asset,
    // so a pin of it that reached another chain (the one-time legacy migration
    // copied the global list into every wallet) is dropped rather than shown as
    // a phantom 0 row on Ravencoin or Base.
    const sanitized = sanitizePins(pinned, chainId);
    if (sanitized !== pinned) {
      pinned = sanitized;
      persistList(pinnedKey(id), pinned);
    }
    const withDefaults = applyDefaultPins(pinned, chainId);
    if (withDefaults !== pinned) {
      pinned = withDefaults;
      persistList(pinnedKey(id), pinned);
    }
    // Undo any removal of a now-protected asset made by an older build.
    const visible = unhideProtected(hidden, chainId);
    if (visible !== hidden) {
      hidden = visible;
      persistList(hiddenKey(id), hidden);
    }
    set({ pinnedAssets: pinned, hiddenAssets: hidden });
    // The manual row order is per wallet AND per chain, so it is read here (a
    // wallet switch, an unlock) and again in switchEvmChain (same wallet, a
    // different token set).
    await get().loadAssetOrder();
    await get().loadEvmTokens();
  },

  async loadEvmTokens() {
    const id = svc.activeWalletId();
    const chainKey = svc.evmChainKey();
    if (!id || activeFamily() !== 'evm' || !chainKey) {
      set({ evmTokens: { tracked: [], discovered: [] } });
      return;
    }
    const [tracked, discovered] = await Promise.all([
      readEvmTokens(evmTrackedKey(id, chainKey)),
      readEvmTokens(evmDiscoveredKey(id, chainKey)),
    ]);
    // Guard against a chain switch that completed while the lists were read.
    if (svc.evmChainKey() !== chainKey || svc.activeWalletId() !== id) return;
    set({ evmTokens: { tracked, discovered } });
    setTokenLogos([...tracked, ...discovered.filter((d) => d.trusted)]);
    // Any tracked token still without a mark gets one fetched (best-effort).
    void get().fetchEvmTokenLogos();
  },

  async fetchEvmTokenLogos() {
    const chain = activeEvmChain(get());
    const id = svc.activeWalletId();
    if (!chain || !id || activeFamily() !== 'evm') return;
    const evm = await loadEvmModules();
    if (!evm) return;
    // Tokens without a verdict yet. The rule lives in evm/tokenTrust.ts and is
    // the same one "Import trusted" and the discovery check use.
    const missing = get().evmTokens.tracked.filter((t) => t.trusted === undefined);
    if (missing.length === 0) return;
    // The marks a few at a time: this is a popup talking to one host, not a crawler.
    const current = () => svc.activeWalletId() === id && svc.evmChainKey() === chain.key;
    const verdicts = await judgeTokens(evm, chain, evmTrackedKey(id, chain.key), missing, current);
    if (!verdicts?.size) return;
    const tracked = get().evmTokens.tracked.map((t) => {
      const v = verdicts.get(t.address.toLowerCase());
      return v ? { ...t, ...v, trustRule: TOKEN_TRUST_RULE } : t;
    });
    persistValue(evmTrackedKey(id, chain.key), tracked);
    set((s) => ({ evmTokens: { ...s.evmTokens, tracked } }));
    setTokenLogos([...tracked, ...get().evmTokens.discovered.filter((d) => d.trusted)]);
  },

  async checkDiscoveredEvmTokens() {
    const chain = activeEvmChain(get());
    const id = svc.activeWalletId();
    if (!chain || !id || activeFamily() !== 'evm') return;
    const evm = await loadEvmModules();
    if (!evm) return;
    const pending = get().evmTokens.discovered.filter((d) => d.trusted === undefined);
    if (pending.length === 0) return;
    let verdicts: Awaited<ReturnType<typeof judgeTokens>>;
    if (!evm.canVouchOnChain(chain)) {
      // This build has no way to vouch for anything on this chain (no mark
      // source, or no token list to corroborate one). Discovery therefore shows
      // nothing automatically here; import or the contract address is the way in.
      verdicts = new Map(pending.map((d) => [d.address.toLowerCase(), { trusted: false }]));
    } else {
      const current = () => svc.activeWalletId() === id && svc.evmChainKey() === chain.key;
      verdicts = await judgeTokens(evm, chain, evmDiscoveredKey(id, chain.key), pending, current);
    }
    if (!verdicts?.size) return;
    const discovered = get().evmTokens.discovered.map((d) => {
      const v = verdicts.get(d.address.toLowerCase());
      return v ? { ...d, ...v, trustRule: TOKEN_TRUST_RULE } : d;
    });
    persistValue(evmDiscoveredKey(id, chain.key), discovered);
    set((s) => ({ evmTokens: { ...s.evmTokens, discovered } }));
    // Newly trusted tokens with a balance should appear: one more (silent) read.
    if ([...verdicts.values()].some((v) => v.trusted)) {
      setTokenLogos([...get().evmTokens.tracked, ...discovered.filter((d) => d.trusted)]);
      void get().refresh({ silent: true });
    }
  },

  markActivitySeen() {
    const id = svc.activeWalletId();
    // The water mark is what makes this STICK on a wallet with more txs than the
    // txid cap: the old version persisted 400 ids while the badge recounted the
    // whole (unbounded) list, so on a big wallet it re-armed 20 seconds later,
    // every time, forever. See ActivitySeen / markSeen.
    const next = markSeen(get().txs, get().activitySeen);
    if (id) persistValue(activeSeenKey(id), next);
    set({ activitySeen: next, unreadActivity: countUnread(get().txs, next) });
  },

  // --- Satori pool staking (SATORI on Base) ---------------------------------
  // Server truth: pools + per-address lender status are re-fetched here (called
  // when the staking screen opens). Errors set staking.error and never throw to
  // the UI. Requires the wallet unlocked (keysHoldingAsset derives per-address
  // keys); it is, in the ready phase where the screen lives.
  async refreshStaking() {
    // Only on the chain carrying the SATORI token: elsewhere report an empty,
    // loaded state without touching the Satori pool server.
    if (!stakingSupported()) {
      set({ staking: { ...emptyStaking(), loaded: true } });
      return;
    }
    set((s) => ({ staking: { ...s.staking, loading: true, error: null } }));
    try {
      const { address } = svc.satoriPoolSigner();
      // The featured read runs alongside the pool list and never rejects: a
      // failure there is an empty list and the pools show in their usual order.
      const [pools, featured] = await Promise.all([fetchOpenPools(), fetchFeaturedPools()]);
      // A status that could not be read must not read as "not staked": joining a
      // pool on the server moves the address out of the pool it is in.
      const st: LenderStatus | null = await getLenderStatus(address).catch(() => null);
      const addressStatuses: AddressLenderStatus[] = [
        { address, poolAddress: st?.poolAddress ?? null, isPool: st?.isPool, unknown: st === null },
      ];
      const error = st === null ? 'Your pool could not be read. Joining stays off until it can.' : null;
      set((s) => ({
        staking: { ...s.staking, pools, featured, addressStatuses, loading: false, loaded: true, error },
      }));
    } catch (err) {
      set((s) => ({
        staking: {
          ...s.staking,
          loading: false,
          loaded: true,
          error: err instanceof Error ? err.message : String(err),
        },
      }));
    }
  },

  // Append a staking event to the active wallet's persisted list (newest first,
  // capped at STAKING_EVENTS_CAP) and to in-memory state. Best-effort persist;
  // never throws (a storage failure must not break a completed join/leave).
  recordStakingEvent(event: StakingEvent) {
    const id = svc.activeWalletId();
    const next = [event, ...get().stakingEvents].slice(0, STAKING_EVENTS_CAP);
    if (id) persistValue(stakingEventsKey(id), next);
    set({ stakingEvents: next });
  },

  async joinPool(poolAddress: string) {
    if (get().staking.addressStatuses.some((a) => a.unknown)) {
      return { ok: false, error: 'Your pool could not be read. Try again before joining.' };
    }
    if (!stakingSupported()) {
      const error = 'Staking is only available on Base.';
      set((s) => ({ staking: { ...s.staking, error } }));
      return { ok: false, error };
    }
    set((s) => ({ staking: { ...s.staking, submitting: true, error: null } }));
    try {
      // Resolve the pool alias for the event label BEFORE refreshStaking (which
      // could change the open-pool list). Uses the alias currently on screen.
      const poolAlias = get().staking.pools.find((p) => p.address === poolAddress)?.alias ?? null;
      await joinSatoriPool(poolAddress, svc.satoriPoolSigner().sign);
      set((s) => ({ staking: { ...s.staking, submitting: false } }));
      get().recordStakingEvent({
        type: 'pool-join',
        poolAddress,
        poolAlias,
        addressCount: 1,
        timestamp: Date.now(),
      });
      await get().refreshStaking();
      return { ok: true };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      set((s) => ({ staking: { ...s.staking, submitting: false, error } }));
      return { ok: false, error };
    }
  },

  async leavePool() {
    if (!stakingSupported()) {
      const error = 'Staking is only available on Base.';
      set((s) => ({ staking: { ...s.staking, error } }));
      return { ok: false, error };
    }
    set((s) => ({ staking: { ...s.staking, submitting: true, error: null } }));
    try {
      // The pool being left, for the Activity label. A no-op leave of an
      // unregistered wallet records nothing.
      const leftPoolAddress =
        get().staking.addressStatuses.find((a) => a.poolAddress)?.poolAddress ?? null;
      const leftPoolAlias = leftPoolAddress
        ? get().staking.pools.find((p) => p.address === leftPoolAddress)?.alias ?? null
        : null;
      await leaveSatoriPool(svc.satoriPoolSigner().sign);
      set((s) => ({ staking: { ...s.staking, submitting: false } }));
      if (leftPoolAddress) {
        get().recordStakingEvent({
          type: 'pool-leave',
          poolAddress: leftPoolAddress,
          poolAlias: leftPoolAlias,
          addressCount: 1,
          timestamp: Date.now(),
        });
      }
      await get().refreshStaking();
      return { ok: true };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      set((s) => ({ staking: { ...s.staking, submitting: false, error } }));
      return { ok: false, error };
    }
  },

  // --- build send -----------------------------------------------------------
  async buildSend(amountText: string, to: string, assetId: string, feeRateSatPerByte?: bigint) {
    set({ loadingSend: true, error: null, sendPlan: null });
    try {
      // Text -> base units in one exact step, at the ACTIVE chain's scale.
      // parseAmount throws a user-facing message, which the catch below surfaces.
      const amountSats = parseAmount(amountText, networkFor(activeChainId()).decimals);
      // The chosen rate rides through as SendFeeOptions; the service re-clamps
      // it into the chain's policy band, so no store value can escape bounds.
      const feeOpts = feeRateSatPerByte !== undefined ? { feeRateSatPerByte } : undefined;
      let plan: LiveSendPlan;
      // Chain-aware native check ('EVR' on Evrmore, 'RVN' on Ravencoin). A literal
      // 'EVR' here sent native RVN down the asset path (unknown-asset at review).
      if (isNativeAssetId(assetId)) {
        plan = await svc.buildEvrSend(to, amountSats, feeOpts);
      } else {
        plan = await svc.buildAssetSend(to, assetId, amountSats, feeOpts);
      }
      set({ loadingSend: false, sendPlan: plan });
      return plan;
    } catch (err) {
      set({ loadingSend: false, error: err instanceof Error ? err.message : String(err) });
      return null;
    }
  },

  // Max sendable EVR (all UTXOs minus the fee to spend them) + that fee, both as
  // decimals — the "Max" button uses this so the tx actually fits. The optional
  // chosen rate keeps Max consistent with the fee the user picked: a Max amount
  // computed at one rate but built at another either fails coin selection (rate
  // went up) or silently leaves coins behind (rate went down).
  async estimateMaxEvr(feeRateSatPerByte?: bigint) {
    try {
      const { maxSats, feeSats } = await svc.estimateMaxEvr(
        feeRateSatPerByte !== undefined ? { feeRateSatPerByte } : undefined,
      );
      const d = networkFor(activeChainId()).decimals;
      return {
        maxDecimal: amountToNumber(maxSats, d),
        feeDecimal: amountToNumber(feeSats, d),
        // The Max button needs the EXACT figure to put in the field: a number
        // round-trip here would be the very precision loss this layer removes.
        maxText: formatAmount(maxSats, d),
      };
    } catch {
      return { maxDecimal: 0, feeDecimal: 0, maxText: '0' };
    }
  },

  // Fee options for the active chain. The service itself never throws (each
  // failed target degrades to the chain default), so the catch here is pure
  // belt-and-braces: even an unexpected failure (e.g. a locked-wallet edge)
  // still yields the chain's static policy defaults, exactly the shape the
  // service's own fully-degraded probe returns. The send screen therefore
  // ALWAYS gets floor/ceiling/default to validate a custom rate against, and
  // is never blocked by an offline or useless server.
  async estimateFeeOptions() {
    try {
      return await svc.estimateFeeOptions();
    } catch {
      const net = networkFor(activeChainId());
      return buildFeeEstimate(net.chainId, feePolicyFor(net), [null, null, null]);
    }
  },

  clearSendPlan() {
    set({ sendPlan: null, error: null });
    svc.allowBroadcast = false;
  },

  // --- EVM send (family 'evm') ---------------------------------------------------
  // Built and broadcast by src/store/evmSend.ts through the flag-guarded EVM
  // modules; this store only holds the plan under review and the arming gate.
  async quoteEvmSend(input: EvmSendInput) {
    const run = ++evmSendRun;
    const stillOpen = evmStillOpen(get);
    set({ loadingEvmSend: true, error: null, evmSend: null });
    svc.allowBroadcast = false;
    try {
      const chain = activeEvmChain(get());
      if (!chain || activeFamily() !== 'evm') throw new EvmSendError('unknown-asset', 'The active wallet is not an EVM account.');
      const provider = await evmProviderFor(chain.key);
      if (!provider) throw new EvmSendError('no-engine', 'This build of Satori GO has no EVM engine.');
      const from = get().address;
      if (!from) throw new EvmSendError('gated', 'The wallet is locked.');
      const { tracked, discovered } = get().evmTokens;
      const plan = await buildEvmSendPlan({
        provider,
        chain,
        from,
        assets: get().assets,
        input,
        // The listed ones: a stranger's copy of a name must not count as a second of it.
        extraTokens: [...tracked, ...discovered.filter((t) => t.trusted === true)],
      });
      if (run !== evmSendRun || !stillOpen()) throw new EvmSendError('gated', WALLET_CHANGED);
      set({ loadingEvmSend: false, evmSend: plan });
      return plan;
    } catch (err) {
      if (run !== evmSendRun) return null;
      set({ loadingEvmSend: false });
      if (stillOpen()) set({ error: err instanceof Error ? err.message : String(err) });
      return null;
    }
  },

  async selectEvmFeeLevel(level: EvmFeeLevel) {
    const plan = get().evmSend;
    const chain = activeEvmChain(get());
    if (!plan || !chain) return;
    try {
      set({ evmSend: await withEvmFeeLevel(plan, level, chain, get().assets) });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    }
  },

  async estimateEvmMax(level: EvmFeeLevel = 'normal', to?: string) {
    const zero = { maxText: '0', feeText: '0' };
    try {
      const chain = activeEvmChain(get());
      const from = get().address;
      if (!chain || !from || activeFamily() !== 'evm') return zero;
      const provider = await evmProviderFor(chain.key);
      const evm = await loadEvmModules();
      if (!provider || !evm) return zero;
      const native = get().assets.find((a) => a.isNative && a.name === chain.nativeTicker);
      if (!native || native.amountBase <= 0n) return zero;
      // A plain transfer costs the same gas whatever the value, so quote for
      // half the balance (always fundable) and subtract the worst-case total at
      // the chosen level from the whole balance. The RECIPIENT matters when it
      // is a contract (more gas), so use it when the field already holds one.
      const target = to && evm.isEvmAddress(to.trim()) ? evm.normalizeEvmAddress(to.trim()) : from;
      const quotes = await evm.quoteEvmFees(provider.rpc, {
        from,
        to: target,
        value: native.amountBase / 2n,
        data: new Uint8Array(),
      });
      const q = quotes[level];
      // The fee market moves between this quote and the one at Review (Base's
      // base fee changes every block), and a Max amount that fitted here must
      // still fit there: leave the worst-case fee PLUS a 25% margin aside. The
      // margin is never charged, it stays in the account.
      const reserve = (q.maxTotal * 125n) / 100n;
      const max = native.amountBase - reserve;
      return {
        maxText: max > 0n ? formatAmount(max, chain.nativeDecimals) : '0',
        feeText: formatAmount(reserve, chain.nativeDecimals),
      };
    } catch {
      return zero;
    }
  },

  async isEvmContractAddress(address: string) {
    const addr = typeof address === 'string' ? address.trim() : '';
    if (!addr) return null;
    const chain = activeEvmChain(get());
    if (!chain) return null;
    const cacheKey = `${chain.key}:${addr.toLowerCase()}`;
    const cached = evmCodeCache.get(cacheKey);
    if (cached !== undefined) return cached;
    try {
      const provider = await evmProviderFor(chain.key);
      if (!provider) return null;
      // Coins sent to a contract are gone unless it was written to take them.
      const code = await provider.rpc.call<string>('eth_getCode', [addr, 'latest']);
      if (typeof code !== 'string') return null;
      const isContract = evmCodeIsContract(code);
      evmCodeCache.set(cacheKey, isContract);
      return isContract;
    } catch {
      // Offline, a refusing node, or a chain that does not know the method:
      // unknown, never "safe".
      return null;
    }
  },

  async confirmEvmSend() {
    const run = evmSendRun;
    const plan = get().evmSend;
    const chain = activeEvmChain(get());
    if (!plan || !chain) throw new EvmSendError('gated', 'Nothing to send.');
    if (plan.chainKey !== chain.key) throw new EvmSendError('gated', 'The chain changed since this send was reviewed.');
    const provider = await evmProviderFor(chain.key);
    const evm = await loadEvmModules();
    if (!provider || !evm) throw new EvmSendError('no-engine', 'This build of Satori GO has no EVM engine.');
    evmNonces ??= new evm.EvmNonceTracker();
    const result = await broadcastEvmPlan({
      provider,
      plan,
      nonces: evmNonces,
      sign: (request) => svc.signEvmTransaction(request),
      allowBroadcast: svc.allowBroadcast,
    });
    // SHOW IT NOW, exactly as the UTXO path does: the indexer will not report
    // the transaction for a while (and BNB Chain has no indexer at all), so the
    // row is built from the plan and retired when a sync reports the real one.
    const pending = evm.localPendingEvmTx({
      txid: result.txid,
      from: plan.from,
      to: plan.to,
      asset: plan.asset.kind === 'native' ? plan.asset.ticker : plan.asset.symbol,
      contractAddress: plan.asset.kind === 'token' ? plan.asset.address : null,
      decimals: plan.asset.decimals,
      amountBase: plan.amountBase,
      // The ESTIMATED total, not the worst case. maxTotal is what has to be
      // AVAILABLE (it guards the balance check and the caps); what the
      // transaction is expected to COST is estimatedTotal, and it is the
      // figure the indexer's real gasUsed x gasPrice will replace. Showing
      // maxTotal here made a fresh row claim a fee roughly twice the one the
      // chain then charged (2026-08-24).
      feeBase: plan.quote.estimatedTotal,
      nativeDecimals: chain.nativeDecimals,
      nativeTicker: chain.nativeTicker,
      timestamp: Date.now(),
    });
    listLocalPending(plan.from, evmChainTarget(chain.key), pending);
    // One send at a time: the plan is consumed, the gate closes, balances refresh.
    if (run === evmSendRun) set({ evmSend: null });
    svc.allowBroadcast = false;
    void get().refresh({ silent: true });
    if (typeof setTimeout !== 'undefined') {
      setTimeout(() => void get().refresh({ silent: true }), 4000);
      setTimeout(() => void get().refresh({ silent: true }), 12000);
    }
    followEvmBroadcast(chain.key, result.txid);
    return { txid: result.txid, explorerUrl: evmExplorerTxUrl(chain, result.txid), chainKey: chain.key };
  },

  clearEvmSend() {
    evmSendRun++;
    set({ evmSend: null, loadingEvmSend: false, error: null });
    svc.allowBroadcast = false;
  },

  // --- Zcash keys and the Bittensor send path ---------------------------------
  zcashKeysOfActive() {
    return svc.zcashKeysOfActive();
  },

  async confirmZcashSend(plan: ZcashSendPlan, opts?: { to?: string }) {
    if (activeFamily() !== 'zcash') throw new ZcashSendError('no-wallet', 'The active wallet is not a Zcash wallet.');
    if (!svc.allowBroadcast) throw new ZcashSendError('broadcast-failed', 'Confirm the send first.');
    try {
      return await broadcastZcashPlan(plan, opts);
    } finally {
      // One send per arming, whatever the outcome: a plan that answered
      // 'unknown' must not be re-posted by the same click.
      svc.allowBroadcast = false;
    }
  },

  async dismissExpiredZcashSends() {
    const walletId = svc.activeWalletId();
    const expired = get().zcash.expiredSends;
    if (!walletId || expired.length === 0) return;
    await dropLocalZcashSends(walletId, expired.map((s) => s.txid));
    if (svc.activeWalletId() !== walletId) return;
    set((s) => ({ zcash: { ...s.zcash, expiredSends: [] } }));
  },

  // The Bittensor send follows the EVM sign-injection shape: taoSend.ts takes
  // its dependencies (gateway client, signing account, wallet id) as an
  // argument, and THIS is the one place that can produce the account, because
  // only the store holds the service. The account copy carries the mini
  // secret and is zeroed the moment the call returns, success or failure.
  async buildTaoSend(input: TaoSendInput) {
    const run = ++taoSendRun;
    set({ loadingTaoSend: true, error: null, taoSend: null });
    svc.allowBroadcast = false;
    const walletId = svc.activeWalletId();
    if (activeFamily() !== 'substrate' || !walletId) {
      set({ loadingTaoSend: false });
      throw new TaoSendError('bad-call', 'The active wallet is not a Bittensor wallet.');
    }
    const account = svc.substrateAccountOfActive();
    try {
      const plan = await buildTaoSendPlan({ rpc: taoRpcClient(), account, walletId }, input);
      // As buildNebSend: a plan signed for another wallet must never land on this page.
      if (run !== taoSendRun || svc.activeWalletId() !== walletId) throw new TaoSendError('rejected', WALLET_CHANGED);
      set({ loadingTaoSend: false, taoSend: plan });
      return plan;
    } catch (err) {
      if (run === taoSendRun) set({ loadingTaoSend: false });
      throw err;
    } finally {
      zeroSubstrateAccount(account);
    }
  },

  async confirmTaoSend() {
    const run = taoSendRun;
    const plan = get().taoSend;
    const walletId = svc.activeWalletId();
    if (!plan || activeFamily() !== 'substrate' || !walletId) throw new TaoSendError('rejected', 'Nothing to send.');
    // The arming gate, the same one every other family's broadcast honours.
    if (!svc.allowBroadcast) throw new TaoSendError('rejected', 'Confirm the send first.');
    const account = svc.substrateAccountOfActive();
    let hash: string;
    try {
      // Another wallet's review is not sent, nor signed again by this one.
      if (plan.plan.from !== account.address) throw new TaoSendError('rejected', WALLET_CHANGED);
      const result = await broadcastTaoPlan({ rpc: taoRpcClient(), account, walletId }, plan, (inclusion) => {
        // The poll outlives this call; only THIS wallet's page reports it.
        if (svc.activeWalletId() === walletId) set((s) => ({ tao: { ...s.tao, pending: inclusion } }));
      });
      hash = result.hash;
    } finally {
      zeroSubstrateAccount(account);
    }
    // One send at a time: the plan is consumed, the gate closes, the local
    // send row shows at once and the balance refreshes.
    set((s) => ({ taoSend: run === taoSendRun ? null : s.taoSend, tao: { ...s.tao, pending: { state: 'pending' } } }));
    svc.allowBroadcast = false;
    void get().refresh({ silent: true });
    if (typeof setTimeout !== 'undefined') {
      setTimeout(() => void get().refresh({ silent: true }), 15000);
    }
    return { hash };
  },

  clearTaoSend() {
    taoSendRun++;
    set({ taoSend: null, loadingTaoSend: false, error: null });
    svc.allowBroadcast = false;
  },

  // The NEB send (docs/design/neb-engine.md §5, §10). nebSend.ts takes its
  // dependencies as an argument; THIS is the one place that can produce the
  // account, because only the store holds the service. `account` hands out a
  // COPY per call and nebSend.ts zeroes each one the moment it has signed.
  async buildNebSend(input: NebSendInput) {
    const run = ++nebSendRun;
    set({ loadingNebSend: true, error: null, nebSend: null });
    svc.allowBroadcast = false;
    const walletId = svc.activeWalletId();
    if (activeFamily() !== 'neb' || !walletId) {
      set({ loadingNebSend: false });
      throw new NebSendError('locked', 'The active wallet is not a NEB wallet.');
    }
    try {
      const plan = await buildNebSendPlan({ rpc: nebRpcClient(), walletId, account: () => svc.nebAccountOfActive() }, input);
      // The user may have switched wallets while the node was being read: a
      // plan signed for another wallet must never land on this page.
      if (run !== nebSendRun || svc.activeWalletId() !== walletId) throw new NebSendError('locked', WALLET_CHANGED);
      set({ loadingNebSend: false, nebSend: plan });
      return plan;
    } catch (err) {
      if (run === nebSendRun) set({ loadingNebSend: false });
      throw err;
    }
  },

  async confirmNebSend() {
    const plan = get().nebSend;
    const walletId = svc.activeWalletId();
    if (!plan || activeFamily() !== 'neb' || !walletId) throw new NebSendError('locked', 'Nothing to send.');
    // The arming gate, the same one every other family's broadcast honours.
    if (!svc.allowBroadcast) throw new NebSendError('locked', 'Confirm the send first.');
    // ONE attempt per reviewed plan, whatever happens next: the plan is
    // consumed and the gate closed BEFORE the request leaves, so no error path
    // (a timeout above all) can offer the same signed bytes for a second tap.
    set({ nebSend: null });
    svc.allowBroadcast = false;
    try {
      return await broadcastNebPlan({ rpc: nebRpcClient(), walletId, account: () => svc.nebAccountOfActive() }, plan);
    } finally {
      // Success or not, the send log may have a new pending record and the
      // outputs may be spent: read again now and once more after a block.
      void get().refresh({ silent: true });
      if (typeof setTimeout !== 'undefined') {
        setTimeout(() => void get().refresh({ silent: true }), 20000);
      }
    }
  },

  clearNebSend() {
    nebSendRun++;
    set({ nebSend: null, loadingNebSend: false, error: null });
    svc.allowBroadcast = false;
  },

  async importNebKeyWallet(secretHex: string, password: string, name?: string) {
    // The landing of the other single-key import (lock-race guard included).
    await landPkImport(set, get, async () => {
      await svc.importNebKey(secretHex.trim(), password, name?.trim() || undefined);
    });
  },

  async revealNebSecret(password: string) {
    return svc.revealNebSecret(password).catch(() => null);
  },

  // --- EVM native staking ---------------------------------------------------
  // A staking action is an ordinary EVM transaction to a precompile, so every
  // step below is the send path with different bytes: buildEvmStakePlan makes
  // the calldata and planEvmCall prices it, the same arming gate guards it, and
  // broadcastEvmPlan is the one place a key meets a node.
  async refreshEvmStaking() {
    const chain = activeEvmChain(get());
    const address = get().address;
    if (!chain || !chain.staking || !address || activeFamily() !== 'evm') {
      set({ evmStaking: { snapshot: null, loading: false, plan: get().evmStaking.plan, planning: false } });
      return;
    }
    set((s) => ({ evmStaking: { ...s.evmStaking, loading: true } }));
    const snapshot = await loadEvmStakingSnapshot(chain, address);
    // The chain or the account can change while this is in flight; a snapshot
    // for a chain the user has left must never land on screen.
    const now = activeEvmChain(get());
    if (!now || now.key !== chain.key || get().address !== address) {
      set((s) => ({ evmStaking: { ...s.evmStaking, loading: false } }));
      return;
    }
    set((s) => ({ evmStaking: { ...s.evmStaking, snapshot, loading: false } }));
  },

  async planEvmStake(input: EvmStakeInput) {
    const run = ++evmStakeRun;
    const stillOpen = evmStillOpen(get);
    set((s) => ({ evmStaking: { ...s.evmStaking, planning: true, plan: null }, error: null }));
    svc.allowBroadcast = false;
    try {
      const chain = activeEvmChain(get());
      if (!chain || !chain.staking || activeFamily() !== 'evm') {
        throw new EvmSendError('unknown-asset', 'The active account cannot stake on this chain.');
      }
      const provider = await evmProviderFor(chain.key);
      if (!provider) throw new EvmSendError('no-engine', 'This build of Satori GO has no EVM engine.');
      const from = get().address;
      if (!from) throw new EvmSendError('gated', 'The wallet is locked.');
      const native = get().assets.find((a) => a.isNative && a.name === chain.nativeTicker);
      const plan = await buildEvmStakePlan({
        provider,
        chain,
        from,
        input,
        nativeBalanceBase: native?.amountBase,
      });
      if (run !== evmStakeRun || !stillOpen()) throw new EvmSendError('gated', WALLET_CHANGED);
      set((s) => ({ evmStaking: { ...s.evmStaking, plan, planning: false } }));
      return plan;
    } catch (err) {
      if (run !== evmStakeRun) return null;
      set((s) => ({ evmStaking: { ...s.evmStaking, planning: false } }));
      if (stillOpen()) set({ error: err instanceof Error ? err.message : String(err) });
      return null;
    }
  },

  async selectEvmStakeFeeLevel(level: EvmFeeLevel) {
    const plan = get().evmStaking.plan;
    const chain = activeEvmChain(get());
    if (!plan || !chain) return;
    try {
      const native = get().assets.find((a) => a.isNative && a.name === chain.nativeTicker);
      const repriced = await withEvmCallFeeLevel(plan, level, chain, native?.amountBase);
      // withEvmCallFeeLevel is generic over a call plan, so the two staking
      // facts (which action, which validator) are carried across explicitly.
      set((s) => ({
        evmStaking: { ...s.evmStaking, plan: { ...repriced, action: plan.action, valoper: plan.valoper } },
      }));
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    }
  },

  async estimateEvmStakeMax(action: EvmStakeAction, valoper: string, level: EvmFeeLevel = 'normal') {
    try {
      const chain = activeEvmChain(get());
      const from = get().address;
      if (!chain || !chain.staking || !from || activeFamily() !== 'evm') return '0';
      const provider = await evmProviderFor(chain.key);
      const evm = await loadEvmModules();
      if (!provider || !evm) return '0';

      if (action !== 'delegate') {
        // Unstaking and moving a stake are capped by the DELEGATION, not the
        // balance: read the exact figure from the precompile, because a Max one
        // base unit above it is a transaction the chain refuses after signing.
        const exact = await readExactDelegation(provider, chain.key, from, valoper);
        const fallback = get().evmStaking.snapshot?.delegations.find((d) => d.valoper === valoper)?.amountBase ?? 0n;
        const amount = exact ?? fallback;
        return amount > 0n ? formatAmount(amount, chain.nativeDecimals) : '0';
      }

      // Delegating is capped by the spendable balance minus what the fee can
      // reach. The gas of a delegate is not the gas of a transfer, so the
      // reserve is quoted on the REAL call: a 1 base-unit delegate to this
      // validator, which costs the same gas as the full one.
      const native = get().assets.find((a) => a.isNative && a.name === chain.nativeTicker);
      if (!native || native.amountBase <= 0n) return '0';
      const cfg = evm.evmChainByKey(chain.key)?.staking;
      if (!cfg) return '0';
      const quotes = await evm.quoteEvmFees(provider.rpc, {
        from,
        to: cfg.stakingPrecompile,
        value: 0n,
        data: evm.encodeDelegate(cfg, from, valoper, 1n),
      });
      // Same margin as the send path's Max: the fee market moves between this
      // quote and the one at Review, and a Max that fitted here must still fit
      // there. The margin is never charged, it stays in the account.
      const reserve = (withCallGasHeadroom(quotes[level]).maxTotal * 125n) / 100n;
      const max = native.amountBase - reserve;
      return max > 0n ? formatAmount(max, chain.nativeDecimals) : '0';
    } catch {
      return '0';
    }
  },

  async countEvmUnbondingEntries(valoper: string) {
    const chain = activeEvmChain(get());
    const from = get().address;
    if (!chain || !chain.staking || !from) return null;
    const provider = await evmProviderFor(chain.key);
    if (!provider) return null;
    return readUnbondingEntryCount(provider, chain.key, from, valoper);
  },

  async confirmEvmStake() {
    const run = evmStakeRun;
    const plan = get().evmStaking.plan;
    const chain = activeEvmChain(get());
    if (!plan || !chain) throw new EvmSendError('gated', 'Nothing to confirm.');
    if (plan.chainKey !== chain.key) throw new EvmSendError('gated', 'The chain changed since this action was reviewed.');
    const provider = await evmProviderFor(chain.key);
    const evm = await loadEvmModules();
    if (!provider || !evm) throw new EvmSendError('no-engine', 'This build of Satori GO has no EVM engine.');
    evmNonces ??= new evm.EvmNonceTracker();
    const result = await broadcastEvmPlan({
      provider,
      plan,
      nonces: evmNonces,
      sign: (request) => svc.signEvmTransaction(request),
      allowBroadcast: svc.allowBroadcast,
    });
    // SHOW IT NOW, and show it LABELLED, exactly as a send shows its own row.
    // The label is decoded from the bytes that were just broadcast, so Activity
    // says "Staked with <validator>" the moment the action is sent instead of
    // waiting for an indexer (whose row for this chain arrives with no calldata
    // at all, see store/evmHistory.ts). `amountBase` is 0n on purpose: a
    // delegation moves coins through the Cosmos module, not as the
    // transaction's value, and the staked amount is carried by the label.
    const decoded = evm.decodeStakingCall(plan.data);
    const pending = evm.localPendingEvmTx({
      txid: result.txid,
      from: plan.from,
      to: plan.to,
      asset: chain.nativeTicker,
      decimals: chain.nativeDecimals,
      amountBase: 0n,
      // The ESTIMATED total, exactly as the send path above: the pending row
      // must not show a worst-case fee the chain is not going to charge.
      feeBase: plan.quote.estimatedTotal,
      nativeDecimals: chain.nativeDecimals,
      nativeTicker: chain.nativeTicker,
      timestamp: Date.now(),
      ...(decoded ? { staking: decoded } : {}),
    });
    listLocalPending(plan.from, evmChainTarget(chain.key), pending);
    // One action at a time: the plan is consumed and the gate closes. The
    // staking figures and the balance both moved, so both are re-read (the
    // Cosmos LCD lags a block or two, hence the later ticks).
    if (run === evmStakeRun) set((s) => ({ evmStaking: { ...s.evmStaking, plan: null } }));
    svc.allowBroadcast = false;
    void get().refresh({ silent: true });
    void get().refreshEvmStaking();
    if (typeof setTimeout !== 'undefined') {
      setTimeout(() => void get().refreshEvmStaking(), 6000);
      setTimeout(() => void get().refresh({ silent: true }), 6000);
    }
    return { txid: result.txid, explorerUrl: evmExplorerTxUrl(chain, result.txid), chainKey: chain.key };
  },

  clearEvmStake() {
    evmStakeRun++;
    set((s) => ({ evmStaking: { ...s.evmStaking, plan: null, planning: false }, error: null }));
    svc.allowBroadcast = false;
  },

  // --- Satori reward claims on Base ------------------------------------------
  // Ordinary contract calls: buildSatoriClaimPlan makes the calldata, planEvmCall
  // prices it, the same arming gate guards it and broadcastEvmPlan sends it.
  async refreshSatoriRewards() {
    const chain = activeEvmChain(get());
    const address = get().address;
    if (!chain || !address || activeFamily() !== 'evm' || !stakingSupported()) {
      set((s) => ({ satoriRewards: { ...s.satoriRewards, snapshot: null, evrKey: null, allotments: null, loading: false } }));
      return;
    }
    set((s) => ({ satoriRewards: { ...s.satoriRewards, loading: true } }));
    try {
      const provider = await evmProviderFor(chain.key);
      const evrKeyAddress = svc.satoriEvrKeyAddress();
      const [snapshot, evrKey] = provider
        ? await Promise.all([
            loadSatoriRewards(provider, address),
            evrKeyAddress ? loadSatoriEvrKeyAccount(provider, address, evrKeyAddress) : null,
          ])
        : [null, null];
      // A snapshot for an account or chain the user has left must not land on screen.
      if (activeEvmChain(get())?.key !== chain.key || get().address !== address) {
        set((s) => ({ satoriRewards: { ...s.satoriRewards, loading: false } }));
        return;
      }
      set((s) => ({ satoriRewards: { ...s.satoriRewards, snapshot, evrKey, loading: false } }));
      // After what the screen waits for, and not waited for itself.
      void get().refreshSatoriAllotments();
    } catch {
      // Timers land here too, say on a wallet locked meanwhile. Stuck on loading,
      // Home would never read again.
      set((s) => ({ satoriRewards: { ...s.satoriRewards, loading: false } }));
    }
  },

  async refreshSatoriAllotments() {
    // Bringing what it finds here (satoriSweep.ts) is the Android app's alone: unread, nothing offers it.
    const chain = activeEvmChain(get());
    const { address } = get();
    if (!isAndroid || !chain || !address || activeFamily() !== 'evm' || !stakingSupported()) return;
    const run = {};
    allotmentsRun = run;
    const left = () => allotmentsRun !== run || activeEvmChain(get())?.key !== chain.key || get().address !== address;
    try {
      const provider = await evmProviderFor(chain.key);
      const { keys, unscanned } = await svc.satoriEvrKeyAddresses();
      if (!provider) return;
      await readSatoriAllotments(provider, keys, left, (places) =>
        set((s) => ({
          satoriRewards: { ...s.satoriRewards, allotments: withKnown(address, places, s.satoriRewards.allotments, unscanned) },
        })),
      );
    } catch {
      // The wallet was locked or left while its keys were derived: the next open reads.
    }
  },

  async planSatoriClaim(kind: SatoriClaimKind, fromEvrKey = false) {
    set((s) => ({ satoriRewards: { ...s.satoriRewards, planning: true, plan: null, error: null } }));
    svc.allowBroadcast = false;
    const planRun = ++satoriPlanRun;
    const startedOn = get().address;
    const abandoned = () => planRun !== satoriPlanRun || get().address !== startedOn;
    try {
      const chain = activeEvmChain(get());
      const from = get().address;
      if (!chain || !from || activeFamily() !== 'evm' || !stakingSupported()) {
        throw new EvmSendError('unknown-asset', 'Satori rewards can only be claimed on Base.');
      }
      const provider = await evmProviderFor(chain.key);
      if (!provider) throw new EvmSendError('no-engine', 'This build of Satori GO has no EVM engine.');
      const native = get().assets.find((a) => a.isNative && a.name === chain.nativeTicker);
      const evrKeyAddress = fromEvrKey ? svc.satoriEvrKeyAddress() : null;
      if (fromEvrKey && !evrKeyAddress) throw new EvmSendError('gated', 'This account has no separate Evrmore key.');
      const plan = await buildSatoriClaimPlan({
        provider,
        chain,
        from: evrKeyAddress ?? from,
        kind,
        nativeBalanceBase: evrKeyAddress ? await evrKeyNativeBalance(provider, evrKeyAddress) : native?.amountBase,
      });
      if (abandoned()) return null;
      set((s) => ({ satoriRewards: { ...s.satoriRewards, plan, planning: false } }));
      return plan;
    } catch (err) {
      if (abandoned()) return null;
      const error = err instanceof Error ? err.message : String(err);
      set((s) => ({ satoriRewards: { ...s.satoriRewards, planning: false, error } }));
      return null;
    }
  },

  async planSatoriMove() {
    set((s) => ({ satoriRewards: { ...s.satoriRewards, planning: true, plan: null, error: null } }));
    svc.allowBroadcast = false;
    const planRun = ++satoriPlanRun;
    const startedOn = get().address;
    const abandoned = () => planRun !== satoriPlanRun || get().address !== startedOn;
    try {
      const chain = activeEvmChain(get());
      const to = get().address;
      const from = svc.satoriEvrKeyAddress();
      if (!chain || !to || !from || !stakingSupported()) throw new EvmSendError('gated', 'This account has no separate Evrmore key.');
      const provider = await evmProviderFor(chain.key);
      if (!provider) throw new EvmSendError('no-engine', 'This build of Satori GO has no EVM engine.');
      const nativeBalanceBase = await evrKeyNativeBalance(provider, from);
      const plan = await buildSatoriMovePlan({ provider, chain, from, to, nativeBalanceBase });
      if (abandoned()) return null;
      set((s) => ({ satoriRewards: { ...s.satoriRewards, plan, planning: false } }));
      return plan;
    } catch (err) {
      if (abandoned()) return null;
      const error = err instanceof Error ? err.message : String(err);
      set((s) => ({ satoriRewards: { ...s.satoriRewards, planning: false, error } }));
      return null;
    }
  },

  async selectSatoriClaimFeeLevel(level: EvmFeeLevel) {
    const plan = get().satoriRewards.plan;
    const chain = activeEvmChain(get());
    if (!plan || !chain) return;
    try {
      const native = get().assets.find((a) => a.isNative && a.name === chain.nativeTicker);
      const provider = plan.from === get().address ? null : await evmProviderFor(chain.key);
      const balance = provider ? await evrKeyNativeBalance(provider, plan.from) : native?.amountBase;
      // Unread is not "enough": repricing without it would drop the plan's shortfall.
      if (provider && balance === undefined) throw new EvmSendError('quote-failed', 'The balance could not be read right now. Try again.');
      const repriced = await withEvmCallFeeLevel(plan, level, chain, balance);
      if (get().satoriRewards.plan !== plan) return;
      set((s) => ({
        satoriRewards: {
          ...s.satoriRewards,
          plan: { ...repriced, kind: plan.kind, amountBase: plan.amountBase, amountIsLowerBound: plan.amountIsLowerBound },
        },
      }));
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      set((s) => ({ satoriRewards: { ...s.satoriRewards, error } }));
    }
  },

  async confirmSatoriClaim() {
    const plan = get().satoriRewards.plan;
    const chain = activeEvmChain(get());
    if (!plan || !chain) throw new EvmSendError('gated', 'Nothing to confirm.');
    // The plan is only cleared once the node has answered: until then a second
    // call would find it again and broadcast it under the next nonce.
    if (satoriClaimSending) throw new EvmSendError('gated', 'This is already being sent.');
    if (plan.chainKey !== chain.key) throw new EvmSendError('gated', 'The chain changed since this claim was reviewed.');
    const fromMain = plan.from === get().address;
    if (!fromMain && plan.from !== svc.satoriEvrKeyAddress()) {
      throw new EvmSendError('gated', 'The account changed since this claim was reviewed.');
    }
    const planRun = satoriPlanRun;
    // Before the first await: both calls of a double click get this far otherwise.
    satoriClaimSending = true;
    let evm: NonNullable<Awaited<ReturnType<typeof loadEvmModules>>>;
    let result: Awaited<ReturnType<typeof broadcastEvmPlan>>;
    try {
      const provider = await evmProviderFor(chain.key);
      const modules = await loadEvmModules();
      if (!provider || !modules) throw new EvmSendError('no-engine', 'This build of Satori GO has no EVM engine.');
      evm = modules;
      evmNonces ??= new evm.EvmNonceTracker();
      result = await broadcastEvmPlan({
        provider,
        plan,
        nonces: evmNonces,
        sign: (request) => (fromMain ? svc.signEvmTransaction(request) : svc.signEvmTransactionWithEvrKey(request)),
        allowBroadcast: svc.allowBroadcast,
      });
    } finally {
      satoriClaimSending = false;
    }
    if (!fromMain) {
      // Not this account's history: the wallet lists no activity for that address.
      if (planRun === satoriPlanRun) set((s) => ({ satoriRewards: { ...s.satoriRewards, plan: null } }));
      svc.allowBroadcast = false;
      void get().refreshSatoriRewards();
      if (typeof setTimeout !== 'undefined') {
        setTimeout(() => void get().refreshSatoriRewards(), 6000);
        setTimeout(() => void get().refresh({ silent: true }), 6000);
      }
      return { txid: result.txid, explorerUrl: evmExplorerTxUrl(chain, result.txid), chainKey: chain.key };
    }
    // A claim mints SATORI to this account, so the row reads as the receipt the
    // indexer will report for the same txid, which then replaces it.
    const pending = {
      ...evm.localPendingEvmTx({
        txid: result.txid,
        from: plan.from,
        to: plan.to,
        asset: 'SATORI',
        contractAddress: SATORI_BASE_TOKEN,
        decimals: 18,
        amountBase: plan.amountBase,
        feeBase: plan.quote.estimatedTotal,
        nativeDecimals: chain.nativeDecimals,
        nativeTicker: chain.nativeTicker,
        timestamp: Date.now(),
      }),
      direction: 'in' as const,
      satoriSource: plan.kind === 'move' ? ('transfer' as const) : plan.kind,
    };
    listLocalPending(plan.from, evmChainTarget(chain.key), pending);
    if (planRun === satoriPlanRun) set((s) => ({ satoriRewards: { ...s.satoriRewards, plan: null } }));
    svc.allowBroadcast = false;
    void get().refresh({ silent: true });
    void get().refreshSatoriRewards();
    if (typeof setTimeout !== 'undefined') {
      setTimeout(() => void get().refreshSatoriRewards(), 6000);
      setTimeout(() => void get().refresh({ silent: true }), 6000);
    }
    return { txid: result.txid, explorerUrl: evmExplorerTxUrl(chain, result.txid), chainKey: chain.key };
  },

  clearSatoriClaim() {
    satoriPlanRun++;
    set((s) => ({ satoriRewards: { ...s.satoriRewards, plan: null, planning: false, error: null } }));
    svc.allowBroadcast = false;
  },

  // Every Evrmore address of the words at once, sent and paid by this account (satoriSweep.ts).
  async planSatoriSweep() {
    const run = ++satoriSweepRun;
    svc.allowBroadcast = false;
    const stillOpen = evmStillOpen(get);
    const left = () => run !== satoriSweepRun || !stillOpen();
    const tell = (sweep: Partial<SatoriSweepState>) =>
      set((s) => ({ satoriRewards: { ...s.satoriRewards, sweep: { ...s.satoriRewards.sweep, ...sweep } } }));
    tell({ plan: null, error: null, reason: null });
    try {
      if (satoriClaimSending) throw new EvmSendError('gated', 'What you started before is still being sent. Try again in a moment.');
      const chain = activeEvmChain(get());
      const to = get().address;
      const walletId = svc.activeWalletId();
      if (!chain || !to || !walletId || activeFamily() !== 'evm' || !stakingSupported()) {
        throw new EvmSendError('unknown-asset', 'Satori rewards can only be claimed on Base.');
      }
      const provider = await evmProviderFor(chain.key);
      if (!provider) throw new EvmSendError('no-engine', 'This build of Satori GO has no EVM engine.');
      const { keys, unscanned } = await svc.satoriEvrKeyAddresses();
      if (left()) return null;
      tell({ unscanned });
      const plan = await planSatoriSweep({ provider, chain, walletId, to, keys, left });
      if (!plan || left()) return null;
      tell({ plan, done: 0 });
      return plan;
    } catch (err) {
      if (left()) return null;
      tell(sweepFailure(err));
      return null;
    }
  },

  async confirmSatoriSweep() {
    const { plan } = get().satoriRewards.sweep;
    const chain = activeEvmChain(get());
    if (!plan || !chain) throw new EvmSendError('gated', 'Nothing to confirm.');
    if (satoriClaimSending) throw new EvmSendError('gated', 'This is already being sent.');
    if (plan.walletId !== svc.activeWalletId() || plan.to !== get().address || plan.chainKey !== chain.key) {
      throw new EvmSendError('gated', 'The account changed since this was reviewed.');
    }
    // One Confirm arms this run and nothing after it: it can take minutes.
    const { allowBroadcast } = svc;
    svc.allowBroadcast = false;
    const stillOpen = evmStillOpen(get);
    // Locked and opened again while a step was waited for, it stops too: the lock has emptied `sweep`,
    // and nobody would see it go on.
    const still = () => stillOpen() && svc.isUnlocked() && get().satoriRewards.sweep.sending;
    const tell = (sweep: Partial<SatoriSweepState>) => {
      if (stillOpen()) set((s) => ({ satoriRewards: { ...s.satoriRewards, sweep: { ...s.satoriRewards.sweep, ...sweep } } }));
    };
    let done = 0;
    satoriClaimSending = true;
    tell({ sending: true, done, error: null, reason: null });
    try {
      const provider = await evmProviderFor(chain.key);
      const evm = await loadEvmModules();
      if (!provider || !evm) throw new EvmSendError('no-engine', 'This build of Satori GO has no EVM engine.');
      const brought = await runSatoriSweep({
        provider,
        chain,
        plan,
        nonces: liveEvmNonces(evm),
        allowBroadcast,
        sign: (request) => svc.signEvmTransaction(request),
        signPermit: (path, permit) => svc.signSatoriPermit(path, permit),
        still,
        through: () => tell({ done: ++done }),
      });
      tell({ plan: null, sending: false, error: null });
      return brought;
    } catch (err) {
      const failure = sweepFailure(err, { chain, done, transactions: plan.transactions });
      tell({ plan: null, sending: false, ...failure });
      throw new EvmSendError(err instanceof EvmSendError ? err.code : 'broadcast-failed', failure.error);
    } finally {
      satoriClaimSending = false;
      // What was read before the run holds no more: were the read below to fail, it would tell of SATORI
      // as still there that has come.
      allotmentsRun = null;
      set((s) => ({ satoriRewards: { ...s.satoriRewards, allotments: null } }));
      void get().refreshSatoriRewards();
      void get().refresh({ silent: true });
    }
  },

  clearSatoriSweep() {
    satoriSweepRun++;
    set((s) => ({ satoriRewards: { ...s.satoriRewards, sweep: { ...s.satoriRewards.sweep, plan: null, error: null, reason: null } } }));
    svc.allowBroadcast = false;
  },

  // --- in-wallet swap (Uniswap v3) --------------------------------------------
  // Same shape as a Satori claim: evmSwap.ts builds the calldata against the
  // pinned contracts, planEvmCall prices it, the arming gate guards it and
  // broadcastEvmPlan sends it.
  async resolveSwapToken(address: string) {
    const chain = activeEvmChain(get());
    const provider = chain && activeFamily() === 'evm' ? await evmProviderFor(chain.key) : null;
    if (!chain || !provider) return { ok: false as const, error: 'Swapping needs an EVM network.' };
    try {
      const ref = await provider.resolveToken(address.trim());
      if (!ref || !ref.symbol || ref.decimals === undefined) {
        return { ok: false as const, error: `No ERC-20 token answers at that address on ${chain.displayName}.` };
      }
      return { ok: true as const, token: { address: ref.address, symbol: ref.symbol, decimals: ref.decimals } };
    } catch {
      return { ok: false as const, error: `${chain.displayName} is unreachable right now; try again.` };
    }
  },

  async quoteSwap(tokenIn: SwapToken, tokenOut: SwapToken, amountIn: bigint) {
    const run = ++swapRun;
    const startedOn = get().address;
    const abandoned = () => run !== swapRun || get().address !== startedOn;
    set((s) => ({ swap: { ...s.swap, quoting: true, plan: null, planning: false, permitAsk: false, error: null, unreachable: false } }));
    svc.allowBroadcast = false;
    try {
      const chain = activeEvmChain(get());
      const from = get().address;
      if (!chain || !from || activeFamily() !== 'evm') throw new EvmSendError('unknown-asset', 'Swapping needs an EVM network.');
      const provider = await evmProviderFor(chain.key);
      if (!provider) throw new EvmSendError('no-engine', 'This build of Satori GO has no EVM engine.');
      const quote = await quoteSwap({ provider, chain, from, tokenIn, tokenOut, amountIn });
      if (abandoned()) return null;
      set((s) => ({ swap: { ...s.swap, quote, quoting: false } }));
      return quote;
    } catch (err) {
      if (abandoned()) return null;
      const error = err instanceof Error ? err.message : String(err);
      set((s) => ({ swap: { ...s.swap, quote: null, quoting: false, error, unreachable: err instanceof SwapUnreachableError } }));
      return null;
    }
  },

  async swapAllowanceReady() {
    const chain = activeEvmChain(get());
    const quote = get().swap.quote;
    if (!chain || !quote || quote.chainKey !== chain.key || quote.from !== get().address) return false;
    const provider = await evmProviderFor(chain.key);
    return provider ? swapAllowanceReady({ provider, chain, quote }) : false;
  },

  async planSwap(slippageBps: number, permit?: 'sign' | 'approve') {
    const run = ++swapRun;
    const startedOn = get().address;
    const abandoned = () => run !== swapRun || get().address !== startedOn;
    set((s) => ({ swap: { ...s.swap, quoting: false, planning: true, plan: null, permitAsk: false, error: null } }));
    svc.allowBroadcast = false;
    try {
      const chain = activeEvmChain(get());
      const quote = get().swap.quote;
      if (!chain || !quote || activeFamily() !== 'evm') throw new EvmSendError('gated', 'Nothing to swap yet.');
      if (quote.chainKey !== chain.key || quote.from !== get().address) {
        throw new EvmSendError('gated', 'The account or network changed since this swap was quoted.');
      }
      const provider = await evmProviderFor(chain.key);
      if (!provider) throw new EvmSendError('no-engine', 'This build of Satori GO has no EVM engine.');
      const nativeBalanceBase = get().assets.find((a) => a.isNative && a.name === chain.nativeTicker)?.amountBase;
      // A token the router is not yet allowed: one transaction when the token
      // can take the allowance as a signed permit inside the swap, else the
      // approval first. Only "this needs an approval" falls back: any other
      // refusal is the answer, and an approval would not change it.
      let plan: SwapPlan | null = null;
      if (quote.needsApproval && !permit && (await swapPermitAvailable({ provider, chain, quote }))) {
        // The key signs nothing the user has not agreed to: ask first.
        if (abandoned()) return null;
        set((s) => ({ swap: { ...s.swap, planning: false, permitAsk: true } }));
        return null;
      }
      if (quote.needsApproval && permit === 'sign') {
        plan = await buildSwapPlan({
          provider,
          chain,
          quote,
          slippageBps,
          nativeBalanceBase,
          signPermit: (data) => {
            const signed = svc.signTypedDataEvm(data);
            // The key that signs must be the account the swap is planned for.
            if (signed.address.toLowerCase() !== quote.from.toLowerCase()) throw new Error('signer is not the swapping account');
            return signed.signature;
          },
        }).catch((err: unknown) => {
          if (err instanceof SwapNeedsApprovalError) return null;
          throw err;
        });
        plan ??= await buildSwapApprovePlan({ provider, chain, quote, nativeBalanceBase });
      } else if (quote.needsApproval) {
        plan = await buildSwapApprovePlan({ provider, chain, quote, nativeBalanceBase });
      } else {
        plan = await buildSwapPlan({ provider, chain, quote, slippageBps, nativeBalanceBase });
      }
      if (abandoned()) return null;
      set((s) => ({ swap: { ...s.swap, plan, planning: false } }));
      return plan;
    } catch (err) {
      if (abandoned()) return null;
      const error = err instanceof Error ? err.message : String(err);
      set((s) => ({ swap: { ...s.swap, planning: false, error } }));
      return null;
    }
  },

  async selectSwapFeeLevel(level: EvmFeeLevel) {
    const plan = get().swap.plan;
    const chain = activeEvmChain(get());
    if (!plan || !chain) return;
    try {
      const native = get().assets.find((a) => a.isNative && a.name === chain.nativeTicker);
      const repriced = await withEvmCallFeeLevel(plan, level, chain, native?.amountBase);
      if (get().swap.plan !== plan) return;
      // The repriced half is the generic call plan; the swap's own fields ride along.
      set((s) => ({ swap: { ...s.swap, plan: { ...plan, ...repriced } as SwapPlan } }));
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      set((s) => ({ swap: { ...s.swap, error } }));
    }
  },

  async confirmSwap(ackImpact = false) {
    const plan = get().swap.plan;
    const chain = activeEvmChain(get());
    if (!plan || !chain) throw new EvmSendError('gated', 'Nothing to confirm.');
    if (swapSending) throw new EvmSendError('gated', 'This is already being sent.');
    if (plan.chainKey !== chain.key) throw new EvmSendError('gated', 'The chain changed since this swap was reviewed.');
    if (plan.from !== get().address) throw new EvmSendError('gated', 'The account changed since this swap was reviewed.');
    if (plan.kind === 'swap' && Date.now() - plan.plannedAt > SWAP_PLAN_MAX_AGE_MS) {
      throw new EvmSendError('gated', 'The price is out of date. Review the swap again.');
    }
    if (plan.kind === 'swap' && swapNeedsImpactAck(plan.impactBps) && !ackImpact) {
      throw new EvmSendError('gated', 'Confirm that you have seen the price impact of this swap first.');
    }
    const run = swapRun;
    // Before the first await: both calls of a double click get this far otherwise.
    swapSending = true;
    let evm: NonNullable<Awaited<ReturnType<typeof loadEvmModules>>>;
    let result: { txid: string };
    let unsure = false;
    try {
      const provider = await evmProviderFor(chain.key);
      const modules = await loadEvmModules();
      if (!provider || !modules) throw new EvmSendError('no-engine', 'This build of Satori GO has no EVM engine.');
      evm = modules;
      evmNonces ??= new evm.EvmNonceTracker();
      result = await broadcastEvmPlan({
        provider,
        plan,
        nonces: evmNonces,
        sign: (request) => svc.signEvmTransaction(request),
        allowBroadcast: svc.allowBroadcast,
      }).catch((err: unknown) => {
        // A swap's review cannot wait for the node (its price goes old): it leaves for Home, where the
        // bar asks until the node says. An approval stays under review, like every other send.
        if (!(err instanceof EvmUnansweredSendError) || plan.kind === 'approve') throw err;
        unsure = true;
        return { txid: err.txid };
      });
    } finally {
      swapSending = false;
    }
    svc.allowBroadcast = false;
    const done = { txid: result.txid, explorerUrl: evmExplorerTxUrl(chain, result.txid), chainKey: chain.key, kind: plan.kind, unsure };
    if (plan.kind === 'approve') {
      // Activity shows it at once, as the indexer will report it: a call to the
      // token that moves nothing and costs its fee.
      const approving = evm.localPendingEvmTx({
        txid: result.txid,
        from: plan.from,
        to: plan.to,
        asset: chain.nativeTicker,
        decimals: chain.nativeDecimals,
        amountBase: 0n,
        feeBase: plan.quote.estimatedTotal,
        nativeDecimals: chain.nativeDecimals,
        nativeTicker: chain.nativeTicker,
        timestamp: Date.now(),
      });
      listLocalPending(plan.from, evmChainTarget(chain.key), approving);
      // The quote stays: the screen asks for it again until the allowance is
      // mined, and the swap step opens then.
      if (run === swapRun) set((s) => ({ swap: { ...s.swap, plan: null } }));
      followEvmBroadcast(chain.key, result.txid);
      return done;
    }
    // What left the account, as the indexer will report it for the same txid.
    const pending = evm.localPendingEvmTx({
      txid: result.txid,
      from: plan.from,
      to: plan.to,
      asset: plan.tokenIn.address === null ? chain.nativeTicker : plan.tokenIn.symbol,
      contractAddress: plan.tokenIn.address,
      decimals: plan.tokenIn.decimals,
      amountBase: plan.amountIn,
      feeBase: plan.quote.estimatedTotal,
      nativeDecimals: chain.nativeDecimals,
      nativeTicker: chain.nativeTicker,
      timestamp: Date.now(),
    });
    listLocalPending(plan.from, evmChainTarget(chain.key), pending);
    set((s) => ({
      swap: run === swapRun ? EMPTY_SWAP : s.swap,
      swapStatus: {
        txid: result.txid,
        from: plan.from,
        chainKey: chain.key,
        chainName: chain.displayName,
        explorerUrl: done.explorerUrl,
        payAmount: formatListAmount(plan.amountIn, plan.tokenIn.decimals),
        paySymbol: plan.tokenIn.symbol,
        receiveAmount: formatListAmount(plan.amountOut, plan.tokenOut.decimals),
        receiveSymbol: plan.tokenOut.symbol,
        state: 'pending',
        unsure,
      },
    }));
    void get().refresh({ silent: true });
    // Balances refresh the moment it is included; the bar learns how it went.
    followEvmBroadcast(chain.key, result.txid);
    followSwap(chain.key, result.txid);
    return done;
  },

  clearSwapPlan() {
    swapRun++;
    set((s) => ({ swap: { ...s.swap, plan: null, planning: false, permitAsk: false, error: null } }));
    svc.allowBroadcast = false;
  },

  clearSwap() {
    swapRun++;
    set({ swap: EMPTY_SWAP });
    svc.allowBroadcast = false;
  },

  dismissSwapStatus() {
    set({ swapStatus: null });
  },

  // --- arm broadcast --------------------------------------------------------
  arm(on: boolean) {
    svc.allowBroadcast = on;
  },

  // --- broadcast ------------------------------------------------------------
  async broadcast(rawHex: string) {
    try {
      // Prefer the builder's own txid (already computed over the stripped
      // serialization) when the plan being broadcast is the one in state; the
      // service derives it defensively otherwise.
      const planned = get().sendPlan;
      const knownTxid = planned && planned.built.rawHex === rawHex ? planned.built.txid : undefined;
      const address = get().address;
      const chainId = activeChainId();
      const txid = await svc.broadcast(rawHex, knownTxid);

      // SHOW IT NOW. The refreshes below cannot: the tx-sync guard skips a
      // refresh whose wallet is already classifying, so on a wallet with real
      // history all three were no-ops and the user saw nothing at all until a
      // multi-minute sync finished. The plan holds everything the pending row
      // needs, so it is built locally and displayed with no network call, then
      // retired by whichever sync first reports the real transaction.
      if (planned && planned.built.rawHex === rawHex && address) {
        listLocalPending(address, chainId, localPendingFromPlan(planned, chainId));
      }

      // Refresh now, then a couple of delayed passes: the just-broadcast tx takes
      // a moment to appear in the Electrum mempool/history, so a single immediate
      // refresh (esp. for asset sends) often misses it. These silent passes pick
      // up the new pending tx without flashing the loading skeleton.
      void get().refresh({ silent: true });
      if (typeof setTimeout !== 'undefined') {
        setTimeout(() => void get().refresh({ silent: true }), 3000);
        setTimeout(() => void get().refresh({ silent: true }), 8000);
      }
      return txid;
    } catch (err) {
      if (err instanceof BroadcastGatedError) {
        throw err;
      }
      throw err;
    }
  },

  // --- password (verify / change) -------------------------------------------
  // --- app password (the app-password design notes §5) --------------------------

  /**
   * The step AFTER the app password is accepted: open the active wallet when it
   * is already migrated, or hand over to its own (transitional) prompt when it
   * is not. Shared by unlockApp() and by init() re-entering an already-open app.
   */
  async openActiveWalletAfterAppUnlock() {
    const generation = lockGeneration;
    await get().loadWallets();
    if (lockGeneration !== generation) return;
    const active = get().wallets.find((w) => w.id === get().activeWalletId);
    // Already migrated: the master key opens it, nothing to type.
    if (active?.appProtected) {
      if (await get().unlock('')) return;
    }
    // Still v1 (including a passwordless one, which §6 says must be told about
    // the change rather than silently moved): LiveLock asks, once.
    //
    // NOTE THE STATE THIS LEAVES: phase 'locked' while the APP is unlocked, so
    // the master key is in memory behind a screen that says the wallet is
    // locked. That is deliberate (the wallet's own password is the next step),
    // which is exactly why LiveApp arms the idle auto-lock on `appUnlocked` and
    // not on `phase === 'ready'`, and why LiveLock offers a real Lock button
    // here. `appUnlocked` is re-read rather than assumed: the service drops a
    // stale key on its own.
    if (lockGeneration !== generation) return;
    set({ phase: 'locked', appUnlocked: svc.appUnlocked() });
  },

  /**
   * §4 rule 5 applied to the APP lock screen: nothing is stranded.
   *
   * The design's rule says a wallet whose own password still works is never
   * unreachable. The app lock screen was the exact inverse of it: one field, no
   * wallet list, and no way to reach a wallet that never migrated, so a
   * forgotten app password locked the user out of wallets it had nothing to do
   * with. This selects a wallet that is still on its own password and hands over
   * to that wallet's own lock screen.
   *
   * It gives nothing away: a v1 wallet still needs its own password, and a
   * migrated wallet is not offered, because for one the app password IS the only
   * password and there is no second route to invent.
   */
  async openWithWalletPassword() {
    const generation = lockGeneration;
    if (get().wallets.length === 0) await get().loadWallets();
    // A lock since the press: its screen stands, and no other wallet is picked. Asked again after the switch.
    if (lockGeneration !== generation) return false;
    const wallets = get().wallets;
    const activeId = get().activeWalletId;
    const candidate =
      wallets.find((w) => w.id === activeId && !w.appProtected) ?? wallets.find((w) => !w.appProtected);
    if (!candidate) return false;
    set({ error: null });
    if (candidate.id !== activeId) await get().switchWallet(candidate.id);
    if (lockGeneration !== generation) return false;
    // switchWallet auto-opens a passwordless wallet, which lands on 'ready';
    // only a wallet that still needs a password goes to its lock screen.
    if (get().phase !== 'ready') set({ phase: 'locked' });
    return true;
  },

  /** Back to the app lock screen. The inverse of openWithWalletPassword(), so
   *  the two screens are a round trip rather than a one-way door.
   *
   *  IT REALLY LOCKS. This used to only set the phase, so the master key stayed
   *  in memory behind a screen that asks for the app password, and the screen
   *  was safe only by the convention that it renders under `!appUnlocked`. A
   *  convention is not a control: any future path that rendered it while the app
   *  was unlocked would be a lock screen with nothing behind it. Going to that
   *  screen now means what it looks like, by calling the same user-facing lock()
   *  the header button and the idle timer use: no seed, no master key. */
  showAppLock() {
    if (!get().appPasswordSet) return;
    get().lock(); // drops the seed AND the master key; lands on 'app-locked'
  },

  // --- the FORCED setup (the app-password design notes §12) ---------------------
  //
  // A wallet with `passwordless: true` holds its seed under an EMPTY passphrase,
  // i.e. effectively in the clear, and this is the flow that stops that from
  // being a state the wallet can be left in. No action here leaves its screen
  // without setting the password, but Android's "Not now" (declineAppPassword).

  async revealPasswordlessBackup(walletId: string) {
    try {
      if (!(await passPhoneLock())) return null;
      return await svc.revealNoPasswordBackup(walletId);
    } catch {
      return null;
    }
  },

  async finishForcedAppPassword() {
    // FORCED MEANS FORCED: but for Android's "Not now", this is the only door out
    // of the screen, and it opens only once the password it demanded actually exists. The screen never calls
    // it before then, but "the screen never does that" is a convention and this
    // is a gate, so it is asked of the SERVICE (is there a record on disk?)
    // rather than of a flag this page set.
    const generation = lockGeneration;
    // A lock during the wait: its screen stands. The handover below would take it for none.
    if (!(await svc.hasAppPassword()) || lockGeneration !== generation) return;
    // The same handover the app lock screen makes: a wallet that is now app-key
    // protected opens with nothing typed, and one that still has its own
    // password lands on its own prompt, which is exactly what the summary above
    // this told the user to expect.
    await get().openActiveWalletAfterAppUnlock();
  },

  async declineAppPassword() {
    if (!opensByPhoneLock) return;
    const generation = lockGeneration;
    await declineOffer();
    await landWithNoAppPassword(generation);
  },

  async unlockApp(password: string) {
    set({ error: null });
    const unlockEnds = unlockBegins();
    const generation = lockGeneration;
    try {
      const locks = svc.lockCount();
      const ok = await svc.unlockApp(password);
      // As in unlock().
      if (lockGeneration !== generation || svc.lockCount() !== locks) return false;
      if (!ok) {
        set({ error: WRONG_PASSWORD });
        return false;
      }
      set({ appUnlocked: true, appPasswordSet: true });
      await get().openActiveWalletAfterAppUnlock();
      return true;
    } catch (err) {
      if (lockGeneration === generation) set({ error: err instanceof Error ? err.message : String(err) });
      return false;
    } finally {
      unlockEnds();
    }
  },

  async setAppPassword(password: string) {
    const none = { migrated: [] as string[], kept: [] as string[] };
    // Pressed on the app's offer at a launch, or in Settings: each says a refusal in its own words.
    const offered = get().phase === 'force-app-password';
    const generation = lockGeneration;
    let open: string[];
    try {
      if (!password) return { ok: false, error: 'Enter an app password.', ...none };
      // Moving them reads their secrets: the phone's lock first (the Android app).
      if (!(await passPhoneLockForNoPasswordWallets())) return { ok: false, error: phoneLockRefusal() ?? undefined, ...none };
      open = get().wallets.filter((w) => w.passwordless).map((w) => w.id);
      // A lock since the press (the phone's prompt was up): the service is not asked, and nothing is written.
      if (lockGeneration !== generation) return { ok: false, error: 'The app locked, so no app password was set.', ...none };
      if (!(await svc.setAppPassword(password))) {
        // The service refuses for two reasons, and they need different answers. The offer stands only where
        // neither holds, so there another page did one of them in the meantime.
        const already = await svc.hasAppPassword();
        const inSettings = already
          ? 'An app password is already set on this device. Change it instead.'
          : 'Could not set an app password: some wallets on this device are already protected by one. Their recovery phrases are the way back.';
        const atTheOffer = already
          ? inApp(
              'Your app password is already set. Close Satori and open it again.',
              'An app password was set in another window. Close this window and open the wallet again.',
            )
          : 'Could not set an app password on this device. Your wallets are unchanged.';
        return { ok: false, error: offered ? atTheOffer : inSettings, ...none };
      }
    } catch (err) {
      // StoreWriteFailedError carries its own true sentence (nothing was
      // written), and every other failure is reported as itself rather than as a
      // guess about the password.
      return { ok: false, error: err instanceof Error ? err.message : String(err), ...none };
    }
    // THE PASSWORD IS WRITTEN: nothing from here may answer that it was not set.
    set({ appPasswordSet: true, appUnlocked: svc.appUnlocked() });
    // A lock since the press, with nothing unlocked since: the lock screen is the app's now that its password is
    // written.
    if (lockGeneration !== generation && !openedSinceLock(generation) && get().phase === 'locked') set({ phase: 'app-locked' });
    // The session now holds the master key (svc.setAppPassword keeps it), which is
    // what lets the wallets with no password move with nothing else typed.
    let moved: typeof none | null = null;
    let error = '';
    try {
      moved = await svc.migratePasswordlessWallets();
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
    await get().loadWallets();
    // Any password change drops every password saved for the biometric (biometricUnlock.ts).
    await forgetSavedPasswords();
    if (moved) return { ok: true, ...moved };
    // The move gave no answer: what stayed is what the list shows still with no password.
    const kept = get().wallets.filter((w) => w.passwordless && open.includes(w.id)).map((w) => w.id);
    return { ok: false, written: true, error, kept, migrated: open.filter((id) => !kept.includes(id)) };
  },

  async changeAppPassword(oldPassword: string, newPassword: string) {
    try {
      const result = await svc.changeAppPassword(oldPassword, newPassword);
      if (!result.ok) {
        // "Incorrect current password." used to be shown for EVERY failure,
        // including one that had nothing to do with the password: the user
        // retyped a correct password forever while the wallet that was actually
        // broken went unnamed.
        const named = result.wallet ? `"${result.wallet}"` : 'One of your wallets';
        const error =
          result.reason === 'wrong-password'
            ? 'Incorrect current password.'
            : result.reason === 'empty-password'
              ? 'Enter a new app password.'
              : result.reason === 'no-app-password'
                ? 'No app password is set on this device.'
                : result.reason === 'wallet-unreadable'
                  ? `${named} could not be moved to a new password, so nothing was changed. Your current app password still opens every other wallet.`
                  : 'Could not save the change, so nothing was changed. Your current app password still works.';
        return { ok: false, error };
      }
      // The service dropped the master key and locked, so the UI must follow it
      // to the app lock screen rather than sit on a wallet it can no longer read.
      get().lock();
      await forgetSavedPasswords();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },

  // --- losing the app password (the app-password design notes §13) -------------

  async createRecoveryCode(appPassword: string) {
    try {
      const result = await svc.createRecoveryCode(appPassword);
      if (!result.ok) {
        const named = result.wallet ? `"${result.wallet}"` : 'One of your wallets';
        return {
          ok: false as const,
          error:
            result.reason === 'wrong-password'
              ? 'Incorrect app password.'
              : result.reason === 'no-app-password'
                ? 'Set an app password first. The code is a second way to it.'
                : result.reason === 'wallet-unreadable'
                  ? `${named} could not be re-keyed, so no code was made and nothing was changed.`
                  : 'Could not save the code, so nothing was changed.',
        };
      }
      // The upgrade path re-keys the session, so read the flags back rather
      // than assuming them.
      set({ recoveryCodeSet: true, appUnlocked: svc.appUnlocked() });
      await get().loadWallets();
      return { ok: true as const, code: result.code };
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) };
    }
  },

  async removeRecoveryCode(appPassword: string) {
    try {
      const ok = await svc.removeRecoveryCode(appPassword);
      if (!ok) return { ok: false, error: 'Incorrect app password.' };
      set({ recoveryCodeSet: false });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },

  async unlockWithRecoveryCode(code: string, newPassword: string) {
    set({ error: null });
    const unlockEnds = unlockBegins();
    try {
      const generation = lockGeneration;
      const result = await svc.unlockWithRecoveryCode(code, newPassword);
      if (!result.ok) {
        return {
          ok: false,
          error:
            result.reason === 'wrong-code'
              ? 'That recovery code is not the one for this wallet.'
              : result.reason === 'no-recovery-code'
                ? 'There is no recovery code on this device.'
                : result.reason === 'empty-password'
                  ? 'Choose a new password.'
                  : result.reason === 'no-app-password'
                    ? 'No app password is set on this device.'
                    : 'Could not save the new password, so nothing was changed.',
        };
      }
      set({ appUnlocked: svc.appUnlocked(), appPasswordSet: true, recoveryCodeSet: true });
      await forgetSavedPasswords();
      // A lock since the press: the password is reset, and the app stays shut.
      if (lockGeneration !== generation) return { ok: true };
      // Exactly what a correct password does from here: open the active wallet
      // when it has already moved over, or show its own prompt when it has not.
      await get().openActiveWalletAfterAppUnlock();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    } finally {
      unlockEnds();
    }
  },

  async exportBackup(filePassword: string) {
    try {
      if (!(await passPhoneLockForNoPasswordWallets())) return { ok: false as const, error: phoneLockRefusal() ?? '' };
      return { ok: true as const, ...(await svc.exportBackup(filePassword)) };
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) };
    }
  },

  async readBackupFile(text: string, filePassword: string) {
    try {
      const result = await svc.readBackupFile(text, filePassword);
      if (!result.ok) {
        return {
          ok: false as const,
          error:
            result.reason === 'wrong-password'
              ? 'Wrong password for this backup file.'
              : result.reason === 'malformed'
                ? 'This backup file is damaged, or it holds wallets nothing on this device could open.'
                : (result.message ?? new NotABackupFileError().message),
        };
      }
      return { ok: true as const, preview: result.preview };
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) };
    }
  },

  async applyRestore(mode: 'replace' | 'merge', key?: RestoreKey) {
    try {
      // A replace ends the session and may drop the very wallet whose worker
      // is open here: close it FIRST, so its keys go with the session and its
      // final save lands before the service deletes the dropped caches (a
      // save after that delete would write the history back under an id
      // nothing could ever delete again).
      const generation = lockGeneration;
      if (mode === 'replace') await get().closeMoneroHost();
      // A lock since the press: the service is not asked, and nothing is written.
      if (lockGeneration !== generation) return { ok: false, error: 'The app locked, so nothing was restored.' };
      // Read before the write, which forgets the file.
      const preview = svc.pendingRestorePreview();
      const result = await svc.applyRestore(mode, key);
      if (!result.ok) {
        // Nothing was written: the wallet that is open gets its worker back.
        if (mode === 'replace') void get().openMoneroHost();
        return {
          ok: false,
          error:
            result.reason === 'wrong-password'
              ? 'Wrong app password. Nothing was restored.'
              : result.reason === 'wrong-code'
                ? 'That recovery code is not the one for this backup. Nothing was restored.'
                : result.reason === 'merge-unsafe'
                  ? 'These wallets were protected by a different app password, so they cannot be added alongside the ones here.'
                  : result.reason === 'no-pending'
                    ? 'Open the backup file again.'
                    : 'Could not write the restore, so nothing was changed.',
        };
      }
      // Read every flag back from the service: after a replace this device's
      // app password, its recovery code and its wallets are all the file's now.
      const appPasswordSet = await svc.hasAppPassword();
      set({
        appPasswordSet,
        recoveryCodeSet: appPasswordSet && (await svc.hasRecoveryCode()),
        appUnlocked: svc.appUnlocked(),
        // An Add keeps what an earlier restore brought and that was not opened since.
        restoredWallets: [
          ...(mode === 'replace' ? [] : get().restoredWallets),
          ...((mode === 'replace' ? preview?.wallets : preview?.gaining) ?? []).map((w) => w.id),
        ],
      });
      await get().loadWallets();
      // The service locked (a replace ends the session it was made from), so
      // the UI follows it to the lock screen instead of sitting on a wallet it
      // can no longer read. Opened with the file's own key, it goes where a
      // right app password goes from the lock screen.
      if (mode === 'replace' && lockGeneration !== generation) {
        // A lock since the press. What was opened before the write is gone with the service's own lock; what was
        // opened after it is of the new record. With nothing open, the lock screen that record asks for: no lock()
        // from a lock screen, so a password being typed there goes through.
        if (!openedSinceLock(generation)) {
          if (get().phase !== 'locked' && get().phase !== 'app-locked') get().lock();
          set({ phase: appPasswordSet ? 'app-locked' : 'locked' });
        }
      } else if (mode === 'replace' && svc.appUnlocked()) {
        // No lock() on the way, so nothing of the wallet that was open is dropped unless here.
        get().leaveWallet();
        await get().openActiveWalletAfterAppUnlock();
      } else if (mode === 'replace') {
        get().lock();
        // On Android a file with no app password leaves nothing to type: land as a launch does.
        if (opensByPhoneLock && !appPasswordSet) await landWithNoAppPassword();
      } else if (get().phase === 'ready') {
        // An Add can give the open wallet more addresses: shown now, as a new one is (addReceiveAddress).
        await get().loadAddresses();
        void get().refresh();
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },

  cancelRestore() {
    svc.cancelRestore();
  },

  async setNoSendPassword(enabled: boolean, password?: string) {
    try {
      const ok = await svc.setNoSendPassword(enabled, password);
      if (ok) await get().loadWallets();
      return { ok };
    } catch (err) {
      // A write that never happened is not a wrong password (see storeWrite.ts).
      if (isStoreWriteFailed(err)) return { ok: false, error: err.message };
      return { ok: false };
    }
  },

  async verifyPassword(password: string) {
    try {
      return await svc.verifyPassword(password);
    } catch {
      return false;
    }
  },

  async changePassword(oldPassword: string, newPassword: string) {
    try {
      const ok = await svc.changePassword(oldPassword, newPassword);
      if (ok) await forgetSavedPasswords();
      if (ok) await get().loadWallets(); // the card, the lock screen and the sends go by the list
      return { ok };
    } catch (err) {
      // The password screen renders a bare failure as "Current password is
      // incorrect.", so a store write that could not land must arrive with its
      // own words: nothing was changed, and the password was not the problem.
      if (isStoreWriteFailed(err)) return { ok: false, error: err.message };
      return { ok: false };
    }
  },

  // --- persisted live settings ----------------------------------------------
  setRequirePasswordToSend(on: boolean) {
    persistValue(REQUIRE_PW_KEY, on);
    set({ requirePasswordToSend: on });
  },

  setExplorerUrlTemplate(url: string) {
    const template = url.trim();
    if (template && !/^https:\/\/\S*\{txid\}\S*$/i.test(template)) return false;
    // Persist under the ACTIVE TARGET's key (Evrmore uses the legacy bare
    // key). The target, not activeChainId(): for an EVM, Monero, Zcash or
    // Bittensor wallet activeChainId() still names the idle UTXO chain, and
    // a Zcash explorer typed there landed under Evrmore's key, so every
    // Evrmore link opened the Zcash explorer with an Evrmore txid.
    persistValue(explorerKeyForChain(activeChainTarget()), template);
    // Emptied, the chain's own is in use at once, as it is at the next open.
    set({ explorerUrlTemplate: template || defaultExplorerFor(activeChainTarget()) });
    return true;
  },

  setChainHidden(chainId: string, hidden: boolean) {
    const canonical = canonicalHiddenChainId(chainId);
    // Re-check the rule here, not only in the UI: a stale render or a future
    // caller must not be able to hide the home chain or the one in use.
    if (hidden && chainHideBlockedReason(canonical, activeChainTarget()) !== null) return;
    const current = get().hiddenChains;
    const next = hidden
      ? current.includes(canonical)
        ? current
        : [...current, canonical]
      : current.filter((id) => id !== canonical);
    if (next === current) return;
    persistValue(HIDDEN_CHAINS_KEY, next);
    set({ hiddenChains: next });
  },

  setSettingsMode(mode: SettingsMode) {
    persistValue(SETTINGS_MODE_KEY, mode);
    set({ settingsMode: mode });
  },

  setHideZeroBalances(hide: boolean) {
    persistValue(HIDE_ZERO_BALANCES_KEY, hide);
    set({ hideZeroBalances: hide });
  },

  setHideBalances(hide: boolean) {
    persistValue(HIDE_BALANCES_KEY, hide);
    set({ hideBalances: hide });
  },

  setAutoLockMinutes(minutes: number) {
    // Normalize to a non-negative integer; anything invalid falls back to 0 (never).
    const normalized = Number.isFinite(minutes) && minutes > 0 ? Math.floor(minutes) : 0;
    persistValue(AUTO_LOCK_MINUTES_KEY, normalized);
    set({ autoLockMinutes: normalized });
  },

  setEvmDefaultWallet(on: boolean) {
    // Read by content.js on each page load (see EVM_DEFAULT_WALLET_KEY).
    persistValue(EVM_DEFAULT_WALLET_KEY, on);
    set({ evmDefaultWallet: on });
  },

  setNotifyDeposits(on: boolean) {
    // Persisted under the SAME key the background worker reads to gate the poll.
    persistValue(NOTIFY_DEPOSITS_KEY, on);
    set({ notifyDeposits: on });
  },

  // --- Electrum server pool (user-managed) ----------------------------------
  // Each mutation persists the list, re-points the live network pool (applied
  // synchronously to avoid a storage race), drops the current connection so the
  // next request reconnects using the new pool, and kicks a silent refresh. The
  // new server is only actually reached on that reconnect — if it can't connect
  // the client just fails over to the next entry, so these never throw.
  async addElectrumServer(url: string) {
    // Operate on the ACTIVE chain's pool (its own per-chain storage key).
    const chainId = activeChainId();
    // The parser would turn it into wss:// without a word.
    if (/^\s*ws:\/\//i.test(url)) {
      return { ok: false, error: 'This app connects only over wss://, so a ws:// server was not added.' } as const;
    }
    const parsed = parseServerUrl(url);
    if (!parsed) {
      return {
        ok: false,
        error: `Enter a valid wss:// server, e.g. ${exampleServerUrl(chainId)}`,
      } as const;
    }
    const normalized = serverToUrl(parsed);
    const listed = { ok: false, error: 'That server is already in the list.' } as const;
    if (get().electrumServers.includes(normalized)) return listed;
    // One that answers as another chain's is not listed. One that does not answer is, and is not read from
    // until it has shown it holds this chain (electrumClient.ts).
    const answer = await checkElectrumServer(normalized, { chainId });
    if (answer.otherChain) {
      const name = networkFor(chainId as LiveNetworkId).displayName;
      return { ok: false, error: `That server is not on the ${name} network, so it was not added.` } as const;
    }
    // The list on screen is another chain's if the wallet moved while the server was asked.
    if (activeChainId() !== chainId) {
      return { ok: false, error: 'The network changed meanwhile. Add the server again.' } as const;
    }
    const current = get().electrumServers;
    if (current.includes(normalized)) return listed;
    const next = [...current, normalized];
    persistList(electrumServersStorageKey(chainId), next);
    activateServerUrls(next, chainId);
    svc.reconnect();
    set({ electrumServers: next });
    void get().refresh({ silent: true });
    return answer.online ? ({ ok: true } as const) : ({ ok: true, unanswered: normalized } as const);
  },

  removeElectrumServer(url: string) {
    // The Satori GO gateway bridge is not removable: on Ravencoin it is the only
    // server there is, and on Evrmore it is how our own node is reached at
    // all. Settings hides its Remove button; this is the same rule enforced
    // where the list actually changes.
    if (isGatewayElectrumUrl(url)) return;
    const current = get().electrumServers;
    // Never remove the LAST server — keep at least one so a pool always exists.
    if (current.length <= 1) return;
    const chainId = activeChainId();
    const filtered = current.filter((u) => u !== url);
    const next = filtered.length > 0 ? filtered : defaultServerUrlsFor(chainId);
    persistList(electrumServersStorageKey(chainId), next);
    activateServerUrls(next, chainId);
    svc.reconnect();
    set({ electrumServers: next });
    void get().refresh({ silent: true });
  },

  resetElectrumServers() {
    const chainId = activeChainId();
    const next = defaultServerUrlsFor(chainId);
    persistList(electrumServersStorageKey(chainId), next);
    activateServerUrls(next, chainId);
    svc.reconnect();
    set({ electrumServers: next });
    void get().refresh({ silent: true });
  },

  async checkServers() {
    const urls = get().electrumServers;
    const chainId = activeChainId();
    // Mark all as 'checking' up-front so the dots show progress.
    set({ serverStatus: Object.fromEntries(urls.map((u) => [u, { status: 'checking' }])) });
    await Promise.all(
      urls.map(async (u) => {
        const { online, ...rest } = await checkElectrumServer(u, { chainId });
        set({
          serverStatus: {
            ...get().serverStatus,
            [u]: { status: online ? 'online' : 'offline', ...rest },
          },
        });
      }),
    );
  },

  // --- reset ----------------------------------------------------------------
  async resetLiveWallet() {
    get().stopAutoRefresh();
    txSyncRun = null;
    localPendingTxs = [];
    // The open Monero wallet (worker, keys, its navigator.locks lock) goes
    // with everything else, BEFORE the service wipes the records and the
    // whole Monero cache database: a worker left running would keep the
    // spend key until the page closed, and its next save would recreate a
    // cache row for a wallet id that no longer exists.
    await get().closeMoneroHost();
    await setBiometricUnlockEnabled(false).catch(() => undefined);
    try {
      await svc.reset();
    } catch {
      // ignore storage errors
    }
    // svc.reset() drops the vaults but knows nothing about the tx caches, so
    // without this a "reset wallet" left every cached history behind, occupying
    // the shared quota with data no wallet can ever reach again.
    await clearTransactionCaches();
    set({
      historyIssue: null,
      activitySeen: emptyActivitySeen(),
      unreadActivity: 0,
      phase: 'onboarding',
      address: '',
      addresses: [],
      assets: [],
      pinnedAssets: [],
      hiddenAssets: [],
      assetOrder: [],
      txs: [],
      stakingEvents: [],
      network: null,
      wallets: [],
      activeWalletId: null,
      addingWallet: false,
      sendPlan: null,
      pendingMnemonic: null,
      pendingMnemonicHasPassphrase: false,
      error: null,
      offline: false,
      syncing: 'idle',
      syncProgress: null,
      lastSyncAt: null,
      staking: emptyStaking(),
      addressScan: emptyAddressScan(),
      evmStaking: { snapshot: null, loading: false, plan: null, planning: false },
      satoriRewards: EMPTY_SATORI_REWARDS,
      swap: EMPTY_SWAP,
      swapStatus: null,
    });
  },
}));

// WINDOW CLOSE closes the Monero wallet too (the Monero engine design notes
// §6.3): the worker dies with the page anyway, but close() first asks wallet2
// to save, so a scan interrupted by the popup closing loses at most one
// checkpoint rather than everything since the last one. Best effort: a page
// being torn down may not finish the save, which the checkpoints cover.
// `pagehide` rather than `beforeunload`: it fires for the popup, the side
// panel and a tab alike, and it is the one the bfcache respects.
/** How often, and for how long, a just-broadcast EVM transaction is watched. */
const EVM_FOLLOW_POLL_MS = 1_500;
const EVM_FOLLOW_MAX_MS = 60_000;
const evmFollowing = new Set<string>();

/**
 * Watch a transaction this wallet just broadcast and refresh the balances the
 * moment the chain includes it, instead of waiting for the 20 s poll
 * (2026-11-11: after a swap the site showed the new balance long before the
 * wallet did). Reads only: one eth_getTransactionReceipt per tick until the
 * receipt exists or the time runs out, then silent refreshes. The later two
 * refreshes are for a node or indexer that answers a beat behind the receipt.
 * A page with no open wallet (a standalone approval window) does nothing.
 */
export function followEvmBroadcast(chainKey: string, txid: string): void {
  if (typeof setTimeout === 'undefined' || !txid || evmFollowing.has(txid)) return;
  if (!useLiveStore.getState().address) return;
  evmFollowing.add(txid);
  const startedAt = Date.now();
  const refreshNow = () => {
    const state = useLiveStore.getState();
    const chain = activeEvmChain(state);
    if (!state.address || !chain || chain.key !== chainKey) return;
    // Activity is throttled to once a minute on silent refreshes; this one is due.
    evmHistoryAskedAt.delete(`${chain.key}:${state.address.toLowerCase()}`);
    void state.refresh({ silent: true });
  };
  const finish = () => {
    evmFollowing.delete(txid);
    refreshNow();
    setTimeout(refreshNow, 3_000);
    setTimeout(refreshNow, 9_000);
  };
  const tick = async () => {
    let mined = false;
    try {
      const provider = await evmProviderFor(chainKey);
      if (provider) {
        const [answer] = await provider.rpc.batch([{ method: 'eth_getTransactionReceipt', params: [txid] }]);
        mined = Boolean(answer && answer.ok && answer.result && typeof answer.result === 'object');
      }
    } catch {
      // An unreachable node is not a reason to stop watching.
    }
    if (mined || Date.now() - startedAt >= EVM_FOLLOW_MAX_MS) finish();
    else setTimeout(() => void tick(), EVM_FOLLOW_POLL_MS);
  };
  setTimeout(() => void tick(), EVM_FOLLOW_POLL_MS);
}

/**
 * Follow a swap to its receipt and say on `swapStatus` how it ended: status 1
 * is confirmed, status 0 is a swap the chain reverted (nothing was swapped, the
 * network fee was still paid). No receipt in time is `late`, which claims
 * nothing. Reads only. A status that was dismissed or replaced is left alone.
 */
function followSwap(chainKey: string, txid: string): void {
  if (typeof setTimeout === 'undefined') return;
  const startedAt = Date.now();
  const settle = (state: SwapStatus['state']) => {
    const current = useLiveStore.getState().swapStatus;
    if (current && current.txid === txid) useLiveStore.setState({ swapStatus: { ...current, state } });
  };
  const tick = async () => {
    if (useLiveStore.getState().swapStatus?.txid !== txid) return;
    let outcome: SwapStatus['state'] | null = null;
    try {
      const provider = await evmProviderFor(chainKey);
      const status = useLiveStore.getState().swapStatus;
      // Its answer was lost: ask the node what became of it (evmSend.ts) before looking for a receipt.
      const fate = provider && status?.unsure ? await settleUnansweredEvmSend(provider, status.from, txid) : null;
      if (fate === 'not-sent') outcome = 'failed';
      else if (provider && fate !== 'unknown') {
        const [answer] = await provider.rpc.batch([{ method: 'eth_getTransactionReceipt', params: [txid] }]);
        const receipt = answer && answer.ok && answer.result && typeof answer.result === 'object' ? (answer.result as { status?: unknown }) : null;
        if (receipt) outcome = receipt.status === '0x0' ? 'failed' : 'confirmed';
        // The node's word, or a receipt, says it was sent.
        if (status?.unsure && (receipt || fate === 'sent')) {
          useLiveStore.setState((s) => (s.swapStatus?.txid === txid ? { swapStatus: { ...s.swapStatus, unsure: false } } : {}));
        }
      }
    } catch {
      // An unreachable node is not a reason to stop watching.
    }
    if (outcome) settle(outcome);
    else if (Date.now() - startedAt >= SWAP_FOLLOW_MAX_MS) settle('late');
    else setTimeout(() => void tick(), SWAP_FOLLOW_POLL_MS);
  };
  setTimeout(() => void tick(), SWAP_FOLLOW_POLL_MS);
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  // A transaction the hosted approval screen broadcast for a website.
  window.addEventListener('satorigo:evm-broadcast', (event) => {
    const detail = (event as CustomEvent<{ chainKey?: unknown; txid?: unknown }>).detail;
    if (detail && typeof detail.chainKey === 'string' && typeof detail.txid === 'string') {
      followEvmBroadcast(detail.chainKey, detail.txid);
    }
  });
  window.addEventListener('pagehide', () => {
    void useLiveStore.getState().closeMoneroHost();
  });
}
