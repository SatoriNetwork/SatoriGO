// Zcash transparent keys: BIP44 on secp256k1, coin type 133, from the
// wallet's existing BIP39 phrase (design docs/design/zcash-engine.md §2).
//
//   seed64  = BIP39 PBKDF2(mnemonic, passphrase)       (keys.ts mnemonicToSeed)
//   node    = m/44'/133'/0'/{change}/{index}           (@scure/bip32)
//   address = base58check(1C B8 || HASH160(compressed pubkey))
//
// This is the path Trust Wallet Core, Zashi (librustzcash), YWallet and
// Trezor use; the published vectors in keys.test.ts pin it, including the
// passphrase pass-through and the change branch.
//
// The wallet hands out exactly one address, /0/0, for receiving and for
// change. It WATCHES more: at least /0/0..19 and /1/0..19, and further as far
// as a scan finds the chains used (scan.ts), so funds a phrase received at
// another index in Zashi, YWallet or a Ledger show and can be spent here.
//
// SAFETY: coin type 133 is spoken for by this module. Never reuse it anywhere
// else in the wallet. Private keys are Uint8Array copies owned by the returned
// ZcashKeys, which also keeps the account node for the scan; zeroZcashKeys()
// wipes both when the owner drops them. Every other intermediate BIP32 node is
// wiped before this module returns.

import { HDKey } from '@scure/bip32';
import { hash160, mnemonicToSeed, validateMnemonic, type AddressCounts } from '../keys';
import { ZCASH_NETWORKS, encodeP2pkh, p2pkhScript, type ZcashNetwork } from './address';

export type { ZcashNetwork } from './address';

export const ZCASH_COIN_TYPE = 133;
/** The fewest addresses watched on each chain, external /0 and internal /1:
 *  BIP-44's gap of 20, past librustzcash's 10 and 5. A scan may watch more (scan.ts). */
export const ZCASH_WATCH_EXTERNAL = 20;
export const ZCASH_WATCH_INTERNAL = 20;
/** The first of each chain: all that release 1.9.0 holds keys for. */
const RELEASE_1_9_EXTERNAL = 10;
const RELEASE_1_9_INTERNAL = 5;
/** One account per phrase in v1. */
export const ZCASH_ACCOUNT = 0;

const HARDENED = 0x80000000;

export interface ZcashKey {
  change: 0 | 1;
  index: number;
  /** 32-byte secp256k1 secret. Owned by the enclosing ZcashKeys; zeroed by zeroZcashKeys. */
  privateKey: Uint8Array;
  /** 33-byte compressed public key. */
  publicKey: Uint8Array;
  address: string;
  /** The P2PKH output script paying `address`. */
  script: Uint8Array;
}

export interface ZcashKeys {
  /** /0/0: the one address the wallet shows, and the change address. */
  primary: ZcashKey;
  /** The external chain from /0/0, then the internal one from /1/0. `watch[0]`
   *  is `primary` (the same object). */
  watch: readonly ZcashKey[];
  /** The private m/44'/133'/0' node, from which the addresses a scan finds past
   *  the floor are derived. A clone has none. */
  account?: HDKey;
  net?: ZcashNetwork;
}

/** The BIP44 path of one transparent key. */
export function zcashPath(change: 0 | 1, index: number, net: ZcashNetwork = 'main', account = ZCASH_ACCOUNT): string {
  return `m/44'/${ZCASH_NETWORKS[net].coinType}'/${account}'/${change}/${index}`;
}

function keyFromNode(node: HDKey, change: 0 | 1, index: number, net: ZcashNetwork): ZcashKey {
  const child = node.deriveChild(index);
  try {
    if (!child.privateKey || !child.publicKey) throw new Error('zcash: derivation produced no key');
    // HDKey.privateKey is the node's own buffer; copy before wiping the node.
    const privateKey = Uint8Array.from(child.privateKey);
    const publicKey = Uint8Array.from(child.publicKey);
    const h = hash160(publicKey);
    return { change, index, privateKey, publicKey, address: encodeP2pkh(h, net), script: p2pkhScript(h) };
  } finally {
    child.wipePrivateData();
  }
}

/** Extends the watch set, in place, to `counts`. It never shrinks, and each
 *  chain holds at least its floor. */
