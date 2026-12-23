// "Add" where neither a mark nor an address can tell that the network is there: the words or key are
// in hand, so the entry of that address is opened and no second one is made.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LiveWalletService, type WalletEntry } from '../services/chain/liveWallet';
import { getStorage } from '../services/storage';
import { networkFor } from '../services/chain/chainParams';
import { deriveAddress, mnemonicToSeed } from '../services/chain/keys';
import { add, enable, filled, fresh, to, WORDS_A, WORDS_B } from '../test/wordsStore';

vi.mock('../services/chain/engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/chain/engine')>();
  return {
    ...actual,
    loadEvmModules: async () => await import('../services/chain/evm'),
    loadMoneroModules: async () => ({ ...(await import('../services/chain/monero')), deleteMoneroCache: async () => {}, deleteAllMoneroCaches: async () => {} }),
  };
});

vi.mock('../services/gateway', () => ({
  GATEWAY_URL: 'https://gw.test',
  HAS_GATEWAY: true,
  GATEWAY_CLIENT_TOKEN: 'sgw_test',
  gatewayUrl: () => 'https://gw.test',
  gatewayHeaders: () => ({}),
}));

type S = Awaited<ReturnType<typeof fresh>>;
const APP_PW = 'one password for the whole wallet';

/** Sets of words (with a passphrase where one is named), each "Savings", moved under the app password by its next unlock: only then is nothing
 *  asked to add a network, and the app key's own path taken. The first is on screen. */
async function underApp(s: S, ...sets: (string | [words: string, passphrase: string])[]) {
  const ids: string[] = [];
  for (const each of sets) {
    const [words, passphrase] = typeof each === 'string' ? [each, ''] : each;
    await s().importWallet(words, 'its password', 'Savings', 'mainnet', passphrase);
    await s().loadWallets();
    ids.push(s().activeWalletId);
  }
  expect(await s().setAppPassword(APP_PW)).toMatchObject({ ok: true });
  s().lock();
  expect(await s().unlockApp(APP_PW)).toBe(true);
  for (const id of [...ids].reverse()) {
    await s().switchWallet(id);
    expect(await s().unlock('its password')).toBe(true);
  }
  await s().loadWallets();
  return ids;
}
type Stored = { wallets: WalletEntry[]; rev: number };
const stored = async () => (await getStorage().get<Stored>('liveWallets'))!;

/** Another version of the app writes the wallets: the marks are gone, and the open wallet stays open. */
async function unmarked(s: S) {
  await filled();
  const store = JSON.parse(JSON.stringify(await stored())) as Stored;
  for (const w of store.wallets) delete w.seedId;
  await getStorage().set('liveWallets', { ...store, rev: store.rev + 1 });
  await s().loadWallets();
}

/** "Add" again of what is there: it is opened, marked, and nothing is made. */
async function addFindsIt(s: S, chain: string, password: string, there: string) {
  await unmarked(s);
  const ids = s().wallets.map((w) => w.id);
  expect(await s().enableChain(chain, password)).toEqual({ ok: true });
  await s().loadWallets();
  expect(s().wallets.map((w) => w.id)).toEqual(ids);
  expect(s().activeWalletId).toBe(there);
  expect(s().wallets.find((w) => w.id === there)!.seedId).toBeTruthy();
}

