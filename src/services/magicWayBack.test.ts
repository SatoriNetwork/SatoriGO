// The way back past a forgotten app password (magicWayBack.ts). The real wallet service, move and vaults, on
// a phone in memory that the tests can cut short, hold up or spoil.

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The seed marks as they are, counted: each costs a seed.
vi.mock('./chain/seedId', async (importOriginal) => {
  const real = await importOriginal<typeof import('./chain/seedId')>();
  return { ...real, seedIdOfHeld: vi.fn(real.seedIdOfHeld) };
});
vi.mock('./chain/engine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./chain/engine')>()),
  loadEvmModules: async () => await import('./chain/evm'),
}));
vi.mock('./biometricUnlock', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./biometricUnlock')>()),
  forgetSavedPasswords: vi.fn(async () => undefined),
}));

import { bringBackPastPassword, canBeAddedAgain, leftBehind } from './magicWayBack';
import { magicMakes, planMagicImport, runMagicImport, type MagicItem } from './magicImport';
import { forgetSavedPasswords } from './biometricUnlock';
import { LiveWalletService, type LiveWalletsStore, type WalletSummary } from './chain/liveWallet';
import { readBackup } from './chain/backup';
import { BITCOIN_BLAKE2B_MAINNET, BITCOIN_MAINNET, EVRMORE_MAINNET, RAVENCOIN_MAINNET } from './chain/chainParams';
import { encodeWif, parsePrivateKey } from './chain/keys';
import { seedIdOfHeld, seedIdOfKey, seedIdOfWords } from './chain/seedId';
import type { ElectrumClient } from './chain/electrumTypes';
import { isVaultRecordV2 } from './chain/vault';
import { MemoryStorageAdapter, setStorageForTests } from './storage';
import { WatchedStorage } from '../test/watchedStorage';

// BIP39's own vectors.
const ABANDON = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const LETTER = 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above';
const LEGAL = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
/** A single key made up for this test, never to be funded. */
const WIF = encodeWif(new Uint8Array(32).fill(7), EVRMORE_MAINNET, true);

const FORGOTTEN = 'forgotten password';
const TYPED = 'typed by hand';

const offline = (request: (method: string) => Promise<unknown> = async () => Promise.reject(new Error('offline'))) =>
  ({ connect: async () => {}, isConnected: () => false, endpoint: () => 'wss://fake', close: () => {}, setPoolChain: () => {}, request }) as unknown as ElectrumClient;
const service = (client = offline()) => new LiveWalletService(client);

type Op = 'get' | 'set' | 'remove';

/** The phone's storage. `hook` sees each call: a read once its value is taken, so what it does then happens
 *  behind the reader's back; a write before it lands, and may throw, never answer, or answer what to write. */
class Phone extends WatchedStorage {
  hook: (op: Op, key: string, value?: unknown) => unknown = () => undefined;

  override async get<T>(key: string): Promise<T | undefined> {
    const value = await super.get<T>(key);
    await this.hook('get', key);
    return value;
  }

  override async set(key: string, value: unknown): Promise<void> {
    const other = await this.hook('set', key, value);
    await super.set(key, other ?? value);
  }

  override async remove(key: string): Promise<void> {
    await this.hook('remove', key);
    await super.remove(key);
  }

  record = async () => (await super.get<LiveWalletsStore>('liveWallets'))!;
}

/** What Magic kept: two phrases, a single key, and Daily's words. */
const ITEMS = planMagicImport({
  mnemonics: JSON.stringify([LETTER, LEGAL]),
  wifs: JSON.stringify([WIF]),
  'daily.evmMnemonic': LEGAL,
}).items;

let kept: [string, unknown][];
/** The ids of the phone's wallets, by name. */
let ids: Record<string, string>;

/** A phone whose person forgot the app password. It locks: Magic's LETTER wallet on both chains (renamed, one
 *  with three addresses), Daily, and a wallet made since. It does not: one with a password of its own (LEGAL,
 *  a key Magic held) and one with none (Magic's single key), both made as the person would. */
beforeAll(async () => {
  const phone = new Phone();
  setStorageForTests(phone);
  const svc = service();
  await svc.import(LEGAL, TYPED, 'mainnet', 'Typed');
  await svc.import(LETTER, '', 'mainnet', 'Savings');
  await svc.import(LETTER, '', 'ravencoin-mainnet', 'Savings on Raven');
  await svc.import(ABANDON, '', 'mainnet', 'Made since');
  await svc.import(LEGAL, '', 'mainnet', 'Spending', '', { family: 'evm' });
  expect(await svc.setAppPassword(FORGOTTEN)).toBe(true);
  await svc.migratePasswordlessWallets();
  await svc.importPrivateKey(WIF, '', 'mainnet', 'Open');
  ids = Object.fromEntries((await svc.listWallets()).map((w) => [w.name, w.id]));
  await svc.switchWallet(ids.Savings);
  expect(await svc.unlock('')).toBe(true);
  await svc.addReceiveAddress();
  await svc.addReceiveAddress();
  svc.lockApp();
  await phone.set('magicUsed', [{ id: ids.Open, chain: EVRMORE_MAINNET.chainId, addresses: ['mine'], found: true }]);
  await phone.set('appPasswordOfferDeclined', true);
  kept = await Promise.all((await phone.keys()).map(async (key): Promise<[string, unknown]> => [key, await phone.get(key)]));
}, 300_000);

