// @vitest-environment jsdom
// The addresses the alerts watch of a words wallet: the real wallet service and
// stored records, a stand-in Electrum server, published BIP-39 phrases.

import { bytesToHex } from '@noble/hashes/utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { liveServers, runCheck, type CheckState, type Servers } from '../alerts/run';
import { makeTx, Server } from '../alerts/testing/electrum';
import type { Watch } from '../alerts/watch';
import { forgetPhoneLock, passPhoneLock } from '../phoneLock';
import { getStorage, MemoryStorageAdapter, setStorageForTests } from '../storage';
import { BITCOIN_MAINNET, EVRMORE_MAINNET, LITECOIN_MAINNET, RAVENCOIN_MAINNET, XFER_MAINNET } from './chainParams';
import type { ElectrumClient } from './electrumTypes';
import { addressToElectrumScripthash, deriveAddress, mnemonicToSeed, p2pkScript, publicChain, scriptToElectrumScripthash } from './keys';
import { LiveWalletService, type LiveNetworkId, type WalletEntry } from './liveWallet';
import { answeredChain } from '../../test/electrumChain';

/** Every seed the public chains were made from. */
const seeds = vi.hoisted(() => [] as Uint8Array[]);
vi.mock('./keys', async (original) => {
  const real = await original<typeof import('./keys')>();
  return {
    ...real,
    publicChain: (...args: Parameters<typeof real.publicChain>) => {
      seeds.push(args[0]);
      return real.publicChain(...args);
    },
  };
});
// The Android app: a wallet with no password opens after the phone's lock.
vi.mock('#platform-native', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  nativePhoneLock: async () => 'passed' as const,
}));

// BIP-39's published vectors.
const A = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const B = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const PW = 'password-one';
const APP_PW = 'password-of-the-app';
const KEY_HEX = '0c28fca386c7a227600b2fe50b7cae11ec86d3bf1fbe471be89827e19d72aa1d';
const WALLETS = 'liveWallets';

const dead = () =>
  ({ connect: async () => { throw new Error('no network'); }, isConnected: () => false, close: () => {}, request: async () => { throw new Error('no network'); } }) as unknown as ElectrumClient;

let svc: LiveWalletService;
let server: Server;
const connect = () => server.client();

const record = async () => (await getStorage().get<{ wallets: WalletEntry[] }>(WALLETS))!;
/** Adds a wallet of `phrase` and returns its id. */
async function add(phrase: string, password = '', network: LiveNetworkId = 'mainnet') {
  await svc.import(phrase, password, network);
  return (await record()).wallets.at(-1)!.id;
}
async function edit(id: string, change: (entry: WalletEntry) => void) {
  const store = await record();
  change(store.wallets.find((w) => w.id === id)!);
  await getStorage().set(WALLETS, store);
}
const at = async (phrase: string, index: number, change: 0 | 1 = 0, net = EVRMORE_MAINNET, legacy = false, account = 0) =>
  deriveAddress(await mnemonicToSeed(phrase), net, account, change, index, legacy).address;
/** Someone pays `to`, from coins that are not the wallet's. */
let paid = 0;
const pay = (to: string, value = 100n, height = 900) =>
  server.add(makeTx([{ txid: (++paid).toString(16).padStart(64, 'e'), vout: 0 }], [{ to, value }]), height);
const range = async (phrase: string, count: number, change: 0 | 1 = 0, net = EVRMORE_MAINNET, legacy = false) => {
  const seed = await mnemonicToSeed(phrase);
  return Array.from({ length: count }, (_, i) => deriveAddress(seed, net, 0, change, i, legacy).address);
};
const found = async (id: string) => (await svc.watchedAddresses(id, connect))!;

beforeEach(async () => {
  setStorageForTests(new MemoryStorageAdapter());
  server = new Server();
  svc = new LiveWalletService(dead());
  forgetPhoneLock();
  await passPhoneLock();
  seeds.length = 0;
});

describe('publicChain', () => {
  it("makes deriveAddress's addresses on every kind of chain", async () => {
    const seed = await mnemonicToSeed(A);
    for (const net of [EVRMORE_MAINNET, RAVENCOIN_MAINNET, LITECOIN_MAINNET, BITCOIN_MAINNET, XFER_MAINNET]) {
      for (const [account, change, legacy] of [[0, 0, false], [1, 1, false], [0, 1, true], [2, 0, true]] as const) {
        const chain = publicChain(seed, net, account, change, legacy);
        for (const index of [0, 1, 27]) {
          const whole = deriveAddress(seed, net, account, change, index, legacy);
          expect(chain(index)).toEqual({ address: whole.address, publicKey: whole.publicKey });
        }
      }
    }
    expect(seed.some((b) => b !== 0)).toBe(true);
  });
});

