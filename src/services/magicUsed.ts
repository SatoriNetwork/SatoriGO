// Where else Magic's wallets were used. The move (magicImport.ts) makes each of them an Evrmore and a
// Ravencoin wallet, opens the first and shows no other's amounts, so a person is not told of coins in
// another. Kept for each such wallet: its id, its chain, the addresses Magic's coins may be at, never a
// word or a key, and whether the servers have told of history at one of them.
//
// Each Evrmore wallet of words has a second entry besides, of chain 'base': its words' Base address, for
// the SATORI that lies on Base for their Evrmore addresses (home's other line, MagicSatoriLine.tsx).

import { EVRMORE_MAINNET, RAVENCOIN_MAINNET, type ChainId, type ChainNetwork } from './chain/chainParams';
import { createElectrumClient } from './chain/electrumClient';
import { loadEvmModules } from './chain/engine';
import { ElectrumWalletDataProvider, hasHistory } from './chain/electrumProvider';
import { deriveAddress, mnemonicToSeed } from './chain/keys';
import type { WalletSummary } from './chain/liveWallet';
import { applyStoredElectrumServers } from './chain/network';
import { getStorage, type KeyValueStorage } from './storage';
import { evmProviderFor } from '../store/evmBalances';
import { liveService } from '../store/liveStore';
import { askSatoriAllotments } from '../store/satoriAllotments';
import { writeQueue } from '../store/writeAndFollow';

const RECORD_KEY = 'magicUsed';
/** In the order they are told of. */
const CHAINS = [EVRMORE_MAINNET, RAVENCOIN_MAINNET];

interface Entry {
  id: string;
  chain: ChainId | 'base';
  addresses: string[];
  /** Something is there: not asked again. */
  found?: true;
}

async function read(storage: KeyValueStorage = getStorage()): Promise<Entry[]> {
  const entries = await storage.get<Entry[]>(RECORD_KEY);
  return Array.isArray(entries) ? entries : [];
}

const inTurn = writeQueue();

/** One change at a time, each to the record as it is then: answers come in together, and a wallet taken
 *  off while a server was being asked stays off. Nothing is written where nothing changes. */
function change(edit: (entries: Entry[]) => Entry[], storage: KeyValueStorage = getStorage()): Promise<void> {
  return inTurn(async () => {
    const entries = await read(storage);
    const next = edit(entries);
    if (next.length === entries.length && next.every((e, i) => e === entries[i])) return;
    await storage.set(RECORD_KEY, next);
  });
}

/** The words' first account on Base; null in a build without that engine. */
async function baseAddressOf(seed: Uint8Array): Promise<string | null> {
  const evm = await loadEvmModules();
  if (!evm) return null;
  const { address, privateKey } = evm.deriveEvmKey(seed, 0);
  privateKey.fill(0);
  return address;
}

/** `address` is the wallet's first. Of its `words`, Magic could leave a send's change on a wallet that
 *  never received: the first change address. On Ravencoin it had coins at Bitcoin's coin type too. An
 *  Evrmore wallet of words has a second entry, of the words' Base address. Kept in `storage`, the one the
 *  wallet is in. */
export async function recordMagicUsed(storage: KeyValueStorage, id: string, network: ChainNetwork, address: string, words?: string): Promise<void> {
  const addresses = [address];
  const kept: Entry[] = [{ id, chain: network.chainId, addresses }];
  if (words) {
    const seed = await mnemonicToSeed(words);
    const first = (chain: 0 | 1, legacy: boolean) => deriveAddress(seed, network, 0, chain, 0, legacy).address;
    if (network === RAVENCOIN_MAINNET) addresses.push(first(0, true), first(1, false), first(1, true));
    else {
      addresses.push(first(1, false));
      const base = await baseAddressOf(seed);
      if (base) kept.push({ id, chain: 'base', addresses: [base] });
    }
  }
  // A move run again comes to the same wallet: it is kept once, as it was.
  await change((entries) => (entries.some((e) => e.id === id) ? entries : [...entries, ...kept]), storage);
}

/** The lines a run on another store made (magicWayBack.ts), added to the app's own: those of the wallets
 *  in `ids`, each under the id it has here. */
export async function addMagicUsed(from: KeyValueStorage, ids: Map<string, string>): Promise<void> {
  const made = (await read(from)).flatMap((e) => (ids.has(e.id) ? [{ ...e, id: ids.get(e.id)! }] : []));
  if (made.length > 0) await change((entries) => [...entries, ...made]);
}

/** Asks one chain's servers, the ones the wallet asks when opened there, about its wallets of `open`. */
async function ask(network: ChainNetwork, open: Entry[]): Promise<void> {
  const entries = open.filter((e) => e.chain === network.chainId);
  if (entries.length === 0) return;
  // The person's own list of servers, which the app loads only for the chain in use.
  await applyStoredElectrumServers(network.chainId);
  const client = createElectrumClient(undefined, { chainId: network.chainId });
  const provider = new ElectrumWalletDataProvider(client, { network });
  await Promise.allSettled(
    entries.map(async ({ id, addresses }) => {
      const answers = await Promise.allSettled(addresses.map((address) => hasHistory(() => provider.getAddressHistory(address))));
      if (answers.some((a) => a.status === 'fulfilled' && a.value)) {
        await change((all) => all.map((e) => (e.id === id && e.chain === network.chainId ? { ...e, found: true } : e)));
      } else if (answers.every((a) => a.status === 'fulfilled')) {
        await change((all) => all.filter((e) => e.id !== id || e.chain !== network.chainId));
      }
    }),
  );
  client.close();
}

