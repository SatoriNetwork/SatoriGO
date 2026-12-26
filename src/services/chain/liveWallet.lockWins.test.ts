/**
 * Every door that puts a key or a secret in memory after a wait: a lock (lockApp) that comes meanwhile wins.
 * No wallet is open and no master key is held afterwards, what was written stays written, and the right
 * password opens as before. The lock is let in while the door's write is landing, or, for a door that writes
 * nothing, while its password is turned into a key. A secret read out for a page is not handed over, and no
 * right password is told wrong, whichever read or write of the store, or call into WebCrypto, the lock lands on.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

type Where = 'scrypt' | 'write' | 'seed';
const gate = vi.hoisted(() => ({ at: null as null | string, reach: () => {}, held: Promise.resolve() as Promise<void> }));
/** Told of each seed derivation as it is asked for. */
const derived = vi.hoisted(() => ({ tell: () => {} }));
const wait = vi.hoisted(() => async (at: 'scrypt' | 'write' | 'seed') => {
  if (gate.at !== at) return;
  gate.at = null;
  gate.reach();
  await gate.held;
});

vi.mock('@noble/hashes/scrypt', async (original) => {
  const actual = await original<typeof import('@noble/hashes/scrypt')>();
  return {
    ...actual,
    scryptAsync: async (...args: Parameters<typeof actual.scryptAsync>) => {
      await wait('scrypt');
      return actual.scryptAsync(...args);
    },
  };
});
vi.mock('./keys', async (original) => {
  const actual = await original<typeof import('./keys')>();
  return {
    ...actual,
    mnemonicToSeed: async (...args: Parameters<typeof actual.mnemonicToSeed>) => {
      derived.tell();
      await wait('seed');
      return actual.mnemonicToSeed(...args);
    },
  };
});
vi.mock('./engine', async (original) => {
  const actual = await original<typeof import('./engine')>();
  return {
    ...actual,
    loadEvmModules: async () => await import('./evm'),
    loadMoneroModules: async () => ({ ...(await import('./monero')), deleteMoneroCache: async () => {} }),
  };
});
vi.mock('../gateway', () => ({
  GATEWAY_URL: 'https://gw.test',
  HAS_GATEWAY: true,
  GATEWAY_CLIENT_TOKEN: 'sgw_test',
  gatewayUrl: () => 'https://gw.test',
  gatewayHeaders: () => ({}),
}));

import { LiveWalletService } from './liveWallet';
import type { ElectrumClient } from './electrumTypes';
import { makeLegacyV1AppKey } from '../../test/legacyAppKey';
import { MemoryStorageAdapter, setStorageForTests } from '../storage';

// BIP39's own vectors, a private key of one repeated byte, and Monero words worked out from it.
const ABANDON = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const LETTER = 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above';
const KEY = '11'.repeat(32);
const XMR_WORDS =
  'subtly emerge cucumber wield jester neutral echo guide problems hiding necklace tapestry offend tell erase ugly envy turnip click iguana pebbles idols listen nail cucumber';
const PW = 'password-one';
const APP_PW = 'one app password for all';

const offline = {
  connect: async () => {},
  isConnected: () => false,
  endpoint: () => 'wss://fake',
  close: () => {},
  setPoolChain: () => {},
  request: async () => {
    throw new Error('no network in unit tests');
  },
} as unknown as ElectrumClient;

class HeldStorage extends MemoryStorageAdapter {
  override async set(key: string, value: unknown): Promise<void> {
    if (key === 'liveWallets') await wait('write');
    return super.set(key, value);
  }
}

let at: HeldStorage;
let svc: LiveWalletService;
const record = () => at.get<{ wallets: { id: string }[]; appKey?: unknown }>('liveWallets');

beforeEach(() => {
  at = new HeldStorage();
  setStorageForTests(at);
  svc = new LiveWalletService(offline);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ result: { height: 3_800_000, status: 'OK', nettype: 'mainnet' } }), { status: 200 })),
  );
});
afterEach(() => vi.unstubAllGlobals());

/** Starts `door`, locks while it is held at `where`, lets it go on, and checks that the lock won. */
async function lockedDuring(where: Where, door: () => Promise<unknown>): Promise<void> {
  let release!: () => void;
  gate.held = new Promise<void>((done) => (release = done));
  const reached = new Promise<void>((done) => (gate.reach = done));
  gate.at = where;
  const done = door();
  await Promise.race([reached, done.then(() => Promise.reject(new Error(`the door never came to its ${where}`)))]);
  svc.lockApp();
  release();
  await done.catch(() => undefined);
  expect({ walletOpen: svc.isUnlocked(), holdsAppKey: svc.appUnlocked() }).toEqual({ walletOpen: false, holdsAppKey: false });
}

