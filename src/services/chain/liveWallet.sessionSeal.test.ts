// WHAT IS SEALED UNDER THE APP PASSWORD'S KEY, WHEN THE APP LOCKS WHILE IT IS BEING SEALED. A lock overwrites that
// key in place, so whatever still holds the array holds 32 zero bytes: a record sealed with them opens for anyone
// and never with the app password. No record written anywhere may be one.

import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./engine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./engine')>()),
  loadMoneroModules: async () => ({ ...(await import('./monero')), deleteMoneroCache: async () => {} }),
}));

import { LiveWalletService, SESSION_KEY_UNAVAILABLE } from './liveWallet';
import { getStorage, MemoryStorageAdapter, setStorageForTests } from '../storage';
import { unlockVaultV2String, type VaultRecordV2 } from './vault';
import type { ElectrumClient } from './electrumTypes';
import { makeLegacyV1AppKey } from '../../test/legacyAppKey';

const client = {
  connect: async () => {},
  isConnected: () => false,
  endpoint: () => 'wss://fake',
  close: () => {},
  request: async () => {
    throw new Error('no network in unit tests');
  },
} as unknown as ElectrumClient;

const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const OTHER_PHRASE = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
// The Monero words of PHRASE (the Monero design's own test row, as in liveWallet.monero.test.ts).
const WORDS =
  'subtly emerge cucumber wield jester neutral echo guide problems hiding necklace tapestry offend tell erase ugly envy turnip click iguana pebbles idols listen nail cucumber';
const HEIGHT = 3_772_358;
const WALLET_PW = 'wallet-password-one';
const APP_PW = 'one password for the whole wallet';

/** The phone's storage, remembering every app-key record that was ever written to it. */
class Kept extends MemoryStorageAdapter {
  readonly written = new Map<string, VaultRecordV2>();
  override async set(key: string, value: unknown): Promise<void> {
    this.note(value);
    await super.set(key, value);
  }
  private note(value: unknown): void {
    if (!value || typeof value !== 'object') return;
    const record = value as VaultRecordV2;
    if (record.version === 2 && typeof record.wrappedKey === 'string') this.written.set(record.wrappedKey, record);
    Object.values(value).forEach((inner) => this.note(inner));
  }
  async openedByZeros(): Promise<number> {
    let opened = 0;
    for (const record of this.written.values()) {
      if (await unlockVaultV2String(record, new Uint8Array(32)).then(() => true, () => false)) opened++;
    }
    return opened;
  }
}

/** Does `then` while the k-th WebCrypto call from now is pending: WebCrypto has copied what it was handed by
 *  then, as when the app locks during the await. */
function duringCall(k: number, then: () => void): { made: () => number } {
  let made = 0;
  for (const name of ['importKey', 'encrypt', 'decrypt'] as const) {
    const real = (crypto.subtle[name] as (...args: unknown[]) => Promise<unknown>).bind(crypto.subtle);
    vi.spyOn(crypto.subtle, name).mockImplementation(((...args: unknown[]) => {
      const answer = real(...args);
      if (++made === k) then();
      return answer;
    }) as never);
  }
  return { made: () => made };
}

/** A phone with one wallet under its own password and an app password set, the app open. */
async function phone(): Promise<{ storage: Kept; svc: LiveWalletService }> {
  const storage = new Kept();
  setStorageForTests(storage);
  const svc = new LiveWalletService(client);
  await svc.import(PHRASE, WALLET_PW, 'mainnet', 'First');
  expect(await svc.setAppPassword(APP_PW)).toBe(true);
  return { storage, svc };
}

/** After a restart: does the wallet of this name open with `password`? */
async function opens(name: string, password: string): Promise<boolean> {
  const svc = new LiveWalletService(client);
  const wallet = (await svc.listWallets()).find((w) => w.name === name);
  if (!wallet) return false;
  await svc.switchWallet(wallet.id);
  return svc.unlock(password);
}

