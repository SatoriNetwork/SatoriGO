/**
 * Work begun before a lock, ending after it: what was opened since is left as it is. The real store over the real
 * wallet service; a wait of the old work is held, the person locks, comes back, and only then it ends.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/** The next derivation, held before it starts. */
const gate = vi.hoisted(() => ({ armed: false, reach: () => {}, held: Promise.resolve() as Promise<void> }));
vi.mock('@noble/hashes/scrypt', async (original) => {
  const actual = await original<typeof import('@noble/hashes/scrypt')>();
  return {
    ...actual,
    scryptAsync: async (...args: Parameters<typeof actual.scryptAsync>) => {
      if (gate.armed) {
        gate.armed = false;
        gate.reach();
        await gate.held;
      }
      return actual.scryptAsync(...args);
    },
  };
});
vi.mock('../services/prices', () => ({ fetchPrices: async () => ({}) }));
/** What an unlock learns of a wallet's words, its answer held where a case says so. */
const learned = vi.hoisted(() => ({ held: async () => {} }));
vi.mock('../services/chain/seedId', async (original) => {
  const actual = await original<typeof import('../services/chain/seedId')>();
  return {
    ...actual,
    marksFromUnlock: async (...args: Parameters<typeof actual.marksFromUnlock>) => {
      const marks = await actual.marksFromUnlock(...args);
      await learned.held();
      return marks;
    },
  };
});
/** The Android app: a wallet with no password opens by the phone's own lock, which passes at once. */
const phone = vi.hoisted(() => ({ asked: 0 }));
vi.mock('#platform-native', async (original) => ({
  ...(await original<typeof import('#platform-native')>()),
  nativePhoneLock: async () => true,
}));
vi.mock('../services/phoneLock', async (original) => ({
  ...(await original<typeof import('../services/phoneLock')>()),
  passPhoneLock: async () => (phone.asked++, true),
}));
vi.mock('./tappedNotice', async (original) => {
  const actual = await original<typeof import('./tappedNotice')>();
  return { ...actual, noticeWallet: vi.fn(actual.noticeWallet) };
});

import { liveService, useLiveStore, WRONG_PASSWORD } from './liveStore';
import { noticeWallet } from './tappedNotice';
import { storeOpened } from '../screens/live/useBiometricUnlock';
import { LiveWalletService } from '../services/chain/liveWallet';
import type { ElectrumClient } from '../services/chain/electrumTypes';
import { MemoryStorageAdapter, setStorageForTests } from '../services/storage';

const WORDS = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const LETTER = 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above';
const APP_PW = 'one app password for all';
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

/** `own`: Walk on a password of its own, no app password. `app`: Walk under the app password. `mixed`: Walk under it,
 *  Letter on a password of its own, Walk in use. `bare`: Walk with no password, no app password. */
const worlds: Record<'own' | 'app' | 'mixed' | 'bare', unknown> = { own: null, app: null, mixed: null, bare: null };
/** Backups of `mixed` (its app password comes with it), of `own` and of `bare` (files with none). */
const files = { app: '', none: '', bare: '' };

beforeAll(async () => {
  const made = new MemoryStorageAdapter();
  setStorageForTests(made);
  const svc = new LiveWalletService(offline);
  const backup = async () => (await svc.exportBackup('file password')).text;
  await svc.import(WORDS, 'Walk-pw', 'mainnet', 'Walk');
  worlds.own = structuredClone(await made.get('liveWallets'));
  files.none = await backup();
  await svc.setAppPassword(APP_PW);
  worlds.app = structuredClone(await made.get('liveWallets'));
  await svc.import(LETTER, 'Letter-pw', 'mainnet', 'Letter');
  await svc.switchWallet((await svc.listWallets())[0].id);
  // Walk moves under the app password; Letter keeps its own.
  await svc.unlockApp(APP_PW);
  await svc.unlock('Walk-pw');
  worlds.mixed = structuredClone(await made.get('liveWallets'));
  files.app = await backup();
  await made.remove('liveWallets');
  await svc.import(WORDS, '', 'mainnet', 'Walk');
  worlds.bare = structuredClone(await made.get('liveWallets'));
  files.bare = await backup();
}, 120_000);

const store = () => useLiveStore.getState();
const blank = { phase: 'boot' as const, wallets: [], activeWalletId: null, error: null, appUnlocked: false, appPasswordSet: false, restoredWallets: [] };

