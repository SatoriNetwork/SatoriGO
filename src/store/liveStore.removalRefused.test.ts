// A removal or a rename the phone refuses to write (its key store, or a full disk) did not happen, and the
// person is told so. The store and the wallet service are the real ones; only the write of the record fails.

import { afterEach, describe, expect, it, vi } from 'vitest';

const phone = vi.hoisted(() => ({ forget: vi.fn(async () => ({})) }));
vi.mock('#platform-native', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  nativePhoneData: phone,
}));
vi.mock('../services/prices', () => ({ fetchPrices: async () => ({}) }));

import { add, fresh, settle, WORDS_A, WORDS_B } from '../test/wordsStore';
import { getStorage } from '../services/storage';
import { useLiveStore } from './liveStore';

const NOT_REMOVED = 'The wallet was not removed. Nothing was changed, please try again.';
const NOT_RENAMED = 'The new name was not saved. Nothing was changed, please try again.';

afterEach(() => {
  vi.restoreAllMocks();
  phone.forget.mockClear();
});

/** From now on the record of wallets cannot be written, in the words Android's vault rejects with. */
function refuseWrites() {
  const storage = getStorage();
  const set = storage.set.bind(storage);
  vi.spyOn(storage, 'set').mockImplementation(async (key, value) => {
    if (key === 'liveWallets') throw new Error('Your phone could not save this. Nothing you had was changed. Try again.');
    await set(key, value);
  });
}

/** A cached history and balance row for each address. */
async function cache(addresses: string[]) {
  for (const address of addresses) {
    await getStorage().set(`txcache:mainnet:${address}`, { version: 2, txs: [], knownHeights: {} });
    await getStorage().set(`balances:mainnet:${address}`, []);
  }
}
const cached = async () => (await getStorage().keys()).filter((k) => /^(txcache|balances):/.test(k)).sort();

/** Two wallets, the second on screen with a derived address, both addresses cached. */
async function two() {
  const s = await fresh();
  const other = await add(s, WORDS_B, 'Other');
  const open = await add(s, WORDS_A, 'Open');
  await settle(100);
  const addresses = [s().address, 'Ederivedaddressofthiswallet0000000'];
  useLiveStore.setState({ addresses: addresses.map((address, index) => ({ index, address })), error: null });
  await cache(addresses);
  return { s, open, other };
}

const names = (s: Awaited<ReturnType<typeof fresh>>) => s().wallets.map((w) => w.name);

describe('a removal the phone refuses to write', () => {
  it('says the wallet was not removed, and it stays listed, open and cached as it was', async () => {
    const { s, open } = await two();
    const before = { phase: s().phase, address: s().address, addresses: s().addresses, cached: await cached() };
    expect(before.phase).toBe('ready');
    refuseWrites();

    const said = await s().removeWallet(open);

    expect(said).toBe(NOT_REMOVED);
    expect(s().error).toBe(NOT_REMOVED);
    expect(names(s)).toEqual(['Other', 'Open']);
    expect(s().activeWalletId).toBe(open);
    expect({ phase: s().phase, address: s().address, addresses: s().addresses, cached: await cached() }).toEqual(before);
  }, 120_000);

  it('of the last wallet goes to no welcome screen and forgets no Phone data', async () => {
    const s = await fresh();
    const only = await add(s, WORDS_A, 'Only');
    await settle(100);
    refuseWrites();

    expect(await s().removeWallet(only)).toBe(NOT_REMOVED);

    expect(s().phase).toBe('ready');
    expect(names(s)).toEqual(['Only']);
    expect(phone.forget).not.toHaveBeenCalled();
  }, 120_000);

  it('of the Monero wallet that is open opens it again', async () => {
    const { s, open } = await two();
    const close = vi.fn(async () => {});
    const refresh = vi.fn(async () => {});
    const real = s().refresh;
    useLiveStore.setState({ monero: { ...s().monero, host: { walletId: open, close } as never }, refresh });
    refuseWrites();

    await s().removeWallet(open);

    expect(close).toHaveBeenCalled();
    // Silent: a refresh the person asked for would wipe the line just said.
    expect(refresh).toHaveBeenCalledWith({ silent: true });
    useLiveStore.setState({ refresh: real });
  }, 120_000);

  it('of an id no wallet has still does nothing and says nothing', async () => {
    const { s } = await two();
    const before = await cached();
    refuseWrites();

    expect(await s().removeWallet('no-such-wallet')).toBeUndefined();

    expect(s().error).toBeNull();
    expect(names(s)).toEqual(['Other', 'Open']);
    expect(await cached()).toEqual(before);
  }, 120_000);
});

describe('a rename the phone refuses to write', () => {
  it('says the new name was not saved', async () => {
    const { s, open } = await two();
    refuseWrites();

    expect(await s().renameWallet(open, 'Better')).toBe(NOT_RENAMED);

    expect(s().error).toBe(NOT_RENAMED);
    expect(names(s)).toEqual(['Other', 'Open']);
  }, 120_000);

  it('says nothing for an id no wallet has, or for a rename that was written', async () => {
    const { s, open } = await two();

    expect(await s().renameWallet('no-such-wallet', 'Better')).toBeUndefined();
    expect(await s().renameWallet(open, 'Better')).toBeUndefined();

    expect(s().error).toBeNull();
    expect(names(s)).toEqual(['Other', 'Better']);
  }, 120_000);
});
