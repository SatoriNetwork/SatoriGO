// Which entries are of the same words or key, said by the words or key themselves. `seedId` is the
// BIP32 identifier of a seed (the words with their passphrase), a hash of its master PUBLIC key, on
// every entry whose vault holds a BIP39 phrase; on an entry of a single key, the same hash of that
// key's public key. Not a secret, but it ties wallets together: it goes to no web page, no gateway and
// no log.

import { HDKey } from '@scure/bip32';
import { bytesToHex } from '@noble/hashes/utils';
import * as secp256k1 from '@noble/secp256k1';
import { walletFamily, type loadEvmModules } from './engine';
import { deriveAddress, hash160, mnemonicToSeed, parsePrivateKey, privateKeyToDerived, validateMnemonic } from './keys';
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

/** The id of a single key: hash160 of its public key, compressed whatever the entry holds, as a
 *  seed's is of its master key. A coin key and its EVM entry have one. */
export function seedIdOfKey(privateKey: Uint8Array): string {
  return bytesToHex(hash160(secp256k1.getPublicKey(privateKey, true)));
}

/** What an entry's vault holds, opened: a phrase with its passphrase, or a single key as written. */
export type Held = { words: { mnemonic: string; passphrase: string } } | { key: string };

/** The id of what is held, or undefined where it cannot be worked out. Never throws. */
export async function seedIdOfHeld(held: Held): Promise<string | undefined> {
  if ('words' in held) return seedIdOfWords(held.words);
  try {
    const { privateKey } = parsePrivateKey(held.key);
    try {
      return seedIdOfKey(privateKey);
    } finally {
      privateKey.fill(0);
    }
  } catch {
    return undefined;
  }
}

/** Does this entry want an id and lack it, by what is public of it? A Monero wallet of 25 words has no
 *  BIP39 phrase (one stored before its source was recorded is read by its seed group, as its summary
 *  is). A single key has entries on chains of coins and EVM chains; a NEB key has no other. */
export function lacksSeedId(w: WalletEntry): boolean {
  if (w.seedId) return false;
  const family = walletFamily(w);
  if (w.kind === 'pk') return family === 'utxo' || family === 'evm';
  return family !== 'monero' || (w.moneroKeySource ?? (w.seedGroup ? 'phrase' : 'words')) === 'phrase';
}

/** How an unlock works out the address an entry's words or key would have. */
export interface Derivers {
  net: (network: WalletEntry['network']) => Parameters<typeof deriveAddress>[1];
  evm: () => Promise<NonNullable<Awaited<ReturnType<typeof loadEvmModules>>>>;
}

/** The marks an unlock proves, by entry id: of the entry it opened, and of every other that lacks one
 *  and whose own address the same words or key make (words: a chain of coins at its account, EVM at
 *  its index). Nothing is opened for them, and one whose address says otherwise is left. Never throws,
 *  and keeps no seed. */
export async function marksFromUnlock(
  wallets: WalletEntry[],
  opened: WalletEntry,
  held: Held,
  derive: Derivers,
): Promise<Map<string, string>> {
  const marks = new Map<string, string>();
  const kind = opened.kind ?? 'seed';
  const others = wallets.filter((w) => {
    if (w.id === opened.id || !w.address || (w.kind ?? 'seed') !== kind || !lacksSeedId(w)) return false;
    return walletFamily(w) === 'utxo' || walletFamily(w) === 'evm';
  });
  const own = lacksSeedId(opened);
  if (!own && others.length === 0) return marks;
  let seed: Uint8Array | undefined;
  let key: Uint8Array | undefined;
  try {
    let id: string;
    if ('words' in held) {
      if (!validateMnemonic(held.words.mnemonic)) return marks;
      seed = await mnemonicToSeed(held.words.mnemonic, held.words.passphrase);
      id = seedIdOf(seed);
    } else {
      // A NEB key is of another curve and has no other entry.
      if (walletFamily(opened) === 'neb') return marks;
      key = parsePrivateKey(held.key).privateKey;
      id = seedIdOfKey(key);
    }
    if (own) marks.set(opened.id, id);
    const made = new Map<string, string[]>();
    const addresses = async (w: WalletEntry): Promise<string[]> => {
      if (walletFamily(w) === 'evm') {
        const evm = await derive.evm();
        if (key) return [evm.privateKeyToEvmKey(key).address.toLowerCase()];
        const account = evm.deriveEvmKey(seed!, w.hdIndex ?? 0);
        account.privateKey.fill(0);
        return [account.address.toLowerCase()];
      }
      const net = derive.net(w.network);
      if (key) return [true, false].map((compressed) => privateKeyToDerived(key!, net, compressed).address);
      return [deriveAddress(seed!, net, w.account ?? 0, 0, 0).address];
    };
    for (const w of others) {
      try {
        const evm = walletFamily(w) === 'evm';
        const path = evm ? `evm ${w.hdIndex ?? 0}` : `${w.network} ${w.account ?? 0}`;
        let at = made.get(path);
        if (!at) made.set(path, (at = await addresses(w)));
        if (at.includes(evm ? w.address!.toLowerCase() : w.address!)) marks.set(w.id, id);
      } catch {
        // That one is left to its own unlock.
      }
    }
  } catch {
    // An unlock never fails for a mark.
  } finally {
    seed?.fill(0);
    key?.fill(0);
  }
  return marks;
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