/** `world` on the phone, the app not started. */
async function load(world: keyof typeof worlds) {
  const at = new MemoryStorageAdapter();
  await at.set('liveWallets', structuredClone(worlds[world]));
  setStorageForTests(at);
  // A page that has been on no wallet yet, as at a launch: the service is one for the whole file.
  Object.assign(liveService(), { activeId: null });
  useLiveStore.setState(blank);
  return at;
}
async function boot(world: keyof typeof worlds) {
  const at = await load(world);
  await store().init();
  return at;
}

beforeEach(() => {
  gate.armed = false;
  learned.held = async () => {};
  vi.stubGlobal(
    'WebSocket',
    class {
      constructor() {
        throw new Error('no network in unit tests');
      }
    },
  );
});

afterEach(() => {
  store().lock();
  store().stopAutoRefresh();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useLiveStore.setState(blank);
});

function latch() {
  let release!: () => void, reach!: () => void;
  const held = new Promise<void>((done) => (release = done));
  const reached = new Promise<void>((done) => (reach = done));
  return { held, reached, release, reach };
}
/** A wait held open: the next `name` of `of` answers only once let go. */
function holding<T extends object>(of: T, name: keyof T) {
  const wait = latch();
  const real = (of[name] as (...a: unknown[]) => unknown).bind(of);
  vi.spyOn(of, name as never).mockImplementationOnce((async (...args: unknown[]) => {
    const out = await real(...args);
    wait.reach();
    await wait.held;
    return out;
  }) as never);
  return wait;
}
/** Slow storage: the next write of the wallets is held, before it lands or once it has. */
function slowWrite(at: MemoryStorageAdapter, when: 'before it lands' | 'once it has') {
  const wait = latch();
  const real = at.set.bind(at);
  let first = true;
  vi.spyOn(at, 'set').mockImplementation(async (key, value) => {
    const mine = first && key === 'liveWallets';
    if (mine) first = false;
    if (mine && when === 'before it lands') {
      wait.reach();
      await wait.held;
    }
    await real(key, value);
    if (mine && when === 'once it has') {
      wait.reach();
      await wait.held;
    }
  });
  return wait;
}
/** What the next unlock learned, held. */
function holdingMarks() {
  const wait = latch();
  learned.held = async () => {
    learned.held = async () => {};
    wait.reach();
    await wait.held;
  };
  return wait;
}
/** The next write the service asks for, held before it takes its turn behind a write under way. */
function holdingServiceWrite() {
  const wait = latch();
  const its = liveService() as unknown as { updateStore: (mutate: unknown) => Promise<unknown> };
  const write = its.updateStore.bind(its);
  vi.spyOn(its, 'updateStore').mockImplementationOnce(async (mutate) => {
    wait.reach();
    await wait.held;
    return write(mutate);
  });
  return wait;
}
/** The next password being turned into its key, held. */
function slowDerivation() {
  const wait = latch();
  gate.reach = wait.reach;
  gate.held = wait.held;
  gate.armed = true;
  return wait;
}

/** What the page shows and what the service holds, once the page has been quiet. */
async function stands() {
  await new Promise((wait) => setTimeout(wait, 200));
  let serviceAddress = 'none';
  try {
    serviceAddress = liveService().getAddress(0);
  } catch {
    // shut
  }
  return {
    phase: store().phase,
    error: store().error,
    wallet: store().wallets.find((w) => w.id === store().activeWalletId)?.name,
    saysUnlocked: store().appUnlocked,
    holdsAppKey: liveService().appUnlocked(),
    walletOpen: liveService().isUnlocked(),
    shown: store().address,
    serviceAddress,
  };
}
const shut = { error: null, saysUnlocked: false, holdsAppKey: false, walletOpen: false, shown: '', serviceAddress: 'none' };

