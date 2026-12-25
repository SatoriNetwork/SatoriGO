// Magic's keys, moved into the wallet (the Android app is an update of Magic: its keys are in
// this app's own storage, read by platforms/android/.../MagicKeysPlugin.kt).
//
// It is over only when everything Magic held is in, or was in and has been removed since (magicIsOver);
// until then each open looks again, and
// the MagicNote says what the person was already told.
//
// planMagicImport says what Magic held and what each key becomes; runMagicImport makes the wallets
// and CHECKS each one as it is on the disk: the stored wallet is read back and opened, under the app
// password where there is one, and its own key must give the same first address as Magic's does, worked
// out here with code of its own (not the wallet's deriveAddress). A copy that is not the key is removed,
// one that could not be looked at stays for a later look to check, and either way the key is reported as
// not moved. Nothing of Magic's is deleted, and a key that did not move is never dropped: it stays in
// Magic's files.

import { mnemonicToSeedSync, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import { HDKey } from '@scure/bip32';
import { base58check } from '@scure/base';
import { secp256k1 } from '@noble/curves/secp256k1';
import { ripemd160 } from '@noble/hashes/ripemd160';
import { sha256 } from '@noble/hashes/sha256';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex } from '@noble/hashes/utils';
import { VaultShut } from './chain/appKey';
import { EVRMORE_MAINNET, RAVENCOIN_MAINNET, type ChainNetwork } from './chain/chainParams';
import { EVM_NETWORK, type WalletFamily } from './chain/engine';
import type { LiveNetworkId, LiveWalletService, WalletSummary } from './chain/liveWallet';
import type { Held } from './chain/seedId';
import { siblingName } from './chain/siblings';
import { recordMagicUsed } from './magicUsed';
import { getStorage, type KeyValueStorage } from './storage';

/** What Magic's keys are, by where Magic kept them. */
type MagicItemKind = 'words' | 'wif' | 'daily-words' | 'daily-key';

export interface MagicItem {
  /** Which of the old version's lists it is from and its place there (`words-0`). MagicNote keeps it across
   *  opens: the same key must always name the same one. */
  key: string;
  kind: MagicItemKind;
  name: string;
  /** The words, the WIF or the 0x key. Never shown. */
  secret: string;
  /** The first address this key has in Magic (Evrmore for words and WIFs, Base for Daily); null when the key is not usable. */
  address: string | null;
}

interface MagicPlan {
  items: MagicItem[];
  /** Names of Magic's storage keys that were there and could not be read (the plugin's and the ones that were not JSON). */
  unreadable: string[];
}

const EVRMORE_P2PKH = 0x21;
const RAVENCOIN_P2PKH = 0x3c;
const b58c = base58check(sha256);

const isEvm = (kind: MagicItemKind) => kind === 'daily-words' || kind === 'daily-key';
const familyOf = (kind: MagicItemKind): WalletFamily => (isEvm(kind) ? 'evm' : 'utxo');
const squash = (words: string) => words.trim().replace(/\s+/g, ' ');
/** The words or key of one of Magic's, as the seed mark takes them (chain/seedId.ts). */
export const magicHeld = (item: MagicItem): Held =>
  item.kind === 'words' || item.kind === 'daily-words' ? { words: { mnemonic: squash(item.secret), passphrase: '' } } : { key: item.secret };

function hash160Address(publicKey: Uint8Array): string {
  const hash = ripemd160(sha256(publicKey));
  const payload = new Uint8Array(21);
  payload[0] = EVRMORE_P2PKH;
  payload.set(hash, 1);
  return b58c.encode(payload);
}

/** EIP-55 of the 20 bytes behind a secp256k1 public key.
 *  A second copy of toChecksumAddress on purpose: chain/evm/ may not be imported here (vite.config.ts evmGuard). */
function evmAddress(publicKey65: Uint8Array): string {
  const lower = bytesToHex(keccak_256(publicKey65.slice(1)).slice(12));
  const check = bytesToHex(keccak_256(new TextEncoder().encode(lower)));
  let out = '0x';
  for (let i = 0; i < lower.length; i++) out += parseInt(check[i], 16) >= 8 ? lower[i].toUpperCase() : lower[i];
  return out;
}

