/**
 * A lock that comes while a password is being turned into a key WINS: the store says locked and nothing of a
 * wrong password, the service holds no wallet and no master key, and the right password opens as before. The
 * real store over the real wallet service; the derivation is held open by the test, at its start (HOLD_AT
 * unset) or at the importKey that follows it (HOLD_AT=importKey, the one moment the code without the drawn
 * wait has). The store's own waits after the service has answered are held the same, each by its own gate.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const gate = vi.hoisted(() => ({
  armed: false,
  /** How many derivations go by before the one held. */
  skip: 0,
  afterScrypt: false,
  reached: 0,
  release: () => {},
  held: Promise.resolve() as Promise<void>,
}));
const AT_IMPORT = vi.hoisted(() => process.env.HOLD_AT === 'importKey');
/** The Monero server asked for the chain's height: its answer held where a case says so. */
const server = vi.hoisted(() => ({ held: null as Promise<void> | null, reach: () => {} }));

vi.mock('@noble/hashes/scrypt', async (original) => {
  const actual = await original<typeof import('@noble/hashes/scrypt')>();
  return {
    ...actual,
    scryptAsync: async (...args: Parameters<typeof actual.scryptAsync>) => {
      if (gate.armed && !AT_IMPORT && gate.skip-- <= 0) {
        gate.armed = false;
        gate.reached += 1;
        await gate.held;
      }
      const out = await actual.scryptAsync(...args);
      if (gate.armed && AT_IMPORT && gate.skip-- <= 0) {
        gate.armed = false;
        gate.afterScrypt = true;
      }
      return out;
    },
  };
});
vi.mock('../services/prices', () => ({ fetchPrices: async () => ({}) }));
vi.mock('../services/chain/engine', async (original) => ({
  ...(await original<typeof import('../services/chain/engine')>()),
  loadEvmModules: async () => await import('../services/chain/evm'),
  loadMoneroModules: async () => ({
    ...(await import('../services/chain/monero')),
    deleteMoneroCache: async () => {},
    moneroDaemonInfo: async () => {
      if (server.held) {
        server.reach();
        await server.held;
      }
      return { height: 3_900_000 };
    },
  }),
}));
/** The phone's own lock: passes at once, after whatever a case puts in its way. */
const phone = vi.hoisted(() => ({ meanwhile: () => {} }));
vi.mock('../services/phoneLock', async (original) => ({
  ...(await original<typeof import('../services/phoneLock')>()),
  passPhoneLock: async () => (phone.meanwhile(), true),
}));

import { liveService, useLiveStore, walletOnChain } from './liveStore';
import { storeOpened } from '../screens/live/useBiometricUnlock';
import { LiveWalletService } from '../services/chain/liveWallet';
import type { ElectrumClient } from '../services/chain/electrumTypes';
import { MemoryStorageAdapter, setStorageForTests } from '../services/storage';
import { StoreWriteFailedError } from '../services/chain/storeWrite';

const WORDS = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const LETTER = 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above';
const XMR_WORDS =
  'subtly emerge cucumber wield jester neutral echo guide problems hiding necklace tapestry offend tell erase ugly envy turnip click iguana pebbles idols listen nail cucumber';
const APP_PW = 'one app password for all';
const NEW_PW = 'another app password';
const UNSAVED = 'The app locked before this wallet was saved. Unlock and import it again.';
const offline = {
  connect: async () => {},
  isConnected: () => false,
  endpoint: () => 'wss://fake',
  close: () => {},
  request: async () => {
    throw new Error('no network in unit tests');
  },
  setPoolChain: () => {},
} as unknown as ElectrumClient;

/** Walk on a password of its own, under no app password; under one; and with a recovery code too. Then a second
 *  wallet beside it under the app password, and two with no password under none. */
const worlds: Record<'own' | 'app' | 'code' | 'two' | 'bare', unknown> = { own: null, app: null, code: null, two: null, bare: null };
let code = '';
/** A backup of `two`. */
let backup = '';

beforeAll(async () => {
  const made = new MemoryStorageAdapter();
  setStorageForTests(made);
  const svc = new LiveWalletService(offline);
  await svc.import(WORDS, 'Walk-pw', 'mainnet', 'Walk');
  worlds.own = structuredClone(await made.get('liveWallets'));
  await svc.setAppPassword(APP_PW);
  worlds.app = structuredClone(await made.get('liveWallets'));
  const answer = await svc.createRecoveryCode(APP_PW);
  if (!answer.ok) throw new Error(answer.reason);
  code = answer.code;
  worlds.code = structuredClone(await made.get('liveWallets'));
  await made.set('liveWallets', structuredClone(worlds.app));
  await svc.import(LETTER, 'Letter-pw', 'mainnet', 'Letter');
  worlds.two = structuredClone(await made.get('liveWallets'));
  backup = (await svc.exportBackup('file password')).text;
  await made.remove('liveWallets');
  await svc.import(WORDS, '', 'mainnet', 'One');
  await svc.import(LETTER, '', 'mainnet', 'Two');
  worlds.bare = structuredClone(await made.get('liveWallets'));
}, 120_000);

const store = () => useLiveStore.getState();
const realImportKey = crypto.subtle.importKey.bind(crypto.subtle);

async function boot(world: keyof typeof worlds | MemoryStorageAdapter) {
  const at = typeof world === 'string' ? new MemoryStorageAdapter() : world;
  if (typeof world === 'string') await at.set('liveWallets', structuredClone(worlds[world]));
  setStorageForTests(at);
  useLiveStore.setState({ phase: 'boot', wallets: [], activeWalletId: null, error: null, appUnlocked: false });
  await store().init();
  return at;
}

beforeEach(() => {
  gate.armed = false;
  gate.skip = 0;
  phone.meanwhile = () => {};
  server.held = null;
  gate.afterScrypt = false;
  gate.reached = 0;
  gate.held = new Promise<void>((done) => (gate.release = done));
  vi.stubGlobal(
    'WebSocket',
    class {
      constructor() {
        throw new Error('no network in unit tests');
      }
    },
  );
  vi.spyOn(crypto.subtle, 'importKey').mockImplementation(async (...args: unknown[]) => {
    if (gate.afterScrypt) {
      gate.afterScrypt = false;
      gate.reached += 1;
      await gate.held;
    }
    return (realImportKey as (...a: unknown[]) => Promise<CryptoKey>)(...args);
  });
});

afterEach(() => {
  gate.release();
  store().lock();
  store().stopAutoRefresh();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useLiveStore.setState({ phase: 'boot', wallets: [], activeWalletId: null, error: null, appUnlocked: false });
});

