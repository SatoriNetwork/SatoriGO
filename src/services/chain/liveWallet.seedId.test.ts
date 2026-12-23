// `seedId`: the mark an entry of a recovery phrase carries, saying which seed it is of, so that two
// entries can be told apart or together without a name deciding. Written where an entry is made, kept by
// a backup file, and written onto the entries already on a phone as they can be opened.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HDKey } from '@scure/bip32';

vi.mock('./engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./engine')>();
  return {
    ...actual,
    loadEvmModules: async () => await import('./evm'),
    loadMoneroModules: async () => ({
      ...(await import('./monero')),
      deleteMoneroCache: async () => {},
      deleteAllMoneroCaches: async () => {},
    }),
  };
});

vi.mock('../gateway', () => ({
  GATEWAY_URL: 'https://gw.test',
  HAS_GATEWAY: true,
  GATEWAY_CLIENT_TOKEN: 'sgw_test',
  gatewayUrl: () => 'https://gw.test',
  gatewayHeaders: () => ({ 'X-Satori-Client': 'sgw_test' }),
}));

/** Every vault opened to its text, by its ciphertext; `hold` keeps those past the first `pass` waiting. */
const vault = vi.hoisted(() => ({ opened: [] as string[], hold: null as Promise<void> | null, pass: 0 }));
vi.mock('./vault', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./vault')>();
  const counted =
    <R extends { ciphertext: string }, K>(open: (record: R, key: K) => Promise<string>) =>
    async (record: R, key: K) => {
      vault.opened.push(record.ciphertext);
      if (vault.opened.length > vault.pass) await vault.hold;
      return open(record, key);
    };
  return {
    ...actual,
    unlockVaultString: counted(actual.unlockVaultString),
    unlockVaultV2String: counted(actual.unlockVaultV2String),
  };
});

/** Every private key parsed from its text, to see that none is left in memory. */
const parsed = vi.hoisted(() => ({ keys: [] as Uint8Array[] }));
vi.mock('./keys', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./keys')>();
  return {
    ...actual,
    parsePrivateKey: (input: string) => {
      const out = actual.parsePrivateKey(input);
      parsed.keys.push(out.privateKey);
      return out;
    },
  };
});

const phone = vi.hoisted(() => ({ passed: true }));
vi.mock('../phoneLock', () => ({ phoneLockPassed: () => phone.passed }));

import { LiveWalletService, type WalletEntry } from './liveWallet';
import { lacksSeedId, seedIdOfWords } from './seedId';
import { MemoryStorageAdapter, setStorageForTests, getStorage } from '../storage';
import { mnemonicToSeed, addressToElectrumScripthash, deriveAddress } from './keys';
import { EVRMORE_MAINNET } from './chainParams';
import type { ElectrumClient } from './electrumTypes';

// BIP39's own vectors, never to be funded.
const A = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const B = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const C = 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above';
// A's ids, worked out by another program (hashlib and its own curve arithmetic): hash160 of the master
// public key. The first four bytes, 73c5da0a, are the root fingerprint BIP84 publishes for these words.
const A_ID = '73c5da0a03d2d0803b731f04242bb40ced2f8bbc';
const A_TREZOR_ID = 'b4e3f5ed1943f062a2deb4be681c129f2ffb48fe';
/** Words of a Monero wallet, from the Monero tests. */
const WORDS_25 =
  'subtly emerge cucumber wield jester neutral echo guide problems hiding necklace tapestry offend tell erase ugly envy turnip click iguana pebbles idols listen nail cucumber';
const KEY_HEX = '0'.repeat(63) + '1';
// The same key as an uncompressed WIF, and hash160 of its compressed public key (BIP173's example).
const KEY_WIF_UNCOMPRESSED = '5HpHagT65TZzG1PH3CSu63k8DbpvD8s5ip4nEB3kEsreAnchuDf';
const KEY_ID = '751e76e8199196d454941c45d1b3a323f1433bd6';
const MARK = 'ab'.repeat(20);
const PW = 'wallet-password-one';
const APP_PW = 'one password for the whole wallet';

/** A server that answers history for the scripts in `used` alone ('all': for every one). */
function client(used: Set<string> | 'all' = new Set()) {
  return {
    connect: async () => {},
    isConnected: () => true,
    endpoint: () => 'wss://fake',
    close: () => {},
    setPoolChain: () => {},
    request: async (method: string, params: unknown[] = []) => {
      if (method !== 'blockchain.scripthash.get_history') throw new Error('no network in unit tests');
      return used === 'all' || used.has(params[0] as string) ? [{ tx_hash: 'a'.repeat(64), height: 1 }] : [];
    },
  } as unknown as ElectrumClient;
}

const page = (c = client()) => new LiveWalletService(c);