/** The address Magic shows for these words (BIP39, no passphrase). Throws on words that are not a phrase. */
export function evrmoreAddressOfWords(words: string): string {
  const phrase = squash(words);
  if (!validateMnemonic(phrase, wordlist)) throw new Error('not a recovery phrase');
  const key = HDKey.fromMasterSeed(mnemonicToSeedSync(phrase)).derive("m/44'/175'/0'/0/0");
  if (!key.publicKey) throw new Error('no key at that path');
  return hash160Address(key.publicKey);
}

/** The address Magic shows for a WIF; version byte 0xEF is accepted as Magic does. Throws on anything else. */
export function evrmoreAddressOfWif(wif: string): string {
  const payload = b58c.decode(wif.trim());
  const compressed = payload.length === 34 && payload[33] === 0x01;
  if (!(compressed || payload.length === 33) || (payload[0] !== 0x80 && payload[0] !== 0xef)) throw new Error('not a WIF');
  return hash160Address(secp256k1.getPublicKey(payload.slice(1, 33), compressed));
}

export function evmAddressOfKey(hex: string): string {
  const body = hex.trim().replace(/^0x/i, '');
  if (!/^[0-9a-fA-F]{64}$/.test(body)) throw new Error('not a key');
  return evmAddress(secp256k1.getPublicKey(body, false));
}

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

/** null marks a list that is there and cannot be read; an absent one is empty. */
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