/** Starts `act`, locks while its derivation is held open, lets it go on, and says what stands after. */
async function lockedDuring(act: () => Promise<unknown>) {
  gate.armed = true;
  const done = act();
  await vi.waitFor(() => expect(gate.reached).toBe(1), { timeout: 20_000, interval: 5 });
  store().lock();
  gate.release();
  return stands(await done);
}
async function stands(answer: unknown) {
  await new Promise((wait) => setTimeout(wait, 200));
  return {
    answer: typeof answer === 'object' && answer ? (answer as { ok: boolean }).ok : answer,
    phase: store().phase,
    error: store().error,
    saysUnlocked: store().appUnlocked,
    holdsAppKey: liveService().appUnlocked(),
    walletOpen: liveService().isUnlocked(),
  };
}
const shut = { saysUnlocked: false, holdsAppKey: false, walletOpen: false, error: null };

/** A wait of the store's own, held open: `name` of `of` answers only once let go. */
function holding<T extends object>(of: T, name: keyof T) {
  let release!: () => void;
  const held = new Promise<void>((done) => (release = done));
  let reach!: () => void;
  const reached = new Promise<void>((done) => (reach = done));
  const real = (of[name] as (...a: unknown[]) => unknown).bind(of);
  const spy = vi.spyOn(of, name as never).mockImplementationOnce((async (...args: unknown[]) => {
    const out = await real(...args);
    reach();
    await held;
    return out;
  }) as never);
  return { reached, release, spy };
}
/** "Walk" open, under a password of its own, the app's or none, and beside it an entry made of the same words for
 *  `chain` that only the service can tell: no mark, no group. Returns Walk's id. */
async function withOneThere(under: 'own' | 'app' | 'none', chain: 'tao:mainnet' | 'litecoin-mainnet') {
  const at = new MemoryStorageAdapter();
  setStorageForTests(at);
  const own = under === 'own' ? 'Walk-pw' : '';
  const svc = new LiveWalletService(offline);
  await svc.import(WORDS, own, 'mainnet', 'Walk');
  const walk = svc.activeWalletId()!;
  if (chain === 'tao:mainnet') await svc.addSubstrateAccount(walk, own, 'There');
  else await svc.import(WORDS, own, 'litecoin-mainnet', 'There');
  if (under === 'app') await svc.setAppPassword(APP_PW);
  await boot(at);
  if (under === 'app') expect(await store().unlockApp(APP_PW)).toBe(true);
  await store().switchWallet(walk);
  if (store().phase !== 'ready') expect(await store().unlock(own)).toBe(true);
  // The fill an unlock starts would put the mark back.
  await (liveService() as unknown as { seedIds: Promise<void> }).seedIds;
  const record = (await at.get<{ rev?: number; wallets: { name: string; seedId?: string; seedGroup?: string }[] }>('liveWallets'))!;
  const there = record.wallets.find((w) => w.name === 'There')!;
  delete there.seedId;
  delete there.seedGroup;
  record.rev = (record.rev ?? 0) + 1;
  await at.set('liveWallets', record);
  await store().loadWallets();
  expect(walletOnChain(store().wallets, chain)).toBeNull();
  expect(store().activeWalletId).toBe(walk);
  expect(store().phase).toBe('ready');
  return walk;
}

/** The chains an engine brings are listed a moment after the app is up. */
const enginesLoaded = () =>
  vi.waitFor(
    () => {
      expect(store().evm.chains.length).toBeGreaterThan(0);
      expect(store().monero.chain).not.toBeNull();
    },
    { timeout: 20_000 },
  );

/** Locks while the named wait of `act` is held, and says what stands after. */
async function lockedAt<T extends object>(of: T, name: keyof T, act: () => Promise<unknown>) {
  const wait = holding(of, name);
  const done = act();
  await wait.reached;
  store().lock();
  wait.release();
  return stands(await done);
}

/** The app password, typed again, opens the app and the wallet in use as before. */
async function opensAgain(password = APP_PW) {
  expect(await store().unlockApp(password)).toBe(true);
  if (store().phase !== 'ready') expect(await store().unlock('Walk-pw', { migrate: false })).toBe(true);
  expect(store().phase).toBe('ready');
}

describe('a lock that comes while a key is being derived wins', () => {
  it("at a wallet's own password, the app open", async () => {
    await boot('app');
    expect(await store().unlockApp(APP_PW)).toBe(true);
    expect(store().phase).toBe('locked');
    expect(await lockedDuring(() => store().unlock('Walk-pw', { migrate: false }))).toEqual({ ...shut, answer: false, phase: 'app-locked' });
    await opensAgain();
  });

  it("at a wallet's own password, no app password", async () => {
    await boot('own');
    expect(await lockedDuring(() => store().unlock('Walk-pw'))).toEqual({ ...shut, answer: false, phase: 'locked' });
    expect(await store().unlock('Walk-pw')).toBe(true);
    expect(store().phase).toBe('ready');
  });

  // 'failed', not 'wrong': the screens delete the password saved for the finger on 'wrong' alone.
  it('at the app password, and the finger is not told its password was refused', async () => {
    await boot('app');
    expect(await lockedDuring(() => storeOpened(store().unlockApp(APP_PW)))).toEqual({ ...shut, answer: 'failed', phase: 'app-locked' });
    await opensAgain();
  });

  it('while the app password is set: written, and its lock screen is the one that stands', async () => {
    await boot('own');
    expect(await store().unlock('Walk-pw')).toBe(true);
    expect(await lockedDuring(() => store().setAppPassword(APP_PW))).toEqual({ ...shut, answer: true, phase: 'app-locked' });
    await opensAgain();
  });

  it('while the app password is changed', async () => {
    await boot('app');
    expect(await store().unlockApp(APP_PW)).toBe(true);
    expect(await lockedDuring(() => store().changeAppPassword(APP_PW, NEW_PW))).toEqual({ ...shut, answer: true, phase: 'app-locked' });
    await opensAgain(NEW_PW);
  });

  it('while a recovery code resets the app password', async () => {
    await boot('code');
    expect(await lockedDuring(() => store().unlockWithRecoveryCode(code, NEW_PW))).toEqual({ ...shut, answer: true, phase: 'app-locked' });
    await opensAgain(NEW_PW);
  });

  it('while a NEB key is shown: the store answers nothing, as for a phrase', async () => {
    await boot('own');
    await store().importNebKeyWallet('11'.repeat(32), 'neb password');
    expect(await lockedDuring(() => store().revealNebSecret('neb password'))).toEqual({ ...shut, answer: null, phase: 'locked' });
  });

  it('while a new wallet is made: it is written, and not opened', async () => {
    await boot('own');
    expect(await lockedDuring(() => store().createWallet('the new one'))).toEqual({ ...shut, answer: undefined, phase: 'locked' });
    expect(store().pendingMnemonic).toBeNull();
    await vi.waitFor(() => expect(store().wallets).toHaveLength(2));
    // The page stays on the wallet it was on; the new one is in the list, and its password opens it.
    await store().switchWallet(store().wallets.find((w) => w.id !== store().activeWalletId)!.id);
    expect(await store().unlock('the new one')).toBe(true);
  });

  it.each(['ravencoin-mainnet', 'zec:mainnet', 'tao:mainnet', 'neb:mainnet', 'xmr:mainnet'])(
    'while "add a network" (%s) turns the password into a key: nothing is added',
    async (network) => {
      await boot('own');
      expect(await store().unlock('Walk-pw')).toBe(true);
      expect(await lockedDuring(() => store().enableChain(network, 'Walk-pw'))).toEqual({ ...shut, answer: false, phase: 'locked' });
      await store().loadWallets();
      expect(store().wallets).toHaveLength(1);
    },
  );

  // With its restore height a Monero wallet is added with no server to ask: the service, asked after the lock,
  // would add it and hold its keys.
  it('while "add Monero" checks the password: the service is not asked, and no error is said', async () => {
    await boot('own');
    expect(await store().unlock('Walk-pw')).toBe(true);
    let said: unknown;
    const add = async () => (said = await store().enableChain('xmr:mainnet', 'Walk-pw', { moneroRestoreHeight: 3_800_000 }));
    expect(await lockedDuring(add)).toEqual({ ...shut, answer: false, phase: 'locked' });
    expect(said).toEqual({ ok: false });
    await store().loadWallets();
    expect(store().wallets).toHaveLength(1);
  });
});

