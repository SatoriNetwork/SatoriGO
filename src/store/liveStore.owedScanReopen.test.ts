// The look for more addresses that words brought in are owed, cut off before it ended: nothing read
// until then is saved as the balance, and the next open looks again by itself before it draws one.
// The real store, wallet service and storage, over a scripted server and gateway.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bytesToHex } from '@noble/hashes/utils';
import type { ServedCoin } from '../test/scriptedServer';

const hoisted = vi.hoisted(() => ({
  coins: new Map<string, ServedCoin[]>(),
  raws: new Map<string, string>(),
  /** Script hashes whose history never answers, and those whose history is refused. */
  held: new Set<string>(),
  broken: new Set<string>(),
  /** How many times each script hash's history was asked, and how many reads are held. */
  asked: new Map<string, number>(),
  waiting: 0,
  zecWaiting: 0,
  outOfReach: false,
  /** Balance reads are refused while everything else answers. */
  noBalances: false,
  /** Script hashes with a history and no coin. */
  used: new Set<string>(),
  /** The first Zcash address the gateway was asked about. */
  zecFirst: '',
  /** A read the test holds and lets go later, by its method and script hash: held once. */
  gates: new Map<string, Promise<void>>(),
  /** What Zcash's look waits on, and what its next balance read does. */
  zecLook: new Promise<void>(() => {}),
  zecBalance: undefined as Promise<void> | undefined,
  /** The Zcash addresses with history, and the one of them with coins on it. */
  zecUsed: new Set<string>(),
  zecLater: '',
  /** The height the gateway gives: the look reads each address's history in spans up to it. */
  zecTip: 3_000_000,
}));

vi.mock('../services/chain/electrumClient', async (original) => {
  const { scriptedClient, served, seen } = await import('../test/scriptedServer');
  return {
    ...(await original<typeof import('../services/chain/electrumClient')>()),
    createElectrumClient: () =>
      scriptedClient(async (method, params = []) => {
        if (hoisted.outOfReach) throw new Error('server out of reach');
        const [key] = params as [string];
        const wait = hoisted.gates.get(`${method} ${key}`);
        if (wait) {
          hoisted.gates.delete(`${method} ${key}`);
          await wait;
        }
        if (method === 'blockchain.scripthash.get_history') {
          hoisted.asked.set(key, (hoisted.asked.get(key) ?? 0) + 1);
          if (hoisted.broken.has(key)) throw new Error('no answer');
          if (hoisted.held.has(key)) {
            hoisted.waiting++;
            await new Promise(() => {});
          }
        }
        if (method === 'blockchain.headers.subscribe') return { height: 1 };
        if (method === 'blockchain.scripthash.listunspent' && hoisted.noBalances) throw new Error('no answer');
        if (method === 'blockchain.scripthash.get_history' && hoisted.used.has(key)) return seen();
        return served(method, params, hoisted.coins.get(key), hoisted.raws);
      }),
  };
});
vi.mock('../services/prices', async (original) => (await import('../test/scriptedServer')).withNoPrices(await original<object>()));

vi.mock('../services/gateway', () => ({
  GATEWAY_URL: 'https://gw.test',
  HAS_GATEWAY: true,
  GATEWAY_CLIENT_TOKEN: 'sgw_test',
  gatewayUrl: () => 'https://gw.test',
  gatewayHeaders: () => ({ 'X-Satori-Client': 'sgw_test' }),
}));

// Zcash's gateway: the balance read is answered, and of the look's history reads only the first address's.
vi.mock('../services/chain/zcash/rpc', async (original) => {
  const reach = <T>(answer: T) => {
    if (hoisted.outOfReach) throw new Error('gateway out of reach');
    return answer;
  };
  return {
    ...(await original<typeof import('../services/chain/zcash/rpc')>()),
    zcashRpc: () => ({
      info: async () => reach({ height: hoisted.zecTip }),
      balance: async (addresses: string[]) => {
        hoisted.zecFirst ||= addresses[0];
        const held = hoisted.zecBalance;
        hoisted.zecBalance = undefined;
        await held;
        const later = addresses.includes(hoisted.zecLater) ? 32_000_000_000n : 0n;
        return reach((addresses.includes(hoisted.zecFirst) ? 101_000_000n : 0n) + later);
      },
      utxos: async () => reach({ utxos: [], truncated: false }),
      mempool: async () => reach([]),
      txs: async (address: string) => {
        if (!hoisted.outOfReach && address !== hoisted.zecFirst) {
          hoisted.zecWaiting++;
          await hoisted.zecLook;
        }
        return reach({ txs: [], truncated: hoisted.zecUsed.has(address), resumeFrom: null });
      },
      tx: async () => reach(null),
    }),
  };
});