describe('"Add" finds the entry that is there', () => {
  it.each([['bitcoin-mainnet'], ['evm:base'], ['xmr:mainnet'], ['zec:mainnet'], ['tao:mainnet'], ['neb:mainnet']])(
    '%s, with no password',
    async (chain) => {
      const s = await fresh();
      const main = await add(s, WORDS_A, 'Savings');
      // Added from the Bitcoin entry, so no seed group ties it to the Evrmore one.
      const btc = await enable(s, main, 'bitcoin-mainnet');
      const there = chain === 'bitcoin-mainnet' ? btc : await enable(s, btc, chain);
      await to(s, main);
      await addFindsIt(s, chain, '', there);
    },
    120_000,
  );

  it('for a single key, on EVM and on coins', async () => {
    const s = await fresh();
    await s().importPrivateKeyWallet('0'.repeat(63) + '1', '', 'Savings', 'mainnet');
    await s().loadWallets();
    const key = s().activeWalletId;
    const base = await enable(s, key, 'evm:base');
    await to(s, key);
    await addFindsIt(s, 'evm:base', '', base);
    await enable(s, key, 'bitcoin-mainnet');
    await to(s, key);
    await unmarked(s);
    // On coins a key's address tells with no mark: the list has that entry, and there is nothing to add.
    expect(await s().enableChain('bitcoin-mainnet', '')).toEqual({ ok: false, error: 'You already have a wallet on Bitcoin.' });
  }, 120_000);

  it.each([['bitcoin-mainnet'], ['xmr:mainnet']])('%s, with a password of its own, which it still asks and checks', async (chain) => {
    const s = await fresh();
    await s().importWallet(WORDS_A, 'its password', 'Savings', 'mainnet');
    await s().loadWallets();
    const main = s().activeWalletId;
    // Added from the Bitcoin entry, so no seed group ties it to the Evrmore one.
    expect(await s().enableChain('bitcoin-mainnet', 'its password')).toEqual({ ok: true });
    await s().loadWallets();
    let there = s().activeWalletId;
    if (chain !== 'bitcoin-mainnet') {
      expect(await s().enableChain(chain, 'its password')).toEqual({ ok: true });
      await s().loadWallets();
      there = s().activeWalletId;
    }
    await to(s, main);
    await s().unlock('its password');
    await unmarked(s);
    expect(await s().enableChain(chain, 'wrong')).toMatchObject({ ok: false });
    expect(s().activeWalletId).toBe(main);
    // The entry found asks its own password, so nothing but Add has marked it.
    await addFindsIt(s, chain, 'its password', there);
  }, 120_000);

  it('under an app password, gives other words their own, never the one that is there', async () => {
    const s = await fresh();
    const [a, b] = await underApp(s, WORDS_A, WORDS_B);
    const aBtc = await enable(s, a, 'bitcoin-mainnet');
    await to(s, b);
    const before = s().wallets.map((w) => w.id);
    const prepared = vi.spyOn(LiveWalletService.prototype, 'prepareSiblingWithSessionKey');
    expect(await s().enableChain('bitcoin-mainnet', '')).toEqual({ ok: true });
    expect(prepared).toHaveBeenCalled();
    await s().loadWallets();
    const now = s().wallets.find((w) => w.id === s().activeWalletId)!;
    expect(before).not.toContain(now.id);
    expect(now.address).not.toBe(s().wallets.find((w) => w.id === aBtc)!.address);
  }, 120_000);

  it('under an app password, gives the same words with a passphrase their own, and finds that one again', async () => {
    const s = await fresh();
    const [plain, spiced] = await underApp(s, WORDS_A, [WORDS_A, 'TREZOR']);
    const plainBtc = await enable(s, plain, 'bitcoin-mainnet');
    await to(s, spiced);
    const before = s().wallets.map((w) => w.id);
    const prepared = vi.spyOn(LiveWalletService.prototype, 'prepareSiblingWithSessionKey');
    expect(await s().enableChain('bitcoin-mainnet', '')).toEqual({ ok: true });
    await s().loadWallets();
    const own = s().wallets.find((w) => w.id === s().activeWalletId)!;
    expect(before).not.toContain(own.id);
    expect(own.address).not.toBe(s().wallets.find((w) => w.id === plainBtc)!.address);
    await to(s, spiced);
    await addFindsIt(s, 'bitcoin-mainnet', '', own.id);
    expect(prepared).toHaveBeenCalledTimes(2);
  }, 120_000);

  it.each([
    ['with no password', ''],
    ['with a password of its own', 'its password'],
  ])('gives words their own Bitcoin beside a single key that is their first Bitcoin key, %s', async (_label, password) => {
    const s = await fresh();
    await s().importWallet(WORDS_A, password, 'Savings', 'mainnet');
    await s().loadWallets();
    const main = s().activeWalletId;
    const { wif, address } = deriveAddress(await mnemonicToSeed(WORDS_A), networkFor('bitcoin-mainnet'), 0, 0, 0);
    await s().importPrivateKeyWallet(wif, password, 'Savings', 'bitcoin-mainnet');
    await s().loadWallets();
    const key = s().activeWalletId;
    await to(s, main);
    if (password) await s().unlock(password);
    expect(await s().enableChain('bitcoin-mainnet', password)).toEqual({ ok: true });
    await s().loadWallets();
    const own = s().wallets.find((w) => w.id === s().activeWalletId)!;
    expect(own.id).not.toBe(key);
    expect([own.kind, own.address]).toEqual(['seed', address]);
    expect(s().wallets).toHaveLength(3);
  }, 120_000);

  it('under an app password, with none asked', async () => {
    const s = await fresh();
    const [main] = await underApp(s, WORDS_A);
    const btc = await enable(s, main, 'bitcoin-mainnet');
    await to(s, main);
    const prepared = vi.spyOn(LiveWalletService.prototype, 'prepareSiblingWithSessionKey');
    await addFindsIt(s, 'bitcoin-mainnet', '', btc);
    expect(prepared).toHaveBeenCalled();
  }, 120_000);
});