interface Stored {
  wallets: WalletEntry[];
  activeId: string;
  rev: number;
}
const stored = async () => (await getStorage().get<Stored>('liveWallets'))!;
const entry = async (id: string) => (await stored()).wallets.find((w) => w.id === id)!;
const ids = async () => (await stored()).wallets.map((w) => w.seedId);

/** The store as a phone holds it from before the mark: `change` may alter entries too. */
async function asBefore(change?: (wallets: WalletEntry[]) => void) {
  const store = JSON.parse(JSON.stringify(await stored())) as Stored;
  for (const w of store.wallets) delete w.seedId;
  change?.(store.wallets);
  store.rev += 1;
  await getStorage().set('liveWallets', store);
}

/** What the background fill writes is waited for. */
const settled = (svc: LiveWalletService) => (svc as unknown as { seedIds: Promise<unknown> }).seedIds;

const idOf = async (words: string) => (await seedIdOfWords({ mnemonic: words, passphrase: '' }))!;

function stubNode() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      new Response(JSON.stringify({ jsonrpc: '2.0', id: '0', result: { height: 3_772_398, status: 'OK', nettype: 'mainnet' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    ),
  );
}

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
  vault.opened = [];
  vault.hold = null;
  vault.pass = 0;
  phone.passed = true;
  stubNode();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the mark', () => {
  it('is the BIP32 identifier of the seed, in hex, on the entry and its summary', async () => {
    const svc = page();
    await svc.import(A, PW);
    expect((await stored()).wallets[0].seedId).toBe(A_ID);
    expect((await svc.listWallets())[0].seedId).toBe(A_ID);
  });

  it('is of the words AND the passphrase', async () => {
    await page().import(A, PW, 'mainnet', undefined, 'TREZOR');
    expect(await ids()).toEqual([A_TREZOR_ID]);
  });

  it('leaves no private part of the master key behind', async () => {
    const wiped = vi.spyOn(HDKey.prototype, 'wipePrivateData');
    await idOf(A);
    expect(wiped).toHaveBeenCalledTimes(1);
  });
});

describe('only an entry of a BIP39 phrase has it', () => {
  it.each([
    ['25 Monero words', WORDS_25],
    ['64 hex, a NEB or EVM key', KEY_HEX],
    ['a WIF', 'KwDiBf89QgGbjEhKnhXJuH7LrciVrZi3qYjgd9M7rFU73sVHnoWn'],
    ['words that are no BIP39 phrase', A.replace('about', 'abandon')],
  ])('%s has none', async (_label, secret) => {
    expect(await seedIdOfWords({ mnemonic: secret, passphrase: '' })).toBeUndefined();
  });

  it('a NEB key and a wallet of 25 Monero words are not asked for one', async () => {
    const svc = page();
    await svc.importNebKey(KEY_HEX, PW);
    await svc.importMoneroWallet(WORDS_25, 3_700_000, undefined, PW);
    const entries = (await stored()).wallets;
    expect(entries.map((w) => 'seedId' in w)).toEqual([false, false]);
    expect((await svc.listWallets()).map((w) => 'seedId' in w)).toEqual([false, false]);
    expect(entries.map(lacksSeedId)).toEqual([false, false]);
    // A Monero entry from before its source was recorded and with no seed group is one of 25 words.
    expect(lacksSeedId({ ...entries[1], moneroKeySource: undefined })).toBe(false);
    // Nor does an unlock of each, or the fill after it, write one.
    for (const w of entries) {
      await svc.switchWallet(w.id);
      expect(await svc.unlock(PW)).toBe(true);
    }
    await settled(svc);
    expect((await stored()).wallets.map((w) => 'seedId' in w)).toEqual([false, false]);
  });
});

