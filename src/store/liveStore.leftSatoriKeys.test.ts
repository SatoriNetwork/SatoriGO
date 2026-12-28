/**
 * @vitest-environment jsdom
 *
 * An account that leaves the wallet takes its Satori keys off the phone, unless another wallet in the app is the
 * same account: the real store and wallet service, over a stand-in for the phone's keys. The words are BIP-39's
 * test words, published and worthless.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NativeSatoriKeys } from '../platform/types';

const phone = vi.hoisted(() => ({
  kept: new Set<string>(),
  /** The name the phone has for an account, where the wallet has told it one. */
  named: new Map<string, string>(),
  keys: null as NativeSatoriKeys | null,
}));
vi.mock('#platform-native', async (original) => ({
  ...(await original<typeof import('#platform-native')>()),
  get nativeSatoriKeys() {
    return phone.keys;
  },
}));
vi.mock('../services/prices', () => ({ fetchPrices: async () => ({}) }));
vi.mock('../services/chain/engine', async (original) => ({
  ...(await original<typeof import('../services/chain/engine')>()),
  loadEvmModules: async () => await import('../services/chain/evm'),
}));

import { MemoryStorageAdapter, setStorageForTests } from '../services/storage';
import { liveService, useLiveStore } from './liveStore';

const PW = 'password123';
const ABANDON = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const ZOO = 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong';
/** A wallet of another chain, whose keys are never an account's. */
const LEGAL = 'legal winner thank year wave sausage worth useful legal winner thank yellow';

/** The private key of the first account of those words. */
const ABANDON_KEY = '0x1ab42cc412b618bdea3a599e3c9bae199ebf030895b039e9db1e30dafb12b727';

const evm = { family: 'evm' } as const;
let storage: MemoryStorageAdapter;

/** The accounts in the wallet, as the phone's keys name them. */
const addresses = async () => (await liveService().listWallets()).filter((w) => w.family === 'evm').map((w) => w.address.toLowerCase());
const idOf = async (name: string) => (await liveService().listWallets()).find((w) => w.name === name)!.id;
const on = () => [...phone.kept].sort();
const remove = async (name: string) => useLiveStore.getState().removeWallet(await idOf(name));
const settled = () => new Promise((done) => setTimeout(done, 100));

beforeEach(async () => {
  storage = new MemoryStorageAdapter();
  setStorageForTests(storage);
  useLiveStore.getState().lock();
  await liveService().reset();
  phone.kept = new Set();
  phone.named = new Map();
  phone.keys = {
    on: async () => true,
    list: async () => [...phone.kept],
    put: async () => {},
    remove: async (address) => void phone.kept.delete(address.toLowerCase()),
    rename: async (address, name) => void phone.named.set(address.toLowerCase(), name),
    removeAll: async () => phone.kept.clear(),
  };
});

async function two() {
  await liveService().import(ABANDON, PW, 'mainnet', 'First', '', evm);
  await liveService().import(ZOO, PW, 'mainnet', 'Second', '', evm);
  await liveService().import(LEGAL, PW, 'mainnet', 'Coins');
  const [first, second] = await addresses();
  phone.kept = new Set([first!, second!]);
  return { first: first!, second: second! };
}

describe('an account leaving the wallet', () => {
  it('takes its keys with a removed wallet, and no other’s', async () => {
    const { second } = await two();
    await remove('First');
    expect(on()).toEqual([second]);
    await remove('Coins');
    expect(on()).toEqual([second]);
  }, 30_000);

  it('takes them with the last wallet', async () => {
    await liveService().import(ABANDON, PW, 'mainnet', 'First', '', evm);
    phone.kept = new Set(await addresses());
    await remove('First');
    expect(on()).toEqual([]);
  }, 30_000);

  it('takes the last wallet’s keys before its record is written, so an app killed between leaves none', async () => {
    await liveService().import(ABANDON, PW, 'mainnet', 'First', '', evm);
    phone.kept = new Set(await addresses());
    const atWrite: number[] = [];
    const set = storage.set.bind(storage);
    storage.set = async (key, value) => {
      if (key === 'liveWallets') atWrite.push(phone.kept.size);
      await set(key, value);
    };
    await remove('First');
    expect(atWrite).toEqual([0]);
  }, 30_000);

  it('names a kept account as the wallet does: after a rename, and after its other wallet is removed', async () => {
    await liveService().import(ABANDON, PW, 'mainnet', 'First', '', evm);
    const [account] = await addresses();
    phone.kept = new Set([account!]);
    await useLiveStore.getState().renameWallet(await idOf('First'), 'Savings');
    await settled();
    expect(phone.named.get(account!)).toBe('Savings');
    await liveService().importPrivateKey(ABANDON_KEY, PW, 'mainnet', 'Its key', evm);
    await remove('Savings');
    await settled();
    expect(phone.named.get(account!)).toBe('Its key');
  }, 30_000);

  it('takes a left account’s keys where a kept one’s name cannot be written', async () => {
    const { first, second } = await two();
    phone.kept.add('0x' + '11'.repeat(20));
    phone.keys!.rename = async () => {
      throw new Error('the lock on the keys is lost');
    };
    await useLiveStore.getState().loadWallets();
    await settled();
    expect(on()).toEqual([first, second].sort());
  }, 30_000);

  it('keeps them while another wallet in the app is the same account', async () => {
    await liveService().import(ABANDON, PW, 'mainnet', 'First', '', evm);
    await liveService().importPrivateKey(ABANDON_KEY, PW, 'mainnet', 'Its key', evm);
    const [a, b] = await addresses();
    expect(a).toBe(b);
    phone.kept = new Set([a!]);
    await remove('First');
    expect(on()).toEqual([a]);
    await remove('Its key');
    expect(on()).toEqual([]);
  }, 30_000);

  it('takes every account’s keys on a reset', async () => {
    await two();
    await useLiveStore.getState().resetLiveWallet();
    expect(on()).toEqual([]);
  }, 30_000);

  it('takes the keys before a reset wipes the wallets, so an app killed between leaves none', async () => {
    await two();
    const atWipe: number[] = [];
    const wipe = storage.remove.bind(storage);
    storage.remove = async (key) => {
      if (key === 'liveWallets') atWipe.push(phone.kept.size);
      await wipe(key);
    };
    await useLiveStore.getState().resetLiveWallet();
    expect(atWipe).toEqual([0]);
  }, 30_000);

  it('holds back no removal and no reset where the phone cannot take the keys', async () => {
    await two();
    const no = async () => {
      throw new Error('the disk would not');
    };
    phone.keys!.remove = no;
    phone.keys!.removeAll = no;
    await remove('First');
    expect((await liveService().listWallets()).map((w) => w.name).sort()).toEqual(['Coins', 'Second']);
    await useLiveStore.getState().resetLiveWallet();
    expect(await liveService().listWallets()).toEqual([]);
  }, 30_000);

  it('takes them however it left, at the next read of the list: a restore, a removal the phone did not finish', async () => {
    const { first, second } = await two();
    phone.kept.add('0x' + '11'.repeat(20));
    await useLiveStore.getState().loadWallets();
    await settled();
    expect(on()).toEqual([first, second].sort());
  }, 30_000);

  it('takes nothing where the list read is empty, which a record that answered nothing also gives', async () => {
    const { first, second } = await two();
    await storage.remove('liveWallets');
    await useLiveStore.getState().loadWallets();
    await settled();
    expect(on()).toEqual([first, second].sort());
  }, 30_000);
});
