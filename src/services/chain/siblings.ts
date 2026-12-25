// Wallets of the same words, or of the same single key, on other chains: how one
// is named, and how two are known to be the same by their addresses alone. The
// name a wallet gets when it is given none is here too: it heeds those names.

import { bytesToHex } from '@noble/hashes/utils';
import { CHAIN_FEE_POLICIES, derivationPath, networkFor, type ChainId } from './chainParams';
import { walletFamily, type WalletFamily } from './engine';
import { addressToHash160, addressToScript, decodeSegwitAddress } from './keys';

const tag = (chain: string) => ` (${chain})`;

/** The words' wallet on another chain is named after them: "<name> (<chain>)". */
export const siblingName = (name: string, chain: string) => name + tag(chain);

/** What siblingName is given on each family but the coins', whose chains go by their own names. */
const FAMILY_CHAINS: Record<Exclude<WalletFamily, 'utxo'>, string> = {
  evm: 'EVM', // one for every EVM chain
  monero: 'Monero',
  zcash: 'Zcash',
  substrate: 'Bittensor',
  neb: 'NEB',
};

/** What siblingName is given for a wallet on `w`'s network. */
export function siblingChain(w: { network: string; family?: WalletFamily }): string {
  const family = walletFamily(w);
  return family === 'utxo' ? networkFor(w.network as ChainId).displayName : FAMILY_CHAINS[family];
}

/** `name` with that tag off again, for the first of `chains` it ends in (any
 *  case). A name that is nothing but the tag keeps it. */
export function withoutChainTag(name: string, chains: readonly string[]): string {
  for (const chain of chains) {
    const suffix = tag(chain);
    if (name.length > suffix.length && name.toLowerCase().endsWith(suffix.toLowerCase())) {
      return name.slice(0, name.length - suffix.length).trim();
    }
  }
  return name;
}

/** Every chain a sibling is named after. */
const SIBLING_CHAINS = [
  ...(Object.keys(CHAIN_FEE_POLICIES) as ChainId[]).map((id) => networkFor(id).displayName),
  ...Object.values(FAMILY_CHAINS),
];

/** The name of a wallet the person gave none: `named(n)` for the number `n` its count gives, or for the
 *  next one that no wallet has, alone or with a chain behind it. */
export function defaultName(wallets: ReadonlyArray<{ name: string }>, n: number, named: (n: number) => string): string {
  const taken = new Set(wallets.map((w) => withoutChainTag(w.name.trim(), SIBLING_CHAINS).toLowerCase()));
  while (taken.has(named(n).toLowerCase())) n++;
  return named(n);
}

interface Addressed {
  kind: string;
  network: string;
  address: string;
  family?: WalletFamily;
  account?: number;
}

const onCoins = (w: Addressed) => walletFamily(w) === 'utxo';

/** The path a wallet of words takes its first key from, on a chain of coins. */
function firstKeyPath(w: Addressed): string | null {
  if (!onCoins(w) || w.kind !== 'seed' || !w.address) return null;
  return derivationPath(networkFor(w.network as ChainId), w.account ?? 0, 0, 0);
}

/** The hash of the public key a single key's address pays to: the same on every
 *  chain of coins, in either form an address has there. null for an address
 *  that is not its chain's address of a key. */
function keyHash(w: Addressed): string | null {
  const witness = decodeSegwitAddress(w.address);
  if (witness) return witness.witnessVersion === 0 && witness.program.length === 20 ? bytesToHex(witness.program) : null;
  const { version, hash } = addressToHash160(w.address);
  return version === networkFor(w.network as ChainId).pubKeyHash ? bytesToHex(hash) : null;
}

type Secret = { at: string; key: string } | null;

/** secretOf, worked out: the address is decoded here. */
function readSecret(w: Addressed): Secret {
  if (!onCoins(w)) return null;
  try {
    if (w.kind === 'pk') {
      const hash = keyHash(w);
      return hash === null ? null : { at: 'pk', key: hash };
    }
    const path = firstKeyPath(w);
    return path === null ? null : { at: path, key: bytesToHex(addressToScript(w.address)) };
  } catch {
    return null;
  }
}

const secrets = new Map<string, Secret>();

/** What a coin chain's address says of the secret behind it: of two wallets of one kind with the same
 *  `at`, the secrets are the same exactly where `key` is. null where the address cannot tell.
 *
 *  A list's screens ask about every pair of its entries on every draw, so each answer is kept and an
 *  address is read once, not once for each pair. Kept by all that readSecret reads, never by the entry
 *  object: one written to is read anew. */
function secretOf(w: Addressed): Secret {
  const by = `${walletFamily(w)} ${w.kind} ${w.network} ${w.account ?? 0} ${w.address}`;
  let secret = secrets.get(by);
  if (secret === undefined) secrets.set(by, (secret = readSecret(w)));
  return secret;
}

/** secretOf in one string, to look up by: two wallets with one mark are of the same secret. */
export function secretMark(w: Addressed): string | null {
  const secret = secretOf(w);
  return secret && `${secret.at} ${secret.key}`;
}

/** Are these two wallets of the same words, or of the same single key? Answered
 *  where their addresses can tell. Two single keys on chains of coins are the
 *  same key, compressed or not alike, when both addresses pay to one key hash.
 *  Two wallets of words on chains that take the first key from the same path
 *  (Evrmore and Ravencoin, both at coin type 175) pay to one key, or the words
 *  are not the same. A wallet of words and a single key are never the same,
 *  the key at the words' first address included: that wallet has that one
 *  address of theirs and no other. null where the addresses cannot tell:
 *  words at another path or account, another family, no address kept. */
export function sameSecretByAddress(a: Addressed, b: Addressed): boolean | null {
  if (!onCoins(a) || !onCoins(b)) return null;
  if (a.kind !== b.kind) return false;
  const [one, other] = [secretOf(a), secretOf(b)];
  return one && other && one.at === other.at ? one.key === other.key : null;
}

/** Whether `a` and `b` are of the same words, or of the same single key. Never by their names: two
 *  sets of words can be called alike. Their marks decide where both have one (WalletSummary.seedId);
 *  else their addresses where those can tell (sameSecretByAddress); else one seed group, which is an
 *  address of the words (a sibling and its source, the accounts of one seed). */
export function sameSeed(
  a: Addressed & { seedId?: string; seedGroup?: string },
  b: Addressed & { seedId?: string; seedGroup?: string },
): boolean {
  if (a.seedId && b.seedId) return a.seedId === b.seedId;
  return sameSecretByAddress(a, b) ?? (!!a.seedGroup && a.seedGroup === b.seedGroup);
}