describe('the addresses of a wallet never opened', () => {
  it('rule 1: an unused one is watched at its first 20', async () => {
    const id = await add(A);
    await add(B);
    expect(await found(id)).toEqual({ addresses: await range(A, 20), rewardScripthashes: [], complete: true });
  });

  it('rule 1: paid on its second address and past its 20th, both are watched, with the next 20 after the last', async () => {
    const id = await add(A);
    await add(B);
    for (const i of [1, 19, 35]) pay(await at(A, i));
    expect((await found(id)).addresses).toEqual(await range(A, 56));
  });

  it('keeps every address the wallet itself lists', async () => {
    const id = await add(A);
    await edit(id, (w) => (w.addressCount = 33));
    expect((await found(id)).addresses).toEqual(await range(A, 33));
  });

  it('stops at the most a wallet derives, whatever the server says', async () => {
    const id = await add(A);
    let asked = 0;
    const all = () =>
      ({ connect: async () => {}, isConnected: () => true, close: () => {}, request: async () => (asked++, [{ tx_hash: 'a'.repeat(64), height: 1 }]) }) as unknown as ElectrumClient;
    const out = (await svc.watchedAddresses(id, all))!;
    // Receive and change: 500 of each.
    expect([out.addresses.length, asked]).toEqual([1000, 1000]);
  }, 60_000);

  it('rule 7: a change chain that was used is watched, an unused one is not', async () => {
    const id = await add(A);
    pay(await at(A, 2, 1));
    expect((await found(id)).addresses).toEqual([...(await range(A, 20)), ...(await range(A, 23, 1))]);
  });

  it('the legacy chains where used', async () => {
    const id = await add(A, '', 'litecoin-mainnet');
    const legacy = (i: number, change: 0 | 1) => at(A, i, change, LITECOIN_MAINNET, true);
    expect((await found(id)).addresses).toEqual(await range(A, 20, 0, LITECOIN_MAINNET));
    pay(await legacy(3, 0));
    pay(await legacy(0, 1));
    expect((await found(id)).addresses).toEqual([
      ...(await range(A, 20, 0, LITECOIN_MAINNET)),
      ...(await range(A, 24, 0, LITECOIN_MAINNET, true)),
      ...(await range(A, 21, 1, LITECOIN_MAINNET, true)),
    ]);
  });

  it('a further account of the words is walked at its own path', async () => {
    const id = await add(A);
    const first = await at(A, 0, 0, EVRMORE_MAINNET, false, 1);
    await edit(id, (w) => {
      w.account = 1;
      w.address = first;
    });
    expect((await found(id)).addresses[0]).toBe(first);
  });

  it('on a chain that pays block rewards to a bare key, with those scripts, and counts them as use', async () => {
    const id = await add(A, '', 'xfer-mainnet');
    const seed = await mnemonicToSeed(A);
    const reward = (i: number) => scriptToElectrumScripthash(p2pkScript(deriveAddress(seed, XFER_MAINNET, 0, 0, i).publicKey));
    const used = reward(4);
    const client = () => {
      const real = server.client();
      return { ...real, request: async (m: string, p: unknown[] = []) => (p[0] === used ? [{ tx_hash: 'a'.repeat(64), height: 1 }] : real.request(m, p)) } as ElectrumClient;
    };
    const out = (await svc.watchedAddresses(id, client))!;
    expect(out.addresses).toEqual(await range(A, 25, 0, XFER_MAINNET));
    expect(out.rewardScripthashes).toEqual(Array.from({ length: 25 }, (_, i) => reward(i)));
  });

  it("rule 7: with the watch made of them, what the wallet sends itself is not told, another's money is", async () => {
    const id = await add(A);
    const [r0, r1, r2, c0] = [await at(A, 0), await at(A, 1), await at(A, 2), await at(A, 0, 1)];
    const other = await at(B, 0);
    const first = pay(r0, 1000n);
    const sent = server.add(makeTx([{ txid: first.id, vout: 0 }], [{ to: other, value: 100n }, { to: c0, value: 890n }]), 901);
    const watch: Watch = {
      v: 1,
      hideBalances: false,
      accounts: [{ key: 'k', walletId: id, walletName: 'W', kind: 'utxo', chain: 'mainnet', addresses: (await found(id)).addresses }],
    };
    const state: CheckState = {};
    const told: unknown[] = [];
    const look = () =>
      runCheck(watch, state, async (key, alerts, next) => void ((state[key] = next), told.push(...alerts)), {
        servers: { ...liveServers, electrum: connect } as Servers,
      });
    await look();
    // New since the first look: the change is spent to the wallet's own second address.
    server.add(makeTx([{ txid: sent.id, vout: 1 }], [{ to: r1, value: 880n }]), 0);
    await look();
    expect(told).toEqual([]);
    pay(r2, 700n, 0);
    await look();
    expect(told).toHaveLength(1);
  });
});