import { isUnread } from '../screens/live/firstLoad';
import { EVRMORE_MAINNET, RAVENCOIN_MAINNET, type EvrmoreNetwork } from '../services/chain/chainParams';
import { addressToScript, deriveAddress, mnemonicToSeed, scriptToElectrumScripthash } from '../services/chain/keys';
import { zcashAddressAt, zcashKeysFromBip39 } from '../services/chain/zcash/keys';
import { MemoryStorageAdapter, setStorageForTests } from '../services/storage';
import { coherentUtxos } from '../test/prevout';
import { APP_PW, openAndProtect } from '../test/protectedWallet';
import { loadBalanceCache } from './balanceCache';

/** A phrase BIP39 publishes among its test vectors, never to be funded. */
const WORDS = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const PASSWORD = 'correct horse battery staple';
const COIN = 100_000_000;
const PART = 1.01 * COIN;
const WHOLE = 321.01 * COIN;

const addressOf = async (net: EvrmoreNetwork, index: number, legacy = false) =>
  deriveAddress(await mnemonicToSeed(WORDS), net, 0, 0, index, legacy).address;
const scriptHashOf = (address: string) => scriptToElectrumScripthash(addressToScript(address));
/** An address only the look reads. */
const lookedAt = async (net: EvrmoreNetwork) => scriptHashOf(await addressOf(net, 10));

async function fund(net: EvrmoreNetwork, index: number, value: number, txid: string, legacy = false) {
  const address = await addressOf(net, index, legacy);
  const coin = coherentUtxos(
    [{ tx_hash: txid.repeat(64), tx_pos: 0, height: 1, value }],
    hoisted.raws,
    bytesToHex(addressToScript(address)),
  )[0];
  hoisted.coins.set(scriptHashOf(address), [coin]);
}

/** Coins on the first address, and more on the next, which only the look finds. */
async function fundBoth(net: EvrmoreNetwork) {
  await fund(net, 0, PART, 'a');
  await fund(net, 1, 320 * COIN, 'b');
}

/** A read held until it is let go. */
function gate() {
  let open = () => {};
  const wait = new Promise<void>((resolve) => (open = resolve));
  return { wait, open };
}

const started: { getState(): { lock(): void } }[] = [];

/** The app as it starts: every module new, and only what is on `disk` kept. */
async function startApp(disk: MemoryStorageAdapter) {
  vi.resetModules();
  (await import('../services/storage')).setStorageForTests(disk);
  const app = (await import('./liveStore')).useLiveStore;
  started.push(app);
  await app.getState().init();
  return app;
}

type App = Awaited<ReturnType<typeof startApp>>;

/** A new install: the disk the app writes, which the test reads too, and the app on it. */
async function install() {
  const disk = new MemoryStorageAdapter();
  setStorageForTests(disk);
  return { disk, app: await startApp(disk) };
}

/** Every total Home draws from here on, by its own rule (isUnread), in coin units. */
function totalsDrawn(app: App): number[] {
  const drawn: number[] = [];
  app.subscribe((s) => {
    if (!s.address || isUnread(s)) return;
    const total = Number(s.assets.reduce((n, a) => n + a.amountBase, 0n));
    if (total !== drawn.at(-1)) drawn.push(total);
  });
  return drawn;
}

const until = (check: () => void) => vi.waitFor(check, { timeout: 25_000 });
const rest = () => new Promise((r) => setTimeout(r, 200));
/** The wallet on screen has been read, and nothing still looks for more of it. */
async function opened(app: App) {
  await until(() => {
    expect(app.getState().lastSyncAt).not.toBeNull();
    expect(app.getState().addressScan.owed).toBeUndefined();
    expect(app.getState().addressScan.scanning).toBe(false);
  });
  await rest();
}

