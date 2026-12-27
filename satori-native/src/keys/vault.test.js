// The app's way to the wallet's vault (vault.native.js), over a stand-in for the Kotlin module.
import { afterEach, describe, expect, test, vi } from 'vitest';
import { NativeModules } from 'react-native';
import { vault } from './vault.native.js';

vi.mock('react-native', () => ({ NativeModules: {} }));
afterEach(() => delete NativeModules.SatoriKeys);

const ADDRESS = `0x${'a'.repeat(40)}`;
const give = (accounts, read) => { NativeModules.SatoriKeys = { accounts: vi.fn(accounts), read: vi.fn(read) }; };

describe('the vault through React Native', () => {
  test('the accounts Satori is on for, and one account’s entry, as the module’s JSON says', async () => {
    const list = [{ address: ADDRESS, name: 'Savings' }];
    const entry = { v: 1, address: ADDRESS, created: 5 };
    give(async () => JSON.stringify(list), async () => JSON.stringify(entry));
    expect(await vault.accounts()).toEqual(list);
    expect(await vault.read(ADDRESS)).toEqual(entry);
    expect(NativeModules.SatoriKeys.read).toHaveBeenCalledWith(ADDRESS);
  });

  test('off: null', async () => {
    give(async () => '[]', async () => null);
    expect(await vault.read(ADDRESS)).toBe(null);
    expect(await vault.accounts()).toEqual([]);
  });

  test('a read that fails, a module that is not there, an answer that is not JSON: a throw, never "off" or "none"', async () => {
    const said = "could not be read";
    await expect(vault.read(ADDRESS)).rejects.toThrow(said);
    await expect(vault.accounts()).rejects.toThrow(said);
    give(async () => { throw new Error('keystore'); }, async () => { throw new Error('keystore'); });
    await expect(vault.read(ADDRESS)).rejects.toThrow(said);
    await expect(vault.accounts()).rejects.toThrow(said);
    give(async () => '{', async () => '{');
    await expect(vault.read(ADDRESS)).rejects.toThrow(said);
    await expect(vault.accounts()).rejects.toThrow(said);
    give(async () => null, async () => undefined);
    await expect(vault.accounts()).rejects.toThrow(said);
  });
});
