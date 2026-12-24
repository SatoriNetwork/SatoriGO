// The open app's side of the alerts: it tells the shell what to watch and what
// it has shown the person. Not part of the folder's index: the page with no
// screen loads that, and must not get the store.

import { nativeAlerts } from '#platform-native';
import type { NativeAlerts } from '../../platform/types';
import { ElectrumWalletDataProvider } from '../chain/electrumProvider';
import type { WatchedAddresses } from '../chain/watchedAddresses';
import { loadEvmModules } from '../chain/engine';
import { electrumServersStorageKey } from '../chain/network';
import { getStorage } from '../storage';
import { evmChainKeyOf, loadEvmChainInfos } from '../../store/evmChains';
import { activeEvmChain, hiddenKey, liveService, pinnedKey, useLiveStore, walletEvmTokens } from '../../store/liveStore';
import { listKey as safeListKey, readRows, type Kept as SafeKept } from '../../store/safeList';
import { keptKey as safePaymentsKey, sameAddress, type Kept as SafePaymentKept } from '../../store/safePayments';
import { channelsOf } from './channels';
import { groupsOf } from './groups';
import type { Shown } from './rule';
import { liveServers } from './run';
import { buildWatch, utxoAddresses, type AccountKind, type SafeSource, type Watch, type WatchAccount, type WatchSources } from './watch';

type State = ReturnType<typeof useLiveStore.getState>;
type Wallet = State['wallets'][number];

/** What of Home is in front: its tab, or null on any other screen. */
export type InFront = 'assets' | 'network' | 'activity' | null;

const list = async (key: string): Promise<string[]> => {
  const v = await getStorage().get<unknown>(key);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
};

/** Per EVM wallet, the shared wallets (Safe) its address owns, of those the
 *  person added and has not taken off the list: one that only Safe's service
 *  named is never watched, as anyone can make one that names this address.
 *  With each, the payments that wait for nothing more from it: those it signed
 *  on this phone, and those sent from here, whose rows keep no signature of
 *  the sender's. Safe's service may have neither. */
async function safesOf(wallets: WatchSources['wallets'], chains: readonly string[]): Promise<Record<string, SafeSource[]>> {
  const safes: Record<string, SafeSource[]> = {};
  const owners = wallets.filter((w) => w.family === 'evm' && w.address);
  const evm = owners.length ? await loadEvmModules() : null;
  if (!evm) return safes;
  for (const chain of chains.filter((key) => evm.SAFE_CHAINS[key])) {
    for (const safe of await readRows<SafeKept>(safeListKey(chain))) {
      if (!safe.added || safe.hidden || typeof safe.address !== 'string' || !Array.isArray(safe.owners)) continue;
      const theirs = owners.filter((w) => safe.owners.some((o) => sameAddress(o, w.address!)));
      if (theirs.length === 0) continue;
      const ref = { chainKey: chain, safe: safe.address };
      const payments = (await readRows<SafePaymentKept>(safePaymentsKey({ chainKey: chain, address: safe.address }))).flatMap((row) => {
        const read = typeof row.share === 'string' ? evm.readSafeShare(row.share, ref) : null;
        return read?.ok ? [{ hash: read.hash, signatures: read.signatures, sent: !!row.sending }] : [];
      });
      for (const w of theirs) {
        const answered = payments.filter((p) => p.sent || evm.verifiedSignatures(p.hash, p.signatures, [w.address!]).length).map((p) => p.hash);
        (safes[w.id] ??= []).push({ chain, address: safe.address, name: safe.name, answered });
      }
    }
  }
  return safes;
}

/** Of each coin wallet, by wallet and chain: what the wallet service last gave of
 *  its addresses this run of the app (watchedAddresses), and when it may be asked
 *  again: never where that was the whole, else after `again` or once the app is at
 *  another `screen`. */
const walked = new Map<string, { found: WatchedAddresses | null; again: number; screen: string }>();
/** How long a wallet not worked out whole is left while the app stays where it is. */
const AGAIN_MS = 5 * 60_000;
const coinKey = (w: Wallet) => `${w.id}:${w.network}`;
/** What decides whether a wallet opens with nothing asked: locked or not, and which wallet is open. */
const screenOf = (s: State) => `${s.phase}:${s.activeWalletId}`;

