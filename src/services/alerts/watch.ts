// What the check is told to look at: written by the open app, kept by the shell.
// Addresses and other public data only, field by field: nothing of a stored
// wallet entry is copied that is not named here.

/** `group`: the shared wallets (multisig) that keys of the wallet are in. `safe`: one
 *  on an EVM chain (Safe) that the wallet's address owns. */
export type AccountKind = 'utxo' | 'zcash' | 'evm' | 'neb' | 'tao' | 'group' | 'safe';

export interface WatchToken {
  address: string;
  symbol: string;
  decimals: number;
}

/** What the check needs of the shared wallets a wallet keeps on one chain: public
 *  keys alone, of all of them together. */
export interface WatchGroup {
  /** The wallet's own keys that are in one: a member signs to each of them. */
  myKeys: string[];
  /** The other members. No key of any of the person's wallets is one. */
  members: string[];
}

/** What the check needs of a shared wallet on an EVM chain. Its address is the
 *  account's one address. */
export interface WatchSafe {
  /** The wallet's address: the owner it is watched for. */
  owner: string;
  name?: string;
  /** Ids of the payments signed on this phone, or sent from it: a sending keeps
   *  no signature of the sender's. Safe's service may have neither. */
  answered?: string[];
}

export interface WatchAccount {
  /** One wallet on one chain, or one shared wallet of it: the key its state is
   *  kept under. */
  key: string;
  walletId: string;
  walletName: string;
  kind: AccountKind;
  /** The wallet's chain id; the chain key for EVM. */
  chain: string;
  addresses: string[];
  /** Electrum: the person's own servers, as Settings keeps them. */
  servers?: string[];
  /** Electrum: hashes of the other scripts that pay the account (block rewards
   *  paid to a bare key). */
  rewardScripthashes?: string[];
  /** EVM: the tokens the wallet shows, besides the chain's own defaults. */
  tokens?: WatchToken[];
  /** Electrum: assets the person added, the only ones named in a notice. */
  named?: string[];
  /** Assets the person removed from view: never told. */
  hidden?: string[];
  /** `group` accounts. */
  group?: WatchGroup;
  /** `safe` accounts. */
  safe?: WatchSafe;
}

export interface Watch {
  v: 1;
  hideBalances: boolean;
  accounts: WatchAccount[];
}

/** What is read of a wallet. The app's list names every Zcash address in
 *  zcashWatch; a stored entry keeps the later ones apart. */
interface Entry {
  id: string;
  name: string;
  network: string;
  family?: string;
  address?: string;
  zcashWatch?: readonly string[];
  zcashWatchMore?: readonly string[];
}

/** A shared wallet on an EVM chain (Safe) that a wallet's address owns. */
export interface SafeSource {
  chain: string;
  address: string;
  name?: string;
  answered?: readonly string[];
}

export interface WatchSources {
  /** The app's list of wallets, or the stored entries of it. */
  wallets: readonly Entry[];
  hideBalances: boolean;
  /** The EVM chain keys the person has not hidden. */
  evmChains: readonly string[];
  /** Per wallet id, what only an open wallet knows: every address it lists. */
  opened?: Record<string, { addresses?: readonly string[]; rewardScripthashes?: readonly string[] }>;
  /** Per chain id, the stored server list where the person made one. */
  servers?: Record<string, readonly string[]>;
  pinned?: Record<string, readonly string[]>;
  hidden?: Record<string, readonly string[]>;
  /** Per wallet id and chain key, the store's two token lists. */
  evmTokens?: Record<string, Record<string, { tracked: readonly (WatchToken & { trusted?: boolean })[]; discovered: readonly (WatchToken & { trusted?: boolean })[] }>>;
  /** Per wallet id, the shared wallets on EVM chains to watch for it. */
  safes?: Record<string, readonly SafeSource[]>;
  /** The list written last time: addresses learned from a wallet that was open
   *  then stay while the wallet is there. */
  previous?: Watch;
}

const KINDS: Record<string, AccountKind | undefined> = { utxo: 'utxo', zcash: 'zcash', evm: 'evm', neb: 'neb', substrate: 'tao' };

const unique = (list: readonly (string | undefined)[]) => [...new Set(list.filter((a): a is string => typeof a === 'string' && a !== ''))];

export function buildWatch(src: WatchSources): Watch {
  const before = new Map((src.previous?.accounts ?? []).map((a) => [a.key, a]));
  const accounts: WatchAccount[] = [];
  for (const w of src.wallets) {
    // Monero is not here: it cannot be read without its view key, which stays
    // in the locked store.
    const kind = KINDS[w.family ?? 'utxo'];
    if (!kind) continue;
    for (const chain of kind === 'evm' ? src.evmChains : [w.network]) {
      const key = `${w.id}:${chain}`;
      const opened = src.opened?.[w.id];
      const addresses =
        kind === 'utxo'
          ? unique([w.address, ...(opened?.addresses ?? []), ...(before.get(key)?.addresses ?? [])])
          : kind === 'zcash'
            ? unique([...(w.zcashWatch ?? []), ...(w.zcashWatchMore ?? [])])
            : unique([w.address]);
      if (addresses.length === 0) continue;
      const account: WatchAccount = { key, walletId: w.id, walletName: w.name, kind, chain, addresses };
      if (kind === 'utxo') {
        const servers = src.servers?.[chain];
        if (servers?.length) account.servers = [...servers];
        const rewards = unique([...(opened?.rewardScripthashes ?? []), ...(before.get(key)?.rewardScripthashes ?? [])]);
        if (rewards.length) account.rewardScripthashes = rewards;
        if (src.pinned?.[w.id]?.length) account.named = [...src.pinned[w.id]];
      }
      if (kind === 'evm') {
        const lists = src.evmTokens?.[w.id]?.[chain];
        const shown = [...(lists?.tracked ?? []), ...(lists?.discovered ?? []).filter((t) => t.trusted === true)];
        if (shown.length) account.tokens = shown.map(({ address, symbol, decimals }) => ({ address, symbol, decimals }));
      }
      if (src.hidden?.[w.id]?.length) account.hidden = [...src.hidden[w.id]];
      accounts.push(account);
    }
    for (const { chain, address, name, answered } of src.safes?.[w.id] ?? []) {
      const safe: WatchSafe = { owner: w.address! };
      if (name) safe.name = name;
      if (answered?.length) safe.answered = [...answered];
      const key = `safe:${w.id}:${chain}:${address.toLowerCase()}`;
      accounts.push({ key, walletId: w.id, walletName: w.name, kind: 'safe', chain, addresses: [address], safe });
    }
  }
  return { v: 1, hideBalances: src.hideBalances, accounts: withoutRepeats(accounts) };
}

/** The same key imported twice, or a phrase's first address also imported as a
 *  key, is watched once, so that one payment is one notice. Two owners of one
 *  shared wallet are two: each has its own signature to give. */
function withoutRepeats(accounts: WatchAccount[]): WatchAccount[] {
  const covers = (a: WatchAccount, b: WatchAccount) =>
    a.kind === b.kind && a.chain === b.chain && a.safe?.owner === b.safe?.owner && b.addresses.every((x) => a.addresses.includes(x));
  return accounts.filter((b, i) => !accounts.some((a, j) => j !== i && covers(a, b) && (j < i || !covers(b, a))));
}