/** `values` is Magic's storage, by its own key names. */
export function planMagicImport(values: Record<string, string>, unreadable: string[] = []): MagicPlan {
  const bad = [...unreadable];
  const names = nameMap(values.walletNames);
  const items: MagicItem[] = [];
  const seen = new Set<string>();
  // One key once in each family: a wallet's words are a Base account besides when Daily holds them too.
  const add = (item: Omit<MagicItem, 'address'>) => {
    const id = `${familyOf(item.kind)} ${item.secret}`;
    if (seen.has(id)) return;
    seen.add(id);
    items.push({ ...item, address: addressOf(item.kind, item.secret) });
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
  if (dailyWords) add({ key: 'daily-words', kind: 'daily-words', name: 'Satori Daily', secret: dailyWords });
  const wordsFirst = dailyWords ? addressOf('daily-words', dailyWords) : null;
  if (dailyKey && (wordsFirst === null || wordsFirst !== addressOf('daily-key', dailyKey))) {
    add({ key: 'daily-key', kind: 'daily-key', name: dailyWords ? 'Satori Daily key' : 'Satori Daily', secret: dailyKey });
  }
  return { items, unreadable: bad };
}

/** 'own': here under a password the person gave it, so never opened by the move. 'half' and 'own-half':
 *  in, and its Ravencoin wallet could not be made yet. 'removed': it got in at an earlier look and no wallet
 *  here holds it now. */
export type MagicResult = 'moved' | 'already' | 'own' | 'half' | 'own-half' | 'removed' | 'not-moved';

export const isHalf = (result: MagicResult | undefined) => result === 'half' || result === 'own-half';
/** Is a wallet of it here? */
export const isIn = (result: MagicResult | undefined) => result === 'moved' || result === 'already' || result === 'own' || isHalf(result);
/** Is nothing left to do for it? A wallet the person removed since is no more to do. */
const isSettled = (result: MagicResult | undefined) => result === 'removed' || (isIn(result) && !isHalf(result));

/** Is it over, for good? Only when everything Magic held is settled: nothing short of that is ever final. */
export const magicIsOver = (items: MagicItem[], results: Record<string, MagicResult>, unreadable: string[], copied = true) =>
  copied && unreadable.length === 0 && items.every((item) => isSettled(results[item.key]));

/** What one look found, to compare with what was told before. A removal changes nothing here: it is the
 *  person's own doing and no news. */
export const magicTold = (items: MagicItem[], results: Record<string, MagicResult>, unreadable: string[]) =>
  JSON.stringify([
    items.map((item) => [item.key, isSettled(results[item.key]) || (isIn(results[item.key]) && 'half')]),
    [...unreadable].sort(),
  ]);

/** Kept beside the wallets while it is not over. `told`: what the person was last shown and went on from.
 *  `in`: the keys that got in, not made again by a later open (a removed wallet stays removed unless all
 *  is asked for again). `owed`: those of them whose Ravencoin wallet could not be made yet. */
export interface MagicNote {
  in: string[];
  told: string;
  owed?: string[];
}

const NOTE_KEY = 'magicImport';

export async function readMagicNote(): Promise<MagicNote | null> {
  try {
    const note = await getStorage().get<MagicNote>(NOTE_KEY);
    return note && Array.isArray(note.in) && typeof note.told === 'string' ? note : null;
  } catch {
    return null;
  }
}

/** A note that cannot be written only means the same screen once more. */
export async function writeMagicNote(note: MagicNote): Promise<void> {
  await getStorage().set(NOTE_KEY, note).catch(() => undefined);
}

export type MagicTarget = Pick<
  LiveWalletService,
  'storage' | 'import' | 'importPrivateKey' | 'listWallets' | 'removeWallet' | 'switchWallet' | 'hasAppPassword' | 'appUnlocked' | 'unlockApp' | 'unlock' | 'getAddress' | 'adoptWallet' | 'lock'
>;

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const isPhrase = (kind: MagicItemKind) => kind === 'words' || kind === 'daily-words';
/** A single key is in any wallet at its address. A phrase is only in a wallet made from a phrase: a single
 *  key at its first address has none of its later ones. */
const holds = (w: WalletSummary, item: MagicItem) =>
  item.address !== null && w.family === familyOf(item.kind) && sameAddress(w.address, item.address) && (!isPhrase(item.kind) || w.kind === 'seed');
/** A wallet with a password of its own: the person's, made from a key they typed, and not ours to open. */
const hasOwnPassword = (w: WalletSummary) => !w.passwordless && !w.appProtected;

/** Will the way back past the app password find this key in under a password of its own, and so leave it
 *  asking that one? The run there takes the first wallet of it that the app password does not lock. */
export function staysUnderOwnPassword(wallets: WalletSummary[], item: MagicItem): boolean {
  const first = wallets.find((w) => holds(w, item) && !w.appProtected);
  return !!first && hasOwnPassword(first);
}

/** Magic showed every wallet of words and every single key on Ravencoin too (its wallets.dart, one wallet
 *  on each of its mainnets); Daily's key it kept for Base alone. */
export const magicShowedOnRavencoin = (item: MagicItem) => !isEvm(item.kind);

/** The same key there, compressed or not as it is here, named as the wallet names another chain of the
 *  same words. The list of chains ties it to its Evrmore wallet by that key, never by the name
 *  (sameSecretByAddress). */
function onRavencoin(item: MagicItem): MagicItem {
  const payload = b58c.decode(item.address!);
  payload[0] = RAVENCOIN_P2PKH;
  return { ...item, name: siblingName(item.name, RAVENCOIN_MAINNET.displayName), address: b58c.encode(payload) };
}

/** What the move makes of a key, each said as a wallet's summary says itself. */
export function magicMakes(item: MagicItem): Pick<WalletSummary, 'family' | 'network' | 'kind' | 'address'>[] {
  if (item.address === null) return [];
  const on = (of: MagicItem, network: string) =>
    ({ family: familyOf(item.kind), network, kind: isPhrase(item.kind) ? ('seed' as const) : ('pk' as const), address: of.address! });
  return isEvm(item.kind) ? [on(item, EVM_NETWORK)] : [on(item, 'mainnet'), on(onRavencoin(item), 'ravencoin-mainnet')];
}

/** Is there a wallet a run could still make, or has to open? What a later open asks the app password for. */
export async function magicWaits(svc: MagicTarget, items: MagicItem[], note: MagicNote): Promise<boolean> {
  const wallets = await svc.listWallets();
  const theirs = (item: MagicItem) => wallets.some((w) => holds(w, item) && hasOwnPassword(w));
  return items.some((item) => {
    if (item.address === null) return false;
    const inAlready = note.in.includes(item.key);
    if (!inAlready && !theirs(item)) return true;
    // Its Ravencoin wallet, which is made only beside a wallet that is here.
    if (inAlready && !(note.owed?.includes(item.key) && wallets.some((w) => holds(w, item)))) return false;
    return magicShowedOnRavencoin(item) && !theirs(onRavencoin(item));
  });
}

/** Puts this page on a wallet without writing anything. Locked first: switchWallet keeps a secret in
 *  memory for another account of the same words, and only a locked page cannot be taken for one. */
function lookAt(svc: MagicTarget, id: string): void {
  svc.lock();
  svc.adoptWallet(id);
}

/** Is this wallet, as it is on the disk, the key? unlock reads the stored secret back and opens it (under
 *  the app password it moves the wallet there first), and the key it gave must give Magic's address. False
 *  is that it is not; it throws when the wallet could not be looked at. One that does not open to the key is
 *  noted in `shut`; one that only could not be put under the app password is not. */
async function checked(svc: MagicTarget, id: string, item: MagicItem, shut: Set<string>): Promise<boolean> {
  const read = async () => (await svc.listWallets()).find((w) => w.id === id)!;
  lookAt(svc, id);
  if (hasOwnPassword(await read())) return true;
  // A vault that will not open to its key is an answer, as false is. Anything else thrown is no look at it.
  const unlocked = await svc.unlock('').catch((err: unknown) => {
    if (err instanceof VaultShut) return false;
    throw err;
  });
  const opens = unlocked && item.address !== null && sameAddress(svc.getAddress(), item.address);
  if (!opens) {
    shut.add(id);
    return false;
  }
  return !(await svc.hasAppPassword()) || !!(await read()).appProtected;
}

/** What came of a key, and where it is in, the id of the wallet that passed the check. */
type MoveEnd = { result: 'moved' | 'already' | 'own'; id: string } | { result: 'not-moved'; id?: never };

async function moveOne(svc: MagicTarget, item: MagicItem, shut: Set<string>, network: LiveNetworkId = 'mainnet'): Promise<MoveEnd> {
  if (item.address === null) return { result: 'not-moved' };
  // Resumable: a wallet an earlier run made (or the person did) is not made twice.
  const here = (await svc.listWallets()).filter((w) => holds(w, item));
  for (const wallet of here) {
    if (await checked(svc, wallet.id, item, shut).catch(() => false))
      return { result: hasOwnPassword(wallet) ? 'own' : 'already', id: wallet.id };
  }
  // A second one is made only beside wallets that do not open to the key: one that could not be looked at,
  // or not be put under the app password, stays the only one.
  if (here.some((w) => !shut.has(w.id))) return { result: 'not-moved' };
  // The wallet this import saved, by the id the service gives for it: the one wallet that may be taken away
  // again. Never one found as new in the list: the person makes wallets too, whose words may be nowhere else.
  let made: string | undefined;
  const onSaved = (id: string) => {
    made = id;
  };
  let whole = true;
  try {
    const family = isEvm(item.kind) ? { family: 'evm' as const } : undefined;
    // Magic moved on to a new address at each receipt, and the move asks no server: on Evrmore the
    // words' first open owes a scan (needsWiderScan). Ravencoin owes one by its chain.
    const words = family ?? (network === 'mainnet' ? { owesScan: true } : undefined);
    if (isPhrase(item.kind)) await svc.import(item.secret, '', network, item.name, '', { ...words, onSaved });
    else await svc.importPrivateKey(item.secret, '', network, item.name, { ...family, onSaved });
  } catch {
    whole = false;
  }
  // No word of a saved wallet: nothing is taken away. If one is there, the next run finds it and checks it.
  if (made === undefined) return { result: 'not-moved' };
  const id = made;
  const look = async () => {
    const wallet = (await svc.listWallets()).find((w) => w.id === id);
    return !!wallet && holds(wallet, item) && (await checked(svc, id, item, shut));
  };
  // What a failed import saved goes. A look that fails says nothing about the wallet: once more, and failing
  // that it stays, for the next run to check.
  const good = whole ? await look().catch(look).catch(() => undefined) : false;
  if (good) return { result: 'moved', id };
  // One that cannot be taken away stays, and is reported as not moved all the same.
  if (good === false) await svc.removeWallet(id).catch(() => undefined);
  return { result: 'not-moved' };
}

/** `note` is there from the second look on: what got in is left as it is, and so is the wallet in use.
 *  `again`: the person asked for all of it once more, with no note: they stay on the wallet in use, unless
 *  one was made, and then the first made is opened. */
async function moveAll(
  svc: MagicTarget,
  items: MagicItem[],
  onResult: (key: string, result: MagicResult) => void = () => undefined,
  note: MagicNote | null = null,
  again = false,
): Promise<Record<string, MagicResult>> {
  const results: Record<string, MagicResult> = {};
  const atStart = await svc.listWallets();
  const inUse = atStart.find((w) => w.active)?.id;
  /** The wallets this run found not to open to their key. */
  const shut = new Set<string>();
  /** The wallet that passed the check for the first of Magic's keys this run found in. */
  let first: string | undefined;
  /** The first wallet this run made. */
  let brought: string | undefined;
  /** For home to tell of a wallet that was used (magicUsed.ts), kept now, while the words are at hand. An
   *  id is handed out for 'already' too: an app closed between the wallet's write and this one finds it so
   *  at the next open. A record that cannot be written loses that line alone: the wallets are there. */
  const keep = (id: string, network: ChainNetwork, there: MagicItem) =>
    recordMagicUsed(svc.storage, id, network, there.address!, there.kind === 'words' ? squash(there.secret) : undefined).catch(() => undefined);
  for (const item of items) {
    const left = note?.in.includes(item.key);
    // A read that fails is this key's "not moved" alone: the next open tries it again.
    const end = left ? undefined : await moveOne(svc, item, shut).catch((): MoveEnd => ({ result: 'not-moved' }));
    // What is in is not made again, only looked for: it may have been removed since.
    const here = left ? atStart.find((w) => holds(w, item)) : undefined;
    results[item.key] = end ? end.result : !here ? 'removed' : hasOwnPassword(here) ? 'own' : 'already';
    first ??= end?.id;
    if (end?.result === 'moved') brought ??= end.id;
    onResult(item.key, results[item.key]);
    if (end?.id && !isEvm(item.kind)) await keep(end.id, EVRMORE_MAINNET, item);
    // Its Ravencoin wallet, made here so that the coins Magic showed there are a wallet to open and not a
    // chain to know of. No server is asked: that wallet's own scan finds them when it is opened. One that
    // cannot be made is taken away and owed: a later look makes it, beside the wallet that is here already.
    const due = !left || note?.owed?.includes(item.key);
    if (magicShowedOnRavencoin(item) && due && isIn(results[item.key])) {
      const there = onRavencoin(item);
      const made = await moveOne(svc, there, shut, 'ravencoin-mainnet').catch(() => undefined);
      if (made?.result === 'moved') brought ??= made.id;
      if (made?.id) await keep(made.id, RAVENCOIN_MAINNET, there);
      else results[item.key] = results[item.key] === 'own' ? 'own-half' : 'half';
    }
  }
  // A later look hands back the wallet the person was on, unless this run found it not to open. Otherwise the
  // first of Magic's is opened: the very wallet that passed, never one looked up by its address again.
  const kept = inUse && !shut.has(inUse) ? inUse : undefined;
  const open = (again ? (brought ?? kept) : note ? kept : undefined) ?? first ?? inUse;
  // switchWallet would carry the network of the wallet looked at before over to this one: be on it first.
  // A full disk refuses the write; what got in is still in, and is what to say.
  if (open) {
    lookAt(svc, open);
    await svc.switchWallet(open).catch(() => undefined);
  }
  return results;
}

/** The run at work on a store of wallets: one at a time for each, by the storage its service is on. */
const running = new WeakMap<KeyValueStorage, ReturnType<typeof moveAll>>();

/** One run at a time, whoever calls: a call made while one works makes and removes nothing of its own, and
 *  gets that run's results. Two at once would make keys twice, each moving the other's wallet under its check. */
export function runMagicImport(...args: Parameters<typeof moveAll>): ReturnType<typeof moveAll> {
  const [svc] = args;
  const store = svc.storage;
  let run = running.get(store);
  if (!run) {
    // A run opens wallets with no phone's lock asked: however it ends, it leaves none open.
    run = moveAll(...args).finally(() => {
      running.delete(store);
      svc.lock();
    });
    running.set(store, run);
  }
  return run;
}
