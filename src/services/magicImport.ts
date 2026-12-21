// Magic's keys, moved into the wallet once (the Android app is an update of Magic: its keys are in
// this app's own storage, read by platforms/android/.../MagicKeysPlugin.kt).
//
// planMagicImport says what Magic held and what each key becomes; runMagicImport makes the wallets
// and CHECKS each one: the wallet GO made must show the same first address as Magic's key does, worked
// out here again from the key with code of its own (not the wallet's deriveAddress), or the copy GO
// just made is removed and the key is reported as not moved. Nothing of Magic's is deleted, and a
// key that did not move is never dropped: its words stay in Magic's files.

import { mnemonicToSeedSync, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import { HDKey } from '@scure/bip32';
import { base58check } from '@scure/base';
import { secp256k1 } from '@noble/curves/secp256k1';
import { ripemd160 } from '@noble/hashes/ripemd160';
import { sha256 } from '@noble/hashes/sha256';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex } from '@noble/hashes/utils';
import type { LiveWalletService, WalletSummary } from './chain/liveWallet';

/** What Magic's keys are, by where Magic kept them. */
export type MagicItemKind = 'words' | 'wif' | 'daily-words' | 'daily-key';

export interface MagicItem {
  /** Stable within a plan, for the screen's list. */
  key: string;
  kind: MagicItemKind;
  name: string;
  /** The words, the WIF or the 0x key. Never shown. */
  secret: string;
  /** The first address this key has in Magic (Evrmore for words and WIFs, Base for Daily); null when the key is not usable. */
  address: string | null;
  /** Magic's own record of Daily's address, when it kept one and it describes this key. */
  recorded?: string;
}

export interface MagicPlan {
  items: MagicItem[];
  /** Names of Magic's storage keys that were there and could not be read (the plugin's and the ones that were not JSON). */
  unreadable: string[];
}

const EVRMORE_P2PKH = 0x21;
const b58c = base58check(sha256);

const isEvm = (kind: MagicItemKind) => kind === 'daily-words' || kind === 'daily-key';
const squash = (words: string) => words.trim().replace(/\s+/g, ' ');

function hash160Address(publicKey: Uint8Array): string {
  const hash = ripemd160(sha256(publicKey));
  const payload = new Uint8Array(21);
  payload[0] = EVRMORE_P2PKH;
  payload.set(hash, 1);
  return b58c.encode(payload);
}

/** EIP-55 of the 20 bytes behind a secp256k1 public key. */
function evmAddress(publicKey65: Uint8Array): string {
  const lower = bytesToHex(keccak_256(publicKey65.slice(1)).slice(12));
  const check = bytesToHex(keccak_256(new TextEncoder().encode(lower)));
  let out = '0x';
  for (let i = 0; i < lower.length; i++) out += parseInt(check[i], 16) >= 8 ? lower[i].toUpperCase() : lower[i];
  return out;
}

/** The address m/44'/175'/0'/{change}/{index} of these words in Magic (BIP39 seed, no passphrase). Throws on words that are not a phrase. */
export function evrmoreAddressOfWords(words: string, change: 0 | 1 = 0, index = 0): string {
  const phrase = squash(words);
  if (!validateMnemonic(phrase, wordlist)) throw new Error('not a recovery phrase');
  const key = HDKey.fromMasterSeed(mnemonicToSeedSync(phrase)).derive(`m/44'/175'/0'/${change}/${index}`);
  if (!key.publicKey) throw new Error('no key at that path');
  return hash160Address(key.publicKey);
}

/** The address of a WIF in Magic: version byte 0x80 (0xEF accepted as Magic does), compressed by its flag. Throws on anything else. */
export function evrmoreAddressOfWif(wif: string): string {
  const payload = b58c.decode(wif.trim());
  const compressed = payload.length === 34 && payload[33] === 0x01;
  if (!(compressed || payload.length === 33) || (payload[0] !== 0x80 && payload[0] !== 0xef)) throw new Error('not a WIF');
  return hash160Address(secp256k1.getPublicKey(payload.slice(1, 33), compressed));
}

/** The Base address of Daily's 0x key. */
export function evmAddressOfKey(hex: string): string {
  const body = hex.trim().replace(/^0x/i, '');
  if (!/^[0-9a-fA-F]{64}$/.test(body)) throw new Error('not a key');
  return evmAddress(secp256k1.getPublicKey(body, false));
}

/** The Base address of Daily's words, m/44'/60'/0'/0/0. */
export function evmAddressOfWords(words: string): string {
  const phrase = squash(words);
  if (!validateMnemonic(phrase, wordlist)) throw new Error('not a recovery phrase');
  const key = HDKey.fromMasterSeed(mnemonicToSeedSync(phrase)).derive("m/44'/60'/0'/0/0");
  if (!key.privateKey) throw new Error('no key at that path');
  return evmAddress(secp256k1.getPublicKey(key.privateKey, false));
}

function addressOf(kind: MagicItemKind, secret: string): string | null {
  try {
    switch (kind) {
      case 'words':
        return evrmoreAddressOfWords(secret);
      case 'wif':
        return evrmoreAddressOfWif(secret);
      case 'daily-words':
        return evmAddressOfWords(secret);
      case 'daily-key':
        return evmAddressOfKey(secret);
    }
  } catch {
    return null;
  }
}

/** A JSON array of non-empty strings, or null when the text is not one. */
function stringList(text: string | undefined): string[] | null {
  if (text === undefined) return [];
  try {
    const parsed: unknown = JSON.parse(text);
    if (!Array.isArray(parsed) || !parsed.every((x) => typeof x === 'string')) return null;
    return (parsed as string[]).filter((x) => x.trim() !== '');
  } catch {
    return null;
  }
}