beforeEach(() => {
  hoisted.coins.clear();
  hoisted.raws.clear();
  hoisted.held.clear();
  hoisted.broken.clear();
  hoisted.asked.clear();
  hoisted.waiting = 0;
  hoisted.zecWaiting = 0;
  hoisted.outOfReach = false;
  hoisted.noBalances = false;
  hoisted.used.clear();
  hoisted.zecFirst = '';
  hoisted.gates.clear();
  hoisted.zecLook = new Promise(() => {});
  hoisted.zecBalance = undefined;
  hoisted.zecUsed.clear();
  hoisted.zecLater = '';
  hoisted.zecTip = 3_000_000;
  vi.stubGlobal('fetch', async () => {
    throw new Error('offline');
  });
});
afterEach(() => {
  // A look still going would go on into the next test.
  for (const app of started.splice(0)) app.getState().lock();
  vi.unstubAllGlobals();
});

describe('a balance read while the look is still owed', () => {
  it('is not saved, nor drawn at the next open with no server', async () => {
    await fundBoth(RAVENCOIN_MAINNET);
    hoisted.held.add(await lookedAt(RAVENCOIN_MAINNET));
    const { disk, app: first } = await install();
    await first.getState().importWallet(WORDS, PASSWORD, undefined, 'ravencoin-mainnet');
    // The look is under way, and the first address alone is read.
    await until(() => expect(hoisted.waiting).toBeGreaterThan(0));
    await until(() => expect(first.getState().lastSyncAt).not.toBeNull());
    expect(first.getState().addressScan.owed).toBeDefined();
    expect(first.getState().assets.map((a) => a.amountBase)).toEqual([BigInt(PART)]);

    // The app is closed here: nothing of `first` is answered or asked again.
    hoisted.outOfReach = true;
    const again = await startApp(disk);
    const drawn = totalsDrawn(again);
    expect(await again.getState().unlock(PASSWORD)).toBe(true);
    await until(() => expect(again.getState().addressScan.result).not.toBeNull());
    await rest();

    expect(drawn).toEqual([]);
    expect(await loadBalanceCache('ravencoin-mainnet', await addressOf(RAVENCOIN_MAINNET, 0))).toBeNull();
  }, 90_000);

  it('is not saved on Zcash either', async () => {
    const { disk, app: first } = await install();
    await first.getState().importWallet(WORDS, PASSWORD, undefined, 'mainnet');
    await opened(first);
    expect(await first.getState().enableChain('zec:mainnet', PASSWORD)).toEqual({ ok: true });
    await until(() => expect(hoisted.zecWaiting).toBeGreaterThan(0));
    await until(() => expect(first.getState().lastSyncAt).not.toBeNull());
    expect(first.getState().assets.map((a) => a.amountBase)).toEqual([BigInt(PART)]);
    const { address } = first.getState();

    hoisted.outOfReach = true;
    const again = await startApp(disk);
    const drawn = totalsDrawn(again);
    expect(await again.getState().unlock(PASSWORD)).toBe(true);
    await until(() => expect(again.getState().addressScan.result).not.toBeNull());
    await rest();

    expect(drawn).toEqual([]);
    expect(await loadBalanceCache('zec:mainnet', address)).toBeNull();
  }, 90_000);

  it('is not saved on Zcash where the look ends while it is out', async () => {
    // The look finds history on the last address watched from the start, then coins on the one past it.
    const keys = await zcashKeysFromBip39(WORDS);
    hoisted.zecLater = zcashAddressAt(keys, 0, 20);
    hoisted.zecUsed.add(zcashAddressAt(keys, 0, 19)).add(hoisted.zecLater);
    hoisted.zecTip = 500_000; // one span of history: the paced look ends in seconds
    const look = gate();
    hoisted.zecLook = look.wait;
    const { disk, app: first } = await install();
    await first.getState().importWallet(WORDS, PASSWORD, undefined, 'mainnet');
    await opened(first);
    expect(await first.getState().enableChain('zec:mainnet', PASSWORD)).toEqual({ ok: true });
    await until(() => expect(hoisted.zecWaiting).toBeGreaterThan(0));
    await until(() => expect(first.getState().lastSyncAt).not.toBeNull());
    const { address } = first.getState();

    const balance = gate();
    hoisted.zecBalance = balance.wait;
    const late = first.getState().refresh();
    await until(() => expect(hoisted.zecBalance).toBeUndefined());
    // The look ends, and all it found is read and saved. The older read comes back after that.
    look.open();
    await until(async () =>
      expect((await loadBalanceCache('zec:mainnet', address))?.rows[0].amountBase).toBe(BigInt(WHOLE)),
    );
    balance.open();
    await late;
    await rest();

    hoisted.outOfReach = true;
    const again = await startApp(disk);
    const drawn = totalsDrawn(again);
    expect(await again.getState().unlock(PASSWORD)).toBe(true);
    await until(() => expect(again.getState().offline).toBe(true));
    await rest();

    expect(drawn).toEqual([WHOLE]);
  }, 90_000);

  it('is not saved where the look has ended and what it found is not on screen yet', async () => {
    // Coins on an old (BIP-44) address: the look writes it down together with its mark that it ended.
    await fund(RAVENCOIN_MAINNET, 0, PART, 'a');
    await fund(RAVENCOIN_MAINNET, 0, 320 * COIN, 'b', true);
    const history = `blockchain.scripthash.get_history ${scriptHashOf(await addressOf(RAVENCOIN_MAINNET, 10, true))}`;
    const look = gate();
    hoisted.gates.set(history, look.wait);
    const { disk, app: first } = await install();
    await first.getState().importWallet(WORDS, PASSWORD, undefined, 'ravencoin-mainnet');
    await until(() => expect(hoisted.gates.has(history)).toBe(false));
    await until(() => expect(first.getState().lastSyncAt).not.toBeNull());

    const unspent = `blockchain.scripthash.listunspent ${scriptHashOf(await addressOf(RAVENCOIN_MAINNET, 0))}`;
    const balance = gate();
    hoisted.gates.set(unspent, balance.wait);
    const late = first.getState().refresh();
    await until(() => expect(hoisted.gates.has(unspent)).toBe(false));
    // The look ends, and the app is closed before the old address is on screen. The read comes back in between.
    const { liveService } = await import('./liveStore');
    vi.spyOn(liveService(), 'listAddresses').mockReturnValue(new Promise(() => {}));
    look.open();
    await until(() => expect(first.getState().addressScan.result?.complete).toBe(true));
    balance.open();
    await late;
    await rest();

    hoisted.outOfReach = true;
    const again = await startApp(disk);
    const drawn = totalsDrawn(again);
    expect(await again.getState().unlock(PASSWORD)).toBe(true);
    await until(() => expect(again.getState().offline).toBe(true));
    await rest();

    expect(drawn).toEqual([]);
  }, 90_000);
});