describe('rule 3: public addresses only', () => {
  it('no phrase, seed, private key or extended key is in the answer', async () => {
    const id = await add(A);
    pay(await at(A, 1, 1));
    const out = await found(id);
    expect(Object.keys(out).sort()).toEqual(['addresses', 'complete', 'rewardScripthashes']);
    const json = JSON.stringify(out);
    const seed = await mnemonicToSeed(A);
    const secrets = [A, 'abandon', bytesToHex(seed), 'xpub', 'xprv'];
    for (let i = 0; i < 3; i++) {
      const key = deriveAddress(seed, EVRMORE_MAINNET, 0, 0, i);
      secrets.push(key.wif, bytesToHex(key.privateKey));
    }
    for (const secret of secrets) expect(json).not.toContain(secret);
  });
});

describe('rule 4: the open wallet and the store are untouched', () => {
  it('asks with the seed already wiped, and changes nothing stored or open', async () => {
    const id = await add(A);
    const open = await add(B, PW, 'ravencoin-mainnet');
    const before = JSON.stringify(await record());
    const session = () => [svc.activeWalletId(), svc.isUnlocked(), svc.getAddress(0), svc.network(), svc.appUnlocked()];
    const was = session();
    let kept = 0;
    server.onAsk = () => (kept += seeds.filter((s) => s.some((b) => b !== 0)).length);
    pay(await at(A, 1));
    await found(id);
    await found(open);
    expect(seeds.length).toBeGreaterThan(0);
    expect(kept).toBe(0);
    expect(session()).toEqual(was);
    expect(JSON.stringify(await record())).toBe(before);
  });

  it('a lock in the middle ends the asking and leaves no seed', async () => {
    const id = await add(A);
    for (const i of [19, 38]) pay(await at(A, i));
    server.onAsk = () => svc.lockApp();
    const out = await found(id);
    expect(server.asked).toBe(20);
    expect(out.complete).toBe(false);
    expect(seeds.every((s) => s.every((b) => b === 0))).toBe(true);
    expect(svc.isUnlocked()).toBe(false);
  });

  it('a lock while the wallet is being opened gives nothing and asks nothing', async () => {
    const id = await add(A);
    const out = svc.watchedAddresses(id, connect);
    svc.lockApp();
    expect(await out).toBeNull();
    expect(server.asked).toBe(0);
    expect(seeds.every((s) => s.every((b) => b === 0))).toBe(true);
  });

  it('a switch of wallet in the middle changes nothing of the answer, and the session stays where it was put', async () => {
    const id = await add(A);
    const other = await add(B);
    const third = await add(B, PW, 'ravencoin-mainnet');
    pay(await at(A, 25));
    pay(await at(A, 1));
    let switched: Promise<void> | null = null;
    server.onAsk = () => (switched ??= svc.switchWallet(other));
    const out = await found(id);
    await switched;
    expect(out).toEqual({ addresses: await range(A, 22), rewardScripthashes: [], complete: true });
    expect([svc.activeWalletId(), svc.isUnlocked()]).toEqual([other, false]);
    expect(third).not.toBe(other);
  });
});

describe('rule 5: a server or a wallet that fails', () => {
  it('with no answer at all, the first 20 and what the wallet lists are still given, to be asked again', async () => {
    const id = await add(A);
    await edit(id, (w) => (w.changeCount = 2));
    expect(await svc.watchedAddresses(id, dead)).toEqual({
      addresses: [...(await range(A, 20)), ...(await range(A, 2, 1))],
      rewardScripthashes: [],
      complete: false,
    });
  });

  it('a read that failed is not an empty address', async () => {
    const id = await add(A);
    pay(await at(A, 20));
    server.fails.set(addressToElectrumScripthash(await at(A, 7)), 'Electrum error: busy');
    const out = await found(id);
    expect(out.addresses).toEqual(await range(A, 41));
    expect(out.complete).toBe(false);
  });

  it('a wallet entry that cannot be opened gives null, and the next one its addresses', async () => {
    const bad = await add(A);
    const good = await add(B);
    await edit(bad, (w) => ((w.vault as { ciphertext: string }).ciphertext = 'not one'));
    svc.lock();
    expect(await svc.watchedAddresses(bad, connect)).toBeNull();
    expect((await found(good)).addresses).toHaveLength(20);
    expect(await svc.watchedAddresses('no-such-wallet', connect)).toBeNull();
    expect(await svc.watchedAddresses(good, () => { throw new Error('no client'); })).toBeNull();
  });
});

