// Magic's keys into the wallet (magicImport.ts): the address worked out from each key on its own, what
// becomes a wallet, and the run that makes and checks them. The run is tried on a stand-in (`fakeService`) and on
// the real wallet service (`new LiveWalletService`, real scrypt), where the check is against the wallet's own
// derivation.

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./chain/engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./chain/engine')>();
  return { ...actual, loadEvmModules: async () => await import('./chain/evm') };
});

/** Set, the next key derivation alone finds no memory. */
const phone = vi.hoisted(() => ({ noMemoryOnce: false }));
vi.mock('@noble/hashes/scrypt', async (original) => {
  const actual = await original<typeof import('@noble/hashes/scrypt')>();
  return {
    ...actual,
    scryptAsync: (...args: Parameters<typeof actual.scryptAsync>) => {
      if (!phone.noMemoryOnce) return actual.scryptAsync(...args);
      phone.noMemoryOnce = false;
      return Promise.reject(new RangeError('Array buffer allocation failed'));
    },
  };
});

import {
  evmAddressOfKey,
  evmAddressOfWords,
  evrmoreAddressOfWif,
  evrmoreAddressOfWords,
  magicIsOver,
  magicTold,
  magicWaits,
  planMagicImport,
  runMagicImport,
  type MagicItem,
  type MagicTarget,
} from './magicImport';
import { LiveWalletService, type WalletSummary } from './chain/liveWallet';
import { seedIdOfKey, seedIdOfWords } from './chain/seedId';
import { deriveAddress, encodeWif, mnemonicToSeed, parsePrivateKey, privateKeyToDerived } from './chain/keys';
import { EVRMORE_MAINNET, RAVENCOIN_MAINNET } from './chain/chainParams';
import { getStorage, MemoryStorageAdapter, setStorageForTests } from './storage';
import { createVault, isVaultRecordV2 } from './chain/vault';
import { deriveMasterKey, type AppKeyRecord } from './chain/appKey';
import { bytesToBase64 } from './chain/base64';
import type { ElectrumClient } from './chain/electrumTypes';

// Phrases BIP39 publishes among its test vectors, never to be funded. The addresses written out here
// were worked out with another library (bip_utils), not with the code under test.
const ABANDON = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const ABANDON_EVM = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
const LETTER = 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above';
/** LETTER's first address, m/44'/175'/0'/0/0. */
const LETTER_EVRMORE = 'EWEUJKE86ckaDtogr2HMirk9hDdjGvWeqP';
const LEGAL = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
/** A key made for these tests, and its Base address. */
const KEY = '0x70734f3d5cd00365060d44a18bc1e27ed8aeb3e504f2da7bb908625f1b65da05';
const KEY_EVM = '0x3e27BD2d6aA596E118b2fBb12A381513Ac044841';
const KEY_BYTES = Uint8Array.from({ length: 32 }, (_, i) => parseInt(KEY.slice(2 + i * 2, 4 + i * 2), 16));
const WIF = encodeWif(KEY_BYTES, EVRMORE_MAINNET, true);
const WIF_UNCOMPRESSED = encodeWif(KEY_BYTES, EVRMORE_MAINNET, false);
/** The words' first address on Ravencoin, as the wallet derives it there. */
const onRavencoin = async (words: string) => deriveAddress(await mnemonicToSeed(words), RAVENCOIN_MAINNET, 0, 0, 0).address;
/** A single key's address on Ravencoin, as the wallet gives it there. */
function keyOnRavencoin(wif: string): string {
  const { privateKey, compressed } = parsePrivateKey(wif);
  return privateKeyToDerived(privateKey, RAVENCOIN_MAINNET, compressed).address;
}
/** LETTER's, worked out by another program from the Evrmore one. */
const LETTER_RAVENCOIN = 'RNMktFGuGVGEJba2WMGxpF6PgqbCT7Ajp6';

describe('the address of a Magic key', () => {
  it('matches what another library gives for the same words', () => {
    expect(evrmoreAddressOfWords(LETTER)).toBe(LETTER_EVRMORE);
    expect(evmAddressOfWords(ABANDON)).toBe(ABANDON_EVM);
  });

  it('throws on what is not a key', () => {
    expect(() => evrmoreAddressOfWords('not a phrase')).toThrow();
    expect(() => evmAddressOfWords('not a phrase')).toThrow();
    expect(() => evrmoreAddressOfWif('L1111')).toThrow();
    // A sound WIF of another coin: its version byte is neither of Magic's.
    expect(() => evrmoreAddressOfWif(encodeWif(KEY_BYTES, { ...EVRMORE_MAINNET, wif: 0xb0 }, true))).toThrow('not a WIF');
    expect(() => evmAddressOfKey('0x1234')).toThrow();
  });
});

describe('what Magic held, and what each key becomes', () => {
  it('takes the words and WIFs with their names, defaulting as Magic does, then Daily', () => {
    const plan = planMagicImport({
      mnemonics: JSON.stringify([LETTER, LEGAL]),
      wifs: JSON.stringify([WIF, WIF_UNCOMPRESSED]),
      walletNames: JSON.stringify({ [LETTER]: 'Savings', [WIF_UNCOMPRESSED]: 'Paper key' }),
      'daily.evmMnemonic': ABANDON,
    });
    expect(plan.unreadable).toEqual([]);
    expect(plan.items.map((i) => [i.kind, i.name])).toEqual([
      ['words', 'Savings'],
      ['words', 'Wallet 2'],
      ['wif', 'Keypair 1'],
      ['wif', 'Paper key'],
      ['daily-words', 'Satori Daily'],
    ]);
    expect(plan.items[0].address).toBe(evrmoreAddressOfWords(LETTER));
    expect(plan.items[4]).toMatchObject({ address: ABANDON_EVM });
    expect(new Set(plan.items.map((i) => i.key)).size).toBe(5);
  });

  it("leaves out Daily's bare key when it is its words' first key, and keeps it when it is another", () => {
    const abandonKey = '0x1ab42cc412b618bdea3a599e3c9bae199ebf030895b039e9db1e30dafb12b727';
    const same = planMagicImport({ 'daily.evmMnemonic': ABANDON, 'daily.evmPrivateKey': abandonKey });
    expect(same.items.map((i) => i.kind)).toEqual(['daily-words']);
    const other = planMagicImport({ 'daily.evmMnemonic': ABANDON, 'daily.evmPrivateKey': KEY });
    expect(other.items.map((i) => [i.kind, i.name])).toEqual([
      ['daily-words', 'Satori Daily'],
      ['daily-key', 'Satori Daily key'],
    ]);
    // Absent from Magic is not the same as unreadable.
    expect(same.unreadable).toEqual([]);
    // Read with or without its 0x.
    const bare = planMagicImport({ 'daily.evmPrivateKey': KEY.slice(2) });
    expect(bare.items).toMatchObject([{ kind: 'daily-key', name: 'Satori Daily', address: KEY_EVM }]);
  });

  it("keeps Daily's words when a wallet has the same words: they are a Base account besides", () => {
    const plan = planMagicImport({ mnemonics: JSON.stringify([ABANDON]), 'daily.evmMnemonic': ABANDON });
    expect(plan.items.map((i) => [i.kind, i.name, i.address])).toEqual([
      ['words', 'Wallet 1', evrmoreAddressOfWords(ABANDON)],
      ['daily-words', 'Satori Daily', ABANDON_EVM],
    ]);
  });

  it('names what could not be read, and keeps an unusable key as one with no address', () => {
    const plan = planMagicImport({ mnemonics: '{broken', wifs: JSON.stringify(['nonsense', WIF, WIF, ' ']), walletNames: '[' }, ['daily.evmPrivateKey']);
    expect(plan.unreadable).toEqual(['daily.evmPrivateKey', 'mnemonics']);
    expect(plan.items.map((i) => [i.name, i.address === null])).toEqual([
      ['Keypair 1', true],
      ['Keypair 2', false],
    ]);
  });
});

type Told = { family?: string; onSaved?: (id: string) => void };