describe('words brought in on a chain that the one-time look was not owed on', () => {
  it.each([
    // Held before the look has stored what it found: at an address past the coins.
    { how: 'the app is closed before the look ends', trouble: 'held', index: 10 },
    // Refused where the later coins are, so the look ends without finding them.
    { how: 'the server leaves a read of the look unanswered', trouble: 'broken', index: 1 },
  ] as const)('are looked at again by the next open where $how', async ({ trouble, index }) => {
    await fundBoth(EVRMORE_MAINNET);
    hoisted[trouble].add(scriptHashOf(await addressOf(EVRMORE_MAINNET, index)));
    const { disk, app: first } = await install();
    await first.getState().importWallet(WORDS, PASSWORD, undefined, 'mainnet');
    if (trouble === 'held') await until(() => expect(hoisted.waiting).toBeGreaterThan(0));
    else await until(() => expect(first.getState().addressScan.result?.complete).toBe(false));

    hoisted[trouble].clear();
    const again = await startApp(disk);
    const drawn = totalsDrawn(again);
    expect(await again.getState().unlock(PASSWORD)).toBe(true);
    await opened(again);

    expect(drawn).toEqual([WHOLE]);
  }, 90_000);

  it('are looked at once where the import ended its look: the next open looks for nothing', async () => {
    await fundBoth(EVRMORE_MAINNET);
    const { disk, app: first } = await install();
    await first.getState().importWallet(WORDS, PASSWORD, undefined, 'mainnet');
    await opened(first);
    expect(first.getState().addressScan.result?.complete).toBe(true);
    const later = await lookedAt(EVRMORE_MAINNET);
    expect(hoisted.asked.get(later)).toBe(1);

    const again = await startApp(disk);
    const drawn = totalsDrawn(again);
    expect(await again.getState().unlock(PASSWORD)).toBe(true);
    await opened(again);

    expect(again.getState().addressScan.result).toBeNull();
    expect(hoisted.asked.get(later)).toBe(1);
    expect(drawn).toEqual([WHOLE]);
  }, 90_000);

  it('are owed the look too where the chain is added with no password typed', async () => {
    const { disk, app: first } = await install();
    await first.getState().importWallet(WORDS, '', undefined, 'ravencoin-mainnet');
    await opened(first);
    await openAndProtect(first);
    await fundBoth(EVRMORE_MAINNET);
    hoisted.held.add(await lookedAt(EVRMORE_MAINNET));
    hoisted.waiting = 0;
    expect(await first.getState().enableChain('mainnet', '')).toEqual({ ok: true });
    await until(() => expect(hoisted.waiting).toBeGreaterThan(0));

    hoisted.held.clear();
    const again = await startApp(disk);
    const drawn = totalsDrawn(again);
    expect(await again.getState().unlockApp(APP_PW)).toBe(true);
    await opened(again);

    expect(drawn).toEqual([WHOLE]);
  }, 90_000);
});