/** `world`, open on Walk. */
async function open(world: 'own' | 'app' | 'mixed') {
  const at = await boot(world);
  if (world !== 'own') expect(await store().unlockApp(APP_PW)).toBe(true);
  if (store().phase !== 'ready') expect(await store().unlock('Walk-pw', { migrate: false })).toBe(true);
  expect(store().phase).toBe('ready');
  return at;
}
/** The lock, then the right password again, at the lock screen's own doors. */
async function lockAndBack(walletPassword = 'Walk-pw') {
  store().lock();
  if (store().phase === 'app-locked') expect(await store().unlockApp(APP_PW)).toBe(true);
  if (store().phase !== 'ready') expect(await store().unlock(walletPassword, { migrate: false })).toBe(true);
  expect(store().phase).toBe('ready');
}
/** A backup read, ready to replace the wallets. */
async function read(file: keyof typeof files) {
  expect((await liveService().readBackupFile(files[file], 'file password')).ok).toBe(true);
}
const names = () => store().wallets.map((w) => w.name);
/** The wallet's mark of its words taken off the record, as on an entry from before the marks. */
async function unmark(at: MemoryStorageAdapter) {
  await (liveService() as unknown as { seedIds: Promise<unknown> }).seedIds;
  const record = (await at.get<{ wallets: { seedId?: string }[] }>('liveWallets'))!;
  delete record.wallets[0].seedId;
  await at.set('liveWallets', record);
}
/** `app` read and its replace begun, the write held before it lands. */
async function restoringSlowly(at: MemoryStorageAdapter) {
  await read('app');
  const write = slowWrite(at, 'before it lands');
  const done = store().applyRestore('replace', { password: APP_PW });
  await write.reached;
  return { write, done };
}
/** The file's write lands while `wait` holds the end of `unlock`: no words, the app's lock, nothing open, and the
 *  app password opens what the file brought. */
async function landsIn(
  restore: Awaited<ReturnType<typeof restoringSlowly>>,
  wait: ReturnType<typeof latch>,
  unlock: () => Promise<boolean>,
) {
  const unlocking = storeOpened(unlock());
  await wait.reached;
  restore.write.release();
  expect(await restore.done).toEqual({ ok: true });
  wait.release();
  expect(await unlocking).toBe('failed');
  expect(await stands()).toMatchObject({ ...shut, phase: 'app-locked' });
  expect(await store().unlockApp(APP_PW)).toBe(true);
  expect(await stands()).toMatchObject({ phase: 'ready', error: null, walletOpen: true });
  expect(names()).toEqual(['Walk', 'Letter']);
}
const idOf = (name: string) => store().wallets.find((w) => w.name === name)!.id;
/** Holds `hold` of the old work, comes back after a lock by `back`, lets it end: what stood before is what stands. */
async function changesNothing(wait: ReturnType<typeof latch>, done: Promise<unknown>, back: () => Promise<unknown> = lockAndBack) {
  await wait.reached;
  await back();
  const before = await stands();
  wait.release();
  await done;
  expect(await stands()).toEqual(before);
}