/** A wallet service that keeps only what listWallets shows. */
function fakeService(opts: { wrongAddressFor?: string; throwFor?: string; noRavencoin?: boolean } = {}) {
  let next = 0;
  const wallets: WalletSummary[] = [];
  const made = (secret: string, kind: 'seed' | 'pk', family: 'utxo' | 'evm', address: string, name: string, onSaved: Told['onSaved']) => {
    wallets.forEach((w) => (w.active = false));
    const id = `w${next++}`;
    wallets.push({ id, name, passwordless: true, kind, family, address: secret === opts.wrongAddressFor ? 'EnotIt' : address, active: true } as WalletSummary);
    onSaved?.(id);
    // Saved, then the call fails: half an import.
    if (secret === opts.throwFor) throw new Error('disk full');
  };
  const svc = {
    import: vi.fn(async (words: string, _pw: string, net?: string, name?: string, _pass?: string, family?: Told) => {
      const evm = family?.family === 'evm';
      const ravencoin = net === 'ravencoin-mainnet';
      const address = evm ? evmAddressOfWords(words) : ravencoin ? await onRavencoin(words) : evrmoreAddressOfWords(words);
      made(words, 'seed', evm ? 'evm' : 'utxo', address, name ?? '', family?.onSaved);
      // Saved, then the call fails: half an import.
      if (ravencoin && opts.noRavencoin) throw new Error('disk full');
    }),
    importPrivateKey: vi.fn(async (key: string, _pw: string, net?: string, name?: string, family?: Told) => {
      const evm = family?.family === 'evm';
      const ravencoin = net === 'ravencoin-mainnet';
      made(key, 'pk', evm ? 'evm' : 'utxo', evm ? evmAddressOfKey(key) : ravencoin ? keyOnRavencoin(key) : evrmoreAddressOfWif(key), name ?? '', family?.onSaved);
      // Saved, then the call fails: half an import.
      if (ravencoin && opts.noRavencoin) throw new Error('disk full');
    }),
    listWallets: vi.fn(async () => wallets.map((w) => ({ ...w }))),
    removeWallet: vi.fn(async (id: string) => {
      wallets.splice(wallets.findIndex((w) => w.id === id), 1);
    }),
    switchWallet: vi.fn(async (id: string) => {
      wallets.forEach((w) => (w.active = w.id === id));
    }),
    hasAppPassword: vi.fn(async () => false),
    appUnlocked: vi.fn(() => false),
    unlockApp: vi.fn(async () => true),
    unlock: vi.fn(async () => true),
    getAddress: vi.fn(() => wallets.find((w) => w.active)!.address),
    adoptWallet: vi.fn((id: string) => {
      wallets.forEach((w) => (w.active = w.id === id));
    }),
    lock: vi.fn(),
    get storage() {
      return getStorage();
    },
  };
  return { svc: svc as typeof svc & MagicTarget, wallets };
}

const held: Record<string, string> = {
  mnemonics: JSON.stringify([LETTER, LEGAL]),
  wifs: JSON.stringify([WIF]),
  'daily.evmPrivateKey': KEY,
};

describe('moving them', () => {
  it('removes the copy that shows another address, or that failed, and moves the rest', async () => {
    const { svc, wallets } = fakeService({ wrongAddressFor: LETTER, throwFor: WIF });
    const results = await runMagicImport(svc, planMagicImport(held).items);
    expect(results['words-0']).toBe('not-moved');
    expect(results['wif-0']).toBe('not-moved');
    expect(results['words-1']).toBe('moved');
    expect(results['daily-key']).toBe('moved');
    expect(wallets.map((w) => w.name)).toEqual(['Wallet 2', 'Wallet 2 (Ravencoin)', 'Satori Daily']);
    expect(wallets.find((w) => w.active)?.name).toBe('Wallet 2');
  });

  it('says of the words and of a key that their Ravencoin wallet is not made where it cannot be, leaves no half of one, and is not over', async () => {
    const { svc, wallets } = fakeService({ noRavencoin: true });
    const { items } = planMagicImport(held);
    const results = await runMagicImport(svc, items);
    expect(Object.values(results)).toEqual(['half', 'half', 'half', 'moved']);
    expect(magicIsOver(items, results, [])).toBe(false);
    // Told apart from one that is not in, and from one that is all in.
    const told = (as: 'half' | 'not-moved' | 'moved') => magicTold(items, { ...results, 'words-0': as }, []);
    expect(new Set([told('half'), told('not-moved'), told('moved')]).size).toBe(3);
    expect(svc.importPrivateKey.mock.calls.map((call) => call[2])).toEqual(['mainnet', 'ravencoin-mainnet', 'mainnet']);
    expect(wallets.map((w) => w.name)).toEqual(['Wallet 1', 'Wallet 2', 'Keypair 1', 'Satori Daily']);
    expect(wallets.find((w) => w.active)?.name).toBe('Wallet 1');
  });

  it("makes it for words and for a single key, none for Daily's key, and not again at a later look for a wallet that was in", async () => {
    const { svc, wallets } = fakeService();
    const { items } = planMagicImport(held);
    await runMagicImport(svc, items);
    expect(wallets.filter((w) => w.address.startsWith('R')).map((w) => [w.name, w.kind])).toEqual([
      ['Wallet 1 (Ravencoin)', 'seed'],
      ['Wallet 2 (Ravencoin)', 'seed'],
      ['Keypair 1 (Ravencoin)', 'pk'],
    ]);
    expect(wallets.filter((w) => w.family === 'evm').map((w) => w.name)).toEqual(['Satori Daily']);
    // The person took the words' and the key's away since.
    wallets.splice(wallets.findIndex((w) => w.name === 'Keypair 1 (Ravencoin)'), 1);
    wallets.splice(1, 1);
    svc.import.mockClear();
    svc.importPrivateKey.mockClear();
    await runMagicImport(svc, items, undefined, { in: items.map((i) => i.key), told: '' });
    expect(svc.import).not.toHaveBeenCalled();
    expect(svc.importPrivateKey).not.toHaveBeenCalled();
  });

  it('asks for the app password while a wallet is still to be made or looked at, on either chain', async () => {
    const { svc, wallets } = fakeService();
    const { items } = planMagicImport({ mnemonics: JSON.stringify([LETTER]) });
    await runMagicImport(svc, items);
    const [evrmore, ravencoin] = wallets.splice(0);
    const own = (w: WalletSummary) => ({ ...w, passwordless: false });
    const asks = async (here: WalletSummary[], note: { in: string[]; owed?: string[] }) => {
      wallets.splice(0, wallets.length, ...here);
      return magicWaits(svc, items, { told: '', ...note });
    };
    const inAndOwed = { in: ['words-0'], owed: ['words-0'] };
    expect(await asks([evrmore], inAndOwed)).toBe(true);
    expect(await asks([evrmore], { in: ['words-0'] })).toBe(false);
    // Removed since: nothing is made beside it.
    expect(await asks([], inAndOwed)).toBe(false);
    expect(await asks([evrmore, own(ravencoin)], inAndOwed)).toBe(false);
    // Typed in by hand under their own password, which is not opened: its Ravencoin wallet is still to make.
    expect(await asks([own(evrmore)], { in: [] })).toBe(true);
    expect(await asks([own(evrmore), own(ravencoin)], { in: [] })).toBe(false);
    // Nothing is made of a key that cannot be read, and Daily's has no Ravencoin wallet.
    const [unusable] = planMagicImport({ wifs: JSON.stringify(['nonsense']) }).items;
    expect(await magicWaits(svc, [unusable], { in: [], told: '' })).toBe(false);
    const { items: daily } = planMagicImport({ 'daily.evmPrivateKey': KEY });
    wallets.splice(0, wallets.length, { ...own(evrmore), family: 'evm', kind: 'pk', address: KEY_EVM });
    expect(await magicWaits(svc, daily, { in: [], told: '' })).toBe(false);
  });

  it('reports a copy it cannot take away again as not moved, and goes on', async () => {
    const { svc } = fakeService({ wrongAddressFor: LETTER });
    svc.removeWallet.mockRejectedValue(new Error('storage'));
    const results = await runMagicImport(svc, planMagicImport(held).items);
    expect([results['words-0'], results['words-1']]).toEqual(['not-moved', 'moved']);
  });

  it('lets the next run start after one that failed', async () => {
    const { svc } = fakeService();
    const { items } = planMagicImport(held);
    svc.listWallets.mockRejectedValueOnce(new Error('storage'));
    await expect(runMagicImport(svc, items)).rejects.toThrow('storage');
    expect(Object.values(await runMagicImport(svc, items))).toEqual(['moved', 'moved', 'moved', 'moved']);
  });

  it('makes no wallet for a key it cannot read', async () => {
    const { svc } = fakeService();
    const items: MagicItem[] = [{ key: 'a', kind: 'wif', name: 'A', secret: 'nonsense', address: null }];
    const results = await runMagicImport(svc, items);
    expect(results.a).toBe('not-moved');
    expect(svc.import).not.toHaveBeenCalled();
    expect(svc.importPrivateKey).not.toHaveBeenCalled();
    expect(svc.switchWallet).not.toHaveBeenCalled();
  });
});

