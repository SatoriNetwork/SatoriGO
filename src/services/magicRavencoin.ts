// What Magic left on Ravencoin. The move (magicImport.ts) makes each of Magic's wallets its Ravencoin
// wallet, and home lists the chain in use alone, so a person on Evrmore is not told of coins there. Kept
// for each such wallet: its id, the addresses Magic's coins may be at, never a word or a key, and
// whether the servers have told of history at one of them.

import { RAVENCOIN_MAINNET } from './chain/chainParams';
import { createElectrumClient } from './chain/electrumClient';
import { AddressHistoryRefusedError, ElectrumWalletDataProvider } from './chain/electrumProvider';
import { deriveAddress, mnemonicToSeed } from './chain/keys';
import type { WalletSummary } from './chain/liveWallet';
import { applyStoredElectrumServers } from './chain/network';
import { getStorage } from './storage';

const RECORD_KEY = 'magicRavencoin';

interface Entry {
  id: string;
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
 *  off while a server was being asked stays off. */
function change(edit: (entries: Entry[]) => Entry[]): Promise<void> {
  const written = writing.then(async () => getStorage().set(RECORD_KEY, edit(await read())));
  writing = written.catch(() => undefined);
  return written;
}

/** `address` is the wallet's first. Its `words` had Magic's coins at Bitcoin's coin type too. */
export async function recordMagicRavencoin(id: string, address: string, words?: string): Promise<void> {
  const addresses = [address];
  if (words) addresses.push(deriveAddress(await mnemonicToSeed(words), RAVENCOIN_MAINNET, 0, 0, 0, true).address);
  await change((entries) => [...entries, { id, addresses }]);
}

/** Throws when the server does not say. An address it calls too large to serve has history. */
async function hasHistory(provider: ElectrumWalletDataProvider, address: string): Promise<boolean> {
  try {
    return (await provider.getAddressHistory(address)).length > 0;
  } catch (err) {
    if (err instanceof AddressHistoryRefusedError && err.tooLarge) return true;
    throw err;
  }
}

/** Asks about each wallet not yet known to hold something, by its addresses alone, of the servers the
 *  wallet asks when opened. Never throws: what was not answered or written is asked again by a later call. */
export async function lookUpMagicRavencoin(): Promise<void> {
  try {
    const open = (await read()).filter((e) => !e.found);
    if (open.length === 0) return;
    // The person's own list of servers, which the app loads only for the chain in use.
    await applyStoredElectrumServers(RAVENCOIN_MAINNET.chainId);
    const client = createElectrumClient(undefined, { chainId: RAVENCOIN_MAINNET.chainId });
    const provider = new ElectrumWalletDataProvider(client, { network: RAVENCOIN_MAINNET });
    await Promise.allSettled(
      open.map(async ({ id, addresses }) => {
        const answers = await Promise.allSettled(addresses.map((address) => hasHistory(provider, address)));
        if (answers.some((a) => a.status === 'fulfilled' && a.value)) {
          await change((entries) => entries.map((e) => (e.id === id ? { ...e, found: true } : e)));
        } else if (answers.every((a) => a.status === 'fulfilled')) {
          await change((entries) => entries.filter((e) => e.id !== id));
        }
      }),
    );
    client.close();
  } catch {
    // Nothing is told of it.
  }
}

/** The person has opened it. */
export async function forgetMagicRavencoin(id: string): Promise<void> {
  await change((entries) => entries.filter((e) => e.id !== id)).catch(() => undefined);
}

/** Those of `wallets` where something is there. */
export async function magicRavencoinFound(wallets: WalletSummary[]): Promise<WalletSummary[]> {
  const entries = await read().catch(() => []);
  return wallets.filter((w) => entries.some((e) => e.found && e.id === w.id));
}
