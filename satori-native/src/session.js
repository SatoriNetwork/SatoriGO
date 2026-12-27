// The keys this app runs with, one owner (docs/design/keys.md, docs/design/wallets.md): the record as stored (meta
// `keys`) and everything read from it: the alias's signer, the Nostr key, the wallet's public key and address. Nothing
// else keeps a copy; a change goes through save(), the one place the record is written, which keeps every key it
// replaces (keepRetired: keys are never lost).
//   const s = createSession({ db, restKey })
//   await s.load()               // the stored record (null: none yet); sealed at rest from now on where it was whole
//   s.forget()                   // nothing loaded again, before another wallet's database is read in this page
//   s.record / s.alias / s.nostr / s.walletPublic / s.retired
//   s.unopened                   // the stored record load() could not open (Satori off, the vault not read), till a save keeps it
//   await s.save(next)           // stored in one commit, then read again
// Here the keys are the wallet's (keys/atrest.js): the record stored holds no secret, and the site's passphrase (Unlock,
// a reset, Backup, Send) and its push handoff are not here.
import { loadKeys, keepRetired } from './keys/index.js';
import { toRest, fromRest } from './keys/atrest.js';

export function createSession({ db, restKey }) {
  let record = null;
  let keys = null; // loadKeys(record): only ever from the record, again at each change
  let unopened = null; // the stored record load() could not open: the next save keeps it, never writes over it

  const use = (r) => {
    record = r;
    keys = r ? loadKeys(r) : null;
  };

  return {
    get record() { return record; },
    /** The alias's signer (signDigest, evmAddress, pubkey, signCentralLogin). */
    get alias() { return keys?.alias ?? null; },
    /**
     * Another alias for a job, when the app has one beside its own (docs/design/wallets.md#an-alias-for-each-job):
     * { alias: its signer, link }, else null (the app's own alias does it). offchain: the Satori Service; onchain: the
     * Satori contract.
     */
    get offchain() { return keys?.offchain ?? null; },
    get onchain() { return keys?.onchain ?? null; },
    /** The alias the Satori Service knows this app by: the one for it, else the app's own. */
    get serviceAlias() { return keys?.offchain?.alias ?? keys?.alias ?? null; },
    /** The alias on the Satori contract (stake with, the daily batch, the push): the one for it, else the app's own. */
    get contractAlias() { return keys?.onchain?.alias ?? keys?.alias ?? null; },
    /** The Nostr key: { secret, pubkey }. */
    get nostr() { return keys?.nostr ?? null; },
    /** The wallet as known while locked: { pubkey, evmAddress, connected: { rdns, name } | null }. */
    get walletPublic() { return keys?.wallet ?? { pubkey: null, evmAddress: null, connected: null }; },
    /** How many earlier keys the record keeps (Backup's "Earlier keys"). */
    get retired() { return record?.retired?.length ?? 0; },
    /** Where the alias and the Nostr key came from: 'wallet' | 'random'. */
    get from() { return record?.from ?? 'random'; },
    /** The stored record load() could not open (Satori off, or the vault not read), until a save keeps it. */
    get unopened() { return unopened; },

    /** Nothing loaded, as a page load starts it: what was read of one database is never written into another. */
    forget() {
      use(null);
      unopened = null;
    },

    /** The stored record, opened (its alias and Nostr key read from the vault); one stored whole is sealed now. → the record or null */
    async load() {
      const stored = (await db.get('keys')) ?? null;
      let r;
      try {
        r = await fromRest(stored, await restKey());
      } catch (err) {
        unopened = stored;
        throw err;
      }
      if (!r) return null;
      if (!stored.sealed && await restKey()) await this.save(r); // whole until now: sealed from now on
      else use(r);
      return record;
    },

    /**
     * The record stored in place of the current one, in one commit; any key it replaces is kept (keepRetired). A record
     * load() could not open is kept first, whole, as `keys.unopened-<time>`: keys are never lost, nor written over.
     */
    async save(next) {
      if (unopened) {
        await db.set(`keys.unopened-${new Date().toISOString()}`, unopened);
        unopened = null;
      }
      const r = keepRetired(record, next);
      await db.set('keys', await toRest(r, await restKey())); // the alias, the Nostr key and the link left in the vault
      await db.checkpoint();
      use(r);
    },
  };
}