let phone: Phone;
beforeEach(async () => {
  vi.mocked(forgetSavedPasswords).mockClear();
  vi.restoreAllMocks();
  phone = new Phone();
  for (const [key, value] of kept) await phone.set(key, value);
  setStorageForTests(phone);
});

const locked = (record: LiveWalletsStore) => record.wallets.filter((w) => isVaultRecordV2(w.vault));
const rows = (record: LiveWalletsStore) => record.wallets.map((w) => [w.name, w.network, w.addressCount ?? 1]);
/** The record but for its count of writes. */
const without = ({ rev: _rev, ...record }: LiveWalletsStore) => record;

/** Every wallet of `record` opens to its address, those of the app password under `password`. */
async function opensAll(record: LiveWalletsStore, password: string): Promise<void> {
  const svc = service();
  if (record.appKey) expect(await svc.unlockApp(password)).toBe(true);
  for (const wallet of record.wallets) {
    svc.lock();
    svc.adoptWallet(wallet.id);
    expect(await svc.unlock(wallet.id === ids.Typed ? TYPED : password)).toBe(true);
    expect([svc.activeWalletId(), svc.getAddress()]).toEqual([wallet.id, wallet.address]);
  }
  svc.lockApp();
}

const run = (svc = service(), items: MagicItem[] = ITEMS) => bringBackPastPassword(svc, items);

/** A read of the wallet record that waits to be let go: the next one `start` makes. */
async function held<T>(start: () => Promise<T>): Promise<{ done: Promise<T>; release: () => void }> {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let taken!: () => void;
  const read = new Promise<void>((resolve) => (taken = resolve));
  let armed = true;
  const before = phone.hook;
  phone.hook = async (op, key, value) => {
    if (armed && op === 'get' && key === 'liveWallets') {
      armed = false;
      taken();
      await gate;
    }
    return before(op, key, value);
  };
  const done = start();
  await read;
  return { done, release };
}