describe("a lock that comes in the store's own waits wins", () => {
  // Walk under the app password, so that it would be opened with nothing typed once the wallets are read.
  it('while the wallets are read after the app password', async () => {
    await boot('app');
    expect(await store().unlockApp(APP_PW)).toBe(true);
    expect(await store().unlock('Walk-pw')).toBe(true);
    store().lock();
    expect(await lockedAt(liveService(), 'listWallets', () => store().unlockApp(APP_PW))).toEqual({ ...shut, answer: true, phase: 'app-locked' });
    await opensAgain();
  });

  it('while a picked wallet is switched to', async () => {
    await boot('two');
    expect(await store().unlockApp(APP_PW)).toBe(true);
    const other = store().wallets.find((w) => w.id !== store().activeWalletId)!.id;
    expect(await lockedAt(liveService(), 'switchWallet', () => store().switchWallet(other))).toEqual({ ...shut, answer: undefined, phase: 'app-locked' });
  });

  it('a wallet picked is no lock: the master key stays', async () => {
    await boot('two');
    expect(await store().unlockApp(APP_PW)).toBe(true);
    const other = store().wallets.find((w) => w.id !== store().activeWalletId)!.id;
    await store().switchWallet(other);
    expect([liveService().appUnlocked(), store().appUnlocked]).toEqual([true, true]);
  });

  it.each([
    ['a recovery phrase', () => store().importWallet(LETTER, 'the new one')],
    ['a private key', () => store().importPrivateKeyWallet('11'.repeat(32), 'the new one')],
  ])('before an import of %s starts, while the open Monero wallet is closed: its lock screen says it was not saved', async (_what, act) => {
    const at = await boot('own');
    expect(await store().unlock('Walk-pw')).toBe(true);
    useLiveStore.setState({ phase: 'onboarding', addingWallet: true });
    const real = store().closeMoneroHost;
    let release!: () => void;
    const held = new Promise<void>((done) => (release = done));
    useLiveStore.setState({ closeMoneroHost: vi.fn(async () => {}).mockImplementationOnce(() => held) });
    const done = act();
    store().lock();
    release();
    expect(await stands(await done)).toEqual({ ...shut, answer: undefined, phase: 'locked', error: UNSAVED });
    useLiveStore.setState({ closeMoneroHost: real });
    expect((await at.get<{ wallets: unknown[] }>('liveWallets'))!.wallets).toHaveLength(1);
  });

  it('before a backup replaces the wallets, while the open Monero wallet is closed: nothing written, and shut', async () => {
    const at = await boot('app');
    await opensAgain();
    expect((await liveService().readBackupFile(backup, 'file password')).ok).toBe(true);
    const real = store().closeMoneroHost;
    let release!: () => void;
    const held = new Promise<void>((done) => (release = done));
    useLiveStore.setState({ closeMoneroHost: vi.fn(async () => {}).mockImplementationOnce(() => held) });
    const done = store().applyRestore('replace', { password: APP_PW });
    store().lock();
    release();
    const answer = await done;
    expect(answer).toEqual({ ok: false, error: 'The app locked, so nothing was restored.' });
    expect(await stands(answer)).toEqual({ ...shut, answer: false, phase: 'app-locked' });
    useLiveStore.setState({ closeMoneroHost: real });
    expect((await at.get<{ wallets: unknown[] }>('liveWallets'))!.wallets).toHaveLength(1);
    await opensAgain();
  });

  it('while the wallet in use is opened after the app password', async () => {
    await boot('app');
    expect(await store().unlockApp(APP_PW)).toBe(true);
    expect(await store().unlock('Walk-pw')).toBe(true); // Walk is under the app password from here on
    store().lock();
    expect(await lockedAt(liveService(), 'unlock', () => store().unlockApp(APP_PW))).toEqual({ ...shut, answer: true, phase: 'app-locked' });
    await opensAgain();
    expect(store().error).toBeNull();
  });

  // What opens the wallet after the forced password's screen begins only after this wait, and would take the
  // lock for none: with no key it tries the wallet with nothing typed, and calls that an incorrect password.
  it("while the forced app password's screen asks whether one is set", async () => {
    await open('app');
    await store().loadWallets();
    useLiveStore.setState({ phase: 'force-app-password' });
    expect(await lockedAt(liveService(), 'hasAppPassword', () => store().finishForcedAppPassword())).toEqual({ ...shut, answer: undefined, phase: 'app-locked' });
  });

  // In the Android app alone a wallet with no password can be picked with no app password; it opens with nothing typed.
  it('while a picked wallet with no password is read', async () => {
    await boot('bare');
    await store().loadWallets();
    useLiveStore.setState({ phase: 'ready' });
    const other = store().wallets.find((w) => w.id !== store().activeWalletId)!.id;
    expect(await lockedAt(liveService(), 'listWallets', () => store().switchWallet(other))).toEqual({ ...shut, answer: undefined, phase: 'locked' });
  });

  // The words are there on Litecoin already (another path, so another key), and neither a mark nor an address tells it: only the words, once
  // read, find it. With no password it would open by itself.
  it('while "add a network" looks for the wallet that is already there: it is not opened', async () => {
    const at = await boot('bare');
    await liveService().import(WORDS, '', 'litecoin-mainnet', 'One there');
    const record = (await at.get<{ wallets: { id: string; name: string; seedId?: string }[] }>('liveWallets'))!;
    delete record.wallets.find((w) => w.name === 'One there')!.seedId;
    await at.set('liveWallets', record);
    await liveService().switchWallet(record.wallets.find((w) => w.name === 'One')!.id);
    await store().loadWallets();
    useLiveStore.setState({ phase: 'ready' });
    expect(walletOnChain(store().wallets, 'litecoin-mainnet')).toBeNull();
    expect(await lockedAt(liveService(), 'openEntryMadeBy', () => store().enableChain('litecoin-mainnet', ''))).toEqual({ ...shut, answer: false, phase: 'locked' });
    await store().loadWallets();
    expect(store().wallets).toHaveLength(3);
  });

  // "Add" where the wallet is there already, on an entry with neither mark nor group to tell it: the service finds
  // it when asked, and the store marks it (Bittensor), reads the list and opens it. A lock at either wait.
  const already: ['own' | 'app' | 'none', string, 'tao:mainnet' | 'litecoin-mainnet', 'markEntry' | 'listWallets'][] = (
    [
      ['own', 'Walk-pw'],
      ['app', APP_PW],
      ['app', ''],
      ['none', ''],
    ] as const
  ).flatMap(([under, typed]) => [
    [under, typed, 'tao:mainnet', 'markEntry'],
    [under, typed, 'tao:mainnet', 'listWallets'],
    [under, typed, 'litecoin-mainnet', 'listWallets'],
  ]);
  it.each(already)('password %s, typed "%s": "add %s" finding it there, locked at %s: not opened', async (under, typed, chain, wait) => {
    const walk = await withOneThere(under, chain);
    const slow = holding(liveService(), wait);
    const done = store().enableChain(chain, typed);
    await slow.reached;
    store().lock();
    slow.release();
    expect(await stands(await done)).toEqual({ ...shut, answer: false, phase: under === 'app' ? 'app-locked' : 'locked' });
    expect(liveService().activeWalletId()).toBe(walk);
    expect(store().activeWalletId).toBe(walk);
  });

  // Each network's own "add" goes on from that answer: a stand-in for the one call, naming a wallet as the real
  // one does, and the lock at the list's read.
  it.each([
    ['zec:mainnet', 'addZcashAccount'],
    ['tao:mainnet', 'addSubstrateAccount'],
    ['neb:mainnet', 'addNebAccount'],
    ['xmr:mainnet', 'addMoneroAccount'],
  ] as const)('"add %s" told it is there already, locked while the list is read: answers no', async (target, door) => {
    await open('own');
    const walk = store().activeWalletId!;
    await store().importWallet(LETTER, 'Letter-pw');
    const there = liveService().activeWalletId()!;
    await store().loadWallets();
    await store().switchWallet(walk);
    expect(await store().unlock('Walk-pw')).toBe(true);
    vi.spyOn(liveService(), door).mockRejectedValueOnce(Object.assign(new Error('already-added'), { walletId: there }));
    expect(await lockedAt(liveService(), 'listWallets', () => store().enableChain(target, 'Walk-pw'))).toEqual({ ...shut, answer: false, phase: 'locked' });
    expect(store().activeWalletId).toBe(walk);
  });

  // The import screen asks the service itself and calls this once it has answered, gone from the page or not.
  it('while a Monero wallet is written by its import screen', async () => {
    await boot('app');
    await opensAgain();
    const summary = holding(liveService(), 'importMoneroWallet');
    const done = liveService().importMoneroWallet(XMR_WORDS, 3_800_000, 'X').then((w) => store().openAddedMoneroWallet(w.id));
    await summary.reached;
    store().lock();
    summary.release();
    expect(await stands(await done)).toEqual({ ...shut, answer: undefined, phase: 'app-locked' });
    await vi.waitFor(() => expect(store().wallets).toHaveLength(2));
  });

  it("while the phone's own prompt is up for the app password's Set: nothing written, and shut", async () => {
    const at = await boot('bare');
    phone.meanwhile = () => store().lock();
    const answer = await store().setAppPassword(APP_PW);
    expect(answer).toMatchObject({ ok: false, error: 'The app locked, so no app password was set.' });
    expect(await stands(answer)).toEqual({ ...shut, answer: false, phase: 'locked' });
    expect((await at.get<{ appKey?: unknown }>('liveWallets'))!.appKey).toBeUndefined();
  });
});

