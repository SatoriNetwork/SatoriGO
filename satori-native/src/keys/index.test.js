// The keys as the logic reads them, from a wallet account's entry. Only secrets made as the test runs.
import { describe, expect, test, vi } from 'vitest';
import { recoverMessageAddress, hashMessage } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { connectedRecord, recordFromEntry, recordFromRows, loadKeys, keepRetired, linkMessage, generateSecret, publicKey, evmAddress, vault } from './index.js';
import { SATORI_OFF } from './atrest.js';
import { nostrPubkey } from '../nostr/event.js';

vi.setConfig({ testTimeout: 60_000 }); // shared box; noble builds tables on first use

const hexOf = (b) => Buffer.from(b).toString('hex');

/** An entry as the vault hands it out, with keys made now. */
async function anEntry() {
  const wallet = privateKeyToAccount(`0x${hexOf(generateSecret())}`);
  const alias = hexOf(generateSecret());
  const created = 1798400000;
  const message = linkMessage({ alias: privateKeyToAccount(`0x${alias}`).address, wallet: wallet.address, issued: created });
  return { v: 1, address: wallet.address, name: 'Savings', alias, nostr: hexOf(generateSecret()),
    link: { message, signature: await wallet.signMessage({ message }) }, created };
}

describe("an account's record, from its entry", () => {
  test("the site's connected record of the phone's wallet", async () => {
    const e = await anEntry();
    expect(recordFromEntry(e)).toEqual({ v: 1, created: e.created, alias: e.alias, nostr: e.nostr, from: 'wallet',
      wallet: { kind: 'connected', address: e.address, rdns: 'io.satorinet.go', name: 'Satori GO' }, link: e.link });
  });
  test('no entry (Satori off), or one that is not whole: a throw, never a record', async () => {
    expect(() => recordFromEntry(null)).toThrow(SATORI_OFF);
    const e = await anEntry();
    expect(() => recordFromEntry({ ...e, alias: 'zz' })).toThrow('not readable');
    expect(() => recordFromEntry({ ...e, nostr: undefined })).toThrow('not readable');
  });
});

describe('loadKeys: what the logic holds', () => {
  test('the alias signs, the Nostr key is read, the wallet is the connected one, no job has an alias of its own', async () => {
    const e = await anEntry();
    const keys = loadKeys(recordFromEntry(e));
    const theirs = privateKeyToAccount(`0x${e.alias}`);
    expect(keys.alias.evmAddress).toBe(theirs.address);
    expect(keys.alias.pubkey).toBe(publicKey(Buffer.from(e.alias, 'hex')));
    expect(keys.nostr).toEqual({ secret: e.nostr, pubkey: nostrPubkey(e.nostr) });
    expect(keys.wallet).toEqual({ pubkey: null, evmAddress: e.address, connected: { rdns: 'io.satorinet.go', name: 'Satori GO' } });
    expect(keys.link).toBe(e.link);
    expect([keys.offchain, keys.onchain]).toEqual([null, null]);
    const sig = keys.alias.signCentralLogin('a challenge');
    expect(await recoverMessageAddress({ message: 'a challenge', signature: sig })).toBe(theirs.address);
    const d = keys.alias.signDigest(Buffer.from(hashMessage('x').slice(2), 'hex'));
    expect(d).toMatchObject({ r: expect.stringMatching(/^0x/), s: expect.stringMatching(/^0x/), v: expect.any(BigInt) });
  });
  test('no signer hands out a private key, and a locked one signs nothing', async () => {
    const { alias } = loadKeys(recordFromEntry(await anEntry()));
    expect(Object.keys(alias).sort()).toEqual(['evmAddress', 'lock', 'locked', 'pubkey', 'signCentralLogin', 'signDigest']);
    alias.lock();
    expect(alias.locked).toBe(true);
    expect(() => alias.signDigest(new Uint8Array(32))).toThrow('Locked');
    expect(() => alias.signCentralLogin('x')).toThrow('Locked');
  });
  test("a record that is not the site's is refused", () => {
    expect(() => loadKeys(null)).toThrow('No keys stored.');
    expect(() => loadKeys({ v: 2 })).toThrow('newer version');
    expect(() => loadKeys({ v: 1, alias: '1'.repeat(64), nostr: '1'.repeat(64), wallet: {} })).toThrow('wallet is not readable');
  });
});

describe('the rest the copied logic imports', () => {
  test("connectedRecord, as the site's: a signed link for the alias, random keys with none given", async () => {
    const wallet = privateKeyToAccount(`0x${hexOf(generateSecret())}`);
    const signLink = (message) => wallet.signMessage({ message });
    const r = await connectedRecord({ address: wallet.address, rdns: 'io.metamask', name: 'MetaMask', signLink });
    expect(r).toMatchObject({ v: 1, from: 'random', wallet: { kind: 'connected', address: wallet.address, rdns: 'io.metamask', name: 'MetaMask' } });
    const address = evmAddress(publicKey(Buffer.from(r.alias, 'hex')));
    expect(r.link.message).toBe(`Satori: link this alias to my wallet\nalias: ${address}\nwallet: ${wallet.address}\nissued: ${r.created}`);
    expect(await recoverMessageAddress({ message: r.link.message, signature: r.link.signature })).toBe(wallet.address);
    expect(() => loadKeys(r)).not.toThrow();
  });
  test('keepRetired: a key replaced is kept, never dropped', async () => {
    const [a, b] = [recordFromEntry(await anEntry()), recordFromEntry(await anEntry())];
    expect(keepRetired(a, b, 5).retired).toEqual([{ alias: a.alias, nostr: a.nostr, at: 5 }]);
    expect(keepRetired(a, a)).toBe(a);
  });
  test('recordFromRows: a phone has no earlier keys to make a record from', async () => {
    await expect(recordFromRows({ aliasYaml: 'x', walletYaml: 'y' })).rejects.toThrow('no keys of an earlier version');
  });
  test('the vault is handed on from here: in Node there is none, and that is a failed read, never "off"', async () => {
    await expect(vault.read('0x' + '1'.repeat(40))).rejects.toThrow("could not be read");
    await expect(vault.accounts()).rejects.toThrow("could not be read");
  });
});
