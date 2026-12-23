// Which entries are of the same words, said by the words themselves. `seedId` is the BIP32 identifier
// of a seed (the words with their passphrase), a hash of its master PUBLIC key, on every entry whose
// vault holds a BIP39 phrase. Not a secret, but it ties wallets together: it goes to no web page, no
// gateway and no log.

import { HDKey } from '@scure/bip32';
import { bytesToHex } from '@noble/hashes/utils';
import { walletFamily } from './engine';
import { mnemonicToSeed, validateMnemonic } from './keys';
import type { WalletEntry } from './liveWallet';

/** The id of the seed in hand. */
export function seedIdOf(seed: Uint8Array): string {
  const master = HDKey.fromMasterSeed(seed);
  try {
    return bytesToHex(master.identifier!);
  } finally {
    master.wipePrivateData();
  }
}

/** The id of the words, or undefined where they are no BIP39 phrase (a single key, a Monero wallet's
 *  25 words) or it cannot be worked out. Never throws: an unlock asks. */
export async function seedIdOfWords(words: { mnemonic: string; passphrase: string }): Promise<string | undefined> {
  try {
    if (!validateMnemonic(words.mnemonic)) return undefined;
    const seed = await mnemonicToSeed(words.mnemonic, words.passphrase);
    try {
      return seedIdOf(seed);
    } finally {
      seed.fill(0);
    }
  } catch {
    return undefined;
  }
}

/** Does this entry want an id and lack it, by what is public of it? A single key has no words, and a
 *  Monero wallet of 25 words no BIP39 phrase (one stored before its source was recorded is read by
 *  its seed group, as its summary is). */
export function lacksSeedId(w: WalletEntry): boolean {
  if (w.seedId || (w.kind ?? 'seed') !== 'seed') return false;
  return walletFamily(w) !== 'monero' || (w.moneroKeySource ?? (w.seedGroup ? 'phrase' : 'words')) === 'phrase';
}

/** Entries whose vaults have the same bytes hold one secret. A seed group's name alone is no proof. */
const record = (w: WalletEntry) => `${w.vault.iv} ${w.vault.ciphertext}`;

/** The ids for the entries that lack one, by wallet id: from a copy of the entry's record that has
 *  it, else by `open`, once for each record. No entry is marked as done: each is judged by whether it
 *  has an id, so one that lost it, or was added without it, gets it the next time. `open` answers null
 *  where the entry cannot be opened with nothing asked, which costs nothing; a record it did open, or
 *  try to, and got no id from goes into `failed`, and is not opened again while the caller keeps that.
 *  Empty where no entry lacks one, and where `stopped`. */
export async function findSeedIds(
  wallets: WalletEntry[],
  open: (w: WalletEntry) => Promise<string | null | undefined>,
  stopped: () => boolean,
  failed: Set<string>,
): Promise<Map<string, string>> {
  const lacking = wallets.filter(lacksSeedId);
  if (lacking.length === 0) return new Map();
  const byRecord = new Map<string, string>();
  for (const w of wallets) if (w.seedId) byRecord.set(record(w), w.seedId);
  for (const w of lacking) {
    if (stopped()) break;
    const at = record(w);
    if (byRecord.has(at) || failed.has(at)) continue;
    const id = await open(w).catch(() => undefined);
    if (id) byRecord.set(at, id);
    else if (id === undefined && !stopped()) failed.add(at);
  }
  const found = new Map<string, string>();
  for (const w of stopped() ? [] : lacking) {
    const id = byRecord.get(record(w));
    if (id) found.set(w.id, id);
  }
  return found;
}

/** Writes the ids found onto the entries that still lack them. False where that changed nothing. */
export function putSeedIds(wallets: WalletEntry[], found: Map<string, string>): boolean {
  let changed = false;
  for (const w of wallets) {
    const id = lacksSeedId(w) ? found.get(w.id) : undefined;
    if (id) {
      w.seedId = id;
      changed = true;
    }
  }
  return changed;
}