describe('which wallets open with nothing asked', () => {
  const given = async (id: string) => (await svc.watchedAddresses(id, connect)) !== null;

  it('a wallet with its own password only while its words are open, its other accounts with it', async () => {
    const own = await add(A, PW);
    const second = await at(A, 0, 0, EVRMORE_MAINNET, false, 1);
    const store = await record();
    store.wallets[0].seedGroup = 'g';
    store.wallets.push({ ...store.wallets[0], id: 'second', account: 1, address: second });
    await getStorage().set(WALLETS, store);
    expect([await given(own), await given('second')]).toEqual([true, true]);
    await add(B);
    expect([await given(own), await given('second')]).toEqual([false, false]);
  });

  it('under an app password, while the app is unlocked', async () => {
    const free = await add(A);
    const own = await add(B, PW);
    await svc.setAppPassword(APP_PW);
    await svc.migratePasswordlessWallets();
    await add(B, '', 'ravencoin-mainnet');
    expect([await given(free), await given(own)]).toEqual([true, false]);
    svc.lockApp();
    expect(await given(free)).toBe(false);
  });

  it('a wallet with no password left out of the app password, while the app is unlocked', async () => {
    const free = await add(A);
    await add(B, PW);
    await svc.setAppPassword(APP_PW);
    svc.lock();
    expect(await given(free)).toBe(true);
    svc.lockApp();
    expect(await given(free)).toBe(false);
  });

  it("no password and no app password: only once the phone's lock let one open in this session", async () => {
    const free = await add(A);
    svc.lock();
    forgetPhoneLock();
    expect(await given(free)).toBe(false);
    await passPhoneLock();
    expect(await given(free)).toBe(true);
  });

  it('none but words wallets of coin chains, and only words that make its own first address', async () => {
    await svc.importPrivateKey(KEY_HEX, '', 'mainnet');
    const key = (await record()).wallets[0].id;
    expect(await given(key)).toBe(false);
    const id = await add(A);
    const other = await at(B, 0);
    await edit(id, (w) => (w.address = other));
    expect(await given(id)).toBe(false);
  });
});

/** A socket to a server that does this much and then says nothing. */
const silent = (opens: boolean, greets: boolean) =>
  class {
    static readonly OPEN = 1;
    readyState = 0;
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onerror = null;
    onclose = null;
    constructor() {
      if (opens) setTimeout(() => ((this.readyState = 1), this.onopen?.()), 100);
    }
    send(data: string) {
      if (greets && answeredChain(data, (frame) => this.onmessage?.({ data: frame }))) return;
      const { id, method } = JSON.parse(data) as { id: number; method: string };
      if (greets && method === 'server.version') setTimeout(() => this.onmessage?.({ data: JSON.stringify({ id, result: ['ElectrumX', '1.10'] }) }), 100);
    }
    close() {}
  };

describe('rule 5: a server that never answers', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each([
    ['never takes the connection', false, false],
    ['takes the connection and says nothing', true, false],
    ['greets, then answers no question', true, true],
  ])('%s: the walk ends all the same within a minute, not whole', async (_, opens, greets) => {
    const id = await add(A);
    vi.stubGlobal('WebSocket', silent(opens, greets));
    let began = 0;
    let started = () => {};
    const connecting = new Promise<void>((r) => (started = r));
    // The client the check and the app's walk use, with its own time limits.
    const walk = svc.watchedAddresses(id, (chain) => {
      // From here on the clock is the test's.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      began = Date.now();
      started();
      return liveServers.electrum({ chain });
    });
    let answer: Awaited<typeof walk> | undefined;
    void walk.then((a) => (answer = a));
    await connecting;
    for (let second = 0; second < 60 && answer === undefined; second++) await vi.advanceTimersByTimeAsync(1000);
    expect(answer).toMatchObject({ complete: false });
    expect(Date.now() - began).toBeLessThanOrEqual(60_000);
    vi.useRealTimers();
    expect(answer!.addresses).toEqual(await range(A, 20));
  });
});