/** A wallet that is not among `there`, the ids of the app's, goes off the record, its 'base' line too. */
export const keepMagicUsedOf = (there: Set<string>) => change((entries) => entries.filter((e) => there.has(e.id)));

/** Asks about each wallet not yet known to hold something, by its addresses alone. One no longer in the
 *  app (removed, or all of it reset) goes off the record unasked. Never throws: what was not answered or
 *  written is asked again by a later call. */
export async function lookUpMagicUsed(): Promise<void> {
  try {
    const kept = await read();
    if (kept.length === 0) return;
    // The service's own list: the screen's copy of it can be empty for a moment.
    const there = new Set((await liveService().listWallets()).map((w) => w.id));
    await keepMagicUsedOf(there);
    const open = kept.filter((e) => !e.found && there.has(e.id));
    await Promise.allSettled(CHAINS.map((network) => ask(network, open)));
  } catch {
    // Nothing is told of it.
  }
}

/** The person has opened it. */
export async function forgetMagicUsed(id: string): Promise<void> {
  await change((entries) => entries.filter((e) => e.id !== id || e.chain === 'base')).catch(() => undefined);
}

/** Those of `wallets` where something is there, Evrmore's first. */
export async function magicUsedFound(wallets: WalletSummary[]): Promise<WalletSummary[]> {
  const entries = await read().catch(() => []);
  return CHAINS.flatMap(({ chainId }) =>
    wallets.filter((w) => entries.some((e) => e.found && e.id === w.id && e.chain === chainId)),
  );
}

// --- SATORI on Base for the words' Evrmore addresses -------------------------

/** Words are one and the same wherever their Base account 0 is, which names its seed group. */
const sameWords = (e: Entry, group: string) => e.addresses[0].toLowerCase() === group.toLowerCase();

export interface MagicSatori {
  /** The words' Base address. */
  base: string;
  /** SATORI was seen on one of their Evrmore addresses. */
  found: boolean;
}

/** What is kept for `wallet`: an Evrmore wallet of words that the move made, or a Base account of the
 *  same words. Null for anybody else. Read after whatever is being written. */
export async function magicSatoriOf(wallet: { id: string; seedGroup?: string }): Promise<MagicSatori | null> {
  const entry = (await inTurn(() => read()).catch(() => [])).find(
    (e) => e.chain === 'base' && (e.id === wallet.id || (!!wallet.seedGroup && sameWords(e, wallet.seedGroup))),
  );
  return entry ? { base: entry.addresses[0], found: !!entry.found } : null;
}

/** Is SATORI there for the words of the open Evrmore wallet `id`? The addresses Rewards asks, one request
 *  for fifty of them, asked once. Found, it is kept and not asked again. Every address read and empty,
 *  the entry goes, unless a wallet of the words still owes its scan: then not every address is known.
 *  Anything else is asked by a later call. Never throws, and a lock or another wallet in the middle
 *  ends it. */
export async function lookUpMagicSatori(id: string): Promise<void> {
  try {
    if (!(await read()).some((e) => e.id === id && e.chain === 'base' && !e.found)) return;
    const svc = liveService();
    const left = () => !svc.isUnlocked() || svc.activeWalletId() !== id;
    if (left()) return;
    const { keys, unscanned } = await svc.satoriEvrKeyAddresses({ onCoins: true });
    const provider = await evmProviderFor('base');
    if (!provider || keys.length === 0 || left()) return;
    const answered = [...(await askSatoriAllotments(provider, keys)).values()];
    if (left()) return;
    if (answered.some((a) => a.outcome === 'something')) {
      await change((all) => all.map((e) => (e.id === id && e.chain === 'base' ? { ...e, found: true } : e)));
    } else if (unscanned.length === 0 && answered.length === keys.length && answered.every((a) => a.outcome === 'nothing')) {
      await change((all) => all.filter((e) => e.id !== id || e.chain !== 'base'));
    }
  } catch {
    // Nothing is told of it.
  }
}

/** What Rewards read on an account of the words of seed group `group`. 'shown': the person has seen how
 *  much is there, and home says nothing more of it. 'empty' (every address read): what was found before
 *  is gone. One not found yet stays, as that read may come before the scan. Neither is said while a
 *  wallet of the words owes its scan (SatoriOnEvrmore): nobody would tell of what the scan finds. */
export async function magicSatoriRead(group: string, what: 'shown' | 'empty'): Promise<void> {
  await change((all) =>
    all.filter((e) => e.chain !== 'base' || !sameWords(e, group) || (what === 'empty' && !e.found)),
  ).catch(() => undefined);
}
