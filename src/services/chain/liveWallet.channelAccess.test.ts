// What a payment channel is made with: the wallet's own server, chain, keys and plain coins, and
// none of it while the wallet is locked.
import { beforeEach, describe, expect, it } from 'vitest';
import { bytesToHex } from '@noble/hashes/utils';
import { GAP_LIMIT, LiveWalletService, MAX_RECEIVE_ADDRESSES, type WalletEntry } from './liveWallet';
import { MemoryStorageAdapter, getStorage, setStorageForTests } from '../storage';
import { ELECTRUM_METHODS } from './network';
import { addressToHash160, deriveAddress, mnemonicToSeed, p2pkhScript } from './keys';
import { EVRMORE_MAINNET } from './chainParams';
import type { ElectrumClient } from './electrumTypes';
import { coherentUtxos } from '../../test/prevout';
import { InterleavedStorage } from '../../test/interleavedStorage';

// BIP39's own test vector.
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

beforeEach(() => setStorageForTests(new MemoryStorageAdapter()));

describe('what a channel is made with', () => {
  it('is this wallet: its server, its chain, its first key first, and its plain coins when asked', async () => {
    const raws = new Map<string, string>();
    let listed: object[] = [];
    const asked: string[] = [];
    const client: ElectrumClient = {
      connect: async () => {},
      isConnected: () => true,
      endpoint: () => 'wss://fake',
      close: () => {},
      request: async (method: string, params: unknown[] = []) => {
        asked.push(method);
        if (method === ELECTRUM_METHODS.listUnspent) return listed as never;
        if (method === ELECTRUM_METHODS.txGet) return raws.get(params[0] as string) as never;
        throw new Error(`unexpected method ${method}`);
      },
    };
    const service = new LiveWalletService(client);
    await service.import(PHRASE, 'pw');
    const first = service.deriveKey(0);
    const script = bytesToHex(p2pkhScript(addressToHash160(first.address).hash));
    const [coin] = coherentUtxos([{ tx_hash: 'a'.repeat(64), tx_pos: 0, height: 10, value: 100_000_000 }], raws, script);

    asked.length = 0;
    const access = await service.channelAccess();
    expect(access.client).toBe(client);
    expect(access.net.chainId).toBe('evrmore-mainnet');
    expect(bytesToHex(access.keys[0].publicKey)).toBe(bytesToHex(first.publicKey));
    // No coin is asked for until it is wanted.
    expect(asked).not.toContain(ELECTRUM_METHODS.listUnspent);

    listed = [coin];
    const coins = await access.coins();
    const mine = coins.filter((c) => bytesToHex(c.publicKey) === bytesToHex(first.publicKey));
    expect(mine).toEqual([
      { txid: coin.tx_hash, vout: 0, valueSats: 100_000_000n, scriptPubKeyHex: script, privateKey: first.privateKey, publicKey: first.publicKey },
    ]);

    service.lock();
    await expect(service.channelAccess()).rejects.toThrow();
  });
});

