// The Base address of every Evrmore address of the open Base account's words, through the real
// wallet service. SATORI's airdrop gave each Evrmore address its own allotment, on that address's
// own key, so an address left out here is SATORI a person is shown as gone.
//
// The Evrmore server is a fake that knows which addresses were used; words are made fresh each run.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HDKey } from '@scure/bip32';
import { generateMnemonic, mnemonicToSeedSync } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';

vi.mock('./engine', async (original) => ({
  ...(await original<typeof import('./engine')>()),
  loadEvmModules: async () => await import('./evm'),
}));

import { MemoryStorageAdapter, setStorageForTests } from '../storage';
import { RAVENCOIN_MAINNET, EVRMORE_MAINNET } from './chainParams';
import type { ElectrumClient } from './electrumTypes';
import { publicKeyToEvmAddress } from './evm';
import { addressToElectrumScripthash, deriveAddress } from './keys';
import { LiveWalletService, type WalletEntry } from './liveWallet';
import { ELECTRUM_METHODS } from './network';

let words: string;
let seed: Uint8Array;
let used: Set<string>;
let storage: MemoryStorageAdapter;

const fresh = () => generateMnemonic(wordlist);
/** The Base address of the key at `path`, worked out apart from the wallet's own code. */
const at = (path: string, of = seed) => publicKeyToEvmAddress(HDKey.fromMasterSeed(of).derive(path).publicKey!);
const evr = (rest: string) => `m/44'/175'/${rest}`;
const usedOnEvrmore = (account: number, change: 0 | 1, index: number) =>
  used.add(addressToElectrumScripthash(deriveAddress(seed, EVRMORE_MAINNET, account, change, index).address));

const client = (): ElectrumClient => ({
  connect: async () => {},
  isConnected: () => true,
  endpoint: () => 'wss://fake',
  close: () => {},
  request: async (method: string, params: unknown[] = []) => {
    if (method !== ELECTRUM_METHODS.getHistory) throw new Error(`unexpected ${method}`);
    return (used.has(params[0] as string) ? [{ tx_hash: 'a'.repeat(64), height: 1 }] : []) as never;
  },
});

const openBase = (svc: LiveWalletService, phrase = words, passphrase = '') =>
  svc.import(phrase, '', 'mainnet', 'Base', passphrase, { family: 'evm' });
const paths = (keys: { path: string }[]) => keys.map((k) => k.path).sort();

/** Change what the store holds of the wallet called `name`, as a scan would have. */
async function record(name: string, patch: Partial<WalletEntry>): Promise<void> {
  const store = (await storage.get<{ wallets: WalletEntry[] }>('liveWallets'))!;
  Object.assign(store.wallets.find((w) => w.name === name)!, patch);
  await storage.set('liveWallets', store);
}

beforeEach(() => {
  storage = new MemoryStorageAdapter();
  setStorageForTests(storage);
  words = fresh();
  seed = mnemonicToSeedSync(words);
  used = new Set();
});
afterEach(() => vi.restoreAllMocks());