/** The words wallet with no password, open: what a further network is added from. */
async function words(): Promise<string> {
  await svc.import(ABANDON, '', 'mainnet', 'Words');
  return svc.activeWalletId()!;
}
const entries = async () => (await record())!.wallets.length;

describe('a lock that lands while a new wallet is being written', () => {
  const imports: [string, () => Promise<unknown>][] = [
    ['a recovery phrase', () => svc.import(LETTER, PW, 'mainnet')],
    ['a new phrase', () => svc.create(PW)],
    ['a phrase for an EVM account', () => svc.import(LETTER, PW, 'mainnet', 'E', '', { family: 'evm' })],
    ['a phrase for a NEB wallet', () => svc.import(LETTER, PW, 'mainnet', 'N', '', { family: 'neb' })],
    ['a private key', () => svc.importPrivateKey(KEY, PW, 'mainnet')],
    ['an EVM private key', () => svc.importPrivateKey(KEY, PW, 'mainnet', 'E', { family: 'evm' })],
    ['a NEB key', () => svc.importNebKey(KEY, PW)],
    ['Monero words', () => svc.importMoneroWallet(XMR_WORDS, 3_800_000, 'X', PW)],
  ];
  it.each(imports)('wins at %s, and its password opens it', async (_what, door) => {
    await lockedDuring('write', door);
    expect(await entries()).toBe(1);
    expect(await svc.unlock(PW)).toBe(true);
  });

  const siblings: [string, (source: string) => Promise<unknown>][] = [
    ['Monero', (source) => svc.addMoneroAccount(source, undefined, { usedBefore: false })],
    ['Zcash', (source) => svc.addZcashAccount(source)],
    ['Bittensor', (source) => svc.addSubstrateAccount(source, '')],
    ['NEB', (source) => svc.addNebAccount(source)],
  ];
  it.each(siblings)('wins at %s added to a wallet, and it opens', async (_what, door) => {
    const source = await words();
    await lockedDuring('write', () => door(source));
    expect(await entries()).toBe(2);
    expect(await svc.unlock('')).toBe(true);
  });
});

/** The stores a password door starts from, made once: a wallet of its own password, under the app password,
 *  with a recovery code too, under a record of the first shape, and the text of a backup of it. */
const worlds: Record<'own' | 'app' | 'code' | 'v1' | 'pk' | 'neb' | 'xmr' | 'zec' | 'tao', unknown> = {
  own: null, app: null, code: null, v1: null, pk: null, neb: null, xmr: null, zec: null, tao: null,
};
let code = '';
let backup = '';

beforeAll(async () => {
  const made = new MemoryStorageAdapter();
  setStorageForTests(made);
  const first = new LiveWalletService(offline);
  await first.import(ABANDON, PW, 'mainnet', 'Words');
  worlds.own = structuredClone(await made.get('liveWallets'));
  const legacy = await makeLegacyV1AppKey(APP_PW);
  worlds.v1 = { ...(structuredClone(worlds.own) as object), appKey: legacy.record };
  await first.setAppPassword(APP_PW);
  await first.unlock(PW);
  worlds.app = structuredClone(await made.get('liveWallets'));
  const answer = await first.createRecoveryCode(APP_PW);
  if (!answer.ok) throw new Error(answer.reason);
  code = answer.code;
  worlds.code = structuredClone(await made.get('liveWallets'));
  backup = (await first.exportBackup('file password')).text;
  // One more wallet beside the words, under the app password and the one in use: of a private key, NEB, Monero,
  // Zcash, Bittensor.
  const beside: [keyof typeof worlds, () => Promise<unknown>][] = [
    ['pk', async () => (await first.importPrivateKey(KEY, PW, 'mainnet'), first.unlock(PW))],
    ['neb', () => first.addNebAccount(first.activeWalletId()!)],
    ['xmr', () => first.importMoneroWallet(XMR_WORDS, 3_800_000, 'X')],
    ['zec', () => first.addZcashAccount(first.activeWalletId()!)],
    ['tao', () => first.addSubstrateAccount(first.activeWalletId()!, APP_PW)],
  ];
  for (const [world, add] of beside) {
    await made.set('liveWallets', structuredClone(worlds.app));
    await first.switchWallet((await made.get<{ wallets: { id: string }[] }>('liveWallets'))!.wallets[0].id);
    expect(await first.unlockApp(APP_PW)).toBe(true);
    await first.unlock('');
    await add();
    worlds[world] = structuredClone(await made.get('liveWallets'));
  }
}, 120_000);