describe('moving them into the real wallet service', () => {
  beforeEach(() => setStorageForTests(new MemoryStorageAdapter()));
  const offline = () => ({ connect: async () => {}, isConnected: () => false, endpoint: () => 'wss://fake', close: () => {}, setPoolChain: () => {} }) as unknown as ElectrumClient;

  it('gives a wallet\'s Evrmore and Ravencoin entries one seed id, and two wallets of one name two', async () => {
    const svc = new LiveWalletService(offline());
    const { items } = planMagicImport({ mnemonics: JSON.stringify([LETTER, LEGAL]) });
    await runMagicImport(svc, items.map((i) => ({ ...i, name: 'Savings' })));
    const wallets = await svc.listWallets();
    expect(wallets.map((w) => w.name)).toEqual(['Savings', 'Savings (Ravencoin)', 'Savings', 'Savings (Ravencoin)']);
    const [evr, rvn, evr2, rvn2] = wallets.map((w) => w.seedId);
    expect(evr).toBe(await seedIdOfWords({ mnemonic: LETTER, passphrase: '' }));
    expect([rvn, rvn2]).toEqual([evr, evr2]);
    expect(evr2).not.toBe(evr);
  });

  it('has a seed id on every entry of a phrase after the first unlock of what was moved in', async () => {
    const svc = new LiveWalletService(offline());
    const { items } = planMagicImport({ mnemonics: JSON.stringify([LETTER, LEGAL]), wifs: JSON.stringify([WIF]), 'daily.evmMnemonic': ABANDON });
    await runMagicImport(svc, items);
    const app = new LiveWalletService(offline());
    expect(await app.unlock('')).toBe(true);
    await (app as unknown as { seedIds: Promise<unknown> }).seedIds;
    const wallets = (await getStorage().get<{ wallets: { kind: string; seedId?: string }[] }>('liveWallets'))!.wallets;
    const of = (words: string) => seedIdOfWords({ mnemonic: words, passphrase: '' });
    const [letter, legal, abandon] = [await of(LETTER), await of(LEGAL), await of(ABANDON)];
    const key = seedIdOfKey(parsePrivateKey(WIF).privateKey);
    // Each phrase with its Ravencoin entry, the single key with its own, and Daily's words on Base.
    expect(wallets.map((w) => w.seedId)).toEqual([letter, letter, legal, legal, key, key, abandon]);
    expect(wallets.map((w) => w.kind)).toEqual(['seed', 'seed', 'seed', 'seed', 'pk', 'pk', 'seed']);
  });

  it('makes wallets with the names and addresses Magic showed, opens the first, and a second run finds them', async () => {

    const svc = new LiveWalletService(offline());
    const other = encodeWif(new Uint8Array(32).fill(7), { ...EVRMORE_MAINNET, wif: 0xef }, false);
    const { items } = planMagicImport({
      mnemonics: JSON.stringify([LETTER]),
      wifs: JSON.stringify([WIF, other]),
      'daily.evmMnemonic': ABANDON,
      'daily.evmPrivateKey': KEY,
    });
    const results = await runMagicImport(svc, items);
    expect(items.map((i) => results[i.key])).toEqual(items.map(() => 'moved'));
    const wallets = await svc.listWallets();
    // The wallet of words and each single key have their Ravencoin wallet beside them; Daily's keys have none.
    const shown = [
      [items[0].name, items[0].address],
      ['Wallet 1 (Ravencoin)', LETTER_RAVENCOIN],
      [items[1].name, items[1].address],
      ['Keypair 1 (Ravencoin)', keyOnRavencoin(WIF)],
      [items[2].name, items[2].address],
      ['Keypair 2 (Ravencoin)', keyOnRavencoin(other)],
      ...items.slice(3).map((i) => [i.name, i.address]),
    ];
    expect(wallets.filter((w) => w.family === 'evm').map((w) => w.name)).toEqual(['Satori Daily', 'Satori Daily key']);
    expect(wallets.map((w) => [w.name, w.address])).toEqual(shown);
    expect(wallets.map((w) => w.passwordless)).toEqual(shown.map(() => true));
    expect(wallets.find((w) => w.active)?.address).toBe(evrmoreAddressOfWords(LETTER));
    // What LiveApp's start reads: wallets with no password get GO's usual demand to set one.
    expect(await svc.appPasswordRequired()).toBe(true);
    const again = await runMagicImport(new LiveWalletService(offline()), items);
    expect(items.map((i) => again[i.key])).toEqual(items.map(() => 'already'));
    expect((await svc.listWallets()).map((w) => w.address)).toEqual(shown.map(([, address]) => address));
    // Scrypt over and over, on a machine that may be busy.
  }, 120_000);

  it("makes the phrase's wallet even when a single key already has its first address", async () => {
    const svc = new LiveWalletService(offline());
    // The person brought over one key of each phrase by hand: its later addresses are not in the app.
    await svc.importPrivateKey(deriveAddress(await mnemonicToSeed(LETTER), EVRMORE_MAINNET, 0, 0, 0).wif, '', 'mainnet', 'One key');
    await svc.importPrivateKey('0x1ab42cc412b618bdea3a599e3c9bae199ebf030895b039e9db1e30dafb12b727', '', 'mainnet', 'One Base key', { family: 'evm' });
    const { items } = planMagicImport({ mnemonics: JSON.stringify([LETTER]), 'daily.evmMnemonic': ABANDON });
    expect((await svc.listWallets()).map((w) => w.address)).toEqual(items.map((i) => i.address));
    const results = await runMagicImport(svc, items);
    expect(items.map((i) => results[i.key])).toEqual(['moved', 'moved']);
    expect((await svc.listWallets()).map((w) => [w.kind, w.family])).toEqual([
      ['pk', 'utxo'],
      ['pk', 'evm'],
      ['seed', 'utxo'],
      ['seed', 'utxo'],
      ['seed', 'evm'],
    ]);
  }, 120_000);

  it('makes one wallet a chain of a phrase the old version holds twice, loses none, and says a copy spaced otherwise is already there', async () => {
    // The old version writes a phrase once: it refuses one it holds, and takes one spelling of it. This is for a list
    // that holds it twice all the same. A copy word for word is one key to the move; one spaced otherwise is a second
    // key, and the same wallet.
    const { items } = planMagicImport({
      mnemonics: JSON.stringify([LETTER, LEGAL, LETTER, ` ${LETTER.replace(' ', '  ')}\n`]),
      walletNames: JSON.stringify({ [LETTER]: 'Savings', [LEGAL]: 'Spending' }),
    });
    expect(items.map((i) => [i.key, i.name])).toEqual([
      ['words-0', 'Savings'],
      ['words-1', 'Spending'],
      ['words-3', 'Wallet 4'],
    ]);
    const results = await runMagicImport(new LiveWalletService(offline()), items);
    expect(items.map((i) => results[i.key])).toEqual(['moved', 'moved', 'already']);
    expect(magicIsOver(items, results, [])).toBe(true);
    const later = new LiveWalletService(offline());
    const wallets = await later.listWallets();
    expect(wallets.map((w) => [w.name, w.address])).toEqual([
      ['Savings', LETTER_EVRMORE],
      ['Savings (Ravencoin)', LETTER_RAVENCOIN],
      ['Spending', evrmoreAddressOfWords(LEGAL)],
      ['Spending (Ravencoin)', await onRavencoin(LEGAL)],
    ]);
    for (const wallet of wallets) {
      await later.switchWallet(wallet.id);
      expect(await later.unlock('')).toBe(true);
      expect(later.getAddress()).toBe(wallet.address);
    }
  }, 120_000);

  /** A store that writes what [spoil] leaves of the wallets, as a failing disk or a fault of ours would. */
  class Spoiled extends MemoryStorageAdapter {
    constructor(private readonly spoil: (vaults: { vault: unknown }[]) => void) {
      super();
    }
    async set(key: string, value: unknown) {
      const copy = structuredClone(value);
      if (key === 'liveWallets') this.spoil((copy as { wallets: { vault: unknown }[] }).wallets);
      await super.set(key, copy);
    }
  }

  it('does not say moved when the wallet on the disk does not open to the key', async () => {
    // Listed with the right address, and its sealed words are not what was sealed.
    setStorageForTests(new Spoiled((all) => all.forEach((w) => ((w.vault as { ciphertext: string }).ciphertext = 'A'.repeat(44)))));
    const svc = new LiveWalletService(offline());
    const { items } = planMagicImport({ mnemonics: JSON.stringify([LETTER]), wifs: JSON.stringify([WIF]) });
    const results = await runMagicImport(svc, items);
    expect(items.map((i) => results[i.key])).toEqual(['not-moved', 'not-moved']);
    expect(await svc.listWallets()).toEqual([]);
  }, 120_000);

  it('does not say moved when the stored wallet opens to another key', async () => {
    // Listed with the right address, and what is sealed under it is another phrase.
    const other = await createVault(LEGAL, '');
    setStorageForTests(new Spoiled((all) => all.forEach((w) => (w.vault = other))));
    const svc = new LiveWalletService(offline());
    const { items } = planMagicImport({ mnemonics: JSON.stringify([LETTER]) });
    expect((await runMagicImport(svc, items))['words-0']).toBe('not-moved');
    expect(await svc.listWallets()).toEqual([]);
    expect(svc.isUnlocked()).toBe(false);
  }, 120_000);

  it('does not say moved when the wallet could not be put under the app password', async () => {
    let full = false;
    const store = new Spoiled((all) => {
      if (full && all.some((w) => isVaultRecordV2(w.vault as never))) throw new Error('no space left');
    });
    setStorageForTests(store);
    const svc = new LiveWalletService(offline());
    await svc.import(LEGAL, 'its own password', 'mainnet', 'Mine');
    expect(await svc.setAppPassword('the app password')).toBe(true);
    full = true;
    const { items } = planMagicImport({ wifs: JSON.stringify([WIF]) });
    const results = await runMagicImport(svc, items);
    expect(results['wif-0']).toBe('not-moved');
    // No copy of the key is left that opens without the password.
    expect((await svc.listWallets()).map((w) => w.name)).toEqual(['Mine']);
  }, 120_000);

  it('keeps the one wallet of a single key whose stored record opens to something that is no key, and makes no second', async () => {
    const other = await createVault(LEGAL, '');
    setStorageForTests(new Spoiled((all) => all.forEach((w) => (w.vault = other))));
    const svc = new LiveWalletService(offline());
    const { items } = planMagicImport({ wifs: JSON.stringify([WIF]) });
    expect(await runMagicImport(svc, items)).toEqual({ 'wif-0': 'not-moved' });
    const kept = (await svc.listWallets()).map((w) => [w.id, w.address]);
    expect(kept).toEqual([[expect.any(String), items[0].address]]);
    const later = new LiveWalletService(offline());
    expect(await runMagicImport(later, items)).toEqual({ 'wif-0': 'not-moved' });
    expect((await later.listWallets()).map((w) => [w.id, w.address])).toEqual(kept);
  }, 120_000);

  /** The next [times] looks at the list fail, from the moment the words' wallet on [network] is saved. */
  function looksFailAfterImport(svc: LiveWalletService, network: string, times: number) {
    const real = svc.import.bind(svc);
    const list = vi.spyOn(svc, 'listWallets');
    vi.spyOn(svc, 'import').mockImplementation(async (...args) => {
      await real(...args);
      if (args[2] === network) for (let i = 0; i < times; i++) list.mockRejectedValueOnce(new Error('storage'));
    });
  }
  /** LETTER's two wallets, each once. */
  const lettersTwo = [evrmoreAddressOfWords(LETTER), LETTER_RAVENCOIN];
  const addresses = async (svc: LiveWalletService) => (await svc.listWallets()).map((w) => w.address);

  it.each([
    ['Evrmore', 'mainnet'],
    ['Ravencoin', 'ravencoin-mainnet'],
  ])('keeps the %s wallet it made when one look at the list fails just after, and says what is so', async (_chain, network) => {
    const svc = new LiveWalletService(offline());
    const { items } = planMagicImport({ mnemonics: JSON.stringify([LETTER]) });
    looksFailAfterImport(svc, network, 1);
    expect(await runMagicImport(svc, items)).toEqual({ 'words-0': 'moved' });
    const later = new LiveWalletService(offline());
    expect(await addresses(later)).toEqual(lettersTwo);
    expect(await runMagicImport(later, items)).toEqual({ 'words-0': 'already' });
    expect(await addresses(later)).toEqual(lettersTwo);
  }, 120_000);

  it('takes nothing away when it cannot look at the wallet it made: the next open checks it', async () => {
    const svc = new LiveWalletService(offline());
    const { items } = planMagicImport({ mnemonics: JSON.stringify([LETTER]) });
    looksFailAfterImport(svc, 'mainnet', 2);
    expect(await runMagicImport(svc, items)).toEqual({ 'words-0': 'not-moved' });
    const later = new LiveWalletService(offline());
    expect(await addresses(later)).toEqual([lettersTwo[0]]);
    expect(await runMagicImport(later, items)).toEqual({ 'words-0': 'already' });
    expect(await addresses(later)).toEqual(lettersTwo);
  }, 120_000);

  it('makes no second wallet beside one whose unlock throws, and the next open finds it', async () => {
    const svc = new LiveWalletService(offline());
    const { items } = planMagicImport({ wifs: JSON.stringify([WIF]) });
    const both = [items[0].address, keyOnRavencoin(WIF)];
    await runMagicImport(svc, items);
    vi.spyOn(svc, 'unlock').mockRejectedValueOnce(new Error('storage'));
    expect(await runMagicImport(svc, items)).toEqual({ 'wif-0': 'not-moved' });
    expect(await addresses(svc)).toEqual(both);
    expect(await runMagicImport(svc, items)).toEqual({ 'wif-0': 'already' });
    expect(await addresses(svc)).toEqual(both);
  }, 120_000);

  it.each([
    ['once: the second look passes it', 1, 'moved'],
    ['at both looks: it stays, for the next open to check', 2, 'not-moved'],
  ] as const)('takes nothing away when the unlock of the wallet it made throws %s', async (_how, times, result) => {
    const svc = new LiveWalletService(offline());
    const { items } = planMagicImport({ wifs: JSON.stringify([WIF]) });
    const both = [items[0].address, keyOnRavencoin(WIF)];
    const unlock = vi.spyOn(svc, 'unlock');
    for (let i = 0; i < times; i++) unlock.mockRejectedValueOnce(new Error('storage'));
    expect(await runMagicImport(svc, items)).toEqual({ 'wif-0': result });
    const later = new LiveWalletService(offline());
    expect(await addresses(later)).toEqual(result === 'moved' ? both : [items[0].address]);
    expect(await runMagicImport(later, items)).toEqual({ 'wif-0': 'already' });
    expect(await addresses(later)).toEqual(both);
  }, 120_000);

  it('puts a wallet it kept that way under the app password at the next open', async () => {
    const svc = new LiveWalletService(offline());
    await svc.import(LEGAL, 'its own password', 'mainnet', 'Mine');
    expect(await svc.setAppPassword('the app password')).toBe(true);
    const { items } = planMagicImport({ wifs: JSON.stringify([WIF]) });
    vi.spyOn(svc, 'unlock').mockRejectedValue(new Error('storage'));
    expect(await runMagicImport(svc, items)).toEqual({ 'wif-0': 'not-moved' });
    const later = new LiveWalletService(offline());
    expect(await later.unlockApp('the app password')).toBe(true);
    const brought = async () => (await later.listWallets()).filter((w) => w.name !== 'Mine').map((w) => [w.address, !!w.appProtected]);
    // Until then it opens with no password.
    expect(await brought()).toEqual([[items[0].address, false]]);
    expect(await runMagicImport(later, items)).toEqual({ 'wif-0': 'already' });
    expect(await brought()).toEqual([[items[0].address, true], [keyOnRavencoin(WIF), true]]);
  }, 120_000);

  it('takes nothing away when the import fails without saying whether it saved a wallet: the next open checks it', async () => {
    // The write lands and the answer to it is lost.
    let lost = false;
    class AnswerLost extends MemoryStorageAdapter {
      async set(key: string, value: unknown) {
        await super.set(key, value);
        if (key === 'liveWallets' && !lost) {
          lost = true;
          throw new Error('no answer');
        }
      }
    }
    setStorageForTests(new AnswerLost());
    const { items } = planMagicImport({ mnemonics: JSON.stringify([LETTER]) });
    expect(await runMagicImport(new LiveWalletService(offline()), items)).toEqual({ 'words-0': 'not-moved' });
    const later = new LiveWalletService(offline());
    expect(await addresses(later)).toEqual([lettersTwo[0]]);
    expect(await runMagicImport(later, items)).toEqual({ 'words-0': 'already' });
    expect(await addresses(later)).toEqual(lettersTwo);
  }, 120_000);

  it('finds that a wallet which got in is here no more when a backup file took its place, and does not make it again', async () => {
    const offered = new LiveWalletService(offline());
    await offered.import(LEGAL, '', 'mainnet', 'Other phone');
    const file = (await offered.exportBackup('file password')).text;
    setStorageForTests(new MemoryStorageAdapter());
    const svc = new LiveWalletService(offline());
    const { items } = planMagicImport({ mnemonics: JSON.stringify([LETTER]), wifs: JSON.stringify([WIF]) });
    await runMagicImport(svc, items);
    const keys = items.map((i) => i.key);
    const later = () => runMagicImport(new LiveWalletService(offline()), items, undefined, { in: keys, told: '' });
    expect(await later()).toEqual({ 'words-0': 'already', 'wif-0': 'already' });
    expect((await svc.readBackupFile(file, 'file password')).ok).toBe(true);
    expect((await svc.applyRestore('replace')).ok).toBe(true);
    const results = await later();
    expect(results).toEqual({ 'words-0': 'removed', 'wif-0': 'removed' });
    expect((await svc.listWallets()).map((w) => w.address)).toEqual([evrmoreAddressOfWords(LEGAL)]);
    // Nothing is left to do, and nothing to tell: it is what was told when it was in.
    expect(magicIsOver(items, results, [])).toBe(true);
    expect(magicTold(items, results, [])).toBe(magicTold(items, { 'words-0': 'moved', 'wif-0': 'moved' }, []));
  }, 120_000);

  it("says of words typed in by hand under their own password that they are here, not that they were opened, and makes no copy", async () => {
    const svc = new LiveWalletService(offline());
    await svc.import(LETTER, 'typed by hand', 'mainnet', 'Typed');
    const { items } = planMagicImport({ mnemonics: JSON.stringify([LETTER]) });
    const results = await runMagicImport(svc, items);
    expect(results).toEqual({ 'words-0': 'own' });
    expect((await svc.listWallets()).map((w) => [w.name, w.passwordless])).toEqual([
      ['Typed', false],
      ['Wallet 1 (Ravencoin)', true],
    ]);
    // In, like one that was opened; and the same at a later look, which opens nothing.
    expect(magicIsOver(items, results, [])).toBe(true);
    expect(magicTold(items, results, [])).toBe(magicTold(items, { 'words-0': 'already' }, []));
    expect(await runMagicImport(svc, items, undefined, { in: ['words-0'], told: '' })).toEqual({ 'words-0': 'own' });
  }, 120_000);

  it.each([
    ['Evrmore', 'mainnet', 'Wallet 1', ['New']],
    ['Ravencoin', 'ravencoin-mainnet', 'Wallet 1 (Ravencoin)', ['Wallet 1', 'New']],
  ])("leaves a wallet the person made while the %s copy was made, and takes away that copy alone", async (_chain, network, copy, left) => {
    // The move's copy on that chain does not open.
    setStorageForTests(
      new Spoiled((all) =>
        (all as { name?: string; vault: unknown }[])
          .filter((w) => w.name === copy)
          .forEach((w) => ((w.vault as { ciphertext: string }).ciphertext = 'A'.repeat(44))),
      ),
    );
    const svc = new LiveWalletService(offline());
    const real = svc.import.bind(svc);
    vi.spyOn(svc, 'import').mockImplementation(async (...args) => {
      await real(...args);
      // Words nobody else holds: taken away, they are gone.
      if (args[2] === network) await svc.create('their password', { name: 'New' });
    });
    const { items } = planMagicImport({ mnemonics: JSON.stringify([LETTER]) });
    await runMagicImport(svc, items);
    expect((await svc.listWallets()).map((w) => w.name)).toEqual(left);
  }, 120_000);

  describe('a wallet that does not open to its key gets a second one made beside it', () => {
    const APP_PW = 'the app password';
    const items = planMagicImport({ mnemonics: JSON.stringify([LETTER]) }).items;
    type Vault = Record<string, unknown>;
    type Stored = { appKey?: AppKeyRecord; wallets: { vault: Vault }[] };

    /** Changes the one wallet there as it lies on the disk. */
    async function spoil(change: (vault: Vault, store: Stored) => unknown) {
      const store = structuredClone((await getStorage().get<Stored>('liveWallets'))!);
      await change(store.wallets[0].vault, store);
      await getStorage().set('liveWallets', store);
    }
    /** LETTER's wallet, moved under the app password. */
    async function underAppPassword() {
      const svc = new LiveWalletService(offline());
      expect(await svc.setAppPassword(APP_PW)).toBe(true);
      await svc.import(LETTER, '', 'mainnet', 'Broken');
      expect(await svc.unlock('')).toBe(true);
      expect((await svc.listWallets())[0].appProtected).toBe(true);
    }
    /** The wallet in use after the run is one it made, and opens to the key, the broken one still listed. */
    async function expectSecondInUse(appPassword: boolean) {
      const later = new LiveWalletService(offline());
      const wallets = await later.listWallets();
      expect(wallets.map((w) => w.name)).toEqual(['Broken', 'Wallet 1', 'Wallet 1 (Ravencoin)']);
      const inUse = wallets.find((w) => w.active)!;
      expect([inUse.name, inUse.appProtected === true]).toEqual(['Wallet 1', appPassword]);
      if (appPassword) expect(await later.unlockApp(APP_PW)).toBe(true);
      expect(await later.unlock('')).toBe(true);
      expect(later.getAddress()).toBe(items[0].address);
    }

    it.each([
      ['whose wrapped key is refused', (v: Vault) => (v.wrappedKey = 'A'.repeat(64))],
      ['whose sealed words are refused', (v: Vault) => (v.ciphertext = 'A'.repeat(44))],
      ['with a field missing', (v: Vault) => delete v.wrappedKey],
      [
        'whose wrap opens to the wrong length',
        async (v: Vault, store: Stored) => {
          const master = new Uint8Array(await deriveMasterKey(store.appKey!, APP_PW));
          const key = await crypto.subtle.importKey('raw', master, { name: 'AES-GCM' }, false, ['encrypt']);
          const iv = new Uint8Array(12);
          v.wrapIv = bytesToBase64(iv);
          v.wrappedKey = bytesToBase64(new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new Uint8Array(16))));
        },
      ],
    ])('under the app password, one %s', async (_how, change) => {
      await underAppPassword();
      await spoil(change);
      const svc = new LiveWalletService(offline());
      expect(await svc.unlockApp(APP_PW)).toBe(true);
      expect(await runMagicImport(svc, items)).toEqual({ 'words-0': 'moved' });
      await expectSecondInUse(true);
    }, 120_000);

    it('under the app password, its record gone from the store', async () => {
      await underAppPassword();
      await spoil((_vault, store) => delete store.appKey);
      expect(await runMagicImport(new LiveWalletService(offline()), items)).toEqual({ 'words-0': 'moved' });
      await expectSecondInUse(false);
    }, 120_000);

    it.each([
      ['with a field missing', (v: Vault) => delete v.iv],
      ['whose salt is no base64', (v: Vault) => (v.salt = '!')],
    ])('with no password, its record %s', async (_how, change) => {
      await new LiveWalletService(offline()).import(LETTER, '', 'mainnet', 'Broken');
      await spoil(change);
      expect(await runMagicImport(new LiveWalletService(offline()), items)).toEqual({ 'words-0': 'moved' });
      await expectSecondInUse(false);
    }, 120_000);

    it('takes away the one it just made under the app password that does not open from the disk', async () => {
      // What is sealed under the app's key lands spoiled.
      setStorageForTests(
        new Spoiled((all) =>
          all.filter((w) => isVaultRecordV2(w.vault as never)).forEach((w) => ((w.vault as { ciphertext: string }).ciphertext = 'A'.repeat(44))),
        ),
      );
      const svc = new LiveWalletService(offline());
      expect(await svc.setAppPassword(APP_PW)).toBe(true);
      // The first look opens the copy with no password and moves it. A read that fails just after makes the
      // second look, which opens what is on the disk.
      vi.spyOn(svc, 'hasAppPassword').mockRejectedValueOnce(new Error('storage'));
      expect(await runMagicImport(svc, items)).toEqual({ 'words-0': 'not-moved' });
      expect(await svc.listWallets()).toEqual([]);
    }, 120_000);

    it('but none for want of memory while it looks at a good one, which the next run finds', async () => {
      await runMagicImport(new LiveWalletService(offline()), items);
      phone.noMemoryOnce = true;
      expect(await runMagicImport(new LiveWalletService(offline()), items)).toEqual({ 'words-0': 'not-moved' });
      expect(await addresses(new LiveWalletService(offline()))).toEqual(lettersTwo);
      expect(await runMagicImport(new LiveWalletService(offline()), items)).toEqual({ 'words-0': 'already' });
      expect(await addresses(new LiveWalletService(offline()))).toEqual(lettersTwo);
    }, 120_000);
  });

  describe('the wallet left open', () => {
    const two = () => planMagicImport({ mnemonics: JSON.stringify([LETTER]), wifs: JSON.stringify([WIF]) }).items;
    /** A later open: the person was told something and went on. */
    const note = { in: [], told: 'before' };
    const inUse = async (svc: LiveWalletService) => (await svc.listWallets()).find((w) => w.active)!;
    /** A store that refuses every write while [full] says so. */
    class Full extends MemoryStorageAdapter {
      full = false;
      async set(key: string, value: unknown) {
        if (this.full) throw new Error('no space left');
        await super.set(key, value);
      }
    }

    it("is Magic's first on a later look with no wallet in use", async () => {
      const svc = new LiveWalletService(offline());
      expect(Object.values(await runMagicImport(svc, two(), undefined, note))).toEqual(['moved', 'moved']);
      expect((await inUse(new LiveWalletService(offline()))).address).toBe(evrmoreAddressOfWords(LETTER));
    }, 120_000);

    it.each([
      ['first', 'does not open', null, async () => ({ ciphertext: 'A'.repeat(44) })],
      ['first', 'opens to another key', null, () => createVault(LEGAL, '')],
      ['later', 'does not open', note, async () => ({ ciphertext: 'A'.repeat(44) })],
      ['later', 'opens to another key', note, () => createVault(LEGAL, '')],
    ])("on a %s look is the good wallet, not one at the key's address that %s", async (_look, _how, told, spoiled) => {
      const svc = new LiveWalletService(offline());
      // The only wallet there, so the one in use.
      await svc.import(LETTER, '', 'mainnet', 'Broken');
      const store = (await getStorage().get<{ wallets: { vault: object }[] }>('liveWallets'))!;
      store.wallets[0].vault = { ...store.wallets[0].vault, ...(await spoiled()) };
      await getStorage().set('liveWallets', store);
      const { items } = planMagicImport({ mnemonics: JSON.stringify([LETTER]) });
      expect(await runMagicImport(new LiveWalletService(offline()), items, undefined, told)).toEqual({ 'words-0': 'moved' });
      const later = new LiveWalletService(offline());
      expect((await inUse(later)).name).toBe('Wallet 1');
      expect(await later.unlock('')).toBe(true);
      expect(later.getAddress()).toBe(items[0].address);
      expect((await later.listWallets()).map((w) => w.name)).toContain('Broken');
    }, 120_000);

    it('stays one that opens, though it could not be put under the app password', async () => {
      const store = new Full();
      setStorageForTests(store);
      const svc = new LiveWalletService(offline());
      await svc.import(LEGAL, 'its own password', 'mainnet', 'Mine');
      expect(await svc.setAppPassword('the app password')).toBe(true);
      // Magic's second key, already under the app password; its first, not yet, and in use.
      await svc.importPrivateKey(WIF, '', 'mainnet', 'Under it');
      expect(await svc.unlock('')).toBe(true);
      await svc.import(LETTER, '', 'mainnet', 'In use');
      store.full = true;
      // The key's Ravencoin wallet finds no room either.
      expect(await runMagicImport(svc, two(), undefined, note)).toEqual({ 'words-0': 'not-moved', 'wif-0': 'half' });
      expect((await inUse(svc)).name).toBe('In use');
    }, 120_000);

    it.each([
      ['there before it', false],
      ['that came after it', true],
    ])('is not a broken Ravencoin wallet %s, and the record kept is of the good one, by its id', async (_when, after) => {
      const svc = new LiveWalletService(offline());
      const real = svc.import.bind(svc);
      /** LETTER's Ravencoin wallet, brought in by someone else, its stored record broken. */
      const broken = async () => {
        await real(LETTER, '', 'ravencoin-mainnet', 'Broken');
        const store = (await getStorage().get<{ wallets: { name: string; vault: object }[] }>('liveWallets'))!;
        const entry = store.wallets.find((w) => w.name === 'Broken')!;
        entry.vault = { ...entry.vault, ciphertext: 'A'.repeat(44) };
        await getStorage().set('liveWallets', store);
      };
      if (!after) await broken();
      else {
        vi.spyOn(svc, 'import').mockImplementation(async (...args) => {
          await real(...args);
          if (args[2] === 'ravencoin-mainnet') await broken();
        });
      }
      const { items } = planMagicImport({ mnemonics: JSON.stringify([LETTER]) });
      await runMagicImport(svc, items, undefined, note);
      const good = (await svc.listWallets()).find((w) => w.name === 'Wallet 1 (Ravencoin)')!;
      const kept = (await getStorage().get<{ id: string; chain: string }[]>('magicUsed'))!;
      expect(kept.filter((e) => e.chain === 'ravencoin-mainnet').map((e) => e.id)).toEqual([good.id]);
      expect((await inUse(new LiveWalletService(offline()))).name).toBe('Wallet 1');
    }, 120_000);

    it('is none when a read fails on a later key, which alone is not moved, and the next open tries it again', async () => {
      class Unread extends MemoryStorageAdapter {
        once = false;
        async get<T>(key: string) {
          if (this.once && key === 'liveWallets') {
            this.once = false;
            throw new Error('storage');
          }
          return super.get<T>(key);
        }
      }
      const store = new Unread();
      setStorageForTests(store);
      const svc = new LiveWalletService(offline());
      const { items } = planMagicImport({ 'daily.evmMnemonic': ABANDON, 'daily.evmPrivateKey': KEY });
      // Daily's keys have no Ravencoin wallet: the read after the first result is the second key's.
      const results = await runMagicImport(svc, items, (key) => (store.once = key === 'daily-words'));
      expect(results).toEqual({ 'daily-words': 'moved', 'daily-key': 'not-moved' });
      expect(svc.isUnlocked()).toBe(false);
      const again = await runMagicImport(svc, items, undefined, { in: ['daily-words'], told: 'before' });
      expect(again).toEqual({ 'daily-words': 'already', 'daily-key': 'moved' });
    }, 120_000);

    it('is none when the run ends in an error', async () => {
      const svc = new LiveWalletService(offline());
      const { items } = planMagicImport({ 'daily.evmPrivateKey': KEY });
      const run = runMagicImport(svc, items, () => {
        throw new Error('at the end');
      });
      await expect(run).rejects.toThrow('at the end');
      expect(svc.isUnlocked()).toBe(false);
    }, 120_000);

    it('is none when the only wallet opens to another key and cannot be taken away', async () => {
      const other = await createVault(LEGAL, '');
      setStorageForTests(new Spoiled((all) => all.forEach((w) => (w.vault = other))));
      const svc = new LiveWalletService(offline());
      vi.spyOn(svc, 'removeWallet').mockRejectedValue(new Error('no space left'));
      const { items } = planMagicImport({ mnemonics: JSON.stringify([LETTER]) });
      expect(await runMagicImport(svc, items)).toEqual({ 'words-0': 'not-moved' });
      expect(svc.isUnlocked()).toBe(false);
    }, 120_000);

    it('tells each key that is in as in when the disk refuses every write', async () => {
      const store = new Full();
      setStorageForTests(store);
      expect(Object.values(await runMagicImport(new LiveWalletService(offline()), two()))).toEqual(['moved', 'moved']);
      store.full = true;
      expect(await runMagicImport(new LiveWalletService(offline()), two())).toEqual({ 'words-0': 'already', 'wif-0': 'already' });
    }, 120_000);
  });

  it('takes every key Magic takes: 12 to 24 words, each WIF, and a hex key', async () => {
    // The 15 and 21 words and the keys were made for this test (BIP39 publishes no vectors of those lengths);
    // every address is another library's (bip_utils).
    const phrases = [
      // 12 words
      ['letter advice cage absurd amount doctor acoustic avoid letter advice cage above', 'EWEUJKE86ckaDtogr2HMirk9hDdjGvWeqP'],
      // 15 words
      ['card electric toward exile point table bonus maid borrow subject fragile open detect describe south', 'EL5C8gr3BSLizPgcinprrGYaNAsA5smB7b'],
      // 18 words
      ['legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth useful legal will', 'EVf6sUdDHjMJEPKUymozVg4DwUxRk6mLnq'],
      // 21 words
      ['field buffalo license high dice piano robust man what retreat abuse cereal knock action young state chaos inflict thumb breeze street', 'EYZhaVizvG6eLxRDrgUemvoMBkqANCD1tt'],
      // 24 words
      ['legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth title', 'EKuAJGKZcr4TYMFk3JBQoZehEjPiH3rMBs'],
    ];
    const wifs = [
      // 0x80 compressed
      ['L5AYFETPHDmF7qUeTrkDy1R9yk1SAUAhERy57XAkQrbiCBpRGk3k', 'Ebt6zUtdBq7v9rJpJ13Gaj7ikAhaBRcq5L'],
      // 0x80 uncompressed
      ['5KkNVFUAYBUQFd7g4Dn7wqgE3Jo33ioaBNQyKCWSoxCKWNj8zdW', 'ESLkEG6U8c869q9DLY91MXvcsNqQTQNZXH'],
      // 0xEF compressed
      ['cR1r3RGcYwjU5zTvxBKMTyu5yzzR8CXc7Fc77m1s5dEmrGFPkyU7', 'ES5g7yiEUg1VnrKDjxJV78eR6NuB23YRA9'],
      // 0xEF uncompressed
      ['91ezbi1AMRpNfwnb2TNJNQPRUrX77BQpavCPQpRzN9GvQc3BRBE', 'EeS33KHPBZsmc3kfERspReDV4eqeVrT8rF'],
    ];
    const withPrefix = ['0x72386d615344444189bc3afd6c34022ecbea84579e58ccec37ac5a5082e53d23', '0xC270dD8DfF9Fbb6f219Fb6294d6114E7a600854D'];
    const bare = ['1A8711CAFBBE438DE1D6E0DCB458309C112BB0CE7563C69680F2713266296D95', '0x9d1BDE3d7a3D0B2b8345abB139D352ca13D09d50'];
    const svc = new LiveWalletService(offline());
    const first = planMagicImport({
      mnemonics: JSON.stringify(phrases.map(([words]) => words)),
      wifs: JSON.stringify(wifs.map(([wif]) => wif)),
      'daily.evmPrivateKey': withPrefix[0],
    }).items;
    const second = planMagicImport({ 'daily.evmPrivateKey': bare[0] }).items;
    for (const items of [first, second]) {
      const results = await runMagicImport(svc, items);
      expect(items.map((i) => results[i.key])).toEqual(items.map(() => 'moved'));
    }
    const copies = await Promise.all(phrases.map(([words]) => onRavencoin(words)));
    expect((await svc.listWallets()).map((w) => w.address)).toEqual([
      ...phrases.flatMap(([, address], i) => [address, copies[i]]),
      ...wifs.flatMap(([wif, address]) => [address, keyOnRavencoin(wif)]),
      ...[withPrefix, bare].map(([, address]) => address),
    ]);
    // Each opens from the disk afterwards, in a new session, to that address.
    const later = new LiveWalletService(offline());
    for (const wallet of await later.listWallets()) {
      await later.switchWallet(wallet.id);
      expect(await later.unlock('')).toBe(true);
      expect(later.getAddress()).toBe(wallet.address);
    }
  }, 300_000);

  it("leaves the person's own Base wallet on the network they chose", async () => {
    const svc = new LiveWalletService(offline());
    await svc.import(LEGAL, '', 'mainnet', 'Mine', '', { family: 'evm', evmChainKey: 'ethereum' });
    const mine = (await svc.listWallets())[0].address;
    const { items } = planMagicImport({ 'daily.evmMnemonic': ABANDON });
    const results = await runMagicImport(svc, items, undefined, { in: [], told: 'before' });
    expect(results['daily-words']).toBe('moved');
    expect((await svc.listWallets()).map((w) => [w.name, w.evmChainKey, w.active])).toEqual([
      ['Mine', 'ethereum', true],
      ['Satori Daily', expect.any(String), false],
    ]);
    // Nothing of another wallet is left open under this one's name.
    expect(svc.isUnlocked()).toBe(false);
    expect(await svc.unlock('')).toBe(true);
    expect(svc.getAddress()).toBe(mine);
  }, 120_000);

  it('still says what got in when the wallet to show cannot be switched to', async () => {
    const { svc } = fakeService();
    const items = planMagicImport(held).items;
    let full = false;
    const plain = svc.switchWallet.getMockImplementation()!;
    svc.switchWallet.mockImplementation(async (id) => {
      if (full) throw new Error('no space left');
      await plain(id);
    });
    const results = await runMagicImport(svc, items, (key) => (full = key === items[items.length - 1].key));
    expect(items.map((i) => results[i.key])).toEqual(items.map(() => 'moved'));
  });

  it("makes no wallet of its own, on either chain, for a key that is the first address of words moved before it", async () => {
    const svc = new LiveWalletService(offline());
    const first = deriveAddress(await mnemonicToSeed(LETTER), EVRMORE_MAINNET, 0, 0, 0).wif;
    const { items } = planMagicImport({ mnemonics: JSON.stringify([LETTER]), wifs: JSON.stringify([first]) });
    const results = await runMagicImport(svc, items);
    expect(items.map((i) => results[i.key])).toEqual(['moved', 'already']);
    // The key is in the words' wallet on each chain: its first address there.
    expect((await svc.listWallets()).map((w) => [w.name, w.kind, w.address])).toEqual([
      ['Wallet 1', 'seed', evrmoreAddressOfWords(LETTER)],
      ['Wallet 1 (Ravencoin)', 'seed', LETTER_RAVENCOIN],
    ]);
  }, 120_000);

  it('puts what it makes under the app password, so none of it opens without it', async () => {
    const first = new LiveWalletService(offline());
    await first.import(LEGAL, 'its own password', 'mainnet', 'Mine');
    expect(await first.setAppPassword('the app password')).toBe(true);
    // The next launch: the app password is set and not yet typed.
    const svc = new LiveWalletService(offline());
    expect(await svc.unlockApp('the app password')).toBe(true);
    const { items } = planMagicImport({ mnemonics: JSON.stringify([LETTER]), wifs: JSON.stringify([WIF]), 'daily.evmMnemonic': ABANDON });
    const results = await runMagicImport(svc, items);
    expect(items.map((i) => results[i.key])).toEqual(['moved', 'moved', 'moved']);
    const wallets = await svc.listWallets();
    expect(wallets.map((w) => [w.name, w.passwordless, w.appProtected === true])).toEqual([
      ['Mine', false, false],
      ['Wallet 1', false, true],
      ['Wallet 1 (Ravencoin)', false, true],
      ['Keypair 1', false, true],
      ['Keypair 1 (Ravencoin)', false, true],
      ['Satori Daily', false, true],
    ]);
    expect(wallets.find((w) => w.active)?.name).toBe('Wallet 1');
    expect([svc.isUnlocked(), svc.appUnlocked()]).toEqual([false, true]);
    const locked = new LiveWalletService(offline());
    for (const made of wallets.slice(1)) {
      await locked.switchWallet(made.id);
      expect(await locked.unlock('')).toBe(false);
    }
    expect(await locked.unlockApp('the app password')).toBe(true);
    expect(await locked.unlock('')).toBe(true);
    // Scrypt over and over, on a machine that may be busy.
  }, 120_000);
});