describe('every entry made from a phrase has it', () => {
  it.each(['utxo', 'evm', 'neb'] as const)('create and import, %s', async (family) => {
    const svc = page();
    const { mnemonic } = await svc.create(PW, { family });
    await svc.import(A, PW, 'mainnet', undefined, '', { family });
    expect(await ids()).toEqual([await idOf(mnemonic), A_ID]);
    expect(await idOf(mnemonic)).toMatch(/^[0-9a-f]{40}$/);
  });

  const siblings: [string, (svc: LiveWalletService, source: string) => Promise<unknown>][] = [
    ['Monero', (svc, source) => svc.addMoneroAccount(source)],
    ['Zcash', (svc, source) => svc.addZcashAccount(source, undefined, { password: PW })],
    ['Bittensor', (svc, source) => svc.addSubstrateAccount(source, PW)],
    ['NEB', (svc, source) => svc.addNebAccount(source, undefined, { password: PW })],
  ];

  it.each(siblings)('Add %s copies the source\'s', async (_label, add) => {
    const svc = page();
    await svc.import(A, PW);
    await asBefore((w) => (w[0].seedId = MARK));
    await add(svc, (await stored()).wallets[0].id);
    expect((await ids())[1]).toBe(MARK);
  });

  it.each(siblings)('Add %s works it out where the source lacks it', async (_label, add) => {
    const svc = page();
    await svc.import(A, PW);
    await asBefore();
    await add(svc, (await stored()).wallets[0].id);
    expect((await ids())[1]).toBe(A_ID);
  });

  // The active wallet is a sibling that kept no seed: the phrase is read from the source's vault.
  it.each(siblings.slice(1, 4))('Add %s from a Monero sibling\'s open session', async (_label, add) => {
    const svc = page();
    await svc.import(A, PW);
    await svc.addMoneroAccount((await stored()).wallets[0].id);
    await asBefore();
    const monero = (await stored()).wallets[1].id;
    await add(svc, monero);
    expect((await ids())[2]).toBe(A_ID);
  });

  it('a network added with the app key the session holds', async () => {
    const svc = page();
    await svc.import(A, PW);
    await svc.setAppPassword(APP_PW);
    expect(await svc.unlock(PW)).toBe(true); // moves it under the app key
    await settled(svc);
    await asBefore();
    await svc.addSiblingWithSessionKey(svc.activeWalletId(), 'ravencoin-mainnet', 'A on Ravencoin');
    expect((await ids())[1]).toBe(A_ID);
  });

  it.each([
    ['copies the source\'s', MARK],
    ['works it out where the source lacks it', undefined],
  ])('a further EVM account %s', async (_label, mark) => {
    const svc = page();
    await svc.import(A, PW, 'mainnet', undefined, '', { family: 'evm' });
    await asBefore((w) => mark && (w[0].seedId = mark));
    await svc.addEvmAccount();
    await svc.discoverEvmAccounts(async (addresses) => addresses.map((_, i) => i === 1));
    expect((await ids()).slice(1)).toEqual([mark ?? A_ID, mark ?? A_ID]);
  });

  it('EVM accounts found by a look the app was locked during', async () => {
    const svc = page();
    await svc.import(A, PW, 'mainnet', undefined, '', { family: 'evm' });
    await asBefore();
    // lock() zeroes the seed in place: an id worked out after the wait would be of 64 zero bytes.
    await svc.discoverEvmAccounts(async (addresses) => {
      svc.lockApp();
      return addresses.map((_, i) => i === 0);
    });
    expect(await ids()).toEqual([undefined, A_ID]);
  });

  const receive = async (account: number) =>
    addressToElectrumScripthash(deriveAddress(await mnemonicToSeed(A), EVRMORE_MAINNET, account, 0, 0).address);

  it.each([
    ['copies the source\'s', MARK],
    ['works it out where the source lacks it', undefined],
  ])('a further account on a chain of coins %s', async (_label, mark) => {
    const svc = page(client('all'));
    await svc.import(A, PW);
    await asBefore((w) => mark && (w[0].seedId = mark));
    await svc.addUtxoAccount();
    expect((await ids())[1]).toBe(mark ?? A_ID);
  });

  it.each([
    ['copies the source\'s', MARK],
    ['works it out where the source lacks it', undefined],
  ])('an account a look for coins finds %s', async (_label, mark) => {
    const svc = page(client(new Set([await receive(0), await receive(1)])));
    await svc.import(A, PW);
    await asBefore((w) => mark && (w[0].seedId = mark));
    expect((await svc.discoverUsedAddresses()).accountsAdded).toBe(1);
    expect((await ids())[1]).toBe(mark ?? A_ID);
  });
});

describe('a backup file', () => {
  async function saved(before: boolean) {
    const svc = page();
    await svc.import(A, PW);
    await svc.import(B, PW);
    if (before) await asBefore();
    const file = await svc.exportBackup('file password');
    setStorageForTests(new MemoryStorageAdapter());
    const other = page();
    const read = await other.readBackupFile(file.text, 'file password');
    if (!read.ok) throw new Error(read.reason);
    return { other, preview: read.preview };
  }

  it('carries it, and a restore keeps it', async () => {
    const { other, preview } = await saved(false);
    expect(preview.wallets.map((w) => w.seedId)).toEqual([A_ID, await idOf(B)]);
    expect((await other.applyRestore('replace')).ok).toBe(true);
    expect(await ids()).toEqual([A_ID, await idOf(B)]);
  });

  it('from before has none, is restored as it is, and an unlock writes it', async () => {
    const { other, preview } = await saved(true);
    expect(preview.wallets.map((w) => 'seedId' in w)).toEqual([false, false]);
    expect((await other.applyRestore('replace')).ok).toBe(true);
    expect((await stored()).wallets.map((w) => 'seedId' in w)).toEqual([false, false]);
    expect(await other.unlock(PW)).toBe(true);
    expect((await entry(other.activeWalletId()!)).seedId).toBeDefined();
  });
});