// Another wallet of the same words gives out the key of its first address with no history, so no scan finds it.
describe('a key of the next addresses, named by a record of the person\'s own', () => {
  const OTHER = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
  // Nothing here asks a server.
  const silent: ElectrumClient = {
    connect: async () => {},
    isConnected: () => true,
    endpoint: () => 'wss://fake',
    close: () => {},
    request: async (method: string) => {
      throw new Error(`asked a server: ${method}`);
    },
  };
  type Store = { rev: number; activeId: string; wallets: WalletEntry[] };
  const store = async () => (await getStorage().get<Store>('liveWallets'))!;
  const counts = async (id?: string) => {
    const { wallets, activeId } = await store();
    const { addressCount, changeCount } = wallets.find((w) => w.id === (id ?? activeId))!;
    return { receive: addressCount ?? 1, change: changeCount ?? 0 };
  };
  const setEntry = async (change: Partial<WalletEntry>) => {
    const now = await store();
    await getStorage().set('liveWallets', { ...now, wallets: now.wallets.map((w) => ({ ...w, ...change })) });
  };
  const keyAt = async (index: number, change: 0 | 1 = 0, account = 0, phrase = PHRASE) =>
    bytesToHex(deriveAddress(await mnemonicToSeed(phrase), EVRMORE_MAINNET, account, change, index).publicKey);
  const hexes = (keys: readonly { publicKey: Uint8Array }[] | null) => keys?.map((k) => bytesToHex(k.publicKey)) ?? null;
  async function wallet(phrase = PHRASE) {
    const service = new LiveWalletService(silent);
    await service.import(phrase, 'pw');
    return service;
  }

  it('the one right after the last is reached: the count is raised by one, and it is there after a restart', async () => {
    const service = await wallet();
    await service.addReceiveAddress();
    const next = await keyAt(2);
    const { keys, reach } = await service.channelAccess();
    expect(hexes(keys)).toEqual([await keyAt(0), await keyAt(1)]);
    // It comes among keys of others, as a record names them.
    expect(hexes(await reach([await keyAt(0, 0, 0, OTHER), next]))).toEqual([...hexes(keys)!, next]);
    expect(await counts()).toEqual({ receive: 3, change: 0 });

    const again = new LiveWalletService(silent);
    expect(await again.unlock('pw')).toBe(true);
    expect(hexes((await again.channelAccess()).keys)).toEqual([...hexes(keys)!, next]);
  });

  it('the one GAP_LIMIT further on is reached, and one more is not: nothing is written', async () => {
    const service = await wallet();
    const { reach } = await service.channelAccess();
    const before = await store();
    expect(await reach([await keyAt(GAP_LIMIT + 1)])).toBeNull();
    expect(await store()).toEqual(before);
    expect(hexes(await reach([await keyAt(GAP_LIMIT)]))?.at(-1)).toBe(await keyAt(GAP_LIMIT));
    expect(await counts()).toEqual({ receive: GAP_LIMIT + 1, change: 0 });
  });

  it('one of the change chain is reached there, and the receive chain stays as it is', async () => {
    const service = await wallet();
    const { reach } = await service.channelAccess();
    expect(await reach([await keyAt(GAP_LIMIT, 1)])).toBeNull();
    const change = await keyAt(3, 1);
    expect(hexes(await reach([change]))).toContain(change);
    expect(await counts()).toEqual({ receive: 1, change: 4 });
  });

  it('of several, each is looked for past the one before it, in whatever order they are named', async () => {
    const service = await wallet();
    const { reach } = await service.channelAccess();
    const far = await keyAt(30);
    const near = await keyAt(15);
    expect(hexes(await reach([far, near]))).toEqual(expect.arrayContaining([far, near]));
    expect(await counts()).toEqual({ receive: 31, change: 0 });
  });

  it('it is looked for in the account that is open', async () => {
    const service = await wallet();
    await setEntry({ account: 1 });
    service.lock();
    const open = new LiveWalletService(silent);
    expect(await open.unlock('pw')).toBe(true);
    const { reach } = await open.channelAccess();
    expect(await reach([await keyAt(1, 0, 0)])).toBeNull();
    expect(await counts()).toEqual({ receive: 1, change: 0 });
    expect(hexes(await reach([await keyAt(1, 0, 1)]))).toEqual([await keyAt(0, 0, 1), await keyAt(1, 0, 1)]);
  });

  it("another wallet's keys raise nothing, and neither does any for a wallet of one key", async () => {
    const service = await wallet();
    const before = await store();
    const { reach } = await service.channelAccess();
    expect(await reach([await keyAt(0, 0, 0, OTHER), await keyAt(1, 0, 0, OTHER)])).toBeNull();
    expect(await reach([])).toBeNull();
    expect(await store()).toEqual(before);

    setStorageForTests(new MemoryStorageAdapter());
    const single = new LiveWalletService(silent);
    await single.importPrivateKey(service.deriveKey(0).wif, 'pw');
    const alone = await store();
    const { reach: ofOne } = await single.channelAccess();
    expect(await ofOne([await keyAt(1)])).toBeNull();
    expect(hexes(await ofOne([await keyAt(0)]))).toEqual([await keyAt(0)]);
    expect(await store()).toEqual(alone);
  });

  it('the one past the count is given as the count stands: nothing is written and no server is asked', async () => {
    const service = await wallet();
    const { next, reach } = await service.channelAccess();
    const before = await store();
    expect(bytesToHex((await next())!.publicKey)).toBe(await keyAt(1));
    expect(await store()).toEqual(before);
    await reach([await keyAt(3)]);
    expect(bytesToHex((await next())!.publicKey)).toBe(await keyAt(4));
  });

  it('a wallet of one key has none past it, and neither has one at the last address it may have', async () => {
    const service = await wallet();
    await setEntry({ addressCount: MAX_RECEIVE_ADDRESSES - 1 });
    const { next } = await service.channelAccess();
    expect((await next())!.index).toBe(MAX_RECEIVE_ADDRESSES - 1);
    await setEntry({ addressCount: MAX_RECEIVE_ADDRESSES });
    expect(await next()).toBeNull();

    const { wif } = service.deriveKey(0);
    setStorageForTests(new MemoryStorageAdapter());
    const single = new LiveWalletService(silent);
    await single.importPrivateKey(wif, 'pw');
    expect(await (await single.channelAccess()).next()).toBeNull();
  }, 60_000);

  it('none is given for a wallet locked, or left for another, since it was asked for', async () => {
    const service = await wallet();
    await service.import(OTHER, 'pw');
    const [first, other] = (await service.listWallets()).map((w) => w.id);
    await service.switchWallet(first);
    await service.unlock('pw');
    const { next } = await service.channelAccess();
    await service.switchWallet(other);
    await service.unlock('pw');
    await expect(next()).rejects.toThrow();
    service.lock();
    await expect(next()).rejects.toThrow();
  }, 60_000);

  it('the last address a wallet may have is reached, and none past it', async () => {
    const service = await wallet();
    await setEntry({ addressCount: MAX_RECEIVE_ADDRESSES - 1 });
    const { reach } = await service.channelAccess();
    expect(await reach([await keyAt(MAX_RECEIVE_ADDRESSES)])).toBeNull();
    expect(await reach([await keyAt(MAX_RECEIVE_ADDRESSES - 1)])).toHaveLength(MAX_RECEIVE_ADDRESSES);
    expect(await reach([await keyAt(MAX_RECEIVE_ADDRESSES)])).toBeNull();
    expect((await counts()).receive).toBe(MAX_RECEIVE_ADDRESSES);
  }, 60_000);

  describe('while it is looked for', () => {
    let storage: InterleavedStorage;
    beforeEach(() => setStorageForTests((storage = new InterleavedStorage())));

    it('an address added in another window is not taken back', async () => {
      const service = await wallet();
      const { reach } = await service.channelAccess();
      const window2 = new LiveWalletService(silent);
      expect(await window2.unlock('pw')).toBe(true);
      const third = await keyAt(1);
      // Before the look, and between the look and its write.
      storage.afterRead(async () => {
        for (let i = 0; i < 4; i++) await window2.addReceiveAddress();
      });
      expect(await reach([third])).toHaveLength(5);
      expect((await counts()).receive).toBe(5);
    });

    // The look reads the store four times: before its turn to write, in it, just before the write, and for the keys.
    // A switch writes too: begun at one read, it is through at that read or `later` reads after it.
    for (const [nth, later, when] of [
      [1, 0, 'before its turn to write'],
      [1, 3, 'before its turn to write, by a switch whose own turn is first'],
      [2, 2, 'in its turn'],
      [3, 1, 'just before the write'],
      [4, 0, 'when the keys are read'],
    ] as const) {
      it(`a wallet left for another gives no key, and neither is raised by the other's: ${when}`, async () => {
        const service = await wallet();
        const mine = (await store()).activeId;
        await new LiveWalletService(silent).import(OTHER, 'pw');
        const other = (await store()).wallets.find((w) => w.id !== mine)!.id;
        // The other's are its first and a later one than mine, so that a count says whose key raised it.
        const names = [await keyAt(1), await keyAt(0, 0, 0, OTHER), await keyAt(4, 0, 0, OTHER)];
        const { reach } = await service.channelAccess();
        storage.afterRead(async () => {
          const switched = service.switchWallet(other);
          const through = async () => {
            await switched;
            expect(await service.unlock('pw')).toBe(true);
          };
          if (later) storage.afterRead(through, later);
          else await through();
        }, nth);
        await expect(reach(names)).rejects.toThrow('another wallet is open');
        // The other is the one open, and mine has at most its own key.
        expect(service.activeWalletId()).toBe(other);
        expect(await counts(other)).toEqual({ receive: 1, change: 0 });
        expect(await counts(mine)).toEqual({ receive: nth === 1 ? 1 : 2, change: 0 });
        // Asked again, it is still refused.
        await expect(reach(names)).rejects.toThrow('another wallet is open');
        expect(await counts(other)).toEqual({ receive: 1, change: 0 });
      }, 60_000);
    }

    // At each read of the store: before its turn to write, in it, just before the write, and after.
    for (const nth of [1, 2, 3, 4]) {
      it(`a wallet locked at read ${nth} gives no key`, async () => {
        const service = await wallet();
        const { reach } = await service.channelAccess();
        storage.afterRead(async () => service.lock(), nth);
        await expect(reach([await keyAt(1)])).rejects.toThrow('locked');
        // Written before the lock, or not at all.
        expect((await counts()).receive).toBe(nth < 3 ? 1 : 2);
      });
    }
  });
});
