// One vector, both sides: the entry the wallet's yes puts (vector.json, which the wallet's SatoriPage.turnOn test holds
// the yes to), read the way the section reads it, is what the web view's way gives for that account's key. The key is
// the first account of BIP-39's test words ("abandon" eleven times, "about"), published and worthless; the pair in
// the file is derivedKeysOf of it, as that test and the wallet's derivedKeys.test hold.
import { privateKeyToAccount } from 'viem/accounts';
import { afterEach, expect, it, vi } from 'vitest';
import { SATORI_GO } from './connect.js';
import { connectedRecord, loadKeys, recordFromEntry } from './index.js';
import entry from './vector.json';

const PRIVATE_KEY = '1ab42cc412b618bdea3a599e3c9bae199ebf030895b039e9db1e30dafb12b727';

const loaded = (record) => {
  const { alias, nostr, wallet, link } = loadKeys(record);
  return { issued: record.created, alias: alias.evmAddress, nostr, wallet, link };
};

afterEach(() => vi.useRealTimers());

it('reads an entry as the very keys and link the web view’s way gives the site', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(entry.created * 1000 + 400);
  const account = privateKeyToAccount(`0x${PRIVATE_KEY}`);
  // The site's own record of a connected wallet: the keys of the account's private key, its link signed by the account.
  const web = await connectedRecord({
    address: account.address,
    rdns: SATORI_GO,
    name: 'Satori GO',
    keys: { alias: entry.alias, nostr: entry.nostr },
    signLink: (message) => account.signMessage({ message }),
  });
  // As the phone answers a read: the entry as it was put, with its version (SatoriKeysStore.kt).
  expect(loaded(recordFromEntry({ v: 1, ...entry }))).toStrictEqual(loaded(web));
});