const totalOf = (app: App) => Number(app.getState().assets.reduce((n, a) => n + a.amountBase, 0n));

/** Every state the store is set to from here on that gives the part for the total: the wallet read as
 *  online, no look marked owed, and the first address's coins alone. */
function partsAsTotal(app: App): number[] {
  const set: number[] = [];
  app.subscribe((s) => {
    if (!s.offline && !s.addressScan.owed && totalOf(app) === PART) set.push(PART);
  });
  return set;
}

/** The look has ended, whole or not, and nothing of it runs on. */
const lookEnded = (app: App) =>
  until(() => {
    expect(app.getState().addressScan.result).not.toBeNull();
    expect(app.getState().addressScan.owed).toBeUndefined();
  });

/** The look has ended and all the coins are on screen. */
const allOnScreen = (app: App) =>
  until(() => {
    expect(totalOf(app)).toBe(WHOLE);
    expect(app.getState().addressScan.owed).toBeUndefined();
    expect(app.getState().addressScan.scanning).toBe(false);
  });

/** Words brought in on Evrmore and the app closed before the look had ended: the disk it left. */
async function closedMidLook() {
  await fundBoth(EVRMORE_MAINNET);
  // Held where the later coins are: nothing of them is stored yet.
  hoisted.held.add(scriptHashOf(await addressOf(EVRMORE_MAINNET, 1)));
  const { disk, app } = await install();
  await app.getState().importWallet(WORDS, PASSWORD, undefined, 'mainnet');
  await until(() => expect(hoisted.waiting).toBeGreaterThan(0));
  hoisted.held.clear();
  return disk;
}

/** Words brought in, Zcash added to them, and the app closed before its look had ended: the disk it left.
 *  Coins on the first address, and more past the last one watched from the start. */
async function closedMidZcashLook() {
  const keys = await zcashKeysFromBip39(WORDS);
  hoisted.zecLater = zcashAddressAt(keys, 0, 20);
  hoisted.zecUsed.add(zcashAddressAt(keys, 0, 19)).add(hoisted.zecLater);
  hoisted.zecTip = 500_000; // one span of history: the paced look ends in seconds
  const { disk, app } = await install();
  await app.getState().importWallet(WORDS, PASSWORD, undefined, 'mainnet');
  await lookEnded(app);
  expect(await app.getState().enableChain('zec:mainnet', PASSWORD)).toEqual({ ok: true });
  await until(() => expect(hoisted.zecWaiting).toBeGreaterThan(0));
  return disk;
}