describe('the way back past a forgotten app password', () => {
  it('sets the locked wallets aside and puts what it made in their place, in one write', async () => {
    const before = await phone.record();
    let writes = 0;
    phone.hook = (op, key) => void (op === 'set' && key === 'liveWallets' && writes++);
    const svc = service();
    const shown: string[] = [];
    const { end, results } = await bringBackPastPassword(svc, ITEMS, (key) => shown.push(key));
    const after = await phone.record();

    expect(end).toBe('done');
    expect(results).toEqual({ 'words-0': 'moved', 'words-1': 'own', 'wif-0': 'already', 'daily-words': 'moved' });
    expect(shown).toEqual(['words-0', 'words-1', 'wif-0', 'daily-words']);
    expect(writes).toBe(1);
    // Names and address counts from the locked wallets, each where that one was; what had none goes last.
    expect(rows(after)).toEqual([
      ['Typed', 'mainnet', 1],
      ['Savings', 'mainnet', 3],
      ['Savings on Raven', 'ravencoin-mainnet', 1],
      ['Spending', 'evm', 1],
      ['Open', 'mainnet', 1],
      ['Wallet 2 (Ravencoin)', 'ravencoin-mainnet', 1],
      ['Keypair 1 (Ravencoin)', 'ravencoin-mainnet', 1],
    ]);
    // Those the app password does not lock: the same bytes, and no second wallet of their keys beside them.
    for (const name of ['Typed', 'Open']) {
      expect(after.wallets.find((w) => w.id === ids[name])).toEqual(before.wallets.find((w) => w.id === ids[name]));
    }
    expect(after.appKey).toBeUndefined();
    expect(after.setAside).toHaveLength(1);
    expect(JSON.stringify(after.setAside![0])).toBe(JSON.stringify({ wallets: locked(before), appKey: before.appKey }));
    const old = new Set(before.wallets.map((w) => w.id));
    const made = after.wallets.filter((w) => !old.has(w.id));
    expect(made).toHaveLength(5);
    // The person was on the locked Savings: now on the one in its place.
    expect(after.activeId).toBe(after.wallets[1].id);
    // As after a restore that replaced the wallets.
    expect([svc.isUnlocked(), svc.appUnlocked()]).toEqual([false, false]);
    await opensAll({ ...after, wallets: made }, '');
    await opensAll(after, '');
    // The offer is made again, the saved fingerprint password forgotten.
    expect(await phone.get('appPasswordOfferDeclined')).toBeUndefined();
    expect(forgetSavedPasswords).toHaveBeenCalledTimes(1);
    // The phone's own "was used" lines, then those of the wallets made, under their ids.
    const used = (await phone.get<{ id: string; chain: string }[]>('magicUsed'))!;
    expect(used[0]).toEqual((kept.find(([key]) => key === 'magicUsed')![1] as unknown[])[0]);
    const madeIds = new Set(made.map((w) => w.id));
    expect(used.slice(1).every((line) => madeIds.has(line.id))).toBe(true);
    expect(used.slice(1).map((line) => line.chain)).toContain(RAVENCOIN_MAINNET.chainId);
    expect(used.filter((line) => line.id === after.wallets[1].id).map((line) => line.chain)).toEqual([EVRMORE_MAINNET.chainId, 'base']);
  }, 120_000);

  it('can be put back by hand: the old password opens everything that was set aside', async () => {
    await run();
    const after = await phone.record();
    const [aside] = after.setAside!;
    phone.hook = () => undefined;
    await phone.set('liveWallets', { version: 1, wallets: aside.wallets, activeId: aside.wallets[0].id, appKey: aside.appKey });
    await opensAll(await phone.record(), FORGOTTEN);
  }, 120_000);

  it('sets a second element aside at a second forgetting, the first left as it is', async () => {
    await run();
    const first = JSON.stringify((await phone.record()).setAside![0]);
    const svc = service();
    expect(await svc.setAppPassword('forgotten again')).toBe(true);
    await svc.migratePasswordlessWallets();
    svc.lockApp();
    expect((await run()).end).toBe('done');
    const { setAside } = await phone.record();
    expect(setAside).toHaveLength(2);
    expect(JSON.stringify(setAside![0])).toBe(first);
  }, 180_000);

  it('gives no id that any wallet there has, set aside ones included', async () => {
    const earlier = '00000000-0000-4000-8000-000000000001';
    const record = await phone.record();
    record.setAside = [{ wallets: [{ ...record.wallets[0], id: earlier }] }];
    await phone.set('liveWallets', record);
    const draw = vi.spyOn(crypto, 'randomUUID');
    const next = (id: string) => draw.mockImplementationOnce(() => id as ReturnType<typeof crypto.randomUUID>);
    // The store in memory does not hold the locked wallets, so it can draw one of their ids. So can the write.
    next(ids['Made since']);
    phone.hook = (op, key) => {
      if (op === 'remove' && key === 'appPasswordOfferDeclined') {
        next(ids.Savings);
        next(earlier);
      }
    };
    await run();
    const given = (await phone.record()).wallets.map((w) => w.id);
    for (const id of [ids['Made since'], ids.Savings, earlier]) expect(given).not.toContain(id);
  }, 120_000);

  /** Where a phone keeps what a person made of a wallet: tokens added by hand, the pool history, pins, what is
   *  hidden, an order. Of the wallets named, by the ids `of` gives them. */
  const keptBy = (of: Record<string, string>) => [
    `evmTokens:${of.Spending}:base`,
    `stakingEvents:${of.Spending}`,
    `pinnedAssets:${of.Savings}`,
    `hiddenAssets:${of.Savings}`,
    `assetOrder:${of['Savings on Raven']}:ravencoin-mainnet`,
  ];
  const idsNow = async () => Object.fromEntries((await phone.record()).wallets.map((w) => [w.name, w.id]));

  it('keeps for the new wallet what was kept by the id of the locked one it took the place of', async () => {
    const old = keptBy(ids);
    // A wallet that stays, and a locked one with no new one in its place.
    const others = [`hiddenAssets:${ids.Open}`, `pinnedAssets:${ids['Made since']}`];
    for (const key of [...old, ...others]) await phone.set(key, [key]);
    expect((await run()).end).toBe('done');
    const now = keptBy(await idsNow());
    for (const [i, key] of now.entries()) expect([key, await phone.get(key)]).toEqual([key, [old[i]]]);
    // The old ones stay, and nothing else is copied.
    expect((await phone.keys()).filter((key) => key.includes(':')).sort()).toEqual([...old, ...others, ...now].sort());
  }, 120_000);

  it('is done all the same where one of those cannot be copied, nor the lines written: the others copied', async () => {
    for (const key of keptBy(ids)) await phone.set(key, [key]);
    const used = await phone.get('magicUsed');
    phone.hook = (op, key) => {
      if (op === 'set' && (key.startsWith('stakingEvents:') || key === 'magicUsed')) throw new Error('QuotaExceededError');
    };
    expect((await run()).end).toBe('done');
    phone.hook = () => undefined;
    const now = keptBy(await idsNow());
    expect(await Promise.all(now.map(async (key) => (await phone.get(key)) !== undefined))).toEqual([true, false, true, true, true]);
    expect(forgetSavedPasswords).toHaveBeenCalledTimes(1);
    // Only the lines are missing.
    expect(await phone.get('magicUsed')).toEqual(used);
    await opensAll(await phone.record(), '');
  }, 120_000);

  it('has those copied and the lines kept where the phone dies before any new wallet is opened', async () => {
    const old = keptBy(ids);
    for (const key of old) await phone.set(key, [key]);
    let written = false;
    let died!: () => void;
    const dead = new Promise<void>((resolve) => (died = resolve));
    // Dies as the first new wallet is read back: that read is never answered.
    phone.hook = (op, key) => {
      if (op === 'set' && key === 'liveWallets') written = true;
      if (!written || op !== 'get' || key !== 'liveWallets') return undefined;
      died();
      return new Promise(() => undefined);
    };
    void run();
    await dead;
    phone.hook = () => undefined;
    const now = keptBy(await idsNow());
    for (const [i, key] of now.entries()) expect([key, await phone.get(key)]).toEqual([key, [old[i]]]);
    // The phone's own line, then those of the wallets made, under their new ids.
    const names = Object.fromEntries(Object.entries(await idsNow()).map(([name, id]) => [id, name]));
    const lines = (await phone.get<{ id: string; chain: string }[]>('magicUsed'))!;
    expect(lines.map((line) => [names[line.id], line.chain])).toEqual([
      ['Open', EVRMORE_MAINNET.chainId],
      ['Savings', EVRMORE_MAINNET.chainId],
      ['Savings', 'base'],
      ['Savings on Raven', RAVENCOIN_MAINNET.chainId],
      ['Wallet 2 (Ravencoin)', RAVENCOIN_MAINNET.chainId],
      ['Keypair 1 (Ravencoin)', RAVENCOIN_MAINNET.chainId],
    ]);
  }, 120_000);

  it('has every new wallet there, opening with nothing, where the phone dies right after the write', async () => {
    let after: LiveWalletsStore | undefined;
    phone.hook = (op, key, value) => {
      // 'magicUsed' is still answered: its writes take turns (magicUsed.ts), and one never answered holds all later ones.
      if (after && key !== 'magicUsed') return new Promise(() => undefined);
      if (op === 'set' && key === 'liveWallets') after = structuredClone(value as LiveWalletsStore);
    };
    void run();
    await vi.waitFor(() => expect(after).toBeDefined(), { timeout: 100_000, interval: 50 });
    // The next start: a phone with what was on the disk then.
    const next = new Phone();
    await next.set('liveWallets', after);
    setStorageForTests(next);
    expect(await service().hasAppPassword()).toBe(false);
    expect(after!.setAside![0].wallets.map((w) => w.name)).toEqual(['Savings', 'Savings on Raven', 'Made since', 'Spending']);
    await opensAll(after!, '');
  }, 120_000);

  it('gives a wallet that stays, of a locked one’s words, the addresses the locked one had given out', async () => {
    // Brought in again by hand, under no app password: the move finds it there and makes no other.
    await service().import(LETTER, '', 'mainnet', 'Savings again');
    expect((await run()).end).toBe('done');
    expect(rows(await phone.record()).filter(([, network]) => network === 'mainnet')).toContainEqual(['Savings again', 'mainnet', 3]);
  }, 120_000);

  /** LETTER's words and the single key of their first address on `network`, a wallet of each on the phone:
   *  the key under the app password, the words as `wordsStay` says. Answers what the old version kept. */
  async function wordsAndTheirKey(wordsStay: boolean): Promise<MagicItem[]> {
    const svc = service();
    expect(await svc.unlockApp(FORGOTTEN)).toBe(true);
    await svc.switchWallet(ids.Savings);
    expect(await svc.unlock('')).toBe(true);
    const key = encodeWif(svc.deriveKey(0).privateKey, EVRMORE_MAINNET, true);
    await svc.importPrivateKey(key, '', 'mainnet', 'Its first key');
    await svc.migratePasswordlessWallets();
    if (wordsStay) {
      // The words brought in again by hand, under no app password, and the locked ones taken off.
      await svc.removeWallet(ids.Savings);
      svc.lockApp();
      await svc.import(LETTER, '', 'mainnet', 'Savings again');
    }
    svc.lockApp();
    return planMagicImport({ mnemonics: JSON.stringify([LETTER]), wifs: JSON.stringify([key]) }).items;
  }

  it.each([
    ['locked too', false],
    ['open, and staying', true],
  ])('brings them back past a locked single key of the first address of words that are %s', async (_what, wordsStay) => {
    const items = await wordsAndTheirKey(wordsStay);
    expect((await run(service(), items)).end).toBe('done');
    const after = await phone.record();
    expect(after.setAside![0].wallets.map((w) => w.name)).toContain('Its first key');
  }, 120_000);

  describe('writes nothing', () => {
    const untouched = async (before: string) => {
      phone.hook = () => undefined;
      expect(await phone.everything()).toBe(before);
    };

    it('where the disk is full at the write: the record byte for byte, the app password still opening all', async () => {
      const before = JSON.stringify(await phone.record());
      phone.hook = (op, key) => {
        if (op === 'set' && key === 'liveWallets') throw new Error('QuotaExceededError');
      };
      const svc = service();
      const end = await bringBackPastPassword(svc, ITEMS);
      phone.hook = () => undefined;
      expect(end.end).toBe('failed');
      expect(end.results['words-0']).toBe('moved');
      expect(JSON.stringify(await phone.record())).toBe(before);
      // Cleared before the write, so that a write cut short right after still offers.
      expect(await phone.get('appPasswordOfferDeclined')).toBeUndefined();
      expect(forgetSavedPasswords).not.toHaveBeenCalled();
      await opensAll(await phone.record(), FORGOTTEN);
    }, 120_000);

    it('where the phone stops answering at the write', async () => {
      const before = JSON.stringify(await phone.record());
      let reached!: () => void;
      const stopped = new Promise<void>((resolve) => (reached = resolve));
      phone.hook = (op, key) => {
        if (op !== 'set' || key !== 'liveWallets') return undefined;
        reached();
        return new Promise(() => undefined);
      };
      void run();
      await stopped;
      phone.hook = () => undefined;
      expect(JSON.stringify(await phone.record())).toBe(before);
      await opensAll(await phone.record(), FORGOTTEN);
    }, 120_000);

    it('at any call to the phone before the write: a run cut off there leaves the record as it was', async () => {
      const before = JSON.stringify(await phone.record());
      const at: string[] = [];
      let written = false;
      phone.hook = async (op, key) => {
        if (!written) at.push(JSON.stringify(await phone.record()));
        written ||= op === 'set' && key === 'liveWallets';
      };
      await run();
      expect(written).toBe(true);
      expect(at.filter((record) => record !== before)).toEqual([]);
    }, 120_000);

    it('where the record cannot be read, and says so', async () => {
      const before = await phone.everything();
      phone.hook = (op, key) => {
        if (op === 'get' && key === 'liveWallets') throw new Error('secure store');
      };
      expect(await run()).toEqual({ end: 'failed', results: {} });
      await untouched(before);
    });

    it('where a key with an address did not get in', async () => {
      const before = await phone.everything();
      const real = LiveWalletService.prototype.import;
      vi.spyOn(LiveWalletService.prototype, 'import').mockImplementation(function (this: LiveWalletService, ...args) {
        return args[0] === LETTER ? Promise.reject(new Error('no')) : real.apply(this, args);
      });
      const { end, results } = await run();
      expect([end, results['words-0'], results['daily-words']]).toEqual(['short', 'not-moved', 'moved']);
      await untouched(before);
      expect(forgetSavedPasswords).not.toHaveBeenCalled();
    }, 120_000);

    it('where a locked Ravencoin wallet the page counted as coming back could not be made', async () => {
      const before = JSON.stringify(await phone.record());
      const real = LiveWalletService.prototype.import;
      vi.spyOn(LiveWalletService.prototype, 'import').mockImplementation(function (this: LiveWalletService, ...args) {
        return args[0] === LETTER && args[2] === 'ravencoin-mainnet' ? Promise.reject(new Error('no')) : real.apply(this, args);
      });
      const { end, results } = await run();
      expect([end, results['words-0']]).toEqual(['failed', 'half']);
      expect(JSON.stringify(await phone.record())).toBe(before);
      expect(forgetSavedPasswords).not.toHaveBeenCalled();
    }, 120_000);

    it('where locked words could not be made and only the single key of their address comes', async () => {
      // The key of the first Ravencoin address of LETTER’s words, which the old version held beside them.
      const svc = service();
      expect(await svc.unlockApp(FORGOTTEN)).toBe(true);
      await svc.switchWallet(ids['Savings on Raven']);
      expect(await svc.unlock('')).toBe(true);
      const key = encodeWif(svc.deriveKey(0).privateKey, RAVENCOIN_MAINNET, true);
      svc.lockApp();
      const { items } = planMagicImport({ mnemonics: JSON.stringify([LETTER]), wifs: JSON.stringify([key]) });
      const before = JSON.stringify(await phone.record());
      const real = LiveWalletService.prototype.import;
      vi.spyOn(LiveWalletService.prototype, 'import').mockImplementation(function (this: LiveWalletService, ...args) {
        return args[0] === LETTER && args[2] === 'ravencoin-mainnet' ? Promise.reject(new Error('no')) : real.apply(this, args);
      });
      const { end, results } = await run(service(), items);
      expect([end, results['words-0'], results['wif-0']]).toEqual(['failed', 'half', 'already']);
      expect(JSON.stringify(await phone.record())).toBe(before);
    }, 120_000);

    it('where no key has an address', async () => {
      const before = await phone.everything();
      const none = planMagicImport({ mnemonics: JSON.stringify(['these are not words']) }).items;
      expect((await run(service(), none)).end).toBe('short');
      await untouched(before);
    });

    it('where a wallet it counted as in was taken off before the write', async () => {
      await phone.set('magicImport', { in: ['words-0'], told: 'told before' });
      let noted = 0;
      let after = '';
      let taken = false;
      phone.hook = async (op, key) => {
        if (op === 'set' && key === 'magicImport') noted++;
        if (taken || op !== 'remove' || key !== 'appPasswordOfferDeclined') return;
        taken = true;
        await service().removeWallet(ids.Open);
        after = JSON.stringify(await phone.record());
      };
      expect((await run()).end).toBe('failed');
      expect(JSON.stringify(await phone.record())).toBe(after);
      expect(noted).toBe(0);
    }, 120_000);
  });

  it('is held up neither by what is no key nor by a list that cannot be read', async () => {
    const { items } = planMagicImport({ mnemonics: JSON.stringify([LETTER, 'these are not words']) }, ['wifs']);
    const { end, results } = await run(service(), items);
    expect([end, results]).toEqual(['done', { 'words-0': 'moved', 'words-1': 'not-moved' }]);
  }, 120_000);

  describe('what began before the write writes nothing old and keeps nothing of the old record', () => {
    /** The run, over a call whose read of the record was taken before the write and is let go after it. */
    async function across(svc: LiveWalletService, ...starts: (() => Promise<unknown>)[]) {
      const calls = [];
      for (const start of starts) calls.push(await held(start));
      expect((await run(svc)).end).toBe('done');
      const written = JSON.stringify(await phone.record());
      for (const call of calls) call.release();
      const ends = await Promise.allSettled(calls.map((call) => call.done));
      expect(JSON.stringify(await phone.record())).toBe(written);
      expect([svc.appUnlocked(), svc.isUnlocked()]).toEqual([false, false]);
      return ends.map((end) => (end.status === 'fulfilled' ? end.value : 'threw'));
    }

    it('the app password, and a locked wallet’s unlock, both at once', async () => {
      const svc = service();
      svc.adoptWallet(ids.Savings);
      expect(await across(svc, () => svc.unlockApp(FORGOTTEN), () => svc.unlock(FORGOTTEN))).toEqual([false, false]);
    }, 180_000);

    it('a rename, from another page', async () => {
      const other = service();
      expect(await across(service(), () => other.renameWallet(ids.Savings, 'renamed late'))).toEqual(['threw']);
    }, 120_000);

    it('a scan of a locked wallet, begun while it was open', async () => {
      let answer!: () => void;
      const gate = new Promise<void>((resolve) => (answer = resolve));
      let asked = 0;
      const svc = service(
        offline(async () => {
          const n = asked++;
          await gate;
          return n < 6 ? [{ tx_hash: 'ab'.repeat(32), height: 1 }] : [];
        }),
      );
      expect(await svc.unlockApp(FORGOTTEN)).toBe(true);
      svc.adoptWallet(ids.Savings);
      expect(await svc.unlock('')).toBe(true);
      const scan = svc.discoverUsedAddresses().catch(() => undefined);
      expect((await run(svc)).end).toBe('done');
      const written = JSON.stringify(await phone.record());
      answer();
      await scan;
      expect(asked).toBeGreaterThan(0);
      expect(JSON.stringify(await phone.record())).toBe(written);
      expect([svc.appUnlocked(), svc.isUnlocked()]).toEqual([false, false]);
    }, 120_000);
  });

  it('is carried by a backup made after, and no restore brings it to a phone or takes the phone’s own', async () => {
    await run();
    const { text } = await service().exportBackup('file password');
    const inFile = (await readBackup<LiveWalletsStore>(text, 'file password')).store;
    expect(inFile.setAside).toEqual((await phone.record()).setAside);

    const own = JSON.stringify([{ wallets: [], appKey: 'the phone’s own' }]);
    for (const already of [undefined, own]) {
      const record = await phone.record();
      if (already) record.setAside = JSON.parse(already);
      else delete record.setAside;
      await phone.set('liveWallets', record);
      const svc = service();
      expect((await svc.readBackupFile(text, 'file password')).ok).toBe(true);
      expect((await svc.applyRestore('replace')).ok).toBe(true);
      expect(JSON.stringify((await phone.record()).setAside)).toBe(already);
    }
  }, 120_000);

  describe('a wallet that does not open after the write', () => {
    type Kept = { ciphertext: string };
    /** The phone keeps one of the new wallets wrong, at the first write that sets aside. */
    function spoilt(then: (op: Op, key: string) => unknown = () => undefined, how: 'shut' | 'another' = 'shut') {
      let done = false;
      phone.hook = (op, key, value) => {
        if (done) return then(op, key);
        const store = value as LiveWalletsStore | undefined;
        if (op !== 'set' || key !== 'liveWallets' || !store?.setAside) return undefined;
        done = true;
        const bad = structuredClone(store);
        const old = new Set(Object.values(ids));
        const made = (name: string) => bad.wallets.find((w) => !old.has(w.id) && w.name === name)!;
        if (how === 'another') {
          // Each opens, to the other's words.
          const [one, other] = [made('Savings'), made('Spending')];
          [one.vault, other.vault] = [other.vault, one.vault];
        } else {
          const vault = made('Savings').vault as unknown as Kept;
          vault.ciphertext = (vault.ciphertext.startsWith('A') ? 'B' : 'A') + vault.ciphertext.slice(1);
        }
        return bad;
      };
    }

    it.each([
      ['does not open', 'shut'],
      ['opens to another address', 'another'],
    ] as const)('has everything put back, app password and all, where one %s', async (_what, how) => {
      const before = await phone.record();
      const used = await phone.get('magicUsed');
      spoilt(undefined, how);
      const svc = service();
      expect((await run(svc)).end).toBe('undone');
      phone.hook = () => undefined;
      const after = await phone.record();
      expect(without(after)).toEqual(without(before));
      expect(JSON.stringify([after.wallets, after.appKey])).toBe(JSON.stringify([before.wallets, before.appKey]));
      expect([svc.appUnlocked(), svc.isUnlocked()]).toEqual([false, false]);
      expect(await phone.get('magicUsed')).toEqual(used);
      expect(forgetSavedPasswords).not.toHaveBeenCalled();
      await opensAll(await phone.record(), FORGOTTEN);
    }, 180_000);

    it.each([
      ['is done', false],
      ['is undone', true],
    ] as const)('never writes a record without the wallet with a password of its own, where it %s', async (_what, undone) => {
      if (undone) spoilt(undefined, 'shut');
      const spoil = phone.hook;
      const lists: boolean[] = [];
      phone.hook = (op, key, value) => {
        const other = spoil(op, key, value);
        if (op === 'set' && key === 'liveWallets') lists.push(((other ?? value) as LiveWalletsStore).wallets.some((w) => w.id === ids.Typed));
        return other;
      };
      expect((await run()).end).toBe(undone ? 'undone' : 'done');
      expect(lists).toEqual(undone ? [true, true] : [true]);
    }, 180_000);

    it('keeps an earlier element where it was', async () => {
      const record = await phone.record();
      record.setAside = [{ wallets: [], appKey: record.appKey }];
      await phone.set('liveWallets', record);
      spoilt();
      expect((await run()).end).toBe('undone');
      phone.hook = () => undefined;
      expect((await phone.record()).setAside).toEqual(record.setAside);
    }, 120_000);

    it('leaves no copy of what was kept by wallet id, the old keys as they were', async () => {
      for (const key of keptBy(ids)) await phone.set(key, [key]);
      const before = await phone.keys();
      spoilt();
      expect((await run()).end).toBe('undone');
      phone.hook = () => undefined;
      expect((await phone.keys()).filter((key) => !before.includes(key))).toEqual([]);
      for (const key of keptBy(ids)) expect([key, await phone.get(key)]).toEqual([key, [key]]);
    }, 120_000);

    it('is undone all the same where one of those copies cannot be removed, the others removed', async () => {
      for (const key of keptBy(ids)) await phone.set(key, [key]);
      const before = await phone.keys();
      spoilt((op, key) => {
        if (op === 'remove' && key.startsWith('stakingEvents:')) throw new Error('secure store');
      });
      expect((await run()).end).toBe('undone');
      phone.hook = () => undefined;
      const left = (await phone.keys()).filter((key) => !before.includes(key));
      expect(left.map((key) => key.split(':')[0])).toEqual(['stakingEvents']);
    }, 120_000);

    it('keeps the copies where it cannot be put back: the new wallets are still there', async () => {
      for (const key of keptBy(ids)) await phone.set(key, [key]);
      spoilt((op, key) => {
        if (op === 'set' && key === 'liveWallets') throw new Error('QuotaExceededError');
      });
      expect((await run()).end).toBe('stuck');
      phone.hook = () => undefined;
      const now = keptBy(await idsNow());
      expect(await Promise.all(now.map(async (key) => (await phone.get(key)) !== undefined))).toEqual([true, true, true, true, true]);
      const { Savings } = await idsNow();
      const lines = (await phone.get<{ id: string; chain: string }[]>('magicUsed'))!;
      expect(lines.filter((line) => line.id === Savings).map((line) => line.chain)).toEqual([EVRMORE_MAINNET.chainId, 'base']);
    }, 120_000);

    it('is undone all the same where the lines of the wallets made cannot be taken off again', async () => {
      let writes = 0;
      // The first write of them lands, the one that takes them off does not.
      spoilt((op, key) => {
        if (op === 'set' && key === 'magicUsed' && ++writes > 1) throw new Error('QuotaExceededError');
      });
      expect((await run()).end).toBe('undone');
      expect(writes).toBe(2);
    }, 120_000);

    it('says apart when it cannot be put back, with the locked wallets still set aside', async () => {
      const before = await phone.record();
      spoilt((op, key) => {
        if (op === 'set' && key === 'liveWallets') throw new Error('QuotaExceededError');
      });
      expect((await run()).end).toBe('stuck');
      phone.hook = () => undefined;
      expect((await phone.record()).setAside).toEqual([{ wallets: locked(before), appKey: before.appKey }]);
      expect(forgetSavedPasswords).not.toHaveBeenCalled();
    }, 120_000);
  });

  it('lets an app password be set after, over the new wallets alone', async () => {
    await run();
    const aside = JSON.stringify((await phone.record()).setAside);
    const svc = service();
    expect(await svc.setAppPassword('a new one')).toBe(true);
    await svc.migratePasswordlessWallets();
    svc.lockApp();
    const after = await phone.record();
    expect(JSON.stringify(after.setAside)).toBe(aside);
    expect(locked(after).map((w) => w.name)).toContain('Savings');
    await opensAll(after, 'a new one');
  }, 120_000);

  it('is held up by no Ravencoin wallet that could not be made and never was there', async () => {
    const onRavencoin = (network: unknown) => network === 'ravencoin-mainnet';
    const { import: words, importPrivateKey: key } = LiveWalletService.prototype;
    vi.spyOn(LiveWalletService.prototype, 'import').mockImplementation(function (this: LiveWalletService, ...args) {
      return args[0] === LEGAL && onRavencoin(args[2]) ? Promise.reject(new Error('no')) : words.apply(this, args);
    });
    vi.spyOn(LiveWalletService.prototype, 'importPrivateKey').mockImplementation(function (this: LiveWalletService, ...args) {
      return onRavencoin(args[2]) ? Promise.reject(new Error('no')) : key.apply(this, args);
    });
    const { end, results } = await run();
    expect([end, results['words-1'], results['wif-0']]).toEqual(['done', 'own-half', 'half']);
  }, 120_000);

  it.each([
    ['no app password', true],
    ['an app password that locks nothing', false],
  ])('sets nothing aside on a phone with %s', async (_what, noPassword) => {
    const record = await phone.record();
    record.wallets = record.wallets.filter((w) => w.id === ids.Typed || w.id === ids.Open);
    record.activeId = ids.Open;
    if (noPassword) delete record.appKey;
    await phone.set('liveWallets', record);
    expect((await run()).end).toBe('done');
    const after = await phone.record();
    expect(after.setAside).toBeUndefined();
    expect(after.appKey).toBeUndefined();
    expect(after.wallets.slice(0, 2)).toEqual(record.wallets);
  }, 120_000);

  it('runs once however often it is asked while it runs, and anew after', async () => {
    const svc = service();
    const first = run(svc);
    const second = run(svc);
    expect(second).toBe(first);
    expect(run(service())).toBe(first);
    expect((await first).end).toBe('done');
    expect((await phone.record()).setAside).toHaveLength(1);
    const later = run(svc);
    expect(later).not.toBe(first);
    await later;
    expect((await phone.record()).setAside).toHaveLength(1);
  }, 180_000);
});