describe('the Evrmore addresses of the open Base account', () => {
  it.each([
    ['a wallet never moved from the old app', undefined],
    ['a wallet moved from the old app', { owesScan: true }],
  ])('are every receive and change address its scan found: %s', async (_name, how) => {
    usedOnEvrmore(0, 0, 3);
    usedOnEvrmore(0, 1, 1);
    const svc = new LiveWalletService(client());
    await svc.import(words, '', 'mainnet', 'Evrmore', '', how);
    await svc.discoverUsedAddresses();
    await openBase(svc);

    const { keys, unscanned } = await svc.satoriEvrKeyAddresses();
    expect(unscanned).toEqual([]);
    expect(paths(keys)).toEqual(["0'/0/0", "0'/0/1", "0'/0/2", "0'/0/3", "0'/1/0", "0'/1/1"].map(evr));
    // Each path is the one whose key signs for the address beside it.
    for (const key of keys) expect(key.address).toBe(at(key.path));
  });

  it('hold one the person made with New address and never used', async () => {
    const svc = new LiveWalletService(client());
    await svc.import(words, '', 'mainnet', 'Evrmore');
    await svc.addReceiveAddress();
    await openBase(svc);
    expect(paths((await svc.satoriEvrKeyAddresses()).keys)).toEqual(["0'/0/0", "0'/0/1"].map(evr));
  });

  it("hold every account of the words, each at its own account's path", async () => {
    usedOnEvrmore(0, 0, 0);
    usedOnEvrmore(1, 0, 1);
    usedOnEvrmore(1, 1, 0);
    const svc = new LiveWalletService(client());
    await svc.import(words, '', 'mainnet', 'Evrmore');
    await svc.discoverUsedAddresses();
    await record('Account 2', { addressCount: 2, changeCount: 1 });
    await openBase(svc);
    const { keys } = await svc.satoriEvrKeyAddresses();
    expect(paths(keys)).toEqual(["0'/0/0", "1'/0/0", "1'/0/1", "1'/1/0"].map(evr));
    for (const key of keys) expect(key.address).toBe(at(key.path));
  });

  it("always hold today's one key, at the account's own index", async () => {
    const svc = new LiveWalletService(client());
    await svc.import(words, '', 'mainnet', 'Evrmore');
    await openBase(svc);
    await svc.addEvmAccount();
    await svc.addEvmAccount();
    const { keys } = await svc.satoriEvrKeyAddresses();
    expect(paths(keys)).toEqual(["0'/0/0", "0'/0/2"].map(evr));
    expect(keys.map((k) => k.address)).toContain(svc.satoriEvrKeyAddress());
  });

  it("are today's one key alone where the words have no Evrmore wallet here", async () => {
    const svc = new LiveWalletService(client());
    await openBase(svc);
    expect(await svc.satoriEvrKeyAddresses()).toEqual({ keys: [{ path: evr("0'/0/0"), address: svc.satoriEvrKeyAddress() }], unscanned: [] });
  });

  it('leave out other words, the same words under a passphrase, and Ravencoin', async () => {
    const svc = new LiveWalletService(client());
    await svc.import(words, '', 'mainnet', 'Evrmore');
    await svc.import(fresh(), '', 'mainnet', 'Other words');
    await record('Other words', { addressCount: 5 });
    await svc.import(words, '', 'mainnet', 'With a passphrase', 'extra');
    await record('With a passphrase', { addressCount: 6 });
    await svc.import(words, '', 'ravencoin-mainnet', 'Ravencoin');
    await record('Ravencoin', { addressCount: 7, changeCount: 7 });
    // Ravencoin takes its first key from the same path, so only its chain tells it apart.
    expect((await svc.listWallets()).find((w) => w.name === 'Ravencoin')!.address).toBe(
      deriveAddress(seed, RAVENCOIN_MAINNET, 0, 0, 0).address,
    );
    await openBase(svc);
    expect(paths((await svc.satoriEvrKeyAddresses()).keys)).toEqual([evr("0'/0/0")]);

    // The other way round: under the passphrase only that wallet's record counts.
    await openBase(svc, words, 'extra');
    const { keys } = await svc.satoriEvrKeyAddresses();
    expect(keys).toHaveLength(6);
    const other = mnemonicToSeedSync(words, 'extra');
    for (const key of keys) expect(key.address).toBe(at(key.path, other));
  });

  it('name the wallets of these words that still owe their scan, and no others', async () => {
    const svc = new LiveWalletService(client());
    // As the move leaves them. Other words owe theirs too, under the same name: an address tells them apart.
    await svc.import(words, '', 'mainnet', 'Evrmore', '', { owesScan: true });
    const mine = svc.activeWalletId()!;
    await svc.import(fresh(), '', 'mainnet', 'Theirs', '', { owesScan: true });
    await record('Theirs', { name: 'Evrmore' });
    await openBase(svc);
    expect((await svc.satoriEvrKeyAddresses()).unscanned).toEqual([mine]);
    // Its scan over: the first of the name is mine.
    await record('Evrmore', { widerScanned: true });
    expect((await svc.satoriEvrKeyAddresses()).unscanned).toEqual([]);
  });

  it('take the larger record where the same words are here twice', async () => {
    const svc = new LiveWalletService(client());
    await svc.import(words, '', 'mainnet', 'One');
    await svc.import(words, '', 'mainnet', 'Two');
    await record('One', { addressCount: 2, changeCount: 3 });
    await record('Two', { addressCount: 4, changeCount: 1 });
    await openBase(svc);
    expect((await svc.satoriEvrKeyAddresses()).keys).toHaveLength(4 + 3);
  });

  it('are none for a single imported key, whatever else the app holds', async () => {
    const svc = new LiveWalletService(client());
    await svc.import(words, '', 'mainnet', 'Evrmore');
    await record('Evrmore', { addressCount: 4, changeCount: 4 });
    const { privateKey } = HDKey.fromMasterSeed(seed).derive(evr("0'/0/0"));
    await svc.importPrivateKey(`0x${Buffer.from(privateKey!).toString('hex')}`, '', 'mainnet', 'Key', { family: 'evm' });
    expect(svc.getAddress()).toBe(at(evr("0'/0/0")));
    expect(await svc.satoriEvrKeyAddresses()).toEqual({ keys: [], unscanned: [] });
  });

  it('are none, and nothing is derived, on a wallet that is not on Base', async () => {
    const svc = new LiveWalletService(client());
    await svc.import(words, '', 'mainnet', 'Evrmore');
    expect((await svc.satoriEvrKeyAddresses()).keys).toEqual([]);
  });
});