describe('an entry already on the phone', () => {
  it.each(['utxo', 'evm', 'neb'] as const)('gets it at its own unlock, %s', async (family) => {
    await page().import(A, PW, 'mainnet', undefined, '', { family });
    await asBefore();
    const svc = page();
    expect(await svc.unlock(PW)).toBe(true);
    expect(await ids()).toEqual([A_ID]);
  });

  it('gets it at its own unlock: each sibling that keeps no seed, and Zcash', async () => {
    const made = page();
    await made.import(A, PW);
    const source = (await stored()).wallets[0].id;
    await made.addMoneroAccount(source);
    await made.switchWallet(source);
    await made.unlock(PW);
    await made.addZcashAccount(source);
    await made.switchWallet(source);
    await made.unlock(PW);
    await made.addSubstrateAccount(source, PW);
    await made.switchWallet(source);
    await made.unlock(PW);
    await made.addNebAccount(source);
    await settled(made);
    for (const i of [1, 2, 3, 4]) {
      // A vault of its own, so that no other entry's opening answers for it.
      await asBefore((w) => (w[i].vault = { ...w[i].vault }));
      const svc = page();
      await svc.switchWallet((await stored()).wallets[i].id);
      expect(await svc.unlock(PW)).toBe(true);
      expect((await stored()).wallets[i].seedId).toBe(A_ID);
      await settled(svc);
    }
  });

  /** Wallets of words under the app password, as a phone holds them from before; one with a password of
   *  its own that never moved, and a single key. */
  async function underAppPassword(words = [A, B, C]) {
    const svc = page();
    await svc.setAppPassword(APP_PW);
    for (const w of words) {
      await svc.import(w, PW);
      expect(await svc.unlock(PW)).toBe(true);
    }
    await svc.importPrivateKey(KEY_HEX, PW);
    await svc.unlock(PW);
    await svc.import(A, 'its own password', 'ravencoin-mainnet');
    await settled(svc);
    await asBefore();
    vault.opened = [];
    return page();
  }

  it('gets it once the app password opens the app: each it can open, in one write, never an entry with its own password', async () => {
    const svc = await underAppPassword();
    const rev = (await stored()).rev;
    expect(await svc.unlockApp(APP_PW)).toBe(true);
    // Not waited for: the app is open before anything is written.
    expect(await ids()).toEqual([undefined, undefined, undefined, undefined, undefined]);
    await settled(svc);
    expect(await ids()).toEqual([A_ID, await idOf(B), await idOf(C), KEY_ID, undefined]);
    expect((await stored()).rev).toBe(rev + 1);
    expect(vault.opened).toHaveLength(4); // the three of words and the key, never the one with its own password
  });

  it('once ever: the next open of the app opens and writes nothing', async () => {
    const svc = await underAppPassword();
    await svc.unlockApp(APP_PW);
    await settled(svc);
    const rev = (await stored()).rev;
    vault.opened = [];
    svc.lockApp();
    await svc.unlockApp(APP_PW);
    await settled(svc);
    expect(vault.opened).toEqual([]);
    expect((await stored()).rev).toBe(rev);
  });

  it('gets it after a wallet\'s unlock under the app password too', async () => {
    const svc = await underAppPassword();
    await svc.switchWallet((await stored()).wallets[1].id);
    expect(await svc.unlock(APP_PW)).toBe(true);
    await settled(svc);
    expect(await ids()).toEqual([A_ID, await idOf(B), await idOf(C), KEY_ID, undefined]);
  });

  it('comes back by itself where another version dropped it or added an entry without it, and no entry that can never have one is opened each time', async () => {
    const svc = await underAppPassword([A, B]);
    await svc.unlockApp(APP_PW);
    await svc.importMoneroWallet(WORDS_25, 3_700_000);
    // Flagged as having no password, and it has one: the fill tries it and gets nothing.
    await svc.import(A, 'not the empty one', 'litecoin-mainnet');
    await settled(svc);
    const store = JSON.parse(JSON.stringify(await stored())) as Stored;
    store.wallets.at(-1)!.passwordless = true;
    delete store.wallets.at(-1)!.seedId;
    await getStorage().set('liveWallets', { ...store, rev: store.rev + 1 });
    // Another version writes: B loses the mark, and a wallet of C comes without it.
    await svc.import(C, PW);
    expect(await svc.unlock(PW)).toBe(true);
    await settled(svc);
    const other = JSON.parse(JSON.stringify(await stored())) as Stored;
    delete other.wallets[1].seedId;
    delete other.wallets.at(-1)!.seedId;
    await getStorage().set('liveWallets', { ...other, rev: other.rev + 1 });
    const app = page();
    await app.unlockApp(APP_PW);
    await settled(app);
    const all = (await stored()).wallets;
    expect([all[1].seedId, all.at(-1)!.seedId]).toEqual([await idOf(B), await idOf(C)]);
    // Still lacking: A's own password wallet, the 25 words and the wrongly flagged one.
    expect(all.filter((w) => !w.seedId)).toHaveLength(3);
    // A third open: nothing is opened at all, and an unlock opens its own vault and no other.
    app.lockApp();
    vault.opened = [];
    await app.unlockApp(APP_PW);
    await settled(app);
    expect(vault.opened).toEqual([]);
    await app.switchWallet(all[0].id);
    expect(await app.unlock('')).toBe(true);
    await settled(app);
    expect(vault.opened).toHaveLength(1);
  });

  it.each([
    ['under an app password', APP_PW],
    ['with no passwords', ''],
  ])('is on every entry of a phrase after the first unlock of a backup made before it, %s', async (_label, appPassword) => {
    const made = page();
    if (appPassword) await made.setAppPassword(appPassword);
    const pw = appPassword ? PW : '';
    const open = async () => {
      if (appPassword) await made.unlock(PW); // moves it under the app password
    };
    await made.import(A, pw);
    await open();
    await made.addMoneroAccount(made.activeWalletId()!);
    await made.import(B, pw, 'mainnet', undefined, '', { family: 'evm' });
    await open();
    await made.addEvmAccount();
    await made.import(C, pw, 'bitcoin-mainnet');
    await open();
    await made.importPrivateKey(KEY_HEX, pw);
    await open();
    await settled(made);
    await asBefore(); // the store as today's app holds it
    const file = await made.exportBackup('file password');
    expect((await stored()).wallets.filter((w) => w.seedId)).toEqual([]);
    setStorageForTests(new MemoryStorageAdapter());
    const app = page();
    const read = await app.readBackupFile(file.text, 'file password');
    if (!read.ok) throw new Error(read.reason);
    expect(read.preview.wallets.filter((w) => w.seedId)).toEqual([]);
    expect((await app.applyRestore('replace')).ok).toBe(true);
    if (appPassword) expect(await app.unlockApp(appPassword)).toBe(true);
    else expect(await app.unlock('')).toBe(true);
    await settled(app);
    const [b, c] = [await idOf(B), await idOf(C)];
    expect(await ids()).toEqual([A_ID, A_ID, b, b, c, KEY_ID]);
  });

  it('does not hold an unlock up', async () => {
    const svc = await underAppPassword();
    await svc.switchWallet((await stored()).wallets[1].id);
    // The unlock's own vault opens; no other one ever does.
    vault.pass = 1;
    vault.hold = new Promise<void>(() => {});
    expect(await svc.unlock(APP_PW)).toBe(true);
    expect(await ids()).toEqual([undefined, await idOf(B), undefined, undefined, undefined]);
  });

  it('a lock meanwhile stops it: nothing more is opened or written, and the seed made is wiped', async () => {
    const svc = await underAppPassword();
    const rev = (await stored()).rev;
    const seeds: Uint8Array[] = [];
    const real = HDKey.fromMasterSeed.bind(HDKey);
    const spy = vi.spyOn(HDKey, 'fromMasterSeed').mockImplementation((seed, versions) => {
      seeds.push(seed);
      svc.lockApp(); // while the first id is being worked out
      return real(seed, versions);
    });
    await svc.unlockApp(APP_PW);
    await settled(svc);
    expect(vault.opened).toHaveLength(1);
    expect((await stored()).rev).toBe(rev);
    expect(await ids()).toEqual([undefined, undefined, undefined, undefined, undefined]);
    expect(seeds.map((s) => s.every((b) => b === 0))).toEqual([true]);
    // Opened again, it is done.
    spy.mockRestore();
    await svc.unlockApp(APP_PW);
    await settled(svc);
    expect((await ids()).slice(0, 2)).toEqual([A_ID, await idOf(B)]);
  });

  it('entries of one seed group need one opening', async () => {
    const svc = page();
    await svc.import(A, PW, 'mainnet', undefined, '', { family: 'evm' });
    await svc.addEvmAccount();
    await svc.addEvmAccount();
    await svc.setAppPassword(APP_PW);
    expect(await svc.unlock(PW)).toBe(true); // the group moves under the app key together
    await settled(svc);
    await asBefore();
    vault.opened = [];
    const fresh = page();
    await fresh.unlockApp(APP_PW);
    await settled(fresh);
    expect(await ids()).toEqual([A_ID, A_ID, A_ID]);
    expect(vault.opened).toHaveLength(1);
  });

  it('a seed group\'s name alone gives nothing: an entry with another vault is opened itself', async () => {
    const svc = page();
    await svc.import(A, '', 'mainnet', undefined, '', { family: 'evm' });
    await svc.import(B, '', 'mainnet', undefined, '', { family: 'evm' });
    await asBefore((w) => (w[1].seedGroup = w[0].seedGroup));
    const fresh = page();
    expect(await fresh.unlock('')).toBe(true);
    await settled(fresh);
    expect(await ids()).toEqual([A_ID, await idOf(B)]);
  });

  it('gets it from a copy of its own vault with nothing opened, its own password or not', async () => {
    const svc = page();
    await svc.import(A, PW, 'mainnet', undefined, '', { family: 'evm' });
    await svc.addEvmAccount();
    await asBefore();
    const fresh = page();
    expect(await fresh.unlock(PW)).toBe(true);
    await settled(fresh);
    expect(await ids()).toEqual([A_ID, A_ID]);
  });

  /** No app password: two wallets with no password and one with its own. */
  async function noAppPassword() {
    const svc = page();
    await svc.import(A, '');
    await svc.import(B, '');
    await svc.import(C, PW);
    await asBefore();
    vault.opened = [];
    return page();
  }

  // The next step pairs entries by this mark: a passphrase left out on the way from the vault would
  // mark these words as the plain ones, and open one wallet's address for the other.
  it('gets the mark of the words with their passphrase from the fill, beside the plain words', async () => {
    const svc = page();
    await svc.setAppPassword(APP_PW);
    for (const passphrase of ['', 'TREZOR']) {
      await svc.import(A, PW, 'mainnet', undefined, passphrase);
      expect(await svc.unlock(PW)).toBe(true); // moves it under the app key
    }
    await settled(svc);
    await asBefore();
    const app = page();
    expect(await app.unlockApp(APP_PW)).toBe(true);
    await settled(app);
    expect(await ids()).toEqual([A_ID, A_TREZOR_ID]);
  });

  it('gets the mark of the words with their passphrase at its own unlock, beside the plain words', async () => {
    const svc = page();
    await svc.import(A, PW);
    await svc.import(A, 'its own password', 'mainnet', undefined, 'TREZOR');
    await asBefore();
    const [plain, spiced] = (await stored()).wallets.map((w) => w.id);
    for (const [id, password] of [
      [spiced, 'its own password'],
      [plain, PW],
    ]) {
      const app = page();
      await app.switchWallet(id);
      expect(await app.unlock(password)).toBe(true);
      await settled(app);
    }
    expect(await ids()).toEqual([A_ID, A_TREZOR_ID]);
  });

  // The ways that read the words from the vault: Bittensor always, NEB where the open wallet keeps no seed.
  it.each([
    ['Bittensor', async (svc: LiveWalletService) => svc.addSubstrateAccount(svc.activeWalletId()!, PW)],
    [
      'NEB',
      async (svc: LiveWalletService) => {
        await svc.addMoneroAccount(svc.activeWalletId()!);
        await asBefore();
        await svc.addNebAccount(svc.activeWalletId()!, undefined, { password: PW });
      },
    ],
  ])('gives %s, added to an entry without the mark, that of the words with their passphrase', async (_label, add) => {
    const svc = page();
    for (const [passphrase, want] of [
      ['', A_ID],
      ['TREZOR', A_TREZOR_ID],
    ]) {
      await svc.import(A, PW, 'mainnet', undefined, passphrase);
      await asBefore();
      await add(svc);
      expect((await stored()).wallets.at(-1)!.seedId).toBe(want);
    }
  });

  it('with no password at all, gets it in the background by the empty password', async () => {
    const svc = await noAppPassword();
    expect(await svc.unlock(PW)).toBe(true);
    await settled(svc);
    expect(await ids()).toEqual([await idOf(A), await idOf(B), await idOf(C)]);
  });

  it('with no password, in the Android app, is not read before the phone\'s lock let one open', async () => {
    const svc = await noAppPassword();
    phone.passed = false;
    expect(await svc.unlock(PW)).toBe(true);
    await settled(svc);
    expect(await ids()).toEqual([undefined, undefined, await idOf(C)]);
    expect(vault.opened).toHaveLength(1); // the unlock's own
  });

  it('with no password, is not read while the app password has not opened the app', async () => {
    const svc = page();
    await svc.import(B, '');
    await svc.setAppPassword(APP_PW);
    await svc.import(C, PW);
    await asBefore();
    const locked = page();
    await locked.switchWallet((await stored()).wallets[1].id);
    expect(await locked.unlock(PW, { migrate: false })).toBe(true);
    await settled(locked);
    expect(await ids()).toEqual([undefined, await idOf(C)]);
  });

  it('a vault that does not open costs nothing but itself, and says nothing', async () => {
    const svc = await underAppPassword();
    await asBefore((w) => {
      const v = w[1].vault;
      w[1].vault = { ...v, ciphertext: (v.ciphertext[0] === 'A' ? 'B' : 'A') + v.ciphertext.slice(1) };
    });
    const said = [vi.spyOn(console, 'log'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'error')];
    expect(await svc.unlockApp(APP_PW)).toBe(true);
    await settled(svc);
    expect(await ids()).toEqual([A_ID, undefined, await idOf(C), KEY_ID, undefined]);
    for (const s of said) expect(s).not.toHaveBeenCalled();
  });

  it('a write that fails fails no unlock', async () => {
    const svc = await underAppPassword();
    const storage = getStorage();
    const set = storage.set.bind(storage);
    vi.spyOn(storage, 'set').mockImplementation(async (key, value) => {
      if (key === 'liveWallets') throw new Error('disk full');
      return set(key, value);
    });
    expect(await svc.unlockApp(APP_PW)).toBe(true);
    await settled(svc);
    expect(await ids()).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });

  it('a mark that cannot be worked out fails no unlock', async () => {
    await page().import(A, PW);
    await asBefore();
    const real = HDKey.fromMasterSeed.bind(HDKey);
    vi.spyOn(HDKey, 'fromMasterSeed').mockImplementation((seed, versions) => {
      if (versions === undefined) throw new Error('no');
      return real(seed, versions);
    });
    const svc = page();
    expect(await svc.unlock(PW)).toBe(true);
    await settled(svc);
    expect(await ids()).toEqual([undefined]);
  });

  it('gets it after a restore that ends with the app open', async () => {
    const svc = await underAppPassword([B]);
    await svc.switchWallet((await stored()).wallets[2].id); // the one with its own password is active
    const file = await svc.exportBackup('file password');
    const other = page();
    setStorageForTests(new MemoryStorageAdapter());
    const read = await other.readBackupFile(file.text, 'file password');
    if (!read.ok) throw new Error(read.reason);
    expect((await other.applyRestore('replace', { password: APP_PW })).ok).toBe(true);
    await settled(other);
    expect((await ids())[0]).toBe(await idOf(B));
  });

  it('gets it after a recovery code opens the app', async () => {
    const svc = await underAppPassword();
    await svc.unlockApp(APP_PW);
    await settled(svc);
    const code = await svc.createRecoveryCode(APP_PW);
    if (!code.ok) throw new Error(code.reason);
    await asBefore();
    const forgot = page();
    expect((await forgot.unlockWithRecoveryCode(code.code, 'a new password')).ok).toBe(true);
    await settled(forgot);
    expect((await ids()).slice(0, 3)).toEqual([A_ID, await idOf(B), await idOf(C)]);
  });
});