/** What a person has in front of them, and what is behind it. */
async function sees() {
  await new Promise((wait) => setTimeout(wait, 300));
  let serviceAddress = 'none';
  try {
    serviceAddress = liveService().getAddress(0);
  } catch (err) {
    serviceAddress = (err as Error).message;
  }
  return {
    phase: store().phase,
    error: store().error,
    saysUnlocked: store().appUnlocked,
    holdsAppKey: liveService().appUnlocked(),
    walletOpen: liveService().isUnlocked(),
    shown: store().address,
    serviceAddress,
  };
}

/** The next write of the wallets, held once it is done: slow storage. */
function slowWrite(at: MemoryStorageAdapter) {
  let release!: () => void;
  const held = new Promise<void>((done) => (release = done));
  let reach!: () => void;
  const reached = new Promise<void>((done) => (reach = done));
  const real = at.set.bind(at);
  let first = true;
  vi.spyOn(at, 'set').mockImplementation(async (key, value) => {
    await real(key, value);
    if (key === 'liveWallets' && first) {
      first = false;
      reach();
      await held;
    }
  });
  return { reached, release };
}

/** The server's answer for the height, held. */
function slowServer() {
  let release!: () => void;
  server.held = new Promise<void>((done) => (release = done));
  const reached = new Promise<void>((done) => (server.reach = done));
  return { reached, release: () => release() };
}

/** The lock, then the right password again, at the real doors of the lock screens. */
async function lockAndBack() {
  server.held = null;
  store().lock();
  if (store().phase === 'app-locked') expect(await store().unlockApp(APP_PW)).toBe(true);
  if (store().phase !== 'ready') expect(await store().unlock('Walk-pw', { migrate: false })).toBe(true);
  expect(store().phase).toBe('ready');
}

/** `world`, open: its app password given, or Walk's own where it has none. */
async function open(world: 'own' | 'app' | 'two') {
  const at = await boot(world);
  if (world !== 'own') expect(await store().unlockApp(APP_PW)).toBe(true);
  if (store().phase !== 'ready') expect(await store().unlock('Walk-pw')).toBe(true);
  return at;
}

/** Starts `act`, holds it at `wait`, locks and unlocks again, and only then lets it end: what stood before the
 *  old work ended is what stands after it. Says what the old work answered. */