describe('a wallet still owed the look, once a server answers again', () => {
  it('is never read as its first address by the read that ends an offline spell', async () => {
    const disk = await closedMidLook();
    hoisted.outOfReach = true;
    const again = await startApp(disk);
    expect(await again.getState().unlock(PASSWORD)).toBe(true);
    await lookEnded(again);
    expect(again.getState().offline).toBe(true);

    const asTotal = partsAsTotal(again);
    hoisted.outOfReach = false;
    await again.getState().refresh({ silent: true });
    await allOnScreen(again);

    expect(asTotal).toEqual([]);
  }, 90_000);

  it('is never read as its first address on Zcash either', async () => {
    const disk = await closedMidZcashLook();
    // Opened again with no server.
    hoisted.zecLook = Promise.resolve();
    hoisted.outOfReach = true;
    const again = await startApp(disk);
    expect(await again.getState().unlock(PASSWORD)).toBe(true);
    await lookEnded(again);
    expect(again.getState().offline).toBe(true);

    const asTotal = partsAsTotal(again);
    hoisted.outOfReach = false;
    await again.getState().refresh({ silent: true });
    expect(asTotal).toEqual([]);
    await allOnScreen(again);

    expect(asTotal).toEqual([]);
  }, 90_000);

  it('is looked for again on Zcash after a failed read, though it was looked for once more and ended short', async () => {
    const disk = await closedMidZcashLook();
    // Opened again with the look's reads of history refused, the balance answered.
    const refused = Promise.reject(new Error('no answer'));
    refused.catch(() => {});
    hoisted.zecLook = refused;
    const again = await startApp(disk);
    const { liveService } = await import('./liveStore');
    const looks = vi.spyOn(liveService(), 'discoverUsedAddresses');
    expect(await again.getState().unlock(PASSWORD)).toBe(true);
    await lookEnded(again);
    // The one more look a poll is allowed ends short too.
    await again.getState().refresh({ silent: true });
    await lookEnded(again);
    expect(looks).toHaveBeenCalledTimes(2);
    expect(again.getState().addressScan.result?.complete).toBe(false);

    // A read fails, and the gateway then answers everything.
    hoisted.outOfReach = true;
    await again.getState().refresh({ silent: true });
    expect(again.getState().offline).toBe(true);
    hoisted.zecLook = Promise.resolve();
    hoisted.outOfReach = false;
    const asTotal = partsAsTotal(again);
    await again.getState().refresh({ silent: true });
    expect(asTotal).toEqual([]);
    await allOnScreen(again);

    expect(looks).toHaveBeenCalledTimes(3);
    expect(asTotal).toEqual([]);
  }, 90_000);

  it('is never read as its first address where the look runs through the offline spell and ends short', async () => {
    const disk = await closedMidLook();
    // The next open's look waits on the address the later coins are on, and fails there when let go.
    const history = `blockchain.scripthash.get_history ${scriptHashOf(await addressOf(EVRMORE_MAINNET, 1))}`;
    let fail = () => {};
    hoisted.gates.set(history, new Promise<void>((_, reject) => (fail = () => reject(new Error('no answer')))));
    const again = await startApp(disk);
    expect(await again.getState().unlock(PASSWORD)).toBe(true);
    await until(() => expect(hoisted.gates.has(history)).toBe(false));
    hoisted.outOfReach = true;
    await again.getState().refresh({ silent: true });
    hoisted.outOfReach = false;
    await again.getState().refresh({ silent: true });

    const asTotal = partsAsTotal(again);
    fail();
    await until(() => expect(again.getState().addressScan.owed).toBeUndefined());
    expect(asTotal).toEqual([]);
    await allOnScreen(again);

    expect(asTotal).toEqual([]);
  }, 90_000);

  it('is never read as its first address by a poll while an added Zcash wallet is still opening', async () => {
    const { app } = await install();
    await app.getState().importWallet(WORDS, PASSWORD, undefined, 'mainnet');
    await lookEnded(app);
    // The added wallet's open is held between its landing and its first read.
    const assets = gate();
    const load = app.getState().loadWalletAssets;
    let held = false;
    app.setState({
      loadWalletAssets: async () => {
        held = true;
        await assets.wait;
        await load();
      },
    });
    const adding = app.getState().enableChain('zec:mainnet', PASSWORD);
    await until(() => expect(held).toBe(true));

    const asTotal = partsAsTotal(app);
    await app.getState().refresh({ silent: true });
    expect(totalOf(app)).toBe(PART);
    expect(asTotal).toEqual([]);

    assets.open();
    expect(await adding).toEqual({ ok: true });
  }, 90_000);
});

