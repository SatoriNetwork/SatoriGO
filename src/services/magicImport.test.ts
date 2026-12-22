// Magic's keys into the wallet (magicImport.ts): the address worked out from each key on its own, what
// becomes a wallet, and the run that makes and checks them. The last block uses the real wallet service
// (real scrypt) so the check is against the wallet's own derivation, not a stand-in.

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./chain/engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./chain/engine')>();
  return { ...actual, loadEvmModules: async () => await import('./chain/evm') };
});

import {
  evmAddressOfKey,
  evmAddressOfWords,
  evrmoreAddressOfWif,
  evrmoreAddressOfWords,
  planMagicImport,
  runMagicImport,
  type MagicItem,
  type MagicTarget,
} from './magicImport';
import { LiveWalletService, type WalletSummary } from './chain/liveWallet';
import { encodeWif } from './chain/keys';
import { EVRMORE_MAINNET } from './chain/chainParams';
import { MemoryStorageAdapter, setStorageForTests } from './storage';
import type { ElectrumClient } from './chain/electrumTypes';

// Magic's own vectors: its test/daily/evm_key_test.dart, and magic/test/sweep_wallet.py (the Evrmore
// words, change chain index 61, where it found coins). Publicly known, never to be funded.
const ABANDON = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const ABANDON_EVM = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
const SWEEP = 'nose female guide federal access neutral visa interest minimum reunion dynamic bird';
const SWEEP_CHANGE_61 = 'EZsBjcTXSGcro7m3rBhd8M3W9JBnsvKbtd';
const LEGAL = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
/** The key "1". */
const KEY_ONE = `0x${'0'.repeat(63)}1`;
const KEY_ONE_EVM = '0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf';
const KEY_ONE_BYTES = Uint8Array.from({ length: 32 }, (_, i) => (i === 31 ? 1 : 0));
const WIF = encodeWif(KEY_ONE_BYTES, EVRMORE_MAINNET, true);
const WIF_UNCOMPRESSED = encodeWif(KEY_ONE_BYTES, EVRMORE_MAINNET, false);

describe('the address of a Magic key', () => {
  it("matches Magic's own vectors", () => {
    expect(evrmoreAddressOfWords(SWEEP, 1, 61)).toBe(SWEEP_CHANGE_61);
    expect(evmAddressOfWords(ABANDON)).toBe(ABANDON_EVM);
  });

  it('throws on what is not a key', () => {
    expect(() => evrmoreAddressOfWords('not a phrase')).toThrow();
    expect(() => evmAddressOfWords('not a phrase')).toThrow();
    expect(() => evrmoreAddressOfWif('L1111')).toThrow();
    // A sound WIF of another coin: its version byte is neither of Magic's.
    expect(() => evrmoreAddressOfWif(encodeWif(KEY_ONE_BYTES, { ...EVRMORE_MAINNET, wif: 0xb0 }, true))).toThrow('not a WIF');
    expect(() => evmAddressOfKey('0x1234')).toThrow();
  });
});