async function endsAfterUnlockAgain<T>(wait: { reached: Promise<unknown>; release: () => void }, done: Promise<T>): Promise<T> {
  await wait.reached;
  await lockAndBack();
  const before = await sees();
  wait.release();
  const answer = await done;
  expect(await sees()).toEqual(before);
  return answer;
}

/** The next derivation, held. */
function slowDerivation() {
  gate.armed = true;
  const reached = vi.waitFor(() => expect(gate.reached).toBe(1), { timeout: 20_000, interval: 5 });
  return { reached, release: () => gate.release() };
}

const names = async (at: MemoryStorageAdapter) =>
  (await at.get<{ wallets: { name: string }[] }>('liveWallets'))!.wallets.map((w) => w.name);

describe('work begun before a lock, ending after the app was unlocked again, changes nothing that is in front of the person', () => {
  it('"add Monero", while a server is asked for the height: it is written', async () => {
    const at = await open('app');
    const slow = slowServer();
    expect(await endsAfterUnlockAgain(slow, store().enableChain('xmr:mainnet', APP_PW))).toEqual({ ok: false });
    expect(await names(at)).toHaveLength(2);
  });

  it('Monero words imported on slow storage, then its screen lands: the engine opened since stays, with what it shows', async () => {
    const at = await open('app');
    const slow = slowWrite(at);
    const done = liveService().importMoneroWallet(XMR_WORDS, 3_800_000, 'X').then((w) => store().openAddedMoneroWallet(w.id));
    // A stand-in for the engine of the wallet opened since and what is shown of it, up before the old work ends.
    const host = { walletId: 'since', close: vi.fn(async () => {}) };
    const up = () => useLiveStore.setState((s) => ({ monero: { ...s.monero, host: host as never, status: 'synced' } }));
    await endsAfterUnlockAgain({ reached: slow.reached, release: () => (up(), slow.release()) }, done);
    expect(host.close).not.toHaveBeenCalled();
    expect(store().monero.host).toBe(host);
    expect(store().monero.status).toBe('synced');
    expect(await names(at)).toContain('X');
  });

  it('a new wallet on slow storage: written, and no phrase shown', async () => {
    const at = await open('app');
    const slow = slowWrite(at);
    await endsAfterUnlockAgain(slow, store().createWallet('the new one'));
    expect(store().pendingMnemonic).toBeNull();
    expect(await names(at)).toHaveLength(2);
  });

  it('a recovery phrase being read out', async () => {
    await open('app');
    const slow = slowDerivation();
    const done = liveService().revealSecret(APP_PW).then(() => 'shown', (e: Error) => e.message);
    expect(await endsAfterUnlockAgain(slow, done)).toBe('locked');
  });

  it('the app password set on slow storage', async () => {
    const at = await open('own');
    const slow = slowWrite(at);
    const done = store().setAppPassword(APP_PW);
    await slow.reached;
    store().lock();
    expect(await store().unlock('Walk-pw', { migrate: false })).toBe(true);
    const before = await sees();
    slow.release();
    expect(await done).toMatchObject({ ok: true });
    expect(await sees()).toEqual(before);
  });

  it.each(['zec:mainnet', 'tao:mainnet', 'neb:mainnet', 'xmr:mainnet'])(
    '"add a network" (%s) while the password is checked: nothing is added',
    async (network) => {
      const at = await open('own');
      const add = () => store().enableChain(network, 'Walk-pw', { moneroRestoreHeight: 3_800_000 });
      const slow = slowDerivation();
      expect(await endsAfterUnlockAgain(slow, add())).toEqual({ ok: false });
      expect(await names(at)).toEqual(['Walk']);
    },
  );

  it('a picked wallet, its switch on slow storage', async () => {
    const at = await open('two');
    const other = store().wallets.find((w) => w.id !== store().activeWalletId)!.id;
    const slow = slowWrite(at);
    await endsAfterUnlockAgain(slow, store().switchWallet(other));
  });

  it('a backup that replaces the wallets, on slow storage: the one exception, the record is the file\'s now', async () => {
    const at = await open('app');
    expect((await liveService().readBackupFile(backup, 'file password')).ok).toBe(true);
    const slow = slowWrite(at);
    const done = store().applyRestore('replace', { password: APP_PW });
    await slow.reached;
    await lockAndBack();
    slow.release();
    expect(await done).toEqual({ ok: true });
    expect(await sees()).toEqual({ ...shut, phase: 'app-locked', shown: '', serviceAddress: 'Live wallet is locked' });
    expect(await names(at)).toEqual(['Walk', 'Letter']);
  });

  // The old work ends WHILE the right password is being turned into its key: it must not make that password wrong
  // ('wrong' deletes the password saved for the finger).
  it('ending while the app password is turned into its key, the finger opens the app', async () => {
    await open('app');
    const slow = slowServer();
    const done = store().enableChain('xmr:mainnet', APP_PW);
    await slow.reached;
    server.held = null;
    store().lock();
    const derivation = slowDerivation();
    const unlocking = storeOpened(store().unlockApp(APP_PW));
    await derivation.reached;
    slow.release();
    await done;
    derivation.release();
    expect(await unlocking).toBe('opened');
    expect(await sees()).toMatchObject({ phase: 'ready', error: null, holdsAppKey: true, walletOpen: true });
  });

  it('ending while a wallet\'s own password is turned into its key, the finger opens it', async () => {
    await open('own');
    const slow = slowServer();
    const done = store().enableChain('xmr:mainnet', 'Walk-pw');
    await slow.reached;
    server.held = null;
    store().lock();
    const derivation = slowDerivation();
    const unlocking = storeOpened(store().unlock('Walk-pw'));
    await derivation.reached;
    slow.release();
    await done;
    derivation.release();
    expect(await unlocking).toBe('opened');
    expect(await sees()).toMatchObject({ phase: 'ready', error: null, walletOpen: true });
  });

  // The service has shut and dropped it by then: what the unlock opened is the wallet promoted in its place.
  it('the wallet in use removed, and the list read again slowly', async () => {
    await open('two');
    const svc = liveService();
    const real = svc.listWallets.bind(svc);
    let release!: () => void;
    const held = new Promise<void>((done) => (release = done));
    let reach!: () => void;
    const reached = new Promise<void>((done) => (reach = done));
    let reads = 0;
    vi.spyOn(svc, 'listWallets').mockImplementation(async () => {
      const list = await real();
      if (++reads === 2) {
        reach();
        await held;
      }
      return list;
    });
    const done = store().removeWallet(store().activeWalletId!);
    await reached;
    store().lock();
    expect(await store().unlockApp(APP_PW)).toBe(true);
    expect(await store().unlock('Letter-pw', { migrate: false })).toBe(true);
    const before = await sees();
    expect(before.phase).toBe('ready');
    release();
    expect(await done).toBeUndefined();
    expect(await sees()).toEqual(before);
    expect(store().wallets.map((w) => w.name)).toEqual(['Letter']);
  });

  it.each([
    ['a network picked', () => store().switchChain('evm:base')],
    ['a wallet opened on a network', (id: string) => store().openWalletOnChain(id, 'evm:base')],
  ] as const)('%s on another wallet: the network of the session opened since is not changed', async (_what, pick) => {
    await open('own');
    await enginesLoaded();
    const walk = store().activeWalletId!;
    expect(await store().enableChain('evm:ethereum', 'Walk-pw')).toEqual({ ok: true });
    const other = liveService().activeWalletId()!;
    await store().loadWallets();
    await store().switchWallet(walk);
    expect(await store().unlock('Walk-pw')).toBe(true);
    const slow = holding(liveService(), 'switchWallet');
    await endsAfterUnlockAgain(slow, pick(other));
    expect(store().activeWalletId).toBe(other);
    expect(liveService().evmChainKey()).toBe('ethereum');
  });

  // The service says the network's wallet is there already, after a lock and a new unlock: a stand-in for the
  // one call, the answer naming a wallet as the real one does.
  it.each([
    ['zec:mainnet', 'addZcashAccount'],
    ['tao:mainnet', 'addSubstrateAccount'],
    ['neb:mainnet', 'addNebAccount'],
    ['xmr:mainnet', 'addMoneroAccount'],
  ] as const)('"add %s" answering that it is there already: the page does not jump to that wallet', async (target, door) => {
    await open('own');
    const walk = store().activeWalletId!;
    await store().importWallet(LETTER, 'Letter-pw');
    const there = liveService().activeWalletId()!;
    await store().loadWallets();
    await store().switchWallet(walk);
    expect(await store().unlock('Walk-pw')).toBe(true);
    let release!: () => void;
    const held = new Promise<void>((done) => (release = done));
    let reach!: () => void;
    const reached = new Promise<void>((done) => (reach = done));
    vi.spyOn(liveService(), door).mockImplementationOnce((async () => {
      reach();
      await held;
      throw Object.assign(new Error('already-added'), { walletId: there });
    }) as never);
    expect(await endsAfterUnlockAgain({ reached, release }, store().enableChain(target, 'Walk-pw'))).toEqual({ ok: false });
    expect(store().activeWalletId).not.toBe(there);
  });

  // The account is added under one wallet, and by the time its screen lands another has been picked and opened.
  it('a network added, its landing waiting on the Monero wallet\'s close: another wallet opened since keeps its page', async () => {
    await open('own');
    const walk = store().activeWalletId!;
    const real = store().closeMoneroHost;
    let release!: () => void;
    const held = new Promise<void>((done) => (release = done));
    let reach!: () => void;
    const reached = new Promise<void>((done) => (reach = done));
    useLiveStore.setState({ closeMoneroHost: vi.fn(async () => {}).mockImplementationOnce(() => (reach(), held)) });
    const done = store().enableChain('zec:mainnet', 'Walk-pw');
    await reached;
    store().lock();
    await store().loadWallets();
    await store().switchWallet(walk);
    expect(await store().unlock('Walk-pw')).toBe(true);
    expect(store().activeWalletId).toBe(walk);
    // What the unlock itself started is over before the marker goes in.
    await new Promise((wait) => setTimeout(wait, 500));
    const txs = [{}] as never;
    useLiveStore.setState({ txs });
    release();
    await done;
    expect(store().txs).toBe(txs);
    useLiveStore.setState({ closeMoneroHost: real });
  });
});