const names = async () => (await new LiveWalletService(client).listWallets()).map((w) => w.name);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Monero words imported with the app open', () => {
  it('a lock while any WebCrypto call of the import is pending saves nothing, says so, and they can be typed again', async () => {
    const clean = await phone();
    const count = duringCall(0, () => {});
    await clean.svc.importMoneroWallet(WORDS, HEIGHT, 'Savings');
    const calls = count.made();
    vi.restoreAllMocks();
    expect(calls).toBeGreaterThan(0);

    for (let k = 1; k <= calls; k++) {
      const { storage, svc } = await phone();
      duringCall(k, () => svc.lockApp());
      const answer = await svc.importMoneroWallet(WORDS, HEIGHT, 'Savings').then(
        () => 'saved',
        (e: Error) => e.message,
      );
      vi.restoreAllMocks();
      expect(await storage.openedByZeros(), `call ${k}: a record 32 zero bytes open`).toBe(0);
      expect(answer, `call ${k}`).toBe(SESSION_KEY_UNAVAILABLE);
      expect(await names(), `call ${k}`).toEqual(['First']);
      expect(svc.isUnlocked(), `call ${k}`).toBe(false);

      expect(await svc.unlockApp(APP_PW)).toBe(true);
      await svc.importMoneroWallet(WORDS, HEIGHT, 'Savings');
      expect(await opens('Savings', APP_PW), `call ${k}: typed again`).toBe(true);
    }
  }, 120_000);

  // The record of the first shape is the one a change of password makes a new key for.
  it.each(['of today', 'of the first shape'])(
    'another page changes the app password between its check and its write (a record %s): never a wallet neither password opens',
    async (shape) => {
      const { storage, svc: made } = await phone();
      let svc = made;
      if (shape === 'of the first shape') {
        const record = (await storage.get<object>('liveWallets'))!;
        await storage.set('liveWallets', { ...record, appKey: (await makeLegacyV1AppKey(APP_PW)).record });
        svc = new LiveWalletService(client);
        expect(await svc.unlockApp(APP_PW)).toBe(true);
      }
      const inner = svc as unknown as { updateStore: (mutate: unknown) => Promise<unknown> };
      const write = inner.updateStore.bind(svc);
      vi.spyOn(inner, 'updateStore').mockImplementationOnce(async (mutate) => {
        expect(await new LiveWalletService(client).changeAppPassword(APP_PW, `${APP_PW}, changed`)).toEqual({ ok: true });
        return write(mutate);
      });
      const answer = await svc.importMoneroWallet(WORDS, HEIGHT, 'Savings').then(
        () => 'saved',
        (e: Error) => e.message,
      );
      if ((await names()).includes('Savings')) expect(await opens('Savings', `${APP_PW}, changed`)).toBe(true);
      else expect(answer).toBe(SESSION_KEY_UNAVAILABLE);
    },
    120_000,
  );

  it('stores the words in full at the height given, and names the wallet that already has them', async () => {
    const { svc } = await phone();
    const typed = WORDS.split(' ').map((w) => w.slice(0, 4)).join('  ').toUpperCase();
    const made = await svc.importMoneroWallet(typed, HEIGHT, 'Savings');
    expect(await svc.revealSecret(APP_PW)).toMatchObject({ kind: 'monero-legacy-seed', words: WORDS.split(' '), restoreHeight: HEIGHT });
    const { wallets } = (await getStorage().get<{ wallets: Array<{ id: string }> }>('liveWallets'))!;
    expect(wallets.find((w) => w.id === made.id)).toMatchObject({ restoreHeight: HEIGHT, passwordless: false, vault: { version: 2 } });
    await expect(svc.importMoneroWallet(WORDS, HEIGHT)).rejects.toMatchObject({ message: 'already-added', walletName: 'Savings' });
  });
});

describe('no record anything saves opens under 32 zero bytes', () => {
  const sealers: Array<[string, (svc: LiveWalletService) => Promise<unknown>]> = [
    ['Monero words imported', (svc) => svc.importMoneroWallet(WORDS, HEIGHT, 'Savings')],
    ['another network added with the app key', async (svc) => {
      await svc.unlock(APP_PW);
      const prepared = await svc.prepareSiblingWithSessionKey(svc.activeWalletId());
      await prepared.commit('ravencoin-mainnet', 'Ravencoin');
    }],
    ['a wallet moved under the app password when opened', (svc) => svc.unlock(WALLET_PW)],
    ['wallets with no password moved under it', (svc) => svc.migratePasswordlessWallets()],
  ];

  it.each(sealers)('%s, the app locked during each WebCrypto call', async (what, seal) => {
    // One phone, copied for each call: a wallet moved under the app password (to add a network to), one with no
    // password and one still under its own.
    const made = await phone();
    await made.svc.unlock(WALLET_PW);
    await made.svc.import(OTHER_PHRASE, '', 'mainnet', 'Open');
    await made.svc.import(`${'zoo '.repeat(11)}wrong`, WALLET_PW, 'mainnet', 'Still to move');
    const first = (await made.svc.listWallets()).find((w) => w.name === (what.startsWith('a wallet moved') ? 'Still to move' : 'First'))!;
    await made.svc.switchWallet(first.id);
    const kept = await Promise.all((await made.storage.keys()).map(async (key) => [key, await made.storage.get(key)] as const));

    for (let k = 1; ; k++) {
      const storage = new Kept();
      for (const [key, value] of kept) await storage.set(key, value);
      setStorageForTests(storage);
      const svc = new LiveWalletService(client);
      expect(await svc.unlockApp(APP_PW)).toBe(true);
      const count = duringCall(k, () => svc.lockApp());
      await seal(svc).catch(() => {});
      const reached = count.made() >= k;
      vi.restoreAllMocks();
      expect(await storage.openedByZeros(), `call ${k}`).toBe(0);
      if (!reached) {
        // Never locked, it sealed: a sealer that did nothing would pass the sweep.
        const before = new Kept();
        for (const [key, value] of kept) await before.set(key, value);
        expect(storage.written.size).toBeGreaterThan(before.written.size);
        break;
      }
    }
  }, 120_000);
});
