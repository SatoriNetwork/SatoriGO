// The section's keys as the logic reads them, from a record of the site's shape. The site makes, imports, backs up and
// restores keys; here the wallet makes them and the section only reads them (vault.js), so what is copied from the site is
// what the logic calls:
//   const record = recordFromEntry(await vault.read(address))   // an account's first run: store it (session.save)
//   const { alias, nostr, wallet, link, offchain, onchain } = loadKeys(record)   // alias: a signer; wallet: { pubkey,
//                                                               // evmAddress, connected }; offchain, onchain: null
//   signer: pubkey, evmAddress, signDigest(hash), signCentralLogin(challenge) (EIP-191, central's login), lock()
// No signer hands out a private key, and the section holds none that moves the wallet's money.
export { generateSecret, publicKey, evmAddress } from './keys.js';
export { vault } from './vault';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { checkKey, generateSecret, publicKey, evmAddress, signDigest } from './keys.js';
import { loginSignature } from '../central/login.js';
import { generateNostrSecret, nostrPubkey } from '../nostr/event.js';
import { SATORI_GO } from './connect.js';
import { SATORI_OFF } from './said.js';

export const RECORD_VERSION = 1;
const HEX64 = /^[0-9a-f]{64}$/;
const PUBKEY = /^0[23][0-9a-f]{64}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
/** The two jobs an alias does on the site, where each may have another alias of its own. */
export const JOBS = ['offchain', 'onchain'];

/** A signer over the alias's 32-byte secret; lock() wipes it. */
function signer(secret) {
  const pubkey = publicKey(secret);
  const live = () => {
    if (!secret) throw new Error('Locked');
    return secret;
  };
  return {
    pubkey,
    evmAddress: evmAddress(pubkey), // Base
    get locked() { return secret === null; },
    /** A Base transaction's signature: the key never leaves this closure. */
    signDigest: (hash) => signDigest(live(), hash),
    signCentralLogin: (challenge) => loginSignature(live(), challenge),
    lock() {
      secret?.fill(0);
      secret = null;
    },
  };
}

/** The text a wallet signs to link its alias for the Satori Service. */
export const linkMessage = ({ alias, wallet, issued }) =>
  `Satori: link this alias to my wallet\nalias: ${alias}\nwallet: ${wallet}\nissued: ${issued}`;

const nostrOf = (secret) => {
  try {
    return { secret, pubkey: nostrPubkey(secret) };
  } catch {
    throw new Error('Not a Nostr secret key (64 hex characters).');
  }
};

/**
 * A connected wallet's record, as the site makes it: `signLink(message)` → the signature; `keys` the alias and Nostr key,
 * none for random ones. The app does not call it (its keys come from the wallet: recordFromEntry); the copied tests do.
 */
export async function connectedRecord({ address, rdns, name, keys = null, signLink }) {
  const alias = keys ? hexToBytes(keys.alias) : generateSecret();
  const nostr = keys ? keys.nostr : generateNostrSecret();
  try {
    const created = Math.floor(Date.now() / 1000);
    const message = linkMessage({ alias: evmAddress(publicKey(alias)), wallet: address, issued: created });
    const signature = await signLink(message);
    return { v: RECORD_VERSION, created, alias: bytesToHex(alias), nostr, from: keys ? 'wallet' : 'random',
      wallet: { kind: 'connected', address, rdns, name }, link: { message, signature } };
  } finally {
    alias.fill(0);
  }
}

/** The site's connected record of an account, from its vault entry: what the account's first run saves. */
export function recordFromEntry(entry) {
  if (!entry) throw new Error(SATORI_OFF);
  const { address, alias, nostr, link, created } = entry;
  return checkRecord({ v: RECORD_VERSION, created, alias, nostr, from: 'wallet',
    wallet: { kind: 'connected', address, rdns: SATORI_GO, name: 'Satori GO' }, link });
}

/**
 * The site makes a record from the keys an earlier version of it stored (db/schema.js, step 7). A phone's database never
 * held them, and the section reads no key file.
 */
export async function recordFromRows() {
  throw new Error('This app has no keys of an earlier version.');
}

function checkRecord(r) {
  if (!r || typeof r !== 'object') throw new Error('No keys stored.');
  if (r.v > RECORD_VERSION) throw new Error(`These keys were stored by a newer version of the app (record ${r.v}).`);
  if (r.v !== RECORD_VERSION || !HEX64.test(r.alias) || !HEX64.test(r.nostr)) throw new Error('The stored keys are not readable.');
  const v = r.wallet ?? {};
  const sealed = typeof v.data === 'string' && PUBKEY.test(v.pubkey); // the site's wallet in the app: a copied test's
  const connected = v.kind === 'connected' && ADDRESS.test(v.address ?? '') && typeof v.rdns === 'string';
  if (!sealed && !connected) throw new Error('The stored wallet is not readable.');
  if (r.link != null && !(typeof r.link.message === 'string' && typeof r.link.signature === 'string')) throw new Error('The stored link is not readable.');
  return r;
}

/**
 * The record to store in place of `old`: any alias or Nostr key `old` held that `next` doesn't is kept in `retired`.
 * Keys are only ever added, never lost.
 */
export function keepRetired(old, next, now = Math.floor(Date.now() / 1000)) {
  const jobs = (r) => JOBS.filter((j) => r[j]).map((j) => r[j].alias);
  const held = (r) => (r ? [{ alias: r.alias, nostr: r.nostr }, ...jobs(r).map((alias) => ({ alias, nostr: r.nostr })), ...(r.retired ?? [])] : []);
  const current = new Set([next.alias, next.nostr, ...jobs(next)]);
  const seen = new Set();
  const retired = [...(next.retired ?? []), ...held(old)].filter((k) => {
    const id = `${k.alias}:${k.nostr}`;
    if (!k.alias || seen.has(id) || (current.has(k.alias) && current.has(k.nostr))) return false;
    seen.add(id);
    return true;
  }).map((k) => ({ alias: k.alias, nostr: k.nostr, at: k.at ?? now }));
  if (JSON.stringify(retired) === JSON.stringify(next.retired ?? [])) return next; // nothing more to keep
  return { ...next, retired };
}

/** The record's keys: the alias's signer, the Nostr key, and the wallet's address as it is known. */
export function loadKeys(record) {
  const r = checkRecord(record);
  const pubkey = r.wallet.pubkey ?? null;
  const connected = r.wallet.kind === 'connected' ? { rdns: r.wallet.rdns, name: r.wallet.name } : null;
  return {
    alias: signer(checkKey(hexToBytes(r.alias))),
    nostr: nostrOf(r.nostr),
    wallet: { pubkey, evmAddress: connected ? r.wallet.address : pubkey && evmAddress(pubkey), connected },
    link: r.link ?? null,
    offchain: null, // another alias for a job comes only from a typed key, which this section takes none of
    onchain: null,
  };
}