describe('the words or key in hand prove other entries', () => {
  /** Every entry under a password of its own, stored before the mark: only an address can tell. */
  async function ownPasswords() {
    const svc = page(client('all'));
    await svc.import(A, PW); // 0
    expect(await svc.unlock(PW)).toBe(true);
    const wif = (await svc.revealPrivateKeyWif(PW))!; // the words' first address on Evrmore
    await svc.addUtxoAccount(); // 1: account 1
    await svc.import(A, 'two', 'bitcoin-mainnet'); // 2
    await svc.import(A, 'three', 'mainnet', undefined, '', { family: 'evm' }); // 3
    await svc.addEvmAccount(); // 4: index 1
    await svc.import(B, 'four', 'litecoin-mainnet'); // 5: other words
    await svc.import(A, 'five', 'litecoin-mainnet', undefined, 'TREZOR'); // 6: a passphrase
    await svc.importPrivateKey(wif, 'six'); // 7: a key at the words' own address
    await settled(svc);
    await asBefore();
    vault.opened = [];
    return (await stored()).wallets;
  }
  const rest = [undefined, undefined, undefined];

  it.each([
    ['its first entry', 0, PW],
    ['its entry on Bitcoin', 2, 'two'],
    ['its entry on Base', 3, 'three'],
  ])('an unlock of %s marks every entry of the same words by its address, in one write, and no other', async (_label, at, password) => {
    const wallets = await ownPasswords();
    const app = page();
    await app.switchWallet(wallets[at].id);
    const rev = (await stored()).rev;
    expect(await app.unlock(password)).toBe(true);
    await settled(app);
    expect(await ids()).toEqual([A_ID, A_ID, A_ID, A_ID, A_ID, ...rest]);
    expect((await stored()).rev).toBe(rev + 1);
    expect(vault.opened).toHaveLength(1);
  });

  it('the unlock of a sibling that kept no seed proves them too', async () => {
    const svc = page();
    await svc.import(A, PW);
    await svc.addMoneroAccount((await stored()).wallets[0].id);
    await svc.import(A, 'two', 'bitcoin-mainnet');
    await asBefore();
    const app = page();
    await app.switchWallet((await stored()).wallets[1].id);
    expect(await app.unlock(PW)).toBe(true);
    await settled(app);
    // The Evrmore entry has the same password but a vault of the same bytes as the Monero one.
    expect((await ids()).slice(1)).toEqual([A_ID, A_ID]);
  });

  it('fails no unlock over an entry it cannot work out, and keeps no seed', async () => {
    const wallets = await ownPasswords();
    await asBefore((w) => (w[2].account = -1)); // no such account: deriving its address throws
    const seeds: Uint8Array[] = [];
    const real = HDKey.fromMasterSeed.bind(HDKey);
    const spy = vi.spyOn(HDKey, 'fromMasterSeed').mockImplementation((seed, versions) => {
      seeds.push(seed);
      return real(seed, versions);
    });
    const app = page();
    await app.switchWallet(wallets[0].id);
    expect(await app.unlock(PW)).toBe(true);
    await settled(app);
    spy.mockRestore();
    expect(await ids()).toEqual([A_ID, A_ID, undefined, A_ID, A_ID, ...rest]);
    app.lockApp();
    expect(seeds.length).toBeGreaterThan(1);
    expect(seeds.filter((seed) => seed.some((byte) => byte !== 0))).toEqual([]);
  });

  it('tells its listener once they are written', async () => {
    const wallets = await ownPasswords();
    const app = page();
    const told: (string | undefined)[][] = [];
    app.onMarks = () => void ids().then((now) => told.push(now));
    await app.switchWallet(wallets[0].id);
    expect(await app.unlock(PW)).toBe(true);
    await settled(app);
    await vi.waitFor(() => expect(told[0]).toEqual([A_ID, A_ID, A_ID, A_ID, A_ID, ...rest]));
  });
});

