// The keys at rest in the app: jest resolves './vault' as the phone does (vault.native.js), and there nothing is ever
// stored whole, whatever a caller passes. Only secrets made as the test runs.
import { randomBytes } from 'node:crypto';
import { NativeModules } from 'react-native';
import { createSession } from '../session.js';
import { restKey, toRest } from './atrest.js';
import { recordFromEntry } from './index.js';

const hex = () => randomBytes(32).toString('hex');
const address = `0x${'a'.repeat(40)}`;
const entry = { v: 1, address, name: 'a', alias: hex(), nostr: hex(), link: { message: 'm', signature: `0x${hex()}` }, created: 100 };

/** A database that only notes what it is given. */
const database = () => ({ get: jest.fn(async () => undefined), set: jest.fn(async () => {}), checkpoint: jest.fn(async () => {}) });

beforeEach(() => {
  NativeModules.SatoriKeys = {
    accounts: jest.fn(async () => JSON.stringify([{ address, name: 'a' }])),
    read: jest.fn(async () => JSON.stringify(entry)),
  };
});
afterEach(() => delete NativeModules.SatoriKeys);

test("the vault here is the phone's", async () => {
  expect(await (await restKey()).read(address)).toEqual(entry);
  expect(NativeModules.SatoriKeys.read).toHaveBeenCalledWith(address);
});

test.each([[null], [undefined]])('with %s for a key, toRest throws and gives nothing to store', async (key) => {
  await expect(toRest(recordFromEntry(entry), key)).rejects.toThrow('not saved');
});

test('a session that was given no key writes nothing', async () => {
  const db = database();
  const session = createSession({ db, restKey: async () => null });
  await expect(session.save(recordFromEntry(entry))).rejects.toThrow('not saved');
  expect(db.set).not.toHaveBeenCalled();
});

test("with restKey's, the record is stored without a secret", async () => {
  const db = database();
  await createSession({ db, restKey }).save(recordFromEntry(entry));
  const written = JSON.stringify(db.set.mock.calls);
  expect(written).toContain('"sealed":"wallet"');
  for (const secret of [entry.alias, entry.nostr, entry.link.signature]) expect(written).not.toContain(secret);
});