describe('a backup that replaces the wallets, ending after a lock', () => {
  /** The service has answered; the store waits on the record's flags, or on the list. */
  const waits = [
    ['the app password is asked about', (() => holding(liveService(), 'hasAppPassword')) as () => ReturnType<typeof latch>],
    ['the wallets are read', () => holding(liveService(), 'listWallets')],
  ] as const;

  it.each(waits)('leaves the session opened since as it is, while %s', async (_n, hold) => {
    await open('mixed');
    await read('app');
    const wait = hold();
    const done = store().applyRestore('replace', { password: APP_PW });
    // Back in, on the wallet with a password of its own.
    await changesNothing(wait, done, async () => {
      store().lock();
      expect(await store().unlockApp(APP_PW)).toBe(true);
      await store().switchWallet(idOf('Letter'));
      expect(await store().unlock('Letter-pw', { migrate: false })).toBe(true);
    });
    expect(await done).toEqual({ ok: true });
    expect(names()).toEqual(['Walk', 'Letter']);
  });

  it('lets an app password being turned into its key open the app: the finger is not dropped', async () => {
    await open('app');
    await read('app');
    const wait = holding(liveService(), 'hasAppPassword');
    const done = store().applyRestore('replace', { password: APP_PW });
    await wait.reached;
    store().lock();
    const derivation = slowDerivation();
    const unlocking = storeOpened(store().unlockApp(APP_PW));
    await derivation.reached;
    wait.release();
    expect(await done).toEqual({ ok: true });
    derivation.release();
    expect(await unlocking).toBe('opened');
    expect(await stands()).toMatchObject({ phase: 'ready', error: null, holdsAppKey: true, walletOpen: true });
  });

  it("lets a wallet's own password open it, the file having no app password", async () => {
    await open('app');
    await read('none');
    const wait = holding(liveService(), 'hasAppPassword');
    const done = store().applyRestore('replace');
    await wait.reached;
    store().lock();
    const derivation = slowDerivation();
    const unlocking = storeOpened(store().unlock('Walk-pw'));
    await derivation.reached;
    wait.release();
    expect(await done).toEqual({ ok: true });
    derivation.release();
    expect(await unlocking).toBe('opened');
    expect(await stands()).toMatchObject({ phase: 'ready', error: null, saysUnlocked: false, walletOpen: true });
  });

  it.each([
    ['the app lock where the file has an app password', 'own', 'app', 'app-locked', true],
    ["a wallet's lock where the file has none", 'app', 'none', 'locked', false],
  ] as const)('with nothing opened since, stands at %s', async (_n, world, file, phase, appPasswordSet) => {
    await open(world);
    await read(file);
    const wait = holding(liveService(), 'hasAppPassword');
    const done = store().applyRestore('replace', file === 'app' ? { password: APP_PW } : undefined);
    await wait.reached;
    store().lock();
    wait.release();
    expect(await done).toEqual({ ok: true });
    expect(await stands()).toMatchObject({ ...shut, phase });
    expect(store().appPasswordSet).toBe(appPasswordSet);
  });

  it.each([
    ['the app password', 'app' as const],
    ["a wallet's own password", 'own' as const],
  ])('says nothing of %s still being turned into the key of what was replaced', async (_n, world) => {
    const at = await open(world);
    await read('app');
    const write = slowWrite(at, 'before it lands');
    const done = store().applyRestore('replace', { password: APP_PW });
    await write.reached;
    store().lock();
    const derivation = slowDerivation();
    const unlocking = storeOpened(world === 'app' ? store().unlockApp(APP_PW) : store().unlock('Walk-pw'));
    await derivation.reached;
    write.release();
    expect(await done).toEqual({ ok: true });
    derivation.release();
    expect(await unlocking).toBe('failed');
    expect(await stands()).toMatchObject({ ...shut, phase: 'app-locked' });
  });

  // The same overlap, later in the unlock: the password has opened the wallet, so the service answers that it did,
  // and the file's write shuts it before the store goes on.
  it.each([
    ['what it learned of the words is worked out', holdingMarks],
    ['a seed mark the wallet lacked is written', holdingServiceWrite],
  ])('says nothing where the file lands as %s', async (_n, hold) => {
    const at = await open('own');
    await unmark(at);
    const restore = await restoringSlowly(at);
    store().lock();
    await landsIn(restore, hold(), () => store().unlock('Walk-pw'));
  });

  it('says nothing where the file lands as a wallet with a password of its own moves to the app key', async () => {
    const at = await open('mixed');
    await store().switchWallet(idOf('Letter'));
    const restore = await restoringSlowly(at);
    store().lock();
    expect(await store().unlockApp(APP_PW)).toBe(true);
    await landsIn(restore, holdingServiceWrite(), () => store().unlock('Letter-pw'));
  });

  it("leaves the app's lock screen standing where the file lands as the app password's answer is on its way", async () => {
    const at = await open('app');
    const restore = await restoringSlowly(at);
    store().lock();
    await landsIn(restore, holding(liveService(), 'unlockApp'), () => store().unlockApp(APP_PW));
  });

  it('shuts the page on a session opened before the write landed', async () => {
    const at = await open('app');
    await read('app');
    const write = slowWrite(at, 'before it lands');
    const done = store().applyRestore('replace', { password: APP_PW });
    await write.reached;
    await lockAndBack();
    write.release();
    expect(await done).toEqual({ ok: true });
    expect(await stands()).toMatchObject({ ...shut, phase: 'app-locked' });
  });

  it('still tells a wrong password as wrong', async () => {
    await open('app');
    store().lock();
    expect(await storeOpened(store().unlockApp('not the password'))).toBe('wrong');
    expect(store().error).toBe(WRONG_PASSWORD);
  });
});

describe('the app password set on slow storage, ending after a lock', () => {
  it("leaves the wallet's own password screen standing, the app opened since", async () => {
    const at = await open('own');
    const write = slowWrite(at, 'once it has');
    await changesNothing(write, store().setAppPassword(APP_PW), async () => {
      store().lock();
      expect(await store().unlockApp(APP_PW)).toBe(true);
      expect(store().phase).toBe('locked');
    });
  });
});

describe('the wallet in use removed on slow storage, ending after a lock', () => {
  it("leaves the app's lock screen standing, so the app password goes into its own field", async () => {
    const at = await open('mixed');
    const write = slowWrite(at, 'once it has');
    const done = store().removeWallet(idOf('Walk'));
    await write.reached;
    store().lock();
    write.release();
    await done;
    expect(await stands()).toMatchObject({ ...shut, phase: 'app-locked' });
  });

  it('still shuts the page where the removal shuts the wallet opened since', async () => {
    const at = await open('mixed');
    const write = slowWrite(at, 'before it lands');
    const done = store().removeWallet(idOf('Walk'));
    await write.reached;
    await lockAndBack();
    write.release();
    await done;
    expect(await stands()).toMatchObject({ phase: 'locked', walletOpen: false, shown: '' });
  });
});