describe('what Magic held, and what each key becomes', () => {
  it('takes the words and WIFs with their names, defaulting as Magic does, then Daily', () => {
    const plan = planMagicImport({
      mnemonics: JSON.stringify([SWEEP, LEGAL]),
      wifs: JSON.stringify([WIF, WIF_UNCOMPRESSED]),
      walletNames: JSON.stringify({ [SWEEP]: 'Savings', [WIF_UNCOMPRESSED]: 'Paper key' }),
      'daily.evmMnemonic': ABANDON,
      'daily.evmAddress': ABANDON_EVM,
    });
    expect(plan.unreadable).toEqual([]);
    expect(plan.items.map((i) => [i.kind, i.name])).toEqual([
      ['words', 'Savings'],
      ['words', 'Wallet 2'],
      ['wif', 'Keypair 1'],
      ['wif', 'Paper key'],
      ['daily-words', 'Satori Daily'],
    ]);
    expect(plan.items[0].address).toBe(evrmoreAddressOfWords(SWEEP));
    expect(plan.items[4]).toMatchObject({ address: ABANDON_EVM, recorded: ABANDON_EVM });
    expect(new Set(plan.items.map((i) => i.key)).size).toBe(5);
  });

  it("leaves out Daily's bare key when it is its words' first key, and keeps it when it is another", () => {
    const abandonKey = '0x1ab42cc412b618bdea3a599e3c9bae199ebf030895b039e9db1e30dafb12b727';
    const same = planMagicImport({ 'daily.evmMnemonic': ABANDON, 'daily.evmPrivateKey': abandonKey });
    expect(same.items.map((i) => i.kind)).toEqual(['daily-words']);
    const other = planMagicImport({ 'daily.evmMnemonic': ABANDON, 'daily.evmPrivateKey': KEY_ONE, 'daily.evmAddress': KEY_ONE_EVM });
    expect(other.items.map((i) => [i.kind, i.name])).toEqual([
      ['daily-words', 'Satori Daily'],
      ['daily-key', 'Satori Daily key'],
    ]);
    // Magic's one recorded address describes neither surely when the two disagree.
    expect(other.items.every((i) => i.recorded === undefined)).toBe(true);
    // Absent from Magic is not the same as unreadable.
    expect(same.unreadable).toEqual([]);
    // Read with or without its 0x.
    const bare = planMagicImport({ 'daily.evmPrivateKey': KEY_ONE.slice(2), 'daily.evmAddress': KEY_ONE_EVM });
    expect(bare.items).toMatchObject([{ kind: 'daily-key', name: 'Satori Daily', address: KEY_ONE_EVM, recorded: KEY_ONE_EVM }]);
  });

  it("keeps Daily's words when a wallet has the same words: they are a Base account besides", () => {
    const plan = planMagicImport({ mnemonics: JSON.stringify([ABANDON]), 'daily.evmMnemonic': ABANDON, 'daily.evmAddress': ABANDON_EVM });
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

/** A wallet service that keeps only what listWallets shows. */
function fakeService(opts: { wrongAddressFor?: string; throwFor?: string } = {}) {
  let next = 0;
  const wallets: WalletSummary[] = [];
  const made = (secret: string, family: 'utxo' | 'evm', address: string, name: string) => {
    wallets.forEach((w) => (w.active = false));
    wallets.push({ id: `w${next++}`, name, family, address: secret === opts.wrongAddressFor ? 'EnotIt' : address, active: true } as WalletSummary);
    // Saved, then the call fails: half an import.
    if (secret === opts.throwFor) throw new Error('disk full');
  };
  const svc = {
    import: vi.fn(async (words: string, _pw: string, _net?: string, name?: string, _pass?: string, family?: { family?: string }) => {
      const evm = family?.family === 'evm';
      made(words, evm ? 'evm' : 'utxo', evm ? evmAddressOfWords(words) : evrmoreAddressOfWords(words), name ?? '');
    }),
    importPrivateKey: vi.fn(async (key: string, _pw: string, _net?: string, name?: string, family?: { family?: string }) => {
      const evm = family?.family === 'evm';
      made(key, evm ? 'evm' : 'utxo', evm ? evmAddressOfKey(key) : evrmoreAddressOfWif(key), name ?? '');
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
  };
  return { svc: svc as typeof svc & MagicTarget, wallets };
}

const held: Record<string, string> = {
  mnemonics: JSON.stringify([SWEEP, LEGAL]),
  wifs: JSON.stringify([WIF]),
  'daily.evmPrivateKey': KEY_ONE,
};

describe('moving them', () => {
  it('removes the copy that shows another address, or that failed, and moves the rest', async () => {
    const { svc, wallets } = fakeService({ wrongAddressFor: SWEEP, throwFor: WIF });
    const results = await runMagicImport(svc, planMagicImport(held).items);
    expect(results['words-0']).toBe('not-moved');
    expect(results['wif-0']).toBe('not-moved');
    expect(results['words-1']).toBe('moved');
    expect(results['daily-key']).toBe('moved');
    expect(wallets.map((w) => w.name)).toEqual(['Wallet 2', 'Satori Daily']);
    expect(wallets.find((w) => w.active)?.name).toBe('Wallet 2');
  });

  it('reports a copy it cannot take away again as not moved, and goes on', async () => {
    const { svc } = fakeService({ wrongAddressFor: SWEEP });
    svc.removeWallet.mockRejectedValue(new Error('storage'));
    const results = await runMagicImport(svc, planMagicImport(held).items);
    expect([results['words-0'], results['words-1']]).toEqual(['not-moved', 'moved']);
  });

  it("makes no wallet for a key it cannot read, or whose address is not Magic's record", async () => {
    const { svc } = fakeService();
    const items: MagicItem[] = [
      { key: 'a', kind: 'wif', name: 'A', secret: 'nonsense', address: null },
      { key: 'b', kind: 'daily-key', name: 'B', secret: KEY_ONE, address: KEY_ONE_EVM, recorded: ABANDON_EVM },
    ];
    const results = await runMagicImport(svc, items);
    expect([results.a, results.b]).toEqual(['not-moved', 'not-moved']);
    expect(svc.import).not.toHaveBeenCalled();
    expect(svc.importPrivateKey).not.toHaveBeenCalled();
    expect(svc.switchWallet).not.toHaveBeenCalled();
  });
});

describe('moving them into the real wallet service', () => {
  beforeEach(() => setStorageForTests(new MemoryStorageAdapter()));

  it('makes wallets with the names and addresses Magic showed, opens the first, and a second run finds them', async () => {
    const client = { connect: async () => {}, isConnected: () => false, endpoint: () => 'wss://fake', close: () => {}, setPoolChain: () => {} } as unknown as ElectrumClient;
    const svc = new LiveWalletService(client);
    const { items } = planMagicImport({
      mnemonics: JSON.stringify([SWEEP]),
      wifs: JSON.stringify([WIF, encodeWif(new Uint8Array(32).fill(7), { ...EVRMORE_MAINNET, wif: 0xef }, false)]),
      'daily.evmMnemonic': ABANDON,
      'daily.evmPrivateKey': KEY_ONE,
    });
    const results = await runMagicImport(svc, items);
    expect(items.map((i) => results[i.key])).toEqual(items.map(() => 'moved'));
    const wallets = await svc.listWallets();
    expect(wallets.map((w) => w.address)).toEqual(items.map((i) => i.address));
    expect(wallets.map((w) => w.name)).toEqual(items.map((i) => i.name));
    expect(wallets.map((w) => w.passwordless)).toEqual(items.map(() => true));
    expect(wallets.find((w) => w.active)?.address).toBe(evrmoreAddressOfWords(SWEEP));
    // What LiveApp's start reads: wallets with no password get GO's usual demand to set one.
    expect(await svc.appPasswordRequired()).toBe(true);
    const again = await runMagicImport(new LiveWalletService(client), items);
    expect(items.map((i) => again[i.key])).toEqual(items.map(() => 'already'));
  });

  it("makes both of one phrase's wallets when a Magic wallet and Daily hold the same words", async () => {
    const client = { connect: async () => {}, isConnected: () => false, endpoint: () => 'wss://fake', close: () => {}, setPoolChain: () => {} } as unknown as ElectrumClient;
    const svc = new LiveWalletService(client);
    const { items } = planMagicImport({ mnemonics: JSON.stringify([ABANDON]), 'daily.evmMnemonic': ABANDON });
    const results = await runMagicImport(svc, items);
    expect(items.map((i) => results[i.key])).toEqual(['moved', 'moved']);
    expect((await svc.listWallets()).map((w) => [w.family, w.address])).toEqual([
      ['utxo', evrmoreAddressOfWords(ABANDON)],
      ['evm', ABANDON_EVM],
    ]);
  });

  it('puts what it makes under the app password, so none of it opens without it', async () => {
    const client = { connect: async () => {}, isConnected: () => false, endpoint: () => 'wss://fake', close: () => {}, setPoolChain: () => {} } as unknown as ElectrumClient;
    const first = new LiveWalletService(client);
    await first.import(LEGAL, 'its own password', 'mainnet', 'Mine');
    expect(await first.setAppPassword('the app password')).toBe(true);
    // The next launch: the app password is set and not yet typed.
    const svc = new LiveWalletService(client);
    expect(await svc.unlockApp('the app password')).toBe(true);
    const { items } = planMagicImport({ mnemonics: JSON.stringify([SWEEP]), wifs: JSON.stringify([WIF]), 'daily.evmMnemonic': ABANDON });
    const results = await runMagicImport(svc, items);
    expect(items.map((i) => results[i.key])).toEqual(['moved', 'moved', 'moved']);
    const wallets = await svc.listWallets();
    expect(wallets.map((w) => [w.name, w.passwordless, w.appProtected === true])).toEqual([
      ['Mine', false, false],
      ['Wallet 1', false, true],
      ['Keypair 1', false, true],
      ['Satori Daily', false, true],
    ]);
    expect(wallets.find((w) => w.active)?.name).toBe('Wallet 1');
    const locked = new LiveWalletService(client);
    for (const made of wallets.slice(1)) {
      await locked.switchWallet(made.id);
      expect(await locked.unlock('')).toBe(false);
    }
    expect(await locked.unlockApp('the app password')).toBe(true);
    expect(await locked.unlock('')).toBe(true);
    // Scrypt over and over, on a machine that may be busy.
  }, 120_000);
});