async function start(world: keyof typeof worlds): Promise<void> {
  await at.set('liveWallets', structuredClone(worlds[world]));
}
const opensByAppPassword = async (password = APP_PW) => (await svc.unlockApp(password)) && (await svc.unlock(''));

describe('a lock that lands while a password door is at work', () => {
  it("wins at a wallet's own password", async () => {
    await start('own');
    await lockedDuring('scrypt', () => svc.unlock(PW));
    expect(await svc.unlock(PW)).toBe(true);
  });

  it('wins at the app password', async () => {
    await start('app');
    let answer: Promise<boolean> | undefined;
    await lockedDuring('scrypt', () => (answer = svc.unlockApp(APP_PW)));
    expect(await answer).toBe(false);
    expect(await opensByAppPassword()).toBe(true);
  });

  it('wins where a phrase is shown by deriving the key anew', async () => {
    await start('app');
    await lockedDuring('scrypt', () => svc.revealMnemonic(APP_PW));
    expect(await opensByAppPassword()).toBe(true);
  });

  // A wallet's unlock ends by dropping what it took: the key is not to be held even until then.
  it('holds the master key not for a moment where an unlock derives it', async () => {
    await start('app');
    const held: boolean[] = [];
    const decrypt = crypto.subtle.decrypt.bind(crypto.subtle);
    const spy = vi.spyOn(crypto.subtle, 'decrypt').mockImplementation((...args) => {
      held.push(svc.appUnlocked());
      return decrypt(...args);
    });
    await lockedDuring('scrypt', () => svc.unlock(APP_PW));
    spy.mockRestore();
    expect(held.length).toBeGreaterThan(1);
    expect(held).not.toContain(true);
  });

  it('wins while the app password is set: the record is written', async () => {
    await start('own');
    await lockedDuring('write', () => svc.setAppPassword(APP_PW));
    expect((await record())!.appKey).toBeDefined();
    expect(await svc.unlockApp(APP_PW)).toBe(true);
    expect(await svc.unlock(PW)).toBe(true);
  });

  it('wins while a recovery code resets the password: the new one opens', async () => {
    await start('code');
    await lockedDuring('write', () => svc.unlockWithRecoveryCode(code, 'the new one'));
    expect(await opensByAppPassword('the new one')).toBe(true);
  });

  it('wins while a recovery code re-keys a record of the first shape: the password still opens', async () => {
    await start('v1');
    expect(await svc.unlockApp(APP_PW)).toBe(true);
    expect(await svc.unlock(PW)).toBe(true);
    await lockedDuring('write', () => svc.createRecoveryCode(APP_PW));
    expect((await record())!.appKey).toMatchObject({ version: 2 });
    expect(await opensByAppPassword()).toBe(true);
  });

  it("wins while a backup is restored with the file's recovery code", async () => {
    await start('app');
    expect((await svc.readBackupFile(backup, 'file password')).ok).toBe(true);
    await lockedDuring('write', () => svc.applyRestore('replace', { code, newPassword: 'the new one' }));
    expect(await opensByAppPassword('the new one')).toBe(true);
  });

  it("wins while a backup is restored with the file's password", async () => {
    await start('app');
    expect((await svc.readBackupFile(backup, 'file password')).ok).toBe(true);
    await lockedDuring('write', () => svc.applyRestore('replace', { password: APP_PW }));
    expect(await opensByAppPassword()).toBe(true);
  });
});