/** The store refuses every write that puts a mark on an entry, as a full disk would refuse it. */
function marksCannotBeWritten() {
  const storage = getStorage();
  const real = storage.set.bind(storage);
  vi.spyOn(storage, 'set').mockImplementation(async (key, value) => {
    if ((value as Partial<Stored>).wallets?.some((w) => w.seedId)) throw new Error('QuotaExceededError');
    await real(key, value);
  });
}

/** What the app-password path prepares, watched: how often its secret was dropped. */
function watchPrepared(there?: () => Promise<string | null>) {
  const discarded = vi.fn();
  const real = LiveWalletService.prototype.prepareSiblingWithSessionKey;
  vi.spyOn(LiveWalletService.prototype, 'prepareSiblingWithSessionKey').mockImplementation(async function (this: LiveWalletService, id) {
    const prepared = await real.call(this, id);
    return {
      commit: prepared.commit,
      there: there ?? prepared.there,
      discard: () => {
        discarded();
        prepared.discard();
      },
    };
  });
  return discarded;
}

describe('a mark that cannot be written never stops "Add"', () => {
  afterEach(() => vi.restoreAllMocks());

  /** A's wallet on `chain`, added, the marks gone, and Savings on screen. */
  async function added(chain: string, app = false) {
    const s = await fresh();
    const main = app ? (await underApp(s, WORDS_A))[0] : await add(s, WORDS_A, 'Savings');
    // Monero is added from the Bitcoin entry, so no seed group ties it to the Evrmore one.
    const from = chain === 'xmr:mainnet' ? await enable(s, main, 'bitcoin-mainnet') : main;
    const there = await enable(s, from, chain);
    await to(s, main);
    await unmarked(s);
    return { s, there, ids: s().wallets.map((w) => w.id) };
  }

  async function opensAllTheSame(s: S, chain: string, there: string, ids: string[]) {
    expect(await s().enableChain(chain, '')).toEqual({ ok: true });
    await s().loadWallets();
    expect(s().wallets.map((w) => w.id)).toEqual(ids);
    expect(s().activeWalletId).toBe(there);
    expect(s().wallets.find((w) => w.id === there)!.seedId).toBeUndefined();
  }

  it.each([['bitcoin-mainnet'], ['evm:base'], ['xmr:mainnet']])('%s, with no password', async (chain) => {
    const { s, there, ids } = await added(chain);
    marksCannotBeWritten();
    await opensAllTheSame(s, chain, there, ids);
  }, 120_000);

  it('under an app password, and what was prepared is dropped', async () => {
    const { s, there, ids } = await added('bitcoin-mainnet', true);
    const discarded = watchPrepared();
    marksCannotBeWritten();
    await opensAllTheSame(s, 'bitcoin-mainnet', there, ids);
    expect(discarded).toHaveBeenCalled();
  }, 120_000);

  it('under an app password, where looking for it fails: it says so, adds nothing and drops what was prepared', async () => {
    const { s, ids } = await added('bitcoin-mainnet', true);
    const main = s().activeWalletId;
    const discarded = watchPrepared(() => Promise.reject(new Error('no engine')));
    expect(await s().enableChain('bitcoin-mainnet', '')).toEqual({ ok: false, error: 'no engine' });
    await s().loadWallets();
    expect(s().wallets.map((w) => w.id)).toEqual(ids);
    expect(s().activeWalletId).toBe(main);
    expect(discarded).toHaveBeenCalled();
  }, 120_000);
});

describe('"Add" pressed in the first second after an old wallet\'s first unlock', () => {
  it.each([['bitcoin-mainnet'], ['evm:base'], ['xmr:mainnet'], ['zec:mainnet'], ['tao:mainnet'], ['neb:mainnet']])(
    '%s: no second entry',
    async (chain) => {
      const s = await fresh();
      const main = await add(s, WORDS_A, 'Savings');
      const there = await enable(s, main, chain);
      await to(s, main);
      s().lock();
      await unmarked(s);
      const ids = s().wallets.map((w) => w.id);
      expect(await s().unlock('')).toBeTruthy();
      // Nothing is waited for: what the unlock marks behind it may not be written, or not listed, yet.
      const answer = await s().enableChain(chain, '');
      await s().loadWallets();
      expect(s().wallets.map((w) => w.id)).toEqual(ids);
      if (answer.ok) expect(s().activeWalletId).toBe(there);
      else expect(answer.error).toMatch(/^You already have/);
    },
    120_000,
  );
});
