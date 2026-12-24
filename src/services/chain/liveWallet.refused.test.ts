// unlock() and unlockApp() answer false only where the cipher refused the password, for which a lock screen
// may delete a saved one. Anything else that keeps the wallet shut is thrown.

import { beforeAll, describe, expect, it, vi } from 'vitest';

const phone = vi.hoisted(() => ({ noMemory: false }));

vi.mock('@noble/hashes/scrypt', async (original) => {
  const actual = await original<typeof import('@noble/hashes/scrypt')>();
  return {
    ...actual,
    scryptAsync: (...args: Parameters<typeof actual.scryptAsync>) =>
      phone.noMemory ? Promise.reject(new RangeError('Array buffer allocation failed')) : actual.scryptAsync(...args),
  };
});

import { LiveWalletService } from './liveWallet';
import { createAppKeyRecord, deriveMasterKey, PasswordRefused } from './appKey';
import { makeLegacyV1AppKey } from '../../test/legacyAppKey';
import type { ElectrumClient } from './electrumTypes';
import { getStorage, MemoryStorageAdapter, setStorageForTests } from '../storage';

const WORDS = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const THIRD_WORDS = 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above';
const APP_PW = 'the app password';
const OWN_PW = 'a password of its own';
const SHUT = 'Could not open this wallet. Try again.';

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
const storage = new MemoryStorageAdapter();

/** A page that holds no key, on the wallet named. */
async function page(name: string) {
  const svc = new LiveWalletService(offline);
  await svc.switchWallet(ids[name]);
  return svc;
}

async function withoutMemory(run: () => Promise<unknown>) {
  phone.noMemory = true;
  try {
    await run();
  } finally {
    phone.noMemory = false;
  }
}

beforeAll(async () => {
  setStorageForTests(storage);
  const svc = new LiveWalletService(offline);
  await svc.import(WORDS, OWN_PW, 'mainnet', 'Own');
  await svc.setAppPassword(APP_PW);
  await svc.import(THIRD_WORDS, APP_PW, 'mainnet', 'Moved');
  // Unlocked while there is an app password, it moves to the app's key.
  await svc.unlock(APP_PW);
  for (const w of await svc.listWallets()) {
    ids[w.name] = w.id;
    expect(!!w.appProtected).toBe(w.name === 'Moved');
  }
}, 120_000);

describe.each([
  ['Own', OWN_PW],
  ['Moved', APP_PW],
])('unlock() of the wallet %s', (name, password) => {
  it('answers false to a wrong password and throws where the key cannot be derived', async () => {
    const svc = await page(name);
    expect(await svc.unlock('not it', { migrate: false })).toBe(false);
    await withoutMemory(() => expect(svc.unlock(password, { migrate: false })).rejects.toThrow(SHUT));
    expect(await svc.unlock(password, { migrate: false })).toBe(true);
  }, 60_000);
});

describe('unlockApp()', () => {
  it('answers false to a wrong password and throws where the key cannot be derived', async () => {
    const svc = await page('Own');
    expect(await svc.unlockApp('not it')).toBe(false);
    await withoutMemory(() => expect(svc.unlockApp(APP_PW)).rejects.toThrow('allocation failed'));
    expect(await svc.unlockApp(APP_PW)).toBe(true);
  }, 60_000);
});

describe('what is missing is no refused password', () => {
  it('throws for no app password record and for no wallet', async () => {
    const whole = await getStorage().get('liveWallets');
    const svc = await page('Moved');
    try {
      await storage.set('liveWallets', { ...(whole as object), appKey: undefined });
      await expect(svc.unlockApp(APP_PW)).rejects.toThrow(SHUT);
      await expect(svc.unlock(APP_PW)).rejects.toThrow(SHUT);
      await storage.set('liveWallets', { wallets: [], activeId: '' });
      await expect(svc.unlock(APP_PW)).rejects.toThrow(SHUT);
    } finally {
      await storage.set('liveWallets', whole);
    }
  }, 60_000);
});

describe('deriveMasterKey()', () => {
  it.each([
    ['today’s record', async () => (await createAppKeyRecord(APP_PW)).record],
    ['a first-version record', async () => (await makeLegacyV1AppKey(APP_PW)).record],
  ])('on %s says PasswordRefused for a wrong password and for nothing else', async (_name, made) => {
    const record = await made();
    await expect(deriveMasterKey(record, 'not it')).rejects.toThrow(PasswordRefused);
    await withoutMemory(() => expect(deriveMasterKey(record, APP_PW)).rejects.toThrow(RangeError));
  }, 60_000);
});