describe('a secret read out for a page', () => {
  // Thrown, not null: null is what says the password was refused.
  async function handsNothingOver(where: Where, read: () => Promise<unknown>) {
    let answer: Promise<unknown> = Promise.resolve();
    await lockedDuring(where, () => (answer = read()));
    await expect(answer).rejects.toThrow('locked');
  }

  it('is not handed over: a phrase behind the app password', async () => {
    await start('app');
    await handsNothingOver('scrypt', () => svc.revealMnemonic(APP_PW));
    expect(await svc.revealMnemonic(APP_PW)).toBe(ABANDON);
  });

  it('is not handed over: a private key worked out from the phrase after the password', async () => {
    await start('own');
    await handsNothingOver('seed', () => svc.revealPrivateKeyWif(PW));
    expect(await svc.revealPrivateKeyWif(PW)).toEqual(expect.any(String));
  });

  it('is not handed over: a NEB key worked out from the phrase after the password', async () => {
    const source = await words();
    await svc.addNebAccount(source);
    await handsNothingOver('seed', () => svc.revealNebSecret(''));
    expect(await svc.revealNebSecret('')).toEqual(expect.any(String));
  });

  it('is not handed over: the backup of a wallet with no password', async () => {
    const id = await words();
    await handsNothingOver('scrypt', () => svc.revealNoPasswordBackup(id));
    expect(await svc.revealNoPasswordBackup(id)).toMatchObject({ secret: ABANDON });
  });
});

/** Runs `act` once for each read or write of the store, each call into WebCrypto, each engine it loads and each
 *  seed or account it derives, locking as that call is made. */
async function lockedAtEveryCall(ready: () => Promise<unknown>, act: () => Promise<unknown>) {
  const ends: unknown[] = [];
  for (let k = 1; k <= 40; k++) {
    await ready();
    // The seed ids are filled apart from any door: its reads are no wait of the door's.
    vi.spyOn(svc as unknown as { fillSeedIds: () => void }, 'fillSeedIds').mockImplementation(() => {});
    let calls = 0;
    const called = () => {
      if (++calls === k) svc.lockApp();
    };
    derived.tell = called;
    const waits: [object, string][] = [
      [at, 'get'], [at, 'set'], [crypto.subtle, 'importKey'], [crypto.subtle, 'encrypt'], [crypto.subtle, 'decrypt'],
      [svc, 'requireEvm'], [svc, 'requireMonero'], [svc, 'nebAccountFromVault'],
    ];
    const spies = waits.map(([of, name]) => {
      const methods = of as Record<string, (...a: unknown[]) => Promise<unknown>>;
      const real = methods[name].bind(of);
      return vi.spyOn(methods, name).mockImplementation((...args) => {
        const out = real(...args);
        called();
        return out;
      });
    });
    const end = await act().catch((err: Error) => `threw ${err.message}`);
    spies.forEach((spy) => spy.mockRestore());
    derived.tell = () => {};
    if (calls < k) return ends;
    expect([svc.isUnlocked(), svc.appUnlocked()]).toEqual([false, false]);
    ends.push(end);
  }
  throw new Error('more calls than were tried');
}

/** The app password given and the wallet under it open: the master key is held, and nothing derives it again. */
async function openUnderTheAppPassword(world: keyof typeof worlds = 'app') {
  at = new HeldStorage();
  setStorageForTests(at);
  svc = new LiveWalletService(offline);
  await start(world);
  expect(await opensByAppPassword()).toBe(true);
}