describe('asked for again, when the move is over', () => {
  beforeEach(() => setStorageForTests(new MemoryStorageAdapter()));
  const offline = () => ({ connect: async () => {}, isConnected: () => false, endpoint: () => 'wss://fake', close: () => {}, setPoolChain: () => {} }) as unknown as ElectrumClient;
  const items = () => planMagicImport({ mnemonics: JSON.stringify([LETTER, LEGAL]), wifs: JSON.stringify([WIF]) }).items;
  /** Asked for: no note, and the last word says so. */
  const again = (svc: MagicTarget) => runMagicImport(svc, items(), undefined, null, true);
  /** The wallets as the disk has them, by id. */
  const stored = async () => (await getStorage().get<{ wallets: { id: string; name: string; address: string }[] }>('liveWallets'))!.wallets;
  const inUse = async () => (await new LiveWalletService(offline()).listWallets()).find((w) => w.active)!;
  const named = async (name: string) => (await stored()).find((w) => w.name === name)!;
  const remove = async (...names: string[]) => {
    const svc = new LiveWalletService(offline());
    for (const name of names) await svc.removeWallet((await named(name)).id);
  };
  class Full extends MemoryStorageAdapter {
    /** Writes of the wallets still taken. */
    room = Infinity;
    async set(key: string, value: unknown) {
      if (key === 'liveWallets' && this.room-- <= 0) throw new Error('no space left');
      await super.set(key, value);
    }
  }

  it('makes a removed wallet and its Ravencoin one, leaves every wallet here as it was, and opens the first one brought back', async () => {
    const svc = new LiveWalletService(offline());
    await runMagicImport(svc, items());
    const before = await stored();
    await remove('Wallet 2', 'Wallet 2 (Ravencoin)');
    const kept = await stored();
    // The person is on one of their own.
    await svc.switchWallet((await named('Keypair 1')).id);
    expect(await again(new LiveWalletService(offline()))).toEqual({ 'words-0': 'already', 'words-1': 'moved', 'wif-0': 'already' });
    const after = await stored();
    expect(after.slice(0, kept.length)).toEqual(kept);
    expect(after.map((w) => w.address).sort()).toEqual(before.map((w) => w.address).sort());
    expect((await inUse()).name).toBe('Wallet 2');
  }, 120_000);

  it('keeps the person on their wallet where nothing new comes in', async () => {
    const svc = new LiveWalletService(offline());
    await runMagicImport(svc, items());
    await svc.switchWallet((await named('Keypair 1')).id);
    const before = await stored();
    await again(new LiveWalletService(offline()));
    expect(await stored()).toEqual(before);
    expect((await inUse()).name).toBe('Keypair 1');
  }, 120_000);

  it('opens a Ravencoin wallet where that is all that was missing', async () => {
    await runMagicImport(new LiveWalletService(offline()), items());
    await remove('Wallet 2 (Ravencoin)');
    await again(new LiveWalletService(offline()));
    expect((await inUse()).name).toBe('Wallet 2 (Ravencoin)');
  }, 120_000);

  it('leaves a wallet under a password of its own as it is, and makes no second one', async () => {
    const svc = new LiveWalletService(offline());
    await svc.import(LETTER, 'its own password', 'mainnet', 'Mine');
    const mine = (await stored())[0];
    expect(await again(new LiveWalletService(offline()))).toEqual({ 'words-0': 'own', 'words-1': 'moved', 'wif-0': 'moved' });
    const after = await stored();
    expect(after[0]).toEqual(mine);
    expect(after.filter((w) => w.address === items()[0].address)).toHaveLength(1);
  }, 120_000);

  it('puts what comes back under the app password', async () => {
    const svc = new LiveWalletService(offline());
    await runMagicImport(svc, items());
    expect(await svc.setAppPassword('the app password')).toBe(true);
    await svc.migratePasswordlessWallets();
    await svc.removeWallet((await named('Wallet 2')).id);
    expect(await again(svc)).toMatchObject({ 'words-1': 'moved' });
    expect((await svc.listWallets()).filter((w) => !w.appProtected)).toEqual([]);
  }, 120_000);

  // Every place the disk can stop taking writes, a kill between two of them among them.
  it('cut off at any write, leaves what was there as it was, and asked again finishes it', async () => {
    const store = new Full();
    setStorageForTests(store);
    const svc = new LiveWalletService(offline());
    await runMagicImport(svc, items());
    expect(await svc.setAppPassword('the app password')).toBe(true);
    await svc.migratePasswordlessWallets();
    const whole = (await stored()).map((w) => w.address).sort();
    await svc.removeWallet((await named('Wallet 2')).id);
    await svc.removeWallet((await named('Wallet 2 (Ravencoin)')).id);
    const start = await getStorage().get('liveWallets');
    const kept = await stored();
    for (let room = 0; ; room++) {
      store.room = Infinity;
      await getStorage().set('liveWallets', structuredClone(start));
      store.room = room;
      const cut = await again(svc).catch(() => undefined);
      const done = store.room >= 0;
      store.room = Infinity;
      expect((await stored()).filter((w) => kept.some((k) => k.id === w.id))).toEqual(kept);
      await again(svc);
      expect((await stored()).map((w) => w.address).sort(), `cut after ${room} writes`).toEqual(whole);
      expect((await svc.listWallets()).filter((w) => !w.appProtected)).toEqual([]);
      if (done) {
        expect(cut).toBeDefined();
        expect(room).toBeGreaterThan(3);
        break;
      }
    }
  }, 600_000);

  it.each([
    ['could not be looked at', (svc: ReturnType<typeof fakeService>['svc']) => svc.hasAppPassword.mockRejectedValueOnce(new Error('storage'))],
    ['could not be put under the app password', (svc: ReturnType<typeof fakeService>['svc']) => svc.hasAppPassword.mockResolvedValue(true)],
  ])('makes no second wallet beside one that %s', async (_how, make) => {
    const { svc, wallets } = fakeService();
    const one = planMagicImport({ 'daily.evmPrivateKey': KEY }).items;
    await runMagicImport(svc, one);
    svc.importPrivateKey.mockClear();
    make(svc);
    expect(await runMagicImport(svc, one, undefined, null, true)).toEqual({ 'daily-key': 'not-moved' });
    expect(svc.importPrivateKey).not.toHaveBeenCalled();
    expect(wallets).toHaveLength(1);
  });
});