let walking = false;

/** Works out every address of the coin wallets that open with nothing asked, one
 *  wallet at a time and only while the switch is on, and has the watch written
 *  again with what each brings. */
async function walkWallets(alerts: NativeAlerts): Promise<void> {
  if (walking) return;
  walking = true;
  try {
    for (;;) {
      const s = useLiveStore.getState();
      const wallet = s.wallets.find((w) => {
        if ((w.family ?? 'utxo') !== 'utxo' || w.kind !== 'seed') return false;
        const had = walked.get(coinKey(w));
        return !had || (had.again !== Infinity && (had.screen !== screenOf(s) || Date.now() >= had.again));
      });
      if (!wallet) return;
      const { on, allowed } = await alerts.status();
      if (!on || !allowed) return;
      // The person's own servers, reached as the check reaches them.
      const servers = await list(electrumServersStorageKey(wallet.network));
      const got = await liveService()
        .watchedAddresses(wallet.id, () => liveServers.electrum({ chain: wallet.network, servers }))
        .catch(() => null);
      walked.set(coinKey(wallet), {
        // Less than the time before drops nothing: the watch keeps what it was last written with.
        found: got ?? walked.get(coinKey(wallet))?.found ?? null,
        again: got?.complete ? Infinity : Date.now() + AGAIN_MS,
        screen: screenOf(s),
      });
      if (got) void writeWatch();
    }
  } catch {
    // The shell or the storage gave no answer: the next write starts it again.
  } finally {
    walking = false;
  }
}

async function sources(s: State, kept: string | null): Promise<WatchSources> {
  // The list the app itself shows: the sealed record of the wallets is not opened.
  const wallets = s.wallets;
  const hiddenChains = new Set(s.hiddenChains.map(evmChainKeyOf));
  // The chains are asked of their own list: the store's copy of it lands by itself, at times after the wallets.
  const evmChains = (await loadEvmChainInfos()).map((c) => c.key).filter((key) => !hiddenChains.has(key));
  const src: WatchSources = { wallets, hideBalances: s.hideBalances, evmChains, servers: {}, pinned: {}, hidden: {}, evmTokens: {} };
  // A shared wallet's list that cannot be read costs its accounts, never the rest of the watch.
  src.safes = await safesOf(wallets, evmChains).catch(() => ({}));

  // Every address of the open wallet. The store names a wallet and lists
  // addresses in two steps, so a list counts only when it begins with that
  // wallet's own first address.
  const open = wallets.find((w) => w.id === s.activeWalletId);
  if (open?.address && s.addresses[0]?.address === open.address) {
    const addresses = s.addresses.map((a) => a.address);
    const provider = liveService().getProvider();
    const rewardScripthashes = provider instanceof ElectrumWalletDataProvider ? addresses.flatMap((a) => provider.extraScripthashes(a)) : [];
    src.opened = { [open.id]: { addresses, rewardScripthashes } };
  }
  // And every address worked out so far, of the open wallet and the others.
  for (const w of wallets) {
    const more = walked.get(coinKey(w))?.found;
    if (!more) continue;
    const listed = src.opened?.[w.id];
    (src.opened ??= {})[w.id] = {
      addresses: [...(listed?.addresses ?? []), ...more.addresses],
      rewardScripthashes: [...(listed?.rewardScripthashes ?? []), ...more.rewardScripthashes],
    };
  }

  // The rest as it is stored, each list under its own wallet or chain.
  await Promise.all(
    wallets.map(async (w) => {
      const family = w.family ?? 'utxo';
      src.pinned![w.id] = await list(pinnedKey(w.id));
      src.hidden![w.id] = await list(hiddenKey(w.id));
      if (family === 'utxo') src.servers![w.network] = await list(electrumServersStorageKey(w.network));
      if (family === 'evm') {
        const tokens = await Promise.all(evmChains.map(async (key) => [key, await walletEvmTokens(w.id, key)] as const));
        src.evmTokens![w.id] = Object.fromEntries(tokens);
      }
    }),
  );

  try {
    if (kept) src.previous = JSON.parse(kept) as Watch;
  } catch {
    // Not a watch: nothing is kept of it.
  }
  // After the open wallet's addresses and those kept from before: a key is known by them.
  src.groups = await groupsOf(wallets, (w) => utxoAddresses(src, w)).catch(() => ({}));
  Object.assign(src, await channelsOf(wallets, (w) => utxoAddresses(src, w)).catch(() => ({})));
  return src;
}

