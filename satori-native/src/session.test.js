// The keys' one owner (src/session.js): read from the record only, written in one place, nothing secret stored: the alias,
// the Nostr key and the link are the wallet's, read from its vault at each load. Only secrets made as the test runs.
import { describe, expect, test, vi } from 'vitest';
import { hexToBytes, bytesToHex } from '@noble/hashes/utils';
import { createSession } from './session.js';
import { recordFromEntry, generateSecret, publicKey, evmAddress } from './keys/index.js';
import { SATORI_OFF } from './keys/atrest.js';
import { generateNostrSecret } from './nostr/event.js';

vi.setConfig({ testTimeout: 60_000 }); // shared box; noble builds tables on first use

const kv = () => {
  const m = new Map();
  return { m, get: async (k) => m.get(k), set: async (k, v) => { m.set(k, JSON.parse(JSON.stringify(v))); }, checkpoint: async () => {} };
};
const addressOf = (secret) => evmAddress(publicKey(hexToBytes(secret)));
const anEntry = () => ({ v: 1, address: evmAddress(publicKey(generateSecret())), name: 'Savings', created: 1798400000,
  alias: bytesToHex(generateSecret()), nostr: generateNostrSecret(), link: { message: 'link', signature: '0x' + '11'.repeat(65) } });
/** The wallet's vault: its entries by address. */
const vaultOf = (...entries) => {
  const m = new Map(entries.map((e) => [e.address, e]));
  return { m, read: async (address) => m.get(address) ?? null };
};

describe('the session', () => {
  test('the alias, the Nostr key and the wallet are read from the record; a save stores no secret, and they are read again from the vault', async () => {
    const db = kv();
    const e = anEntry();
    const vault = vaultOf(e);
    const s = createSession({ db, restKey: async () => vault });
    expect(await s.load()).toBe(null); // nothing stored yet
    await s.save(recordFromEntry(e));
    expect(db.m.get('keys').sealed).toBeTruthy();
    for (const secret of [e.alias, e.nostr, e.link.signature]) expect(JSON.stringify([...db.m])).not.toContain(secret);
    expect(s.alias.evmAddress).toBe(addressOf(e.alias));
    expect(s.walletPublic.evmAddress).toBe(e.address);
    const other = { ...e, alias: anEntry().alias, nostr: anEntry().nostr };
    vault.m.set(e.address, other);
    await s.save(recordFromEntry(other));
    expect(s.alias.evmAddress).toBe(addressOf(other.alias)); // the new alias at once, nowhere stale
    expect(s.retired).toBe(1);
    const again = createSession({ db, restKey: async () => vault }); // a restart
    await again.load();
    // the earlier keys are not stored either: the wallet's words make them
    expect([again.alias.evmAddress, again.nostr.secret, again.retired]).toEqual([s.alias.evmAddress, other.nostr, 0]);
  });

  test('a record the vault has no entry for (Satori off): kept whole as keys.unopened-<time> when another is saved', async () => {
    const db = kv();
    const e = anEntry();
    const vault = vaultOf(e);
    await createSession({ db, restKey: async () => vault }).save(recordFromEntry(e));
    const sealed = db.m.get('keys');
    vault.m.clear();
    const s = createSession({ db, restKey: async () => vault });
    await expect(s.load()).rejects.toThrow(SATORI_OFF);
    expect([s.record, s.unopened]).toEqual([null, sealed]);
    vault.m.set(e.address, e); // turned on again
    await s.save(recordFromEntry(e));
    await s.save(recordFromEntry(e)); // and saved again: kept once
    const kept = [...db.m.keys()].filter((k) => k !== 'keys');
    expect(kept).toEqual([expect.stringMatching(/^keys\.unopened-\d{4}-\d\d-\d\dT[\d:.]+Z$/)]);
    expect(db.m.get(kept[0])).toEqual(sealed);
    expect([s.unopened, s.retired]).toEqual([null, 0]);
    const again = createSession({ db, restKey: async () => vault });
    expect((await again.load()).alias).toBe(e.alias);
  });

  test('forgotten before another database is read: the record that did not open is not written into it', async () => {
    const [gone, fresh] = [kv(), kv()];
    const e = anEntry();
    const vault = vaultOf(e);
    await createSession({ db: gone, restKey: async () => vault }).save(recordFromEntry(e));
    let db = gone;
    const s = createSession({ db: { get: (k) => db.get(k), set: (k, v) => db.set(k, v), checkpoint: async () => {} }, restKey: async () => vault });
    vault.m.clear();
    await expect(s.load()).rejects.toThrow(SATORI_OFF);
    s.forget();
    expect([s.record, s.unopened]).toEqual([null, null]);
    db = fresh;
    const next = anEntry();
    vault.m.set(next.address, next);
    await s.save(recordFromEntry(next));
    expect([...fresh.m.keys()]).toEqual(['keys']);
  });

  test('a record stored whole is sealed at its load', async () => {
    const db = kv();
    const e = anEntry();
    await createSession({ db, restKey: async () => null }).save(recordFromEntry(e));
    expect(db.m.get('keys').alias).toBe(e.alias);
    const s = createSession({ db, restKey: async () => vaultOf(e) });
    await s.load();
    expect([s.alias.evmAddress, db.m.get('keys').alias, db.m.get('keys').sealed]).toEqual([addressOf(e.alias), undefined, 'wallet']);
  });
});