describe('work begun before a lock, ending after the app was unlocked again, takes nothing away', () => {
  // The read holds the record of before the reset, and the key held by the time it goes on is the new record's.
  it('the key of an app password reset meanwhile stays', async () => {
    await openUnderTheAppPassword('code');
    let release!: () => void;
    gate.held = new Promise<void>((done) => (release = done));
    const reached = new Promise<void>((done) => (gate.reach = done));
    gate.at = 'scrypt';
    const read = svc.revealMnemonic(APP_PW).catch((e: Error) => e.message);
    await reached;
    svc.lockApp();
    expect((await svc.unlockWithRecoveryCode(code, 'the password after the reset')).ok).toBe(true);
    expect(svc.appUnlocked()).toBe(true);
    release();
    expect(await read).toBe('locked');
    expect(svc.appUnlocked()).toBe(true);
  });

  it.each([
    ['New address', 'ravencoin', () => svc.addUtxoAccount()],
    ['Add account', 'evm', () => svc.addEvmAccount()],
  ] as const)("the account in use and a send's arming stay when an older %s's write ends", async (_what, family, add) => {
    const opts = family === 'evm' ? { family: 'evm' as const } : undefined;
    await svc.import(ABANDON, PW, 'mainnet', 'Words', '', opts);
    vi.spyOn(svc as unknown as { accountUsed: () => Promise<boolean> }, 'accountUsed').mockResolvedValue(true);
    const inUse = () => [svc.activeWalletId(), svc.getAddress(0), svc.isUnlocked(), svc.allowBroadcast];
    let release!: () => void;
    gate.held = new Promise<void>((done) => (release = done));
    const reached = new Promise<void>((done) => (gate.reach = done));
    gate.at = 'write';
    const added = add();
    await reached;
    svc.lockApp();
    expect(await svc.unlock(PW)).toBe(true);
    svc.allowBroadcast = true;
    const before = inUse();
    release();
    await added;
    expect(await entries()).toBe(2);
    expect(inUse()).toEqual(before);
  });

  // The old unlock is held before it takes anything, or once it has and is about to write what it learned.
  it.each([
    ['before it has taken its wallet', false],
    ['once it has opened its wallet', true],
  ] as const)('another wallet opened since stays in use when an older unlock goes on, %s', async (_when, taken) => {
    await svc.import(ABANDON, PW, 'mainnet', 'Old');
    const old = svc.activeWalletId()!;
    await svc.import(LETTER, PW, 'mainnet', 'Since');
    const since = svc.activeWalletId()!;
    const address = svc.getAddress(0);
    // With no mark of its words yet, the old wallet's unlock writes one.
    const stored = (await record())!;
    delete (stored.wallets[0] as { seedId?: string }).seedId;
    await at.set('liveWallets', stored);
    await svc.switchWallet(old);
    let release!: () => void;
    gate.held = new Promise<void>((done) => (release = done));
    const reached = new Promise<void>((done) => (gate.reach = done));
    if (!taken) gate.at = 'scrypt';
    else {
      const its = svc as unknown as { updateStore: (mutate: unknown) => Promise<unknown> };
      const write = its.updateStore.bind(svc);
      vi.spyOn(its, 'updateStore').mockImplementationOnce(async (mutate) => {
        gate.reach();
        await gate.held;
        return write(mutate);
      });
    }
    const opening = svc.unlock(PW);
    await reached;
    svc.lockApp();
    await svc.switchWallet(since);
    expect(await svc.unlock(PW)).toBe(true);
    release();
    expect(await opening).toBe(taken);
    expect([svc.activeWalletId(), svc.getAddress(0)]).toEqual([since, address]);
  });
});

describe('a lock at any read of the store or call into WebCrypto', { timeout: 120_000 }, () => {
  const reveals: [string, keyof typeof worlds, () => Promise<unknown>][] = [
    ['a phrase', 'app', () => svc.revealMnemonic(APP_PW)],
    ['a phrase asked for as the one secret', 'app', () => svc.revealSecret(APP_PW)],
    ["a private key's wallet", 'pk', () => svc.revealPrivateKeyWif(APP_PW)],
    ["a private key's wallet asked for as the one secret", 'pk', () => svc.revealSecret(APP_PW)],
    ['the words of a Monero wallet', 'xmr', () => svc.revealSecret(APP_PW)],
    ['a NEB key', 'neb', () => svc.revealNebSecret(APP_PW)],
  ];
  it.each(reveals)('a right password shows nothing of %s, and is not told wrong', async (_what, world, read) => {
    const ends = await lockedAtEveryCall(() => openUnderTheAppPassword(world), read);
    expect(ends.length).toBeGreaterThan(5);
    expect(new Set(ends)).toEqual(new Set(['threw locked']));
  });

  it('opening the wallet in use says nothing of being unable to', async () => {
    const ends = await lockedAtEveryCall(() => openUnderTheAppPassword(), () => svc.unlock(''));
    expect(ends.length).toBeGreaterThan(1);
    expect(new Set(ends)).toEqual(new Set([false]));
  });

  // isUnlocked() is true for any secret held, of whichever kind.
  it.each([
    ['a recovery phrase', 'app'],
    ['a private key', 'pk'],
    ['Zcash', 'zec'],
    ['NEB', 'neb'],
    ['Bittensor', 'tao'],
    ['Monero', 'xmr'],
  ] as const)("an unlock of %s's wallet keeps nothing of its secret", async (_what, world) => {
    const ends = await lockedAtEveryCall(async () => {
      await openUnderTheAppPassword(world);
      svc.lock();
    }, () => svc.unlock(''));
    expect(ends.length).toBeGreaterThan(2);
    expect(ends.filter((end) => typeof end !== 'boolean')).toEqual([]);
  });

  it('a further account is added or not, and no right password told wrong', async () => {
    const ends = await lockedAtEveryCall(() => openUnderTheAppPassword(), () => svc.addSubstrateAccount(svc.activeWalletId()!, APP_PW));
    expect(ends.length).toBeGreaterThan(3);
    expect(ends.filter((end) => typeof end === 'string' && end !== 'threw locked')).toEqual([]);
  });
});