describe('after a lock, the old work says nothing on the lock screen, or over a new session', () => {
  /** The lock comes as the new entry is sealed under the app password's key: nothing is saved. */
  const lockAsItSeals = () => {
    const real = crypto.subtle.encrypt.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, 'encrypt').mockImplementationOnce((...args) => (store().lock(), real(...args)));
  };

  it('"add a network" with the app open', async () => {
    const at = await open('app');
    await store().loadWallets();
    lockAsItSeals();
    expect(await stands(await store().enableChain('ravencoin-mainnet', ''))).toEqual({ ...shut, answer: false, phase: 'app-locked' });
    expect(await names(at)).toHaveLength(1);
  });

  it('a phrase typed in that was saved before the lock is told nothing of', async () => {
    const at = await open('own');
    useLiveStore.setState({ phase: 'onboarding', addingWallet: true });
    const slow = slowWrite(at);
    const done = store().importWallet(LETTER, 'Letter-pw');
    await slow.reached;
    store().lock();
    slow.release();
    expect(await stands(await done)).toEqual({ ...shut, answer: undefined, phase: 'locked' });
    expect(await names(at)).toHaveLength(2);
  });

  /** A stand-in for one call of the service that locks the app and then fails. */
  const lockAndFail = async () => {
    store().lock();
    throw new Error('the old work failed');
  };
  /** The same at one step of a network added with no password typed. */
  const failsAt = (step: 'there' | 'commit') => () =>
    vi.spyOn(liveService(), 'prepareSiblingWithSessionKey').mockResolvedValueOnce({ there: async () => null, discard: () => {}, commit: async () => {}, [step]: lockAndFail });
  it.each([
    ['reading the key', 'app', '', () => vi.spyOn(liveService(), 'prepareSiblingWithSessionKey').mockImplementationOnce(lockAndFail)],
    ['looking for the wallet already there', 'app', '', failsAt('there')],
    ['saving the new entry', 'app', '', failsAt('commit')],
    ['reading the phrase', 'own', 'Walk-pw', () => vi.spyOn(liveService(), 'revealSeedSecret').mockImplementationOnce(lockAndFail)],
  ] as const)('"add a network" failing at %s after a lock hands back no error', async (_step, world, password, stand) => {
    await open(world);
    await store().loadWallets();
    const spy = stand();
    expect(await store().enableChain('litecoin-mainnet', password)).toEqual({ ok: false });
    expect(spy).toHaveBeenCalled();
  });

  /** The close of the open Monero wallet, held: what an import does before the service is asked. */
  function slowClose() {
    const real = store().closeMoneroHost;
    let release!: () => void;
    const held = new Promise<void>((done) => (release = done));
    let reach!: () => void;
    const reached = new Promise<void>((done) => (reach = done));
    useLiveStore.setState({ closeMoneroHost: vi.fn(async () => {}).mockImplementationOnce(() => (reach(), held)) });
    return { reached, release: () => (release(), useLiveStore.setState({ closeMoneroHost: real })) };
  }

  /** `two`, open on Walk whatever wallet the test before left the service on. Returns the other one's id. */
  async function openOnWalk() {
    await boot('two');
    expect(await store().unlockApp(APP_PW)).toBe(true);
    const id = (name: string) => store().wallets.find((w) => w.name === name)!.id;
    await store().switchWallet(id('Walk'));
    if (store().phase !== 'ready') expect(await store().unlock('Walk-pw')).toBe(true);
    return id('Letter');
  }

  it('a wallet picked, the app opened again before the pick is heard of: the Monero worker opened since stays', async () => {
    const letter = await openOnWalk();
    const wait = holding(liveService(), 'switchWallet');
    const done = store().switchWallet(letter);
    await wait.reached;
    store().lock();
    expect(await store().unlockApp(APP_PW)).toBe(true);
    expect(await store().unlock('Letter-pw', { migrate: false })).toBe(true);
    const host = { walletId: 'since', close: vi.fn(async () => {}) };
    useLiveStore.setState((s) => ({ monero: { ...s.monero, host: host as never, status: 'synced' } }));
    wait.release();
    await done;
    expect(host.close).not.toHaveBeenCalled();
    expect(store().monero.host).toBe(host);
  });

  it("a wallet picked, locked while the Monero worker of the one left is closed: the app's lock screen stays", async () => {
    const letter = await openOnWalk();
    const slow = slowClose();
    const done = store().switchWallet(letter);
    await slow.reached;
    store().lock();
    slow.release();
    expect(await stands(await done)).toEqual({ ...shut, answer: undefined, phase: 'app-locked' });
  });

  it.each(['zec:mainnet', 'tao:mainnet', 'neb:mainnet', 'xmr:mainnet'])('"add %s", locked while its new wallet is opened: written, and the answer is no', async (network) => {
    const at = await open('own');
    await enginesLoaded();
    const slow = slowClose();
    const done = store().enableChain(network, 'Walk-pw', { moneroRestoreHeight: 3_800_000 });
    await slow.reached;
    store().lock();
    slow.release();
    expect(await done).toEqual({ ok: false });
    expect(await stands(undefined)).toEqual({ ...shut, answer: undefined, phase: 'locked' });
    expect(await names(at)).toHaveLength(2);
  });

  it("a lock as the app's key is checked, no password typed: no password asked for, and the lock screen's words stand", async () => {
    await open('app');
    await store().loadWallets();
    // The check loadWallets starts for the switcher's hint is over before this one is stood in for.
    await new Promise((wait) => setTimeout(wait, 500));
    const real = liveService().sessionKeyOpensActive.bind(liveService());
    let words: string | null = null;
    vi.spyOn(liveService(), 'sessionKeyOpensActive').mockImplementationOnce(async (id) => {
      store().lock();
      expect(await store().unlockApp('not the password')).toBe(false);
      words = store().error;
      return real(id);
    });
    expect(await store().enableChain('litecoin-mainnet', '')).toEqual({ ok: false });
    expect(words).toBeTruthy();
    expect(store().error).toBe(words);
  });

  /** "Walk" open, or an EVM account made of its words: what an account is added to. */
  async function toAddAnAccountTo(family: 'utxo' | 'evm') {
    await open('own');
    await enginesLoaded();
    if (family === 'evm') expect(await store().enableChain('evm:ethereum', 'Walk-pw')).toEqual({ ok: true });
    else vi.spyOn(liveService() as unknown as { accountUsed: () => Promise<boolean> }, 'accountUsed').mockResolvedValue(true);
    await store().loadWallets();
    return store().wallets.length;
  }

  // The service is on the new account by the time the lock comes: the lock screen has to name that one, the one
  // its password opens.
  it.each([
    ['utxo', 'addUtxoAccount'],
    ['evm', 'addEvmAccount'],
  ] as const)('an account added (%s), locked once it is made: the list is read again', async (family, door) => {
    const had = await toAddAnAccountTo(family);
    expect(await lockedAt(liveService(), door, () => store()[door]())).toEqual({ ...shut, answer: false, phase: 'locked' });
    expect(store().wallets).toHaveLength(had + 1);
    expect(store().activeWalletId).toBe(liveService().activeWalletId());
  });

  it.each([
    ['zec:mainnet', 'addZcashAccount'],
    ['tao:mainnet', 'addSubstrateAccount'],
    ['neb:mainnet', 'addNebAccount'],
    ['xmr:mainnet', 'addMoneroAccount'],
  ] as const)('"add %s" that writes its wallet and then fails, after a lock: the list is read again', async (network, door) => {
    const at = await open('own');
    await enginesLoaded();
    const real = (liveService()[door] as (...args: unknown[]) => Promise<unknown>).bind(liveService());
    vi.spyOn(liveService(), door).mockImplementationOnce((async (...args: unknown[]) => {
      await real(...args);
      await lockAndFail();
    }) as never);
    const answer = await store().enableChain(network, 'Walk-pw', { moneroRestoreHeight: 3_800_000 });
    expect(await stands(answer)).toEqual({ ...shut, answer: false, phase: 'locked' });
    expect(await names(at)).toHaveLength(2);
    expect(store().wallets).toHaveLength(2);
  });

  it.each([
    ['utxo', 'addUtxoAccount'],
    ['evm', 'addEvmAccount'],
  ] as const)('an account added (%s) that then fails, after a lock: the list is read again', async (family, door) => {
    const had = await toAddAnAccountTo(family);
    const real = (liveService()[door] as () => Promise<unknown>).bind(liveService());
    vi.spyOn(liveService(), door).mockImplementationOnce((async () => {
      await real();
      await lockAndFail();
    }) as never);
    expect(await stands(await store()[door]())).toEqual({ ...shut, answer: false, phase: 'locked' });
    expect(store().wallets).toHaveLength(had + 1);
    expect(store().activeWalletId).toBe(liveService().activeWalletId());
  });

  // "Not saved" is for the lock screen: a person back in the app is not told over their open page.
  it.each([
    ['a recovery phrase', () => store().importWallet(LETTER, 'the new one')],
    ['a private key', () => store().importPrivateKeyWallet('11'.repeat(32), 'the new one')],
    ['a NEB key', () => store().importNebKeyWallet('11'.repeat(32), 'the new one')],
  ])('%s typed in, not yet handed to the service when the app was locked and unlocked again', async (_what, act) => {
    const at = await open('own');
    useLiveStore.setState({ phase: 'onboarding', addingWallet: true });
    const slow = slowClose();
    await endsAfterUnlockAgain(slow, act());
    expect(store().error).toBeNull();
    expect(await names(at)).toHaveLength(1);
  });

  // Nothing was typed: a network is added from the words or the key of the wallet in use.
  it.each([
    ['words', () => Promise.resolve(), 'Walk-pw'],
    ['a private key', () => store().importPrivateKeyWallet('11'.repeat(32), 'Key-pw'), 'Key-pw'],
  ] as const)('"add a network" from %s answers no, and says nothing of a wallet not saved', async (_what, first, password) => {
    const at = await open('own');
    await first();
    await store().loadWallets();
    const wallets = (await names(at)).length;
    const slow = slowClose();
    const done = store().enableChain('litecoin-mainnet', password);
    await slow.reached;
    store().lock();
    slow.release();
    expect(await stands(await done)).toEqual({ ...shut, answer: false, phase: 'locked' });
    expect(await names(at)).toHaveLength(wallets);
  });

  it.each([
    ['words', () => Promise.resolve()],
    ['a private key', () => store().importPrivateKeyWallet('11'.repeat(32), '')],
  ] as const)('"add a network" from %s with the app open and no password typed answers no', async (_what, first) => {
    const at = await open('app');
    await first();
    await store().loadWallets();
    const wallets = (await names(at)).length;
    const slow = slowClose();
    const done = store().enableChain('litecoin-mainnet', '');
    await slow.reached;
    store().lock();
    slow.release();
    expect(await stands(await done)).toEqual({ ...shut, answer: false, phase: 'app-locked' });
    expect(await names(at)).toHaveLength(wallets);
  });

  // Both of the landing's ends: the lock screen has said something by the time the old work gets there.
  it.each([
    ['a password typed', 'own', 'Walk-pw', () => store().unlock('not the password')],
    ['none typed', 'app', '', () => store().unlockApp('not the password')],
  ] as const)('"add a network" with %s, ending behind a lock, leaves the lock screen\'s words standing', async (_how, world, typed, wrongTry) => {
    await open(world);
    await store().loadWallets();
    const slow = slowClose();
    const done = store().enableChain('litecoin-mainnet', typed);
    await slow.reached;
    store().lock();
    expect(await wrongTry()).toBe(false);
    const words = store().error;
    expect(words).toBeTruthy();
    slow.release();
    expect(await done).toEqual({ ok: false });
    expect(store().error).toBe(words);
  });

  it.each([
    ['unlock', () => store().unlock('Walk-pw')],
    ['unlockApp', () => store().unlockApp(APP_PW)],
    ['create', () => store().createWallet('the new one')],
    ['import', () => store().importWallet(LETTER, 'the new one')],
    ['importPrivateKey', () => store().importPrivateKeyWallet('11'.repeat(32), 'the new one')],
    ['importNebKey', () => store().importNebKeyWallet('11'.repeat(32), 'the new one')],
    ['switchWallet', () => store().switchWallet('another')],
    ['addEvmAccount', () => store().addEvmAccount()],
    ['addUtxoAccount', () => store().addUtxoAccount()],
  ] as const)('an error of %s', async (door, act) => {
    await open('own');
    // Every error put up, not the one left: a refresh still under way clears it.
    const said: string[] = [];
    const off = useLiveStore.subscribe((now) => void (now.error && said.push(now.error)));
    const spy = vi.spyOn(liveService(), door).mockImplementationOnce((async () => {
      store().lock();
      throw new StoreWriteFailedError();
    }) as never);
    await Promise.resolve(act()).catch(() => {});
    off();
    expect(spy).toHaveBeenCalled();
    expect(said).toEqual([]);
  });
});