describe('the keys behind them', () => {
  it('are zeroed: no key derived on the way is left standing', async () => {
    const svc = new LiveWalletService(client());
    await svc.import(words, '', 'mainnet', 'Evrmore');
    await record('Evrmore', { addressCount: 30, changeCount: 5 });
    await openBase(svc);
    const buffers: Uint8Array[] = [];
    const note = (node: HDKey) => {
      if (node.privateKey) buffers.push(node.privateKey);
      return node;
    };
    const child = HDKey.prototype.deriveChild;
    vi.spyOn(HDKey.prototype, 'deriveChild').mockImplementation(function (this: HDKey, index: number) {
      return note(child.call(this, index));
    });
    const master = HDKey.fromMasterSeed;
    vi.spyOn(HDKey, 'fromMasterSeed').mockImplementation((...args) => note(master.apply(HDKey, args)));

    expect((await svc.satoriEvrKeyAddresses()).keys).toHaveLength(35);
    const standing = buffers.filter((b) => b.some((byte) => byte !== 0));
    expect(buffers.length).toBeGreaterThan(35);
    expect(standing).toHaveLength(0);
  });

  it('stop at a lock: no address of a wiped seed is ever given', async () => {
    const svc = new LiveWalletService(client());
    await svc.import(words, '', 'mainnet', 'Evrmore');
    await record('Evrmore', { addressCount: 200 });
    await openBase(svc);
    const asked = svc.satoriEvrKeyAddresses();
    setTimeout(() => svc.lock(), 0);
    await expect(asked).rejects.toThrow(/locked/);
  });
});

describe('500 used addresses', () => {
  it('are derived once while the wallet is open, in slices that let the screen move', async () => {
    const svc = new LiveWalletService(client());
    await svc.import(words, '', 'mainnet', 'Evrmore');
    await record('Evrmore', { addressCount: 400, changeCount: 100 });
    await openBase(svc);
    const derived = vi.spyOn(HDKey.prototype, 'deriveChild');

    let turns = 0;
    let longest = 0;
    let last = performance.now();
    const beat = () => {
      const now = performance.now();
      longest = Math.max(longest, now - last);
      last = now;
      turns += 1;
      timer = setTimeout(beat, 0);
    };
    let timer = setTimeout(beat, 0);
    const cpu = process.cpuUsage();
    const start = performance.now();
    const { keys } = await svc.satoriEvrKeyAddresses();
    const took = performance.now() - start;
    const busy = process.cpuUsage(cpu).user / 1000;
    clearTimeout(timer);
    process.stdout.write(
      `>> 500 addresses: ${took.toFixed(0)} ms, ${busy.toFixed(0)} ms of CPU, longest hold ${longest.toFixed(0)} ms, ${turns} turns, ${derived.mock.calls.length} derivations\n`,
    );
    expect(keys).toHaveLength(500);
    // From the seed for each address it is five derivations an address, 2,500.
    expect(derived.mock.calls.length).toBeLessThan(1_000);
    expect(turns).toBeGreaterThan(10);

    // Asked again, as at every read: nothing but the look at whose words the record is.
    derived.mockClear();
    expect((await svc.satoriEvrKeyAddresses()).keys).toEqual(keys);
    expect(derived.mock.calls.length).toBeLessThan(10);
  });
});