describe('"use a wallet password" on the app lock screen, ending after a lock', () => {
  /** Unlocked again, on Walk, with the add-wallet form up. */
  const backAtTheForm = async () => {
    store().lock();
    expect(await store().unlockApp(APP_PW)).toBe(true);
    await store().switchWallet(idOf('Walk'));
    expect(store().phase).toBe('ready');
    store().addWalletStart();
  };

  it('leaves the session opened since on the screen it is on', async () => {
    await boot('mixed');
    expect(store().phase).toBe('app-locked');
    const wait = holding(liveService(), 'switchWallet');
    await changesNothing(wait, store().openWithWalletPassword(), backAtTheForm);
  });

  it('picks no other wallet in the session opened while the list was read', async () => {
    await boot('mixed');
    useLiveStore.setState({ wallets: [] });
    const wait = holding(liveService(), 'listWallets');
    await changesNothing(wait, store().openWithWalletPassword(), async () => {
      store().lock();
      expect(await store().unlockApp(APP_PW)).toBe(true);
      expect(store().phase).toBe('ready');
    });
  });

  it("leaves the app's lock screen standing, so the app password goes into its own field", async () => {
    await boot('mixed');
    const wait = holding(liveService(), 'switchWallet');
    const done = store().openWithWalletPassword();
    await wait.reached;
    store().lock();
    wait.release();
    await done;
    expect(await stands()).toMatchObject({ ...shut, phase: 'app-locked' });
  });
});

describe('the landing with no app password, ending after a lock', () => {
  /** The phone's own lock opens the wallet with no password, at its lock screen. */
  const lockAndByPhone = async () => {
    store().lock();
    expect(await store().unlock('')).toBe(true);
  };

  it('writes no lock screen over the wallet opened since, after "Not now"', async () => {
    await boot('bare');
    expect(store().phase).toBe('force-app-password');
    // The service has opened the wallet for the old press, and its answer is on the way.
    const wait = holding(liveService(), 'unlock');
    await changesNothing(wait, store().declineAppPassword(), lockAndByPhone);
  });

  it('asks nothing of the phone over the wallet opened since', async () => {
    await boot('bare');
    const wait = latch();
    vi.mocked(noticeWallet).mockImplementationOnce(async () => {
      wait.reach();
      await wait.held;
      return undefined;
    });
    const done = store().declineAppPassword();
    await wait.reached;
    await lockAndByPhone();
    const asked = phone.asked;
    wait.release();
    await done;
    expect(phone.asked).toBe(asked);
  });

  it('asks nothing of the phone over the wallet opened while "Not now" was being saved', async () => {
    const at = await boot('bare');
    const wait = holding(at, 'set');
    const done = store().declineAppPassword();
    await wait.reached;
    await lockAndByPhone();
    const asked = phone.asked;
    wait.release();
    await done;
    expect(phone.asked).toBe(asked);
  });

  it('puts no password offer over the wallet opened since', async () => {
    await open('app');
    await read('bare');
    const wait = holding(liveService(), 'appPasswordRequired');
    await changesNothing(wait, store().applyRestore('replace'), lockAndByPhone);
  });
});

describe('the start of the app, ending after a lock', () => {
  it('leaves the add-wallet form opened since', async () => {
    await load('own');
    const wait = holding(liveService(), 'appPasswordRequired');
    await changesNothing(wait, store().init(), async () => {
      await lockAndBack();
      store().addWalletStart();
    });
  });

  it('does not call the app shut while its key is held', async () => {
    await load('app');
    const wait = holding(liveService(), 'hasRecoveryCode');
    await changesNothing(wait, store().init(), async () => {
      store().lock();
      expect(await store().unlockApp(APP_PW)).toBe(true);
    });
  });

  it('writes no failure of its own over the wallet opened since', async () => {
    await load('own');
    const wait = latch();
    vi.spyOn(liveService(), 'appPasswordRequired').mockImplementationOnce(async () => {
      wait.reach();
      await wait.held;
      throw new Error('the storage failed');
    });
    await changesNothing(wait, store().init());
  });
});
