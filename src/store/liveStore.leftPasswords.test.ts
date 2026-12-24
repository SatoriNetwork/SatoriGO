/**
 * @vitest-environment jsdom
 *
 * A read of the wallet list drops the saved password of every wallet that is not in it
 * (forgetLeftPasswords), so a list short of a wallet that is there would cost its person the fingerprint.
 * One moment after another at which it could be short, with the real store, wallet service and storage
 * adapter over a stand-in for the phone's two stores and its fingerprint store.
 */

import { beforeAll, beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

const phone = vi.hoisted(() => ({
  saved: new Map<string, string>(),
  /** What `keepWallets` was handed, each time it was asked. */
  asked: [] as string[][],
  /** Every call to the phone is answered in the order made, one a turn, as the plugins' one thread does. */
  turn: <T>(run: () => T | Promise<T>): Promise<T> => Promise.resolve(run()),
}));

vi.mock('#platform-native', async (original) => ({
  ...(await original<typeof import('#platform-native')>()),
  nativeBiometric: {
    kind: () => phone.turn(() => 'fingerprint'),
    save: (slot: string, password: string) => phone.turn(() => void phone.saved.set(slot, password)),
    has: (slot: string) => phone.turn(() => phone.saved.has(slot)),
    keepWallets: (kept: string[]) =>
      phone.turn(() => {
        phone.asked.push(kept);
        for (const slot of [...phone.saved.keys()]) if (slot.startsWith('wallet:') && !kept.includes(slot)) phone.saved.delete(slot);
      }),
    removeAll: () => phone.turn(() => phone.saved.clear()),
  },
}));

vi.mock('../services/prices', () => ({ fetchPrices: async () => ({}) }));
vi.mock('../services/chain/engine', async (original) => ({
  ...(await original<typeof import('../services/chain/engine')>()),
  loadEvmModules: async () => await import('../services/chain/evm'),
}));

import { nativeBiometric } from '#platform-native';
import { liveService, useLiveStore } from './liveStore';
import { LiveWalletService } from '../services/chain/liveWallet';
import type { ElectrumClient } from '../services/chain/electrumTypes';
import { NativeStorageAdapter, setStorageForTests } from '../services/storage';
import { PhoneStore } from '../test/refusingPhone';

const APP_PW = 'the app password';
const OWN_PW = 'a password of its own';
const ABANDON = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const LEGAL = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const LETTER = 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above';
const ZOO = 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong';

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

const ids: Record<string, string> = {};
let kept: { secure: [string, string][]; plain: [string, string][] };
let secure: PhoneStore;
let plain: PhoneStore;

/** Wallets with their own password on several networks, two of the same words, and one under the app password. */
beforeAll(async () => {
  const [vault, prefs] = [new PhoneStore(), new PhoneStore()];
  setStorageForTests(new NativeStorageAdapter(vault, prefs));
  const svc = new LiveWalletService(offline);
  await svc.import(ABANDON, OWN_PW, 'mainnet', 'Evr');
  await svc.import(ABANDON, 'another of its own', 'ravencoin-mainnet', 'Same words');
  await svc.import(LEGAL, OWN_PW, 'ravencoin-mainnet', 'Raven');
  await svc.import(LEGAL, OWN_PW, 'bitcoin-mainnet', 'Bitcoin');
  await svc.import(ZOO, OWN_PW, 'mainnet', 'Evm', '', { family: 'evm' });
  await svc.setAppPassword(APP_PW);
  await svc.import(LETTER, APP_PW, 'mainnet', 'Moved');
  await svc.unlock(APP_PW);
  for (const w of await svc.listWallets()) ids[w.name] = w.id;
  kept = { secure: [...vault.map], plain: [...prefs.map] };
}, 120_000);

const OWN = ['Evr', 'Same words', 'Raven', 'Bitcoin', 'Evm'];
const slot = (name: string) => `wallet:${ids[name]}`;
/** The app's, every wallet's with a password of its own, and one left by a wallet long gone. */
const allSlots = () => ['app', ...OWN.map(slot), 'wallet:long-gone'].sort();
const slots = () => [...phone.saved.keys()].sort();

beforeEach(async () => {
  vi.stubGlobal('__NATIVE__', true);
  secure = new PhoneStore(kept.secure);
  plain = new PhoneStore(kept.plain);
  const storage = new NativeStorageAdapter(secure, plain);
  setStorageForTests(storage);
  await storage.set('biometricUnlock', true);
  useLiveStore.getState().lock();
  useLiveStore.setState({ phase: 'boot', error: null, appPasswordSet: true, appUnlocked: false, wallets: [], activeWalletId: null });
  phone.saved = new Map(allSlots().map((s) => [s, 'x']));
  phone.asked = [];
  phone.turn = <T>(run: () => T | Promise<T>) => Promise.resolve(run());
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const settled = () => new Promise((done) => setTimeout(done, 100));
const isRecord = (key: string) => key.endsWith('liveWallets');
const record = () => [...secure.map.keys()].find(isRecord)!;
/** From now on the wallets' record answers that nothing is stored, though it is there. */
const answersNothing = () => {
  const get = secure.get.bind(secure);
  secure.get = async (key) => (isRecord(key) ? null : get(key));
};

const reads = [
  ['the list is read', () => useLiveStore.getState().loadWallets()],
  ['the app starts', () => useLiveStore.getState().init()],
] as const;

describe.each(reads)('when %s', (_when, read) => {
  it('drops the saved password of the wallet that is gone, and no other', async () => {
    await read();
    await settled();
    expect(slots()).toEqual(allSlots().filter((s) => s !== 'wallet:long-gone'));
  });

  it.each([
    ['the key store does not answer for the record', () => void (secure.refuse = isRecord)],
    ['the record answers nothing', answersNothing],
    ['the record is cut short', () => void secure.map.set(record(), secure.map.get(record())!.slice(0, 200))],
  ])('drops nothing where %s', async (_what, happens) => {
    happens();
    await read().catch(() => undefined);
    await settled();
    expect(slots()).toEqual(allSlots());
  });
});

describe('a removal', () => {
  it('drops nothing of the wallets that stay where the record answers nothing just after it is written', async () => {
    const set = secure.set.bind(secure);
    secure.set = async (key, value) => {
      await set(key, value);
      if (isRecord(key)) answersNothing();
    };
    await useLiveStore.getState().removeWallet(ids.Raven).catch(() => undefined);
    await settled();
    expect(slots()).toEqual(allSlots());
  });

  it('drops nothing where it could not be written', async () => {
    const set = secure.set.bind(secure);
    secure.set = async (key, value) => {
      if (isRecord(key)) throw new Error('Your phone could not save this.');
      await set(key, value);
    };
    await useLiveStore.getState().removeWallet(ids.Raven);
    await settled();
    expect((await liveService().listWallets()).map((w) => w.id)).toContain(ids.Raven);
    expect(slots()).toEqual(allSlots().filter((s) => s !== 'wallet:long-gone'));
  });
});

describe('a wallet being made or changed', () => {
  it('is never written as a record short of a wallet that was there: an import, a move, a restore', async () => {
    const before = Object.values(ids);
    const short: string[][] = [];
    let writes = 0;
    const set = secure.set.bind(secure);
    secure.set = async (key, value) => {
      if (isRecord(key)) {
        writes++;
        const listed = (JSON.parse(value) as { wallets: { id: string }[] }).wallets.map((w) => w.id);
        const missing = before.filter((id) => !listed.includes(id));
        if (missing.length > 0) short.push(missing);
      }
      await set(key, value);
    };
    const svc = liveService();
    expect(await svc.unlockApp(APP_PW)).toBe(true);
    await svc.import('ozone drill grab fiber curtain grace pudding thank cruise elder eight picnic', APP_PW, 'mainnet', 'New');
    await svc.switchWallet(ids.Evr);
    expect(await svc.unlock(OWN_PW)).toBe(true);
    const file = (await svc.exportBackup('the backup file password')).text;
    for (const mode of ['merge', 'replace'] as const) {
      expect((await svc.readBackupFile(file, 'the backup file password')).ok).toBe(true);
      expect((await svc.applyRestore(mode)).ok).toBe(true);
    }
    expect(writes).toBeGreaterThan(2);
    expect(short).toEqual([]);
  }, 120_000);

  it('keeps the saved password of a wallet of the same words as one an unlock moves', async () => {
    expect(await liveService().unlockApp(APP_PW)).toBe(true);
    await liveService().switchWallet(ids.Evr);
    const unlocked = useLiveStore.getState().unlock(OWN_PW);
    // The list is read again and again while the move rewrites the record.
    for (let i = 0; i < 20; i++) {
      await useLiveStore.getState().loadWallets();
      await new Promise((done) => setTimeout(done, 20));
    }
    expect(await unlocked).toBe(true);
    await useLiveStore.getState().loadWallets();
    await settled();
    expect(slots()).toEqual(allSlots().filter((s) => s !== 'wallet:long-gone' && s !== slot('Evr')));
  }, 120_000);

  it('is in the list with the wallets of every network, whichever one is open', async () => {
    for (const name of ['Raven', 'Evm', 'Moved']) {
      await liveService().switchWallet(ids[name]);
      await useLiveStore.getState().loadWallets();
      await settled();
      expect(useLiveStore.getState().activeWalletId).toBe(ids[name]);
      expect(slots()).toEqual(allSlots().filter((s) => s !== 'wallet:long-gone'));
    }
  });
});

describe('two reads of the list at once, a wallet added and its password saved between them', () => {
  it('leaves that password saved, the phone answering its calls in the order made', async () => {
    let queue = Promise.resolve();
    phone.turn = <T>(run: () => T | Promise<T>) => {
      const answer = queue.then(() => new Promise<T>((done) => setTimeout(() => done(run()), 0)));
      queue = answer.then(
        () => undefined,
        () => undefined,
      );
      return answer;
    };
    for (const store of [secure, plain]) {
      const [get, set] = [store.get.bind(store), store.set.bind(store)];
      store.get = (key) => phone.turn(() => get(key));
      store.set = (key, value) => phone.turn(() => set(key, value));
    }
    // Asked before the reads of the list, so its write lands just behind the first of them.
    const added = (async () => {
      const read = JSON.parse((await secure.get(record()))!) as { wallets: { id: string }[] };
      read.wallets.push({ ...read.wallets.find((w) => w.id === ids.Evr)!, id: 'new' });
      await secure.set(record(), JSON.stringify(read));
      await nativeBiometric.save('wallet:new', OWN_PW);
    })();
    const first = useLiveStore.getState().loadWallets();
    const second = useLiveStore.getState().loadWallets();
    await Promise.all([added, first, second]);
    await queue;
    await settled();
    await queue;
    // Both reads swept, the first with a list that did not have the new wallet.
    expect(phone.asked.map((list) => list.includes('wallet:new'))).toContain(false);
    expect(slots()).toContain('wallet:new');
  });
});