async function write(): Promise<void> {
  const alerts = nativeAlerts;
  if (!alerts) return;
  try {
    const kept = await alerts.watching();
    const s = useLiveStore.getState();
    // Nothing is written before all it is built from has been loaded: an
    // account that leaves the watch for a moment loses what the shell kept of
    // it. The start loads the settings and the wallets before it ends, and an
    // empty list of wallets is believed only where the app says there is none
    // (it may not have been read). The rest is read where it is kept (sources).
    if (s.phase === 'boot' || (s.wallets.length === 0 && (s.phase !== 'onboarding' || s.error))) return;
    const watch = buildWatch(await sources(s, kept));
    const json = JSON.stringify(watch);
    if (json !== kept) await alerts.watch(json, watch.accounts.map((a) => a.key));
    // Not waited for: this write holds what is known, and the rest is written as it is worked out.
    void walkWallets(alerts);
  } catch {
    // The shell or the storage gave no answer: the next change writes it.
  }
}

let last: Promise<void> = Promise.resolve();
let waiting: Promise<void> | null = null;

/** Writes what the check is to look at, where it differs from what the shell
 *  keeps. One at a time: calls that come while a write waits its turn share
 *  it, and one that comes after it began is written after it. */
export function writeWatch(): Promise<void> {
  waiting ??= last.then(() => {
    waiting = null;
    return write();
  });
  return (last = waiting);
}

/** Payments noted of one account. */
const SHOWN_MAX = 200;

const sameSymbol = (a: string | undefined, b: string) => a?.toUpperCase() === b.toUpperCase();

/** The block each balance row was read at. An answer that could not ask about
 *  every token keeps the rows it missed, the same objects, at their last
 *  figure and sets its new block beside them: a row counts only at the block
 *  it came with. */
const readAt = new WeakMap<object, number>();

function noteRead(s: State, prev: State): void {
  if (!s.network || s.network === prev.network) return;
  const before = new Set<object>(prev.assets);
  for (const row of s.assets) if (!before.has(row)) readAt.set(row, s.network.blockHeight);
}

/** The open wallet's screens are before the person: unlocked, not switching, and the app not behind another
 *  (Android keeps the page running there). */
const inSight = (s: State) => s.phase === 'ready' && s.syncing !== 'switching' && typeof document !== 'undefined' && document.visibilityState === 'visible';

/** Ids noted this run of the app, by account: the shell keeps one record an account, the last written. */
const sawn = new Map<string, string[]>();

/** News of a shared wallet or of a payment channel that a screen has just drawn (`ids` as the check knows them):
 *  noted, so as not to be told, for the accounts of `kind` of the open wallet that `of` takes. */
export async function sawNews(kind: AccountKind, ids: readonly string[], of: (account: WatchAccount) => boolean = () => true): Promise<void> {
  const alerts = nativeAlerts;
  const s = useLiveStore.getState();
  if (!alerts || !ids.length || !inSight(s)) return;
  try {
    const kept = await alerts.watching();
    if (!kept) return;
    const accounts = (JSON.parse(kept) as Watch).accounts.filter((a) => a.walletId === s.activeWalletId && a.kind === kind && of(a));
    for (const { key } of accounts) {
      const all = [...new Set([...(sawn.get(key) ?? []), ...ids])].slice(-SHOWN_MAX);
      sawn.set(key, all);
      await alerts.shown(key, JSON.stringify({ txids: all }));
    }
  } catch {
    // Not noted: it is told.
  }
}

