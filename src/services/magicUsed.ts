// Where else Magic's wallets were used. The move (magicImport.ts) makes each of them an Evrmore and a
// Ravencoin wallet, opens the first and shows no other's amounts, so a person is not told of coins in
// another. Kept for each such wallet: its id, its chain, the addresses Magic's coins may be at, never a
// word or a key, and whether the servers have told of history at one of them.

import { EVRMORE_MAINNET, RAVENCOIN_MAINNET, type ChainId, type ChainNetwork } from './chain/chainParams';
import { createElectrumClient } from './chain/electrumClient';
import { ElectrumWalletDataProvider, hasHistory } from './chain/electrumProvider';
import { deriveAddress, mnemonicToSeed } from './chain/keys';
import type { WalletSummary } from './chain/liveWallet';
import { applyStoredElectrumServers } from './chain/network';
import { getStorage } from './storage';
import { liveService } from '../store/liveStore';

const RECORD_KEY = 'magicUsed';
/** In the order they are told of. */
const CHAINS = [EVRMORE_MAINNET, RAVENCOIN_MAINNET];

interface Entry {
  id: string;
  chain: ChainId;
  addresses: string[];
  /** Something is there: not asked again. */
  found?: true;
}

async function read(): Promise<Entry[]> {
  const entries = await getStorage().get<Entry[]>(RECORD_KEY);
  return Array.isArray(entries) ? entries : [];
}

let writing: Promise<unknown> = Promise.resolve();

/** One change at a time, each to the record as it is then: answers come in together, and a wallet taken
 *  off while a server was being asked stays off. Nothing is written where nothing changes. */
function change(edit: (entries: Entry[]) => Entry[]): Promise<void> {
  const written = writing.then(async () => {
    const entries = await read();
    const next = edit(entries);
    if (next.length === entries.length && next.every((e, i) => e === entries[i])) return;
    await getStorage().set(RECORD_KEY, next);
  });
  writing = written.catch(() => undefined);
  return written;
}

/** `address` is the wallet's first. Of its `words`, Magic could leave a send's change on a wallet that
 *  never received: the first change address. On Ravencoin it had coins at Bitcoin's coin type too. */
export async function recordMagicUsed(id: string, network: ChainNetwork, address: string, words?: string): Promise<void> {
  const addresses = [address];
  if (words) {
    const seed = await mnemonicToSeed(words);
    const first = (chain: 0 | 1, legacy: boolean) => deriveAddress(seed, network, 0, chain, 0, legacy).address;
    if (network === RAVENCOIN_MAINNET) addresses.push(first(0, true), first(1, false), first(1, true));
    else addresses.push(first(1, false));
  }
  // A move run again comes to the same wallet: it is kept once, as it was.
  await change((entries) => (entries.some((e) => e.id === id) ? entries : [...entries, { id, chain: network.chainId, addresses }]));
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
        await change((all) => all.map((e) => (e.id === id ? { ...e, found: true } : e)));
      } else if (answers.every((a) => a.status === 'fulfilled')) {
        await change((all) => all.filter((e) => e.id !== id));
      }
    }),
  );
  client.close();
}

/** Asks about each wallet not yet known to hold something, by its addresses alone. One no longer in the
 *  app (removed, or all of it reset) goes off the record unasked. Never throws: what was not answered or
 *  written is asked again by a later call. */
export async function lookUpMagicUsed(): Promise<void> {
  try {
    const kept = await read();
    if (kept.length === 0) return;
    // The service's own list: the screen's copy of it can be empty for a moment.
    const there = new Set((await liveService().listWallets()).map((w) => w.id));
    await change((entries) => entries.filter((e) => there.has(e.id)));
    const open = kept.filter((e) => !e.found && there.has(e.id));
    await Promise.allSettled(CHAINS.map((network) => ask(network, open)));
  } catch {
    // Nothing is told of it.
  }
}

/** The person has opened it. */
export async function forgetMagicUsed(id: string): Promise<void> {
  await change((entries) => entries.filter((e) => e.id !== id)).catch(() => undefined);
}

/** Those of `wallets` where something is there, Evrmore's first. */
export async function magicUsedFound(wallets: WalletSummary[]): Promise<WalletSummary[]> {
  const entries = await read().catch(() => []);
  return CHAINS.flatMap(({ chainId }) =>
    wallets.filter((w) => entries.some((e) => e.found && e.id === w.id && e.chain === chainId)),
  );
}
