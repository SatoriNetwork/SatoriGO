// The alias and the Nostr key at rest. The site seals them with the browser's own key into its database. This section
// never writes them there: they stay in the wallet's vault, sealed under the phone's Keystore, and are read from it at each
// load. The calls are the site's, so session.js and neuron/dailywallet.js are unchanged:
//   const key = await restKey()                  // the vault, one for every account
//   const stored = await toRest(record, key)     // to store: no secret and no link, marked `sealed`
//   const record = await fromRest(stored, key)   // as read: with the alias, Nostr key and link of the stored wallet's account
import { vault, wholeWithoutKey } from './vault';
import { SATORI_OFF, UNREAD, UNSAVED } from './said.js';

export { SATORI_OFF };

export const restKey = async () => vault;

/**
 * The record to store. `key` is restKey's. With none, the app throws, so nothing is written; Node's copied tests give
 * null and keep their records whole. Which of the two is the loaded vault's (./vault) to say, never the caller's.
 * `sealed` keeps session.load from writing the record again at every load.
 */
export async function toRest(record, key) {
  if (!key) {
    if (!wholeWithoutKey) throw new Error(UNSAVED);
    return record;
  }
  const { alias: _alias, nostr: _nostr, link: _link, retired: _retired, offchain: _offchain, onchain: _onchain, ...rest } = record;
  return { ...rest, sealed: 'wallet' };
}

/**
 * The stored record, whole again, from the entry of its wallet's account. The entry's link beats any other (a new one is
 * signed when Satori is turned on again). No entry → SATORI_OFF; a read that fails throws its own error.
 */
export async function fromRest(stored, key) {
  if (!stored?.sealed) return stored;
  if (!key) throw new Error(UNREAD);
  const entry = await key.read(stored.wallet.address);
  if (!entry) throw new Error(SATORI_OFF);
  const { sealed: _sealed, ...rest } = stored;
  return { ...rest, alias: entry.alias, nostr: entry.nostr, link: entry.link };
}