export function growZcashKeys(keys: ZcashKeys, counts?: AddressCounts): void {
  const { account, net = 'main' } = keys;
  if (!account) throw new Error('zcash: these keys cannot derive more addresses');
  const chain = (change: 0 | 1, count: number): ZcashKey[] => {
    const held = keys.watch.filter((k) => k.change === change);
    const node = account.deriveChild(change);
    try {
      for (let i = held.length; i < count; i++) held.push(keyFromNode(node, change, i, net));
    } finally {
      node.wipePrivateData();
    }
    return held;
  };
  keys.watch = [
    ...chain(0, Math.max(ZCASH_WATCH_EXTERNAL, counts?.receive ?? 0)),
    ...chain(1, Math.max(ZCASH_WATCH_INTERNAL, counts?.change ?? 0)),
  ];
  keys.primary = keys.watch[0];
}

/** One address of the account, whether or not it is watched. */
export function zcashAddressAt(keys: ZcashKeys, change: 0 | 1, index: number): string {
  if (!keys.account) throw new Error('zcash: these keys cannot derive more addresses');
  const node = keys.account.deriveChild(change);
  try {
    const key = keyFromNode(node, change, index, keys.net ?? 'main');
    key.privateKey.fill(0);
    return key.address;
  } finally {
    node.wipePrivateData();
  }
}

/**
 * The watch keys from a 64-byte BIP39 seed (or any BIP32 master seed: the
 * ZIP-320 vectors use a 32-byte one). The seed is not modified or zeroed; its
 * owner does that.
 */
export function zcashKeysFromSeed(seed64: Uint8Array, net: ZcashNetwork = 'main', counts?: AddressCounts): ZcashKeys {
  if (!(seed64 instanceof Uint8Array) || seed64.length < 16 || seed64.length > 64) {
    throw new Error('zcash: seed must be 16 to 64 bytes');
  }
  // Step by step (not derive("m/...")) so every intermediate node is wiped.
  const nodes: HDKey[] = [HDKey.fromMasterSeed(seed64)];
  try {
    for (const step of [44, ZCASH_NETWORKS[net].coinType, ZCASH_ACCOUNT]) {
      nodes.push(nodes[nodes.length - 1].deriveChild(HARDENED + step));
    }
    const keys = { watch: [], account: nodes.pop(), net } as unknown as ZcashKeys;
    growZcashKeys(keys, counts);
    return keys;
  } finally {
    for (const n of nodes) n.wipePrivateData();
  }
}

/**
 * The watch keys from a BIP39 phrase and optional passphrase (passed
 * through exactly as Trust Wallet Core and Trezor do). The intermediate seed
 * is zeroed before this returns.
 */
export async function zcashKeysFromBip39(
  mnemonic: string,
  passphrase = '',
  net: ZcashNetwork = 'main',
): Promise<ZcashKeys> {
  if (!validateMnemonic(mnemonic)) throw new Error('zcash: invalid recovery phrase');
  const seed = await mnemonicToSeed(mnemonic, passphrase);
  try {
    return zcashKeysFromSeed(seed, net);
  } finally {
    seed.fill(0);
  }
}

/** The watched addresses, /0/0 first. Public data, safe to store on the entry. */
export function zcashWatchAddresses(keys: ZcashKeys): string[] {
  return keys.watch.map((k) => k.address);
}

/** The watched addresses as a wallet entry holds them. `zcashWatch` is the
 *  fifteen of release 1.9.0, in its order, so the entry still reads there: 1.9.0
 *  shows no balance on a list past twenty, and refuses every send once a coin
 *  sits on an address it has no key for. The rest go in `zcashWatchMore`. */
export function zcashWatchFields(keys: ZcashKeys): { zcashWatch: string[]; zcashWatchMore: string[] } {
  const old = (k: ZcashKey) => k.index < (k.change === 0 ? RELEASE_1_9_EXTERNAL : RELEASE_1_9_INTERNAL);
  return {
    zcashWatch: keys.watch.filter(old).map((k) => k.address),
    zcashWatchMore: keys.watch.filter((k) => !old(k)).map((k) => k.address),
  };
}

/** A copy that shares no secret buffers with `keys` (zero both independently). */
export function cloneZcashKeys(keys: ZcashKeys): ZcashKeys {
  const watch = keys.watch.map((k) => ({
    ...k,
    privateKey: Uint8Array.from(k.privateKey),
    publicKey: Uint8Array.from(k.publicKey),
    script: Uint8Array.from(k.script),
  }));
  return { primary: watch[0], watch };
}

/** Fills every private key with 0, the account node's too. Idempotent. */
export function zeroZcashKeys(keys: ZcashKeys): void {
  for (const k of keys.watch) k.privateKey.fill(0);
  keys.primary.privateKey.fill(0);
  keys.account?.wipePrivateData();
}
