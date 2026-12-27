// What the database is given holds no secret, and what is read back has the account's keys from the wallet's vault (a
// fake one here). Only secrets made as the test runs.
import { describe, expect, test } from 'vitest';
import { restKey, toRest, fromRest, SATORI_OFF } from './atrest.js';
import { generateSecret } from './keys.js';

const hex = () => Buffer.from(generateSecret()).toString('hex');
const link = (n) => ({ message: `message ${n}`, signature: `0x${hex()}` });
const address = (c) => `0x${c.repeat(40)}`;

const entry = (c) => ({ v: 1, address: address(c), name: c, alias: hex(), nostr: hex(), link: link(c), created: 100 });
const recordOf = (e, extra = {}) => ({ v: 1, created: e.created, alias: e.alias, nostr: e.nostr, from: 'wallet',
  wallet: { kind: 'connected', address: e.address, rdns: 'io.satorinet.go', name: 'Satori GO' }, link: e.link, ...extra });

/** The vault as vault.js hands it out: entries by address, null for one that is off. */
const vaultOf = (...entries) => {
  const by = new Map(entries.map((e) => [e.address, e]));
  return { by, read: async (a) => by.get(a) ?? null };
};
const stored = async (record, key) => JSON.parse(JSON.stringify(await toRest(record, key))); // as the database keeps it

describe('the keys at rest: in the wallet, never in the database', () => {
  test('nothing secret, and no link, reaches the database', async () => {
    const e = entry('a');
    const other = { alias: hex(), nostr: hex(), link: link('o') };
    const record = recordOf(e, { retired: [{ alias: hex(), nostr: hex(), at: 1 }], offchain: other, onchain: other });
    const row = await stored(record, vaultOf(e));
    expect(row).toEqual({ v: 1, created: 100, from: 'wallet', wallet: record.wallet, sealed: 'wallet' });
    const text = JSON.stringify(row);
    for (const secret of [e.alias, e.nostr, e.link.signature, record.retired[0].alias, record.retired[0].nostr, other.alias, other.nostr]) {
      expect(text).not.toContain(secret);
    }
  });

  test('the stored record is marked sealed, so a load writes nothing (session.js seals an unsealed one)', async () => {
    const e = entry('a');
    expect((await toRest(recordOf(e), vaultOf(e))).sealed).toBeTruthy();
  });

  test('read back: the keys and link of the stored wallet, each account by its own entry, with one key for all', async () => {
    const [a, b] = [entry('a'), entry('b')];
    const key = vaultOf(a, b);
    for (const e of [a, b]) expect(await fromRest(await stored(recordOf(e), key), key)).toEqual(recordOf(e));
  });

  test("turned off and on again: the entry's newer link beats what was stored, and the first day stays the database's", async () => {
    const e = entry('a');
    const row = await stored(recordOf(e), vaultOf(e));
    const again = { ...e, link: link('again'), created: 999 };
    expect(await fromRest(row, vaultOf(again))).toEqual(recordOf(e, { link: again.link }));
  });

  test('an entry that is gone (Satori turned off) throws a plain sentence', async () => {
    const e = entry('a');
    const key = vaultOf(e);
    const row = await stored(recordOf(e), key);
    key.by.delete(e.address);
    await expect(fromRest(row, key)).rejects.toThrow(SATORI_OFF);
    expect(SATORI_OFF).toBe('Satori is off for this account. Turn it on in the wallet: Settings, then Satori.');
  });

  test('a read that fails is not "off": its own error comes through', async () => {
    const e = entry('a');
    const row = await stored(recordOf(e), vaultOf(e));
    const broken = { read: async () => { throw new Error('the keystore did not answer'); } };
    await expect(fromRest(row, broken)).rejects.toThrow('the keystore did not answer');
    await expect(fromRest(row, null)).rejects.toThrow('could not be read');
  });

  test("nothing stored, and the tests' own rows with no vault (restKey null), pass through", async () => {
    const e = entry('a');
    expect(await fromRest(null, vaultOf(e))).toBe(null);
    const record = recordOf(e);
    expect(await toRest(record, null)).toBe(record);
    expect(await fromRest(record, null)).toBe(record);
  });

  test('restKey is always the vault, so the app never stores a record in the clear', async () => {
    const key = await restKey();
    expect(typeof key.read).toBe('function');
    expect(await restKey()).toBe(key);
    expect(JSON.stringify(await toRest(recordOf(entry('a')), key))).toContain('"sealed":"wallet"');
  });
});