describe('what the move makes of a key, which the page before the press stands on', () => {
  it('is exactly what a run makes of one key of each kind', async () => {
    setStorageForTests(new MemoryStorageAdapter());
    const { items } = planMagicImport({
      mnemonics: JSON.stringify([LETTER]),
      // Made up for this test, never to be funded: one compressed, one not.
      wifs: JSON.stringify([WIF, encodeWif(new Uint8Array(32).fill(9), EVRMORE_MAINNET, false)]),
      'daily.evmMnemonic': LEGAL,
      'daily.evmPrivateKey': `0x${'11'.repeat(32)}`,
    });
    expect(items.map((i) => i.key)).toEqual(['words-0', 'wif-0', 'wif-1', 'daily-words', 'daily-key']);
    const svc = service();
    await runMagicImport(svc, items);
    const each = (w: ReturnType<typeof magicMakes>[number]) => `${w.family} ${w.network} ${w.kind} ${w.address}`;
    expect((await svc.listWallets()).map(each).sort()).toEqual(items.flatMap(magicMakes).map(each).sort());
  }, 120_000);
});

describe('the wallets that will not come back, which the page before the press names', () => {
  /** A locked wallet as a list says it. */
  const locked = (kind: 'seed' | 'pk', address: string) => ({ family: 'utxo' as const, network: 'mainnet' as const, kind, address, appProtected: true });

  it('tells words from the single key of their first address, though both have that address', () => {
    const [words] = planMagicImport({ mnemonics: JSON.stringify([LETTER]) }).items;
    const [key] = planMagicImport({ wifs: JSON.stringify([WIF]) }).items;
    // Words locked where the old version has only the key of their address, and the other way round.
    const twelve = locked('seed', key.address!);
    const single = locked('pk', words.address!);
    expect(leftBehind([key], [twelve])).toEqual([twelve]);
    expect(leftBehind([words], [single])).toEqual([single]);
  });

  it('tells one chain from another where one key has one address on both', async () => {
    // Bitcoin and Bitcoin BLAKE2b write one bc1 address for one key. A single key made up for this test.
    const secret = new Uint8Array(32).fill(5);
    const svc = new LiveWalletService(offline(), { storage: new MemoryStorageAdapter() });
    await svc.importPrivateKey(encodeWif(secret, BITCOIN_MAINNET, true), '', 'bitcoin-mainnet', 'Bitcoin');
    await svc.importPrivateKey(encodeWif(secret, BITCOIN_BLAKE2B_MAINNET, true), '', 'bitcoinblake2b-mainnet', 'BLAKE2b');
    const [bitcoin, blake] = await svc.listWallets();
    expect(blake.address).toBe(bitcoin.address);
    const held = { ...blake, appProtected: true };
    expect(leftBehind([], [bitcoin, held])).toEqual([held]);
  }, 120_000);
});