/** What is in front of the person of the open wallet, and the account it is of. */
function shownNow(s: State, front: InFront): { key: string; shown: Shown } | null {
  if (!inSight(s)) return null;
  const wallet = s.wallets.find((w) => w.id === s.activeWalletId);
  if (!wallet) return null;
  // Balances are on the Assets tab, and are dots while hidden. The list of
  // payments is on Activity; a payment not listed in front was still seen in
  // a balance that is.
  const balances = front === 'assets' && !s.hideBalances;
  const payments = front === 'activity' || balances;
  const family = wallet.family ?? 'utxo';

  if (family === 'utxo' || family === 'zcash' || family === 'neb') {
    if (!payments) return null;
    const height = (t: State['txs'][number]) => (t.status === 'pending' || !t.blockHeight ? Number.MAX_SAFE_INTEGER : t.blockHeight);
    const rows = s.txs.filter((t) => t.direction === 'in').sort((a, b) => height(b) - height(a));
    const txids = [...new Set(rows.map((t) => t.txid))].slice(0, SHOWN_MAX);
    return txids.length ? { key: `${wallet.id}:${wallet.network}`, shown: { txids } } : null;
  }

  // Balances count only as a live answer: until the first one after a wallet
  // or chain is opened, the screen shows a copy kept from before.
  if (!balances || s.offline || s.lastSyncAt === null || s.network?.state !== 'connected' || !(s.network.blockHeight > 0)) return null;
  if (family === 'evm') {
    const chain = activeEvmChain(s);
    if (!chain) return null;
    // A row is named by its symbol and the check knows a token by its
    // contract: a symbol counts only when one contract of the wallet has it.
    const tokens = new Map(
      [...chain.defaultTokens, ...s.evmTokens.tracked, ...s.evmTokens.discovered.filter((t) => t.trusted === true)].map((t) => [t.address.toLowerCase(), t.symbol]),
    );
    const shown: Shown = { block: s.network.blockHeight, balances: [] };
    for (const row of s.assets) {
      if (readAt.get(row) !== s.network.blockHeight) continue;
      const contracts = [...tokens].filter(([, symbol]) => sameSymbol(symbol, row.name)).map(([address]) => address);
      if (row.isNative) shown.balances!.push({ asset: '', base: row.amountBase.toString() });
      else if (contracts.length === 1) shown.balances!.push({ asset: contracts[0], base: row.amountBase.toString() });
    }
    return shown.balances!.length ? { key: `${wallet.id}:${chain.key}`, shown } : null;
  }
  if (family === 'substrate') {
    const account = s.tao.account;
    if (!account || !(account.finalizedNumber > 0)) return null;
    // Free and reserved, as the check counts it.
    const base = account.info ? account.info.free + account.info.reserved : 0n;
    return { key: `${wallet.id}:${wallet.network}`, shown: { block: account.finalizedNumber, balances: [{ asset: '', base: base.toString() }] } };
  }
  // Monero is not watched.
  return null;
}

let front: InFront = null;
let look = () => {};

/** LiveApp says which screen is in front. */
export function inFront(screen: InFront): void {
  front = screen;
  look();
}

const WATCHED = ['wallets', 'activeWalletId', 'addresses', 'phase', 'hideBalances', 'hiddenChains', 'electrumServers', 'pinnedAssets', 'hiddenAssets', 'evmTokens'] as const;
const SHOWN = ['phase', 'syncing', 'wallets', 'activeWalletId', 'txs', 'assets', 'network', 'lastSyncAt', 'offline', 'tao', 'hideBalances', 'evm', 'evmTokens'] as const;

/** Joins the open app to the check for as long as LiveApp is there: the watch
 *  is written when what it is built from changes and when the app leaves the
 *  front, which takes in the rows no store tells of (shared wallets), and what
 *  the person is shown of the open wallet is noted, each account's only when it
 *  differs from the last one written. */
export function joinAlerts(): () => void {
  const alerts = nativeAlerts;
  if (!alerts) return () => {};
  const written = new Map<string, string>();
  look = () => {
    const now = shownNow(useLiveStore.getState(), front);
    if (!now) return;
    const json = JSON.stringify(now.shown);
    if (written.get(now.key) === json) return;
    written.set(now.key, json);
    alerts.shown(now.key, json).catch(() => written.delete(now.key));
  };
  const left = () => {
    if (document.visibilityState === 'hidden') void writeWatch();
  };
  document.addEventListener('visibilitychange', left);
  void writeWatch();
  look();
  const leave = useLiveStore.subscribe((s, prev) => {
    noteRead(s, prev);
    if (WATCHED.some((k) => s[k] !== prev[k])) void writeWatch();
    if (SHOWN.some((k) => s[k] !== prev[k])) look();
  });
  return () => {
    document.removeEventListener('visibilitychange', left);
    leave();
    look = () => {};
  };
}