function nameMap(text: string | undefined): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(text ?? '{}');
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter(([, v]) => typeof v === 'string' && v.trim() !== '')) as Record<string, string>;
  } catch {
    return {};
  }
}

/** What Magic held (`values`, by its storage key names) and what each key becomes. */
export function planMagicImport(values: Record<string, string>, unreadable: string[] = []): MagicPlan {
  const bad = [...unreadable];
  const names = nameMap(values.walletNames);
  const items: MagicItem[] = [];
  const seen = new Set<string>();
  const add = (item: Omit<MagicItem, 'address'>, secret = item.secret) => {
    if (seen.has(secret)) return;
    seen.add(secret);
    items.push({ ...item, address: addressOf(item.kind, secret) });
  };

  const phrases = stringList(values.mnemonics);
  if (phrases === null) bad.push('mnemonics');
  (phrases ?? []).forEach((secret, i) => add({ key: `words-${i}`, kind: 'words', name: names[secret] ?? `Wallet ${i + 1}`, secret }));

  const wifs = stringList(values.wifs);
  if (wifs === null) bad.push('wifs');
  (wifs ?? []).forEach((secret, i) => add({ key: `wif-${i}`, kind: 'wif', name: names[secret] ?? `Keypair ${i + 1}`, secret }));

  // Daily's own keys: its words, and its bare key unless that is the words' first key.
  const dailyWords = values['daily.evmMnemonic']?.trim() || undefined;
  const dailyKey = values['daily.evmPrivateKey']?.trim() || undefined;
  const dailyAddress = values['daily.evmAddress']?.trim() || undefined;
  const wordsFirst = dailyWords ? addressOf('daily-words', dailyWords) : null;
  const keyFirst = dailyKey ? addressOf('daily-key', dailyKey) : null;
  const bothAgree = !dailyWords || !dailyKey || (wordsFirst !== null && wordsFirst === keyFirst);
  if (dailyWords) {
    add({ key: 'daily-words', kind: 'daily-words', name: 'Satori Daily', secret: dailyWords, ...(bothAgree && dailyAddress ? { recorded: dailyAddress } : {}) });
  }
  if (dailyKey && !(dailyWords && bothAgree)) {
    add({
      key: 'daily-key',
      kind: 'daily-key',
      name: dailyWords ? 'Satori Daily key' : 'Satori Daily',
      secret: dailyKey,
      ...(!dailyWords && dailyAddress ? { recorded: dailyAddress } : {}),
    });
  }
  return { items, unreadable: bad };
}

/** What each wallet came to: made and checked, found made already by an earlier run, or not moved. */
export type MagicResult = { status: 'moved' | 'already' } | { status: 'not-moved'; reason: string };

/** The part of the wallet service this needs. */
export type MagicTarget = Pick<LiveWalletService, 'import' | 'importPrivateKey' | 'listWallets' | 'removeWallet' | 'switchWallet'>;

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const familyOf = (kind: MagicItemKind) => (isEvm(kind) ? 'evm' : 'utxo');
const holds = (w: WalletSummary, item: MagicItem) => item.address !== null && w.family === familyOf(item.kind) && sameAddress(w.address, item.address);

async function moveOne(svc: MagicTarget, item: MagicItem): Promise<MagicResult> {
  if (item.address === null) return { status: 'not-moved', reason: 'its key could not be read' };
  if (item.recorded && !sameAddress(item.recorded, item.address)) return { status: 'not-moved', reason: "its address is not the one Magic recorded" };
  const before = await svc.listWallets();
  // Resumable: a wallet an earlier run made (or the person did) is not made twice.
  if (before.some((w) => holds(w, item))) return { status: 'already' };
  const known = new Set(before.map((w) => w.id));
  const undo = async () => {
    for (const w of await svc.listWallets()) if (!known.has(w.id)) await svc.removeWallet(w.id);
  };
  let problem: string | null = null;
  try {
    const family = isEvm(item.kind) ? { family: 'evm' as const } : undefined;
    if (item.kind === 'words' || item.kind === 'daily-words') await svc.import(item.secret, '', 'mainnet', item.name, '', family);
    else await svc.importPrivateKey(item.secret, '', 'mainnet', item.name, family);
    const made = (await svc.listWallets()).filter((w) => !known.has(w.id));
    if (made.length !== 1 || !holds(made[0], item)) problem = 'the wallet made from it showed another address';
  } catch {
    problem = 'it could not be saved';
  }
  if (problem === null) return { status: 'moved' };
  try {
    await undo();
  } catch {
    // The wallet stays; it is reported as not moved all the same.
  }
  return { status: 'not-moved', reason: problem };
}

/** Moves each item in turn, telling [onResult] as each is done, then makes the first wallet moved the active one. */
export async function runMagicImport(svc: MagicTarget, items: MagicItem[], onResult: (key: string, result: MagicResult) => void = () => undefined): Promise<Record<string, MagicResult>> {
  const results: Record<string, MagicResult> = {};
  for (const item of items) {
    results[item.key] = await moveOne(svc, item);
    onResult(item.key, results[item.key]);
  }
  const first = items.find((item) => results[item.key].status !== 'not-moved');
  if (first) {
    const wallets = await svc.listWallets();
    const wallet = wallets.find((w) => holds(w, first));
    if (wallet && !wallet.active) await svc.switchWallet(wallet.id);
  }
  return results;
}