/** Two wallets with no password, moved by the Set one after the other: a lock at each derivation and each write. */
describe('a lock that comes while the Set moves the wallets with no password', { timeout: 120_000 }, () => {
  const pages = [
    ["Settings", async () => void useLiveStore.setState({ phase: 'ready' })],
    ["the app's offer", async () => void useLiveStore.setState({ phase: 'force-app-password' })],
  ] as const;

  async function everyWalletOpens() {
    await store().loadWallets();
    const set = !!(await liveService().hasAppPassword());
    for (const wallet of store().wallets) {
      store().lock();
      if (set) expect(await liveService().unlockApp(APP_PW)).toBe(true);
      await liveService().switchWallet(wallet.id);
      expect(await liveService().unlock('')).toBe(true);
    }
  }

  it.each(pages)('at any derivation, from %s', async (_page, show) => {
    let at = 0;
    for (; at < 20; at++) {
      await boot('bare');
      await store().loadWallets();
      await show();
      gate.armed = true;
      gate.skip = at;
      gate.reached = 0;
      gate.held = new Promise<void>((done) => (gate.release = done));
      let over = false;
      const done = store().setAppPassword(APP_PW).finally(() => (over = true));
      await vi.waitFor(() => expect(over || gate.reached === 1).toBe(true), { timeout: 20_000, interval: 5 });
      if (gate.reached === 0) break; // every derivation of the Set has had its lock
      store().lock();
      gate.release();
      await done;
      expect(await stands(true)).toEqual({ ...shut, answer: true, phase: 'app-locked' });
      await everyWalletOpens();
    }
    expect(at).toBeGreaterThan(2);
  });

  it.each(pages)('at any write, from %s', async (_page, show) => {
    let at = 0;
    for (; at < 10; at++) {
      const storage = await boot('bare');
      await store().loadWallets();
      await show();
      let writes = 0;
      const set = storage.set.bind(storage);
      vi.spyOn(storage, 'set').mockImplementation(async (key, value) => {
        if (key === 'liveWallets' && writes++ === at) store().lock();
        return set(key, value);
      });
      await store().setAppPassword(APP_PW);
      if (writes <= at) break;
      expect(await stands(true)).toEqual({ ...shut, answer: true, phase: 'app-locked' });
      await everyWalletOpens();
    }
    expect(at).toBeGreaterThan(2);
  });
});

describe('a lock leaves no recovery phrase in the store', () => {
  // The page with a new wallet's phrase is up when the lock time ends.
  it('takes the phrase of a wallet just made under the app password, which then opens as before', async () => {
    await boot('app');
    expect(await store().unlockApp(APP_PW)).toBe(true);
    store().addWalletStart();
    await store().createWallet('the new one', 'New', 'mainnet', 'a passphrase');
    await store().loadWallets();
    expect(store().pendingMnemonic?.split(' ')).toHaveLength(12);
    expect(store().pendingMnemonicHasPassphrase).toBe(true);
    const { activeWalletId, address } = store();

    store().lock();

    expect(store().pendingMnemonic).toBeNull();
    expect(store().pendingMnemonicHasPassphrase).toBe(false);
    expect(store().phase).toBe('app-locked');
    expect(await store().unlockApp(APP_PW)).toBe(true);
    // The new wallet has a password of its own, asked after the app's.
    expect(await store().unlock('the new one')).toBe(true);
    expect(store()).toMatchObject({ phase: 'ready', activeWalletId, address, pendingMnemonic: null });
  });
});