describe('a single key', () => {
  it('is hash160 of its public key, compressed whatever the entry holds, on every entry made from it', async () => {
    const svc = page();
    await svc.importPrivateKey(KEY_HEX, PW);
    await svc.importPrivateKey(KEY_WIF_UNCOMPRESSED, PW, 'dogecoin-mainnet');
    await svc.importPrivateKey(KEY_HEX, PW, 'mainnet', undefined, { family: 'evm' });
    expect(await ids()).toEqual([KEY_ID, KEY_ID, KEY_ID]);
    expect((await svc.listWallets()).map((w) => w.seedId)).toEqual([KEY_ID, KEY_ID, KEY_ID]);
  });

  async function keys() {
    const svc = page();
    await svc.importPrivateKey(KEY_HEX, 'one'); // 0
    await svc.importPrivateKey(KEY_WIF_UNCOMPRESSED, 'two', 'dogecoin-mainnet'); // 1
    await svc.importPrivateKey(KEY_HEX, 'three', 'mainnet', undefined, { family: 'evm' }); // 2
    await svc.importPrivateKey('0'.repeat(63) + '2', 'four', 'litecoin-mainnet'); // 3: another key
    await asBefore();
    return (await stored()).wallets;
  }

  it.each([
    ['its coin entry', 0, 'one'],
    ['its uncompressed entry', 1, 'two'],
    ['its EVM entry', 2, 'three'],
  ])('gets it at the unlock of %s, on every entry its address proves, and no other key', async (_label, at, password) => {
    const wallets = await keys();
    const app = page();
    await app.switchWallet(wallets[at].id);
    expect(await app.unlock(password)).toBe(true);
    await settled(app);
    expect(await ids()).toEqual([KEY_ID, KEY_ID, KEY_ID, undefined]);
  });

  it('gets it from the fill where it opens with nothing asked', async () => {
    const svc = page();
    await svc.importPrivateKey(KEY_HEX, '');
    await svc.import(A, '');
    await asBefore();
    const app = page();
    await app.switchWallet((await stored()).wallets[1].id);
    expect(await app.unlock('')).toBe(true);
    await settled(app);
    expect(await ids()).toEqual([KEY_ID, A_ID]);
  });

  it('is left nowhere in memory, by an unlock or by the fill after it', async () => {
    const svc = page();
    await svc.importPrivateKey(KEY_HEX, '');
    await svc.importPrivateKey('0'.repeat(63) + '2', '', 'bitcoin-mainnet');
    await asBefore();
    const app = page();
    parsed.keys = [];
    expect(await app.unlock('')).toBe(true);
    await settled(app);
    app.lockApp();
    expect(await ids()).toHaveLength(2);
    expect((await ids()).every(Boolean)).toBe(true);
    expect(parsed.keys.length).toBeGreaterThan(1);
    expect(parsed.keys.filter((key) => key.some((byte) => byte !== 0))).toEqual([]);
  });

  it('keeps it through a backup file', async () => {
    await page().importPrivateKey(KEY_HEX, PW);
    const file = await page().exportBackup('file password');
    setStorageForTests(new MemoryStorageAdapter());
    const app = page();
    expect((await app.readBackupFile(file.text, 'file password')).ok).toBe(true);
    await app.applyRestore('replace');
    expect(await ids()).toEqual([KEY_ID]);
  });
});