/** Words brought in on Evrmore, the server refusing the address the later coins are on: the look ends short. */
async function endedShort() {
  await fundBoth(EVRMORE_MAINNET);
  hoisted.broken.add(scriptHashOf(await addressOf(EVRMORE_MAINNET, 1)));
  const { app } = await install();
  await app.getState().importWallet(WORDS, PASSWORD, undefined, 'mainnet');
  await opened(app);
  expect(app.getState().addressScan.result?.complete).toBe(false);
  expect(app.getState().addressScan.part).toBe(true);
  return app;
}

describe('the mark that what is read may be only a part (addressScan.part)', () => {
  it('is not set by a look that stops at its limit with every address answered', async () => {
    await fund(EVRMORE_MAINNET, 0, PART, 'a');
    const seed = await mnemonicToSeed(WORDS);
    for (let index = 1; index < 500; index++) {
      hoisted.used.add(scriptHashOf(deriveAddress(seed, EVRMORE_MAINNET, 0, 0, index).address));
    }
    const { app } = await install();
    await app.getState().importWallet(WORDS, PASSWORD, undefined, 'mainnet');
    await opened(app);
    expect(app.getState().addressScan.result).toMatchObject({ complete: false, failedReads: 0 });

    // Again, as from Settings: nothing new is found, so no balance read follows to take a mark back.
    expect(await app.getState().scanForUsedAddresses()).toMatchObject({ ok: true, found: 0 });

    expect(app.getState().addressScan.result).toMatchObject({ complete: false, failedReads: 0 });
    expect(app.getState().addressScan.part).toBeFalsy();
  }, 150_000);

  it('goes when a look ends whole, and a read asked before that does not bring it back', async () => {
    await fund(EVRMORE_MAINNET, 0, PART, 'a');
    const history = `blockchain.scripthash.get_history ${await lookedAt(EVRMORE_MAINNET)}`;
    const look = gate();
    hoisted.gates.set(history, look.wait);
    const { app } = await install();
    await app.getState().importWallet(WORDS, PASSWORD, undefined, 'mainnet');
    await until(() => expect(hoisted.gates.has(history)).toBe(false));
    await until(() => expect(app.getState().addressScan.part).toBe(true));

    const unspent = `blockchain.scripthash.listunspent ${scriptHashOf(await addressOf(EVRMORE_MAINNET, 0))}`;
    const balance = gate();
    hoisted.gates.set(unspent, balance.wait);
    const late = app.getState().refresh();
    await until(() => expect(hoisted.gates.has(unspent)).toBe(false));
    await rest();
    look.open();
    await lookEnded(app);
    expect(app.getState().addressScan.result).toMatchObject({ complete: true, found: 0 });
    expect(app.getState().addressScan.part).toBeFalsy();

    balance.open();
    await late;
    await rest();
    expect(app.getState().addressScan.part).toBeFalsy();
  }, 90_000);

  it('stays where a look ends whole and the read of what it found fails', async () => {
    const app = await endedShort();
    hoisted.broken.clear();
    hoisted.noBalances = true;

    expect(await app.getState().scanForUsedAddresses()).toMatchObject({ ok: true, found: 1 });
    await lookEnded(app);
    await rest();

    expect(app.getState().addressScan.result?.complete).toBe(true);
    expect(app.getState().offline).toBe(true);
    expect(totalOf(app)).toBe(PART);
    expect(app.getState().addressScan.part).toBe(true);

    hoisted.noBalances = false;
    await app.getState().refresh({ silent: true });
    expect(totalOf(app)).toBe(WHOLE);
    expect(app.getState().addressScan.part).toBeFalsy();
  }, 90_000);

  it('goes on Zcash when a look asked for by the person ends whole and all of it is read', async () => {
    const disk = await closedMidZcashLook();
    const refused = Promise.reject(new Error('no answer'));
    refused.catch(() => {});
    hoisted.zecLook = refused;
    const again = await startApp(disk);
    expect(await again.getState().unlock(PASSWORD)).toBe(true);
    await lookEnded(again);
    expect(again.getState().addressScan.part).toBe(true);

    hoisted.zecLook = Promise.resolve();
    // As Home's button asks.
    expect(await again.getState().scanForUsedAddresses({ accounts: true, byItself: true })).toMatchObject({ ok: true });
    await allOnScreen(again);

    expect(again.getState().addressScan.result?.complete).toBe(true);
    expect(again.getState().addressScan.part).toBeFalsy();
  }, 90_000);
});