describe('of the wallets left behind, those that can be added again', () => {
  const locked = (name: string, seedId: string | undefined, more: Partial<WalletSummary> = {}) =>
    ({ id: name, name, family: 'evm', network: 'evm', kind: 'seed', address: `0x${name}`, appProtected: true, seedId, ...more }) as WalletSummary;
  const markOf = async (mnemonic: string) => (await seedIdOfWords({ mnemonic, passphrase: '' }))!;

  it('are those with the mark of a phrase or key that comes, each with the name that wallet will have', async () => {
    const [letter, , wif] = ITEMS;
    // The wallet of the first phrase, renamed here and locked: the new one takes its place and its name.
    const [made] = magicMakes(letter);
    const savings = locked('Savings', await markOf(LETTER), { ...made, appProtected: true });
    const base = locked('Savings (EVM)', await markOf(LETTER));
    const second = locked('Account 2', await markOf(LETTER), { family: 'utxo', network: 'mainnet', account: 1 });
    const ofKey = locked('Key (EVM)', seedIdOfKey(parsePrivateKey(WIF).privateKey), { kind: 'pk' });
    const wallets = [savings, base, second, ofKey];
    const renamed = { name: 'Savings', address: made.address };
    expect(await canBeAddedAgain(leftBehind(ITEMS, wallets), ITEMS, wallets)).toEqual({
      again: [
        { wallet: base, of: renamed },
        { wallet: second, of: renamed },
        { wallet: ofKey, of: { name: wif.name, address: wif.address } },
      ],
      lost: [],
    });
  });

  it('are asked of no seed where nothing left behind has a mark, the commonest case', async () => {
    vi.mocked(seedIdOfHeld).mockClear();
    const unmarked = locked('Unmarked', undefined);
    expect(await canBeAddedAgain([], ITEMS, [])).toEqual({ again: [], lost: [] });
    expect(await canBeAddedAgain([unmarked], ITEMS, [unmarked])).toEqual({ again: [], lost: [unmarked] });
    expect(seedIdOfHeld).not.toHaveBeenCalled();
  });

  it('are not one with no mark, nor one with the mark of other words: those stay lost', async () => {
    const unmarked = locked('Unmarked', undefined);
    const other = locked('Other', await markOf(ABANDON));
    expect(await canBeAddedAgain([unmarked, other], ITEMS, [unmarked, other])).toEqual({ again: [], lost: [unmarked, other] });
  });
});
