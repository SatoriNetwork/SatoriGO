// MetaMask-style network switcher — STORE side.
//
// The lightweight multi-chain model: one wallet entry per chain, the header
// switches between them, and a chain with no wallet yet is "enabled" by deriving
// one FROM THE SAME SECRET so the recovery phrase is never retyped. These tests
// pin the four pieces the UI depends on:
//   chainsWithWallets / walletOnChain — which chains are enabled + deterministic
//     selection of the wallet to land on,
//   switchChain — swaps the active wallet, no-ops when already there,
//   enableChain — reuses the ACTIVE wallet's secret (proved by deriving the
//     expected address independently), refuses a wrong password and creates
//     nothing when it does,
//   chainsShareDerivation — the privacy fact behind the mandatory warning.
//
// The module-level LiveWalletService singleton owns a REAL Electrum client, so we
// stub a throwing WebSocket BEFORE importing the store (dynamic import) — the
// singleton then captures the fake and every fire-and-forget refresh fails closed
// (offline) instead of opening a socket. Storage is an in-memory adapter.
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  MemoryStorageAdapter,
  setStorageForTests,
  type KeyValueStorage,
} from '../services/storage';
import {
  BITCOINGOLD_MAINNET,
  EVRMORE_MAINNET,
  LITECOIN_MAINNET,
  RAVENCOIN_MAINNET,
  WOJAKCOIN_MAINNET,
  chainsShareDerivation,
} from '../services/chain/chainParams';
import {
  deriveAddress,
  mnemonicToSeed,
  parsePrivateKey,
  privateKeyToDerived,
} from '../services/chain/keys';
import type { WalletSummary } from '../services/chain/liveWallet';

// A WebSocket that refuses to connect: `new` throws, so the client's connect()
// fails fast and every watch-only read resolves offline (no network in tests).
class NoNetWebSocket {
  static readonly OPEN = 1;
  constructor() {
    throw new Error('no network in unit tests');
  }
}

// BIP39 test vectors (no passphrase) — fixed input so every derived address
// below is checkable against an independent deriveAddress() call.
const VECTOR_MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const VECTOR_MNEMONIC_2 =
  'legal winner thank year wave sausage worth useful legal winner thank yellow';
// Raw 32-byte hex key -> single-address 'pk' wallet (how Satori wallets are made).
const HEX_KEY = '0'.repeat(63) + '1';

const PW = 'password123';

type LiveStoreModule = typeof import('./liveStore');
let mod: LiveStoreModule;
let storage: KeyValueStorage;

interface StoredWallets {
  wallets: { id: string; name: string; network: string; address?: string }[];
  activeId: string;
}

const state = () => mod.useLiveStore.getState();

beforeAll(async () => {
  (globalThis as { WebSocket?: unknown }).WebSocket = NoNetWebSocket;
  mod = await import('./liveStore');
});

beforeEach(async () => {
  storage = new MemoryStorageAdapter();
  setStorageForTests(storage);
  await state().resetLiveWallet();
});

afterEach(() => {
  state().stopAutoRefresh();
});

// --- pure selectors ---------------------------------------------------------

function summary(over: Partial<WalletSummary> & { id: string; network: string }): WalletSummary {
  return {
    name: over.id,
    createdAt: 0,
    active: false,
    kind: 'seed',
    address: '',
    passwordless: false,
    family: 'utxo',
    ...over,
  };
}

describe('chainsWithWallets', () => {
  it('is empty with no wallets', () => {
    expect(mod.chainsWithWallets([])).toEqual(new Set());
  });

  it('an Evrmore wallet enables BOTH ids that name Evrmore mainnet', () => {
    // Stored entries carry the legacy id 'mainnet'; the UI chain list uses the
    // same LiveNetworkId, while other code uses the canonical ChainId. Both must
    // report the chain as enabled.
    const set = mod.chainsWithWallets([summary({ id: 'a', network: 'mainnet' })]);
    expect(set.has('mainnet')).toBe(true);
    expect(set.has('evrmore-mainnet')).toBe(true);
    expect(set.has('ravencoin-mainnet')).toBe(false);
  });

  it('a Ravencoin wallet must NOT make Evrmore look enabled', () => {
    // Ravencoin's ELECTRUM ROLE id is also 'mainnet'; only the canonical chain id
    // may leak into the set, or the switcher would hide the Evrmore "enable" CTA.
    const set = mod.chainsWithWallets([summary({ id: 'r', network: 'ravencoin-mainnet' })]);
    expect(set.has('ravencoin-mainnet')).toBe(true);
    expect(set.has('mainnet')).toBe(false);
    expect(set.has('evrmore-mainnet')).toBe(false);
  });

  it('reports every chain the user holds, and only those', () => {
    const set = mod.chainsWithWallets([
      summary({ id: 'a', network: 'mainnet' }),
      summary({ id: 'b', network: 'ravencoin-mainnet' }),
      summary({ id: 'c', network: 'litecoin-mainnet' }),
    ]);
    expect(set.has('mainnet')).toBe(true);
    expect(set.has('ravencoin-mainnet')).toBe(true);
    expect(set.has('litecoin-mainnet')).toBe(true);
    expect(set.has('bitcoingold-mainnet')).toBe(false);
    expect(set.has('wojakcoin-mainnet')).toBe(false);
  });

  it('a WojakCoin wallet is reported enabled, and only WojakCoin', () => {
    const set = mod.chainsWithWallets([summary({ id: 'w', network: 'wojakcoin-mainnet' })]);
    expect(set.has('wojakcoin-mainnet')).toBe(true);
    expect(set.has('mainnet')).toBe(false);
    expect(set.has('litecoin-mainnet')).toBe(false);
  });

  it('testnet is its own chain (never conflated with mainnet)', () => {
    const set = mod.chainsWithWallets([summary({ id: 't', network: 'testnet' })]);
    expect(set.has('testnet')).toBe(true);
    expect(set.has('evrmore-testnet')).toBe(true);
    expect(set.has('mainnet')).toBe(false);
  });
});

describe('walletOnChain', () => {
  it('returns null when the chain has no wallet', () => {
    expect(mod.walletOnChain([summary({ id: 'a', network: 'mainnet' })], 'litecoin-mainnet')).toBe(
      null,
    );
    expect(mod.walletOnChain([], 'mainnet')).toBe(null);
  });

  it('returns the only wallet on that chain when it is the active phrase\'s sibling', () => {
    const wallets = [
      summary({ id: 'a', network: 'mainnet', active: true }),
      summary({ id: 'r', name: 'a (Ravencoin)', network: 'ravencoin-mainnet' }),
    ];
    expect(mod.walletOnChain(wallets, 'ravencoin-mainnet')?.id).toBe('r');
    // An unrelated wallet there is not "the wallet for this chain": null, so
    // the switcher offers Add for the active phrase.
    expect(mod.walletOnChain([wallets[0], summary({ id: 'z', network: 'ravencoin-mainnet' })], 'ravencoin-mainnet')).toBe(null);
  });

  it('prefers the ACTIVE wallet sibling (same base name) over the first match', () => {
    const wallets = [
      summary({ id: 'e1', network: 'mainnet', name: 'Savings', active: true }),
      summary({ id: 'r1', network: 'ravencoin-mainnet', name: 'Trading (Ravencoin)' }),
      summary({ id: 'r2', network: 'ravencoin-mainnet', name: 'Savings (Ravencoin)' }),
    ];
    expect(mod.walletOnChain(wallets, 'ravencoin-mainnet')?.id).toBe('r2');
  });

  it('strips the ACTIVE wallet OWN chain tag before matching siblings', () => {
    // Active is itself a derived sibling ("Savings (Ravencoin)"); hopping on to a
    // third chain must still recognise "Savings (Litecoin)" as the same family.
    const wallets = [
      summary({ id: 'l1', network: 'litecoin-mainnet', name: 'Other (Litecoin)' }),
      summary({ id: 'l2', network: 'litecoin-mainnet', name: 'Savings (Litecoin)' }),
      summary({ id: 'r1', network: 'ravencoin-mainnet', name: 'Savings (Ravencoin)', active: true }),
    ];
    expect(mod.walletOnChain(wallets, 'litecoin-mainnet')?.id).toBe('l2');
  });

  it('a SEED wallet with no sibling on the chain gets null, never another phrase\'s wallet (X01/X02)', () => {
    // The chain-scoping rule: the switcher acts on the active
    // wallet's own recovery phrase. "Nothing alike" has no Ravencoin sibling,
    // so the switcher must offer Add for it, not jump to Alpha's wallet.
    const wallets = [
      summary({ id: 'e1', network: 'mainnet', name: 'Nothing alike', active: true }),
      summary({ id: 'r1', network: 'ravencoin-mainnet', name: 'Alpha' }),
      summary({ id: 'r2', network: 'ravencoin-mainnet', name: 'Beta' }),
    ];
    expect(mod.walletOnChain(wallets, 'ravencoin-mainnet')).toBe(null);
  });

  it("a single imported key gets its OWN wallet on the chain or null, never a phrase's nor another key's", () => {
    // Two keys made up for this test, as they stand on the two chains.
    const at = (byte: number, net: typeof EVRMORE_MAINNET) => privateKeyToDerived(new Uint8Array(32).fill(byte), net).address;
    const key = summary({ id: 'p1', network: 'mainnet', name: 'Satori key', kind: 'pk', address: at(5, EVRMORE_MAINNET), active: true });
    const phrase = summary({ id: 'r1', network: 'ravencoin-mainnet', name: 'Satori key (Ravencoin)' });
    const anothers = summary({ id: 'r2', network: 'ravencoin-mainnet', name: 'Satori key (Ravencoin)', kind: 'pk', address: at(6, RAVENCOIN_MAINNET) });
    // Its own, whatever it is called and wherever it stands.
    const own = summary({ id: 'r3', network: 'ravencoin-mainnet', name: 'Renamed', kind: 'pk', address: at(5, RAVENCOIN_MAINNET) });
    expect(mod.walletOnChain([key, phrase, anothers, own], 'ravencoin-mainnet')?.id).toBe('r3');
    // None of its own: null, so the switcher offers Add for this key.
    expect(mod.walletOnChain([key, phrase, anothers], 'ravencoin-mainnet')).toBe(null);
    expect(mod.walletOnChain([key, phrase], 'ravencoin-mainnet')).toBe(null);
  });

  it('a single key whose address was never kept keeps the old rule among single keys: its name, then the FIRST', () => {
    const wallets = [
      summary({ id: 'p1', network: 'mainnet', name: 'Satori key', kind: 'pk', active: true }),
      summary({ id: 'r1', network: 'ravencoin-mainnet', name: 'Alpha', kind: 'pk' }),
      summary({ id: 'r2', network: 'ravencoin-mainnet', name: 'Beta', kind: 'pk' }),
    ];
    expect(mod.walletOnChain(wallets, 'ravencoin-mainnet')?.id).toBe('r1');
    // ...and "first" means first in the given order, with no hidden sort.
    const reversed = [wallets[0], wallets[2], wallets[1]];
    expect(mod.walletOnChain(reversed, 'ravencoin-mainnet')?.id).toBe('r2');
    // Its own enableChain sibling still wins over "first".
    const withSibling = [wallets[0], wallets[1], summary({ id: 'r3', network: 'ravencoin-mainnet', name: 'Satori key (Ravencoin)', kind: 'pk' })];
    expect(mod.walletOnChain(withSibling, 'ravencoin-mainnet')?.id).toBe('r3');
  });

  it('a Monero wallet imported from 25 words is outside every seed group: FIRST wallet on the chain', () => {
    const words = summary({
      id: 'x1',
      network: 'xmr:mainnet',
      family: 'monero',
      name: 'Monero wallet',
      active: true,
      moneroKeySource: 'words',
    });
    const wallets = [words, summary({ id: 'a', network: 'mainnet', name: 'Alpha' }), summary({ id: 'b', network: 'mainnet', name: 'Beta' })];
    expect(mod.walletOnChain(wallets, 'mainnet')?.id).toBe('a');
    // The same wallet as a phrase-derived sibling would get null instead.
    const phrase = { ...words, moneroKeySource: 'phrase' as const };
    expect(mod.walletOnChain([phrase, wallets[1], wallets[2]], 'mainnet')).toBe(null);
  });

  it('siblings whose groups live in DIFFERENT namespaces (one added from the EVM account, one from the Evrmore wallet) are still one phrase', () => {
    // The 1.4.3 review case: "Wallet 1" (Evrmore) + "Wallet 1 (EVM)". Zcash was
    // added while the EVM account was active, so it carries the EVM group
    // (0x...); Bittensor was added from Evrmore, which backfilled its own
    // E-address as the group. Strict group compare called them different
    // phrases: on Evrmore the Zcash row offered Add (which then failed with
    // "already have a Zcash wallet"), and on Zcash the Evrmore row offered Add
    // (which created a DUPLICATE Evrmore wallet).
    const evmGroup = '0x' + 'ab'.repeat(20);
    const utxoGroup = 'eqfvlzzqxbq7zvkwz5umxhpmdxqhlhp4w3';
    const evr = summary({ id: 'evr', network: 'mainnet', name: 'Wallet 1', seedGroup: utxoGroup, createdAt: 1 });
    const evm = summary({ id: 'evm', network: 'evm', family: 'evm', name: 'Wallet 1 (EVM)', seedGroup: evmGroup, createdAt: 2 });
    const zec = summary({ id: 'zec', network: 'zec:mainnet', family: 'zcash', name: 'Wallet 1 (Zcash)', seedGroup: evmGroup, createdAt: 3 });
    const tao = summary({ id: 'tao', network: 'tao:mainnet', family: 'substrate', name: 'Wallet 1 (Bittensor)', seedGroup: utxoGroup, createdAt: 4 });
    const withActive = (id: string) => [evr, evm, zec, tao].map((w) => ({ ...w, active: w.id === id }));

    expect(mod.walletOnChain(withActive('evr'), 'zec:mainnet')?.id).toBe('zec');
    expect(mod.walletOnChain(withActive('zec'), 'mainnet')?.id).toBe('evr');
    expect(mod.walletOnChain(withActive('zec'), 'tao:mainnet')?.id).toBe('tao');
    expect(mod.walletOnChain(withActive('tao'), 'zec:mainnet')?.id).toBe('zec');
    expect(mod.walletOnChain(withActive('evm'), 'zec:mainnet')?.id).toBe('zec');
    expect(mod.walletOnChain(withActive('evm'), 'tao:mainnet')?.id).toBe('tao');
    expect(mod.walletOnChain(withActive('tao'), 'evm:base')?.id).toBe('evm');

    // Inside ONE namespace the group is still the proof: another phrase's
    // Zcash wallet that happens to share the name is never picked.
    const otherZec = summary({ id: 'zec2', network: 'zec:mainnet', family: 'zcash', name: 'Wallet 1 (Zcash)', seedGroup: '0x' + 'cd'.repeat(20), createdAt: 5 });
    expect(mod.walletOnChain([...withActive('evm'), otherZec], 'zec:mainnet')?.id).toBe('zec');
    expect(mod.walletOnChain([{ ...evm, active: true, seedGroup: '0x' + 'cd'.repeat(20) }, zec, tao], 'zec:mainnet')).toBe(null);
  });

  it('siblings are joined by a shared seedGroup even after one was renamed', () => {
    // "My XMR" was "Wallet 1 (Monero)" once; the group id (backfilled onto the
    // source by Add Monero) still says they are one phrase, both ways.
    const source = summary({ id: 'w1', network: 'mainnet', name: 'Wallet 1', seedGroup: 'eaddr', createdAt: 1 });
    const xmr = summary({ id: 'x1', network: 'xmr:mainnet', family: 'monero', name: 'My XMR', seedGroup: 'eaddr', createdAt: 2 });
    const other = summary({ id: 'w2', network: 'mainnet', name: 'Wallet 2', createdAt: 0 });
    expect(mod.walletOnChain([other, { ...source, active: true }, xmr], 'xmr:mainnet')?.id).toBe('x1');
    expect(mod.walletOnChain([other, source, { ...xmr, active: true }], 'mainnet')?.id).toBe('w1');
    // ...and the renamed sibling still finds the group's name-tagged Ravencoin
    // wallet (made before the group existed, so it carries no seedGroup).
    const rvn = summary({ id: 'r1', network: 'ravencoin-mainnet', name: 'Wallet 1 (Ravencoin)', createdAt: 3 });
    expect(mod.walletOnChain([rvn, source, { ...xmr, active: true }], 'ravencoin-mainnet')?.id).toBe('r1');
    // Wallet 2 has none of this: Add, not a jump into Wallet 1's group.
    expect(mod.walletOnChain([{ ...other, active: true }, source, xmr, rvn], 'xmr:mainnet')).toBe(null);
    expect(mod.walletOnChain([{ ...other, active: true }, source, xmr, rvn], 'ravencoin-mainnet')).toBe(null);
  });

  it('belongsToSeedGroup: a phrase wallet yes, an imported key and a 25-word Monero import no', () => {
    expect(mod.belongsToSeedGroup(summary({ id: 'a', network: 'mainnet' }))).toBe(true);
    expect(mod.belongsToSeedGroup(summary({ id: 'a', network: 'mainnet', kind: 'pk' }))).toBe(false);
    expect(mod.belongsToSeedGroup({ kind: 'seed', moneroKeySource: 'phrase' })).toBe(true);
    expect(mod.belongsToSeedGroup({ kind: 'seed', moneroKeySource: 'words' })).toBe(false);
  });

  it('is deterministic: repeated calls on identical input agree', () => {
    const wallets = [
      summary({ id: 'e1', network: 'mainnet', name: 'Savings', active: true }),
      summary({ id: 'r1', network: 'ravencoin-mainnet', name: 'Savings (Ravencoin)' }),
      summary({ id: 'r2', network: 'ravencoin-mainnet', name: 'Savings (Ravencoin)' }),
    ];
    const picks = [0, 1, 2, 3].map(() => mod.walletOnChain(wallets, 'ravencoin-mainnet')?.id);
    expect(new Set(picks)).toEqual(new Set(['r1']));
  });

  it('works with no active wallet in the list at all', () => {
    const wallets = [summary({ id: 'r1', network: 'ravencoin-mainnet', name: 'Solo' })];
    expect(mod.walletOnChain(wallets, 'ravencoin-mainnet')?.id).toBe('r1');
  });
});

// --- switchChain ------------------------------------------------------------

describe('wallet family (EVM engine seam, family absent = utxo)', () => {
  // An EVM account is ONE address across every EVM chain and has no UTXO
  // `network`. networkFor() maps ANY unknown id to Evrmore mainnet, so without a
  // family-first guard an EVM wallet would masquerade as an Evrmore wallet in
  // every chain-scoped helper. These pin that it never reaches the UTXO registry.
  const evm = () => summary({ id: 'evm-1', network: '', family: 'evm', address: '0x' + '1'.repeat(40) });

  it('an EVM wallet enables NO utxo chain (not even Evrmore via the networkFor default)', () => {
    expect(mod.chainsWithWallets([evm()]).size).toBe(0);
    const set = mod.chainsWithWallets([evm(), summary({ id: 'r', network: 'ravencoin-mainnet' })]);
    expect(set.has('ravencoin-mainnet')).toBe(true);
    expect(set.has('mainnet')).toBe(false);
    expect(set.has('evrmore-mainnet')).toBe(false);
  });

  it('walletsOnChain never lists an EVM wallet on a utxo chain', () => {
    const wallets = [evm(), summary({ id: 'a', network: 'mainnet' })];
    expect(mod.walletsOnChain(wallets, 'mainnet').map((w) => w.id)).toEqual(['a']);
    expect(mod.walletsOnChain(wallets, 'evrmore-mainnet').map((w) => w.id)).toEqual(['a']);
    expect(mod.walletsOnChain([evm()], 'mainnet')).toEqual([]);
  });

  it('walletOnChain from an ACTIVE EVM seed account lands only on ITS phrase\'s UTXO sibling', () => {
    const wallets = [
      summary({ ...evm(), name: 'Mine (EVM)', active: true }),
      summary({ id: 'x', name: 'Other (Ravencoin)', network: 'ravencoin-mainnet' }),
      summary({ id: 'y', name: 'Mine (Ravencoin)', network: 'ravencoin-mainnet' }),
    ];
    expect(mod.walletOnChain(wallets, 'ravencoin-mainnet')?.id).toBe('y');
    // No sibling of this phrase there: null (the switcher offers Add), never
    // another phrase's wallet, and never the EVM account itself.
    expect(mod.walletOnChain([wallets[0], wallets[1]], 'ravencoin-mainnet')).toBe(null);
    expect(mod.walletOnChain([summary({ ...evm(), active: true })], 'mainnet')).toBe(null);
  });

  it('a summary WITHOUT family is utxo: existing wallets behave exactly as before', () => {
    const legacy = { ...summary({ id: 'l', network: 'mainnet' }) } as Partial<WalletSummary>;
    delete legacy.family;
    const set = mod.chainsWithWallets([legacy as WalletSummary]);
    expect(set.has('mainnet')).toBe(true);
    expect(mod.walletsOnChain([legacy as WalletSummary], 'mainnet')).toHaveLength(1);
  });
});

describe('switchChain', () => {
  it('switches the active wallet to the one on the requested chain', async () => {
    await state().importWallet(VECTOR_MNEMONIC, PW, 'Main', 'mainnet');
    await state().loadWallets();
    const evrId = state().activeWalletId;
    await state().importWallet(VECTOR_MNEMONIC, PW, 'Main (Ravencoin)', 'ravencoin-mainnet');
    await state().loadWallets();
    expect(mod.activeChainId()).toBe('ravencoin-mainnet');

    await state().switchChain('mainnet');

    expect(state().activeWalletId).toBe(evrId);
    expect(mod.activeChainId()).toBe('mainnet');
    // Switching a wallet always lands LOCKED (the service clears the secret).
    expect(state().phase).toBe('locked');
  });

  it('is a NO-OP when that chain is already active', async () => {
    await state().importWallet(VECTOR_MNEMONIC, PW, 'Main', 'mainnet');
    await state().loadWallets();
    const before = { id: state().activeWalletId, phase: state().phase, address: state().address };

    await state().switchChain('mainnet');
    // ...including via the canonical alias of the very same chain.
    await state().switchChain('evrmore-mainnet');

    expect(state().activeWalletId).toBe(before.id);
    // A real switch would have wiped these; an unchanged unlocked wallet proves
    // nothing happened.
    expect(state().phase).toBe(before.phase);
    expect(state().address).toBe(before.address);
  });

  it('is a NO-OP for a chain with no wallet yet (enableChain handles that)', async () => {
    await state().importWallet(VECTOR_MNEMONIC, PW, 'Main', 'mainnet');
    await state().loadWallets();
    const before = state().activeWalletId;

    await state().switchChain('litecoin-mainnet');

    expect(state().activeWalletId).toBe(before);
    expect(mod.activeChainId()).toBe('mainnet');
    expect(state().wallets).toHaveLength(1);
  });

  it('lands on the ACTIVE wallet sibling when the chain holds several wallets', async () => {
    await state().importWallet(VECTOR_MNEMONIC, PW, 'Alpha', 'mainnet');
    await state().importWallet(VECTOR_MNEMONIC_2, PW, 'Beta', 'mainnet');
    await state().loadWallets();
    const betaId = state().activeWalletId;
    // Derive Beta's Ravencoin sibling, then hop back to Evrmore: the sibling
    // rule must return us to Beta, not to the first Evrmore wallet (Alpha).
    expect((await state().enableChain('ravencoin-mainnet', PW)).ok).toBe(true);

    await state().switchChain('mainnet');

    expect(state().activeWalletId).toBe(betaId);
  });
});

describe('openWalletOnChain (the switcher\'s "open a wallet you already have")', () => {
  it('opens the NAMED wallet of another phrase on that chain, and creates nothing', async () => {
    await state().importWallet(VECTOR_MNEMONIC, PW, 'Alpha', 'mainnet');
    await state().importWallet(VECTOR_MNEMONIC_2, PW, 'Beta', 'ravencoin-mainnet');
    await state().loadWallets();
    const betaId = state().activeWalletId;
    const alphaId = state().wallets.find((w) => w.name === 'Alpha')!.id;
    await state().switchWallet(alphaId);
    // Alpha's phrase has no Ravencoin wallet: the plain switch stays put.
    await state().switchChain('ravencoin-mainnet');
    expect(state().activeWalletId).toBe(alphaId);

    await state().openWalletOnChain(betaId!, 'ravencoin-mainnet');

    expect(state().activeWalletId).toBe(betaId);
    expect(mod.activeChainId()).toBe('ravencoin-mainnet');
    expect(state().wallets).toHaveLength(2);
    // Another phrase's wallet opens LOCKED, behind its own password.
    expect(state().phase).toBe('locked');
  });

  it('is a NO-OP for a wallet that is not on that chain, and for an unknown id', async () => {
    await state().importWallet(VECTOR_MNEMONIC, PW, 'Alpha', 'mainnet');
    await state().importWallet(VECTOR_MNEMONIC_2, PW, 'Beta', 'ravencoin-mainnet');
    await state().loadWallets();
    const betaId = state().activeWalletId;
    const alphaId = state().wallets.find((w) => w.name === 'Alpha')!.id;

    // Alpha is an Evrmore wallet: asking for it "on Ravencoin" must not switch.
    await state().openWalletOnChain(alphaId, 'ravencoin-mainnet');
    await state().openWalletOnChain('no-such-wallet', 'ravencoin-mainnet');
    await state().openWalletOnChain(alphaId, 'litecoin-mainnet');

    expect(state().activeWalletId).toBe(betaId);
    expect(state().wallets).toHaveLength(2);
  });
});

// --- enableChain ------------------------------------------------------------

describe('enableChain', () => {
  it('derives the new chain wallet FROM THE ACTIVE SEED (not a fresh one)', async () => {
    await state().importWallet(VECTOR_MNEMONIC, PW, 'Main', 'mainnet');
    await state().loadWallets();

    const res = await state().enableChain('litecoin-mainnet', PW);
    expect(res).toEqual({ ok: true });

    const wallets = state().wallets;
    expect(wallets).toHaveLength(2);
    const ltc = wallets.find((w) => w.network === 'litecoin-mainnet')!;
    // THE PROOF: the address equals what deriveAddress gives for the SAME
    // mnemonic on the TARGET chain's params. A freshly generated seed could not
    // produce this value.
    const seed = await mnemonicToSeed(VECTOR_MNEMONIC);
    expect(ltc.address).toBe(deriveAddress(seed, LITECOIN_MAINNET, 0, 0, 0).address);
    expect(ltc.address.startsWith('ltc1')).toBe(true); // BIP84/native segwit path
    // ...and the same phrase is what the new wallet reveals.
    expect(await state().revealMnemonic(PW)).toBe(VECTOR_MNEMONIC);

    // The derived wallet becomes the active one, on the target chain, named after
    // its source wallet.
    expect(ltc.active).toBe(true);
    expect(ltc.name).toBe('Main (Litecoin)');
    expect(ltc.kind).toBe('seed');
    expect(mod.activeChainId()).toBe('litecoin-mainnet');
    expect(state().address).toBe(ltc.address);
    expect(state().phase).toBe('ready');
  });

  it('reuses the seed across the LINKED pair too (same key, different version byte)', async () => {
    await state().importWallet(VECTOR_MNEMONIC, PW, 'Main', 'mainnet');
    await state().loadWallets();
    const evr = state().wallets[0].address;

    expect((await state().enableChain('ravencoin-mainnet', PW)).ok).toBe(true);

    const seed = await mnemonicToSeed(VECTOR_MNEMONIC);
    const rvn = state().wallets.find((w) => w.network === 'ravencoin-mainnet')!;
    expect(rvn.address).toBe(deriveAddress(seed, RAVENCOIN_MAINNET, 0, 0, 0).address);
    expect(evr.startsWith('E')).toBe(true);
    expect(rvn.address.startsWith('R')).toBe(true);
    // Same hash160, different version byte — precisely what the privacy sentence
    // chainsShareDerivation gates on is warning the user about.
    expect(chainsShareDerivation('mainnet', 'ravencoin-mainnet')).toBe(true);
  });

  it('rejects a WRONG password with ok:false and creates NOTHING', async () => {
    await state().importWallet(VECTOR_MNEMONIC, PW, 'Main', 'mainnet');
    await state().loadWallets();

    const res = await state().enableChain('ravencoin-mainnet', 'not-my-password');

    expect(res.ok).toBe(false);
    expect(res.error).toBeTruthy();
    expect(state().wallets).toHaveLength(1);
    // Nothing persisted either — not just nothing in memory.
    const stored = (await storage.get<StoredWallets>('liveWallets'))!;
    expect(stored.wallets).toHaveLength(1);
    expect(stored.wallets[0].network).toBe('mainnet');
    // The active wallet/chain is untouched.
    expect(mod.activeChainId()).toBe('mainnet');
    expect(state().phase).toBe('ready');
  });

  it('works for a PASSWORDLESS wallet with the empty password, staying passwordless', async () => {
    await state().importWallet(VECTOR_MNEMONIC, '', 'Free', 'mainnet');
    await state().loadWallets();
    expect(state().wallets[0].passwordless).toBe(true);

    const res = await state().enableChain('bitcoingold-mainnet', '');
    expect(res).toEqual({ ok: true });

    const seed = await mnemonicToSeed(VECTOR_MNEMONIC);
    const btgs = state().wallets.find((w) => w.network === 'bitcoingold-mainnet')!;
    expect(btgs.address).toBe(deriveAddress(seed, BITCOINGOLD_MAINNET, 0, 0, 0).address);
    // The derived sibling inherits "no password" — it must not silently become
    // password-protected with an empty passphrase the user can never type.
    expect(btgs.passwordless).toBe(true);
    // Assert against the params, not a literal: the display name is user-facing
    // copy that can be renamed, and pinning it here just breaks on the rename.
    expect(btgs.name).toBe(`Free (${BITCOINGOLD_MAINNET.displayName})`);
  });

  it('derives a WojakCoin sibling with a LEGACY (non-bech32) address, unlike BTGS/LTC', async () => {
    await state().importWallet(VECTOR_MNEMONIC, PW, 'Main', 'mainnet');
    await state().loadWallets();

    const res = await state().enableChain('wojakcoin-mainnet', PW);
    expect(res).toEqual({ ok: true });

    const seed = await mnemonicToSeed(VECTOR_MNEMONIC);
    const wjk = state().wallets.find((w) => w.network === 'wojakcoin-mainnet')!;
    expect(wjk.address).toBe(deriveAddress(seed, WOJAKCOIN_MAINNET, 0, 0, 0).address);
    // WojakCoin never activates segwit (SegwitHeight = INT_MAX): the derived
    // receive address must be legacy 'W...', NEVER a 'wj1...' bech32 address.
    expect(wjk.address.startsWith('W')).toBe(true);
    expect(wjk.address.startsWith('wj1')).toBe(false);
    expect(wjk.name).toBe('Main (WojakCoin)');
    expect(mod.activeChainId()).toBe('wojakcoin-mainnet');
  });

  it("re-imports a kind:'pk' wallet's PRIVATE KEY (it has no recovery phrase)", async () => {
    await state().importPrivateKeyWallet(HEX_KEY, PW, 'Satori key', 'mainnet');
    await state().loadWallets();
    expect(state().wallets[0].kind).toBe('pk');

    const res = await state().enableChain('ravencoin-mainnet', PW);
    expect(res).toEqual({ ok: true });

    const rvn = state().wallets.find((w) => w.network === 'ravencoin-mainnet')!;
    expect(rvn.kind).toBe('pk');
    // THE PROOF for the pk path: the SAME private key re-encoded under the target
    // chain's params (the WIF version byte differs, the key does not).
    const { privateKey, compressed } = parsePrivateKey(HEX_KEY);
    expect(rvn.address).toBe(privateKeyToDerived(privateKey, RAVENCOIN_MAINNET, compressed).address);
    expect(state().wallets[0].address).toBe(
      privateKeyToDerived(privateKey, EVRMORE_MAINNET, compressed).address,
    );
    expect(rvn.name).toBe('Satori key (Ravencoin)');
    // A pk wallet still has no recovery phrase after the hop.
    expect(await state().revealMnemonic(PW)).toBe(null);
  });

  it("rejects a wrong password on a kind:'pk' wallet too, creating nothing", async () => {
    await state().importPrivateKeyWallet(HEX_KEY, PW, 'Satori key', 'mainnet');
    await state().loadWallets();

    const res = await state().enableChain('ravencoin-mainnet', 'wrong');

    expect(res.ok).toBe(false);
    expect(state().wallets).toHaveLength(1);
    const stored = (await storage.get<StoredWallets>('liveWallets'))!;
    expect(stored.wallets).toHaveLength(1);
  });

  it('refuses to duplicate a chain that is already enabled', async () => {
    await state().importWallet(VECTOR_MNEMONIC, PW, 'Main', 'mainnet');
    await state().loadWallets();

    // Same chain as the active wallet...
    const same = await state().enableChain('mainnet', PW);
    expect(same.ok).toBe(false);
    expect(same.error).toBeTruthy();

    // ...and a chain enabled by some OTHER wallet.
    expect((await state().enableChain('ravencoin-mainnet', PW)).ok).toBe(true);
    const again = await state().enableChain('ravencoin-mainnet', PW);
    expect(again.ok).toBe(false);
    expect(state().wallets).toHaveLength(2);
  });

  it("adds and opens each phrase's OWN Ravencoin wallet when two phrases carry the same name", async () => {
    await state().importWallet(VECTOR_MNEMONIC, PW, 'Main', 'mainnet');
    await state().loadWallets();
    expect((await state().enableChain('ravencoin-mainnet', PW)).ok).toBe(true);
    await state().importWallet(VECTOR_MNEMONIC_2, PW, 'Main', 'mainnet');
    await state().loadWallets();
    const second = state().activeWalletId;
    const activeAddress = () => state().wallets.find((w) => w.id === state().activeWalletId)?.address;

    // The first phrase's "Main (Ravencoin)" pays to another key: the switch
    // stays put, and this phrase's own can be added.
    await state().switchChain('ravencoin-mainnet');
    expect(state().activeWalletId).toBe(second);
    expect((await state().enableChain('ravencoin-mainnet', PW)).ok).toBe(true);
    const own = deriveAddress(await mnemonicToSeed(VECTOR_MNEMONIC_2), RAVENCOIN_MAINNET, 0, 0, 0).address;
    expect(activeAddress()).toBe(own);

    // Both are now "Main (Ravencoin)"; each phrase still lands on its own.
    await state().switchChain('mainnet');
    expect(state().activeWalletId).toBe(second);
    await state().switchChain('ravencoin-mainnet');
    expect(activeAddress()).toBe(own);
  });

  it('fails cleanly when there is no wallet at all', async () => {
    const res = await state().enableChain('ravencoin-mainnet', PW);
    expect(res.ok).toBe(false);
    expect(res.error).toBeTruthy();
    expect(state().wallets).toHaveLength(0);
  });
});

// --- chainsShareDerivation --------------------------------------------------

describe('chainsShareDerivation', () => {
  // Every distinct chain (aliases excluded — they are the same chain).
  const CHAINS = [
    'mainnet',
    'ravencoin-mainnet',
    'bitcoingold-mainnet',
    'litecoin-mainnet',
    'wojakcoin-mainnet',
    'blockzero-mainnet',
    'evrmore-testnet',
  ] as const;
  const LINKED = new Set(['mainnet|ravencoin-mainnet', 'ravencoin-mainnet|mainnet']);

  it('is TRUE for Evrmore <-> Ravencoin (shared coin type 175 + shared bip32 bytes)', () => {
    expect(chainsShareDerivation('mainnet', 'ravencoin-mainnet')).toBe(true);
    expect(chainsShareDerivation('ravencoin-mainnet', 'mainnet')).toBe(true);
    // The canonical id names the same chain as the legacy 'mainnet' alias.
    expect(chainsShareDerivation('evrmore-mainnet', 'ravencoin-mainnet')).toBe(true);
  });

  it('is FALSE for every other pair of distinct chains', () => {
    for (const a of CHAINS) {
      for (const b of CHAINS) {
        if (a === b) continue;
        expect({ a, b, linked: chainsShareDerivation(a, b) }).toEqual({
          a,
          b,
          linked: LINKED.has(`${a}|${b}`),
        });
      }
    }
  });

  it('is reflexive — a chain always shares derivation with itself', () => {
    for (const c of CHAINS) expect(chainsShareDerivation(c, c)).toBe(true);
  });

  it('is computed from the params: equal bip32 bytes alone are NOT enough', () => {
    // Litecoin keeps the STANDARD Bitcoin bip32 version bytes, identical to
    // Evrmore's — a bip32-only implementation would wrongly report them linked.
    // The differing coin type (2 vs 175) is what makes them independent.
    expect(LITECOIN_MAINNET.bip32).toEqual(EVRMORE_MAINNET.bip32);
    expect(LITECOIN_MAINNET.coinType).not.toBe(EVRMORE_MAINNET.coinType);
    expect(chainsShareDerivation('litecoin-mainnet', 'mainnet')).toBe(false);
  });

  it('is computed from the params: equal coin type alone is NOT enough either', () => {
    // The true pair matches on BOTH axes; that is the whole predicate.
    expect(RAVENCOIN_MAINNET.coinType).toBe(EVRMORE_MAINNET.coinType);
    expect(RAVENCOIN_MAINNET.bip32).toEqual(EVRMORE_MAINNET.bip32);
    // Bitcoin Gold differs on both (18888, non-standard 0x0488B21F/0x0488ADE5).
    expect(BITCOINGOLD_MAINNET.coinType).not.toBe(EVRMORE_MAINNET.coinType);
    expect(BITCOINGOLD_MAINNET.bip32).not.toEqual(EVRMORE_MAINNET.bip32);
    expect(chainsShareDerivation('bitcoingold-mainnet', 'mainnet')).toBe(false);
    expect(chainsShareDerivation('bitcoingold-mainnet', 'litecoin-mainnet')).toBe(false);
  });

  it('WojakCoin has its OWN coin type (20760, registered SLIP-44) and STANDARD bip32 bytes', () => {
    // WojakCoin keeps the standard bip32 bytes (like Litecoin, unlike BTGS), but a
    // distinct coin type is enough on its own to make it unlinked from everything.
    expect(WOJAKCOIN_MAINNET.bip32).toEqual(EVRMORE_MAINNET.bip32);
    expect(WOJAKCOIN_MAINNET.coinType).not.toBe(EVRMORE_MAINNET.coinType);
    expect(WOJAKCOIN_MAINNET.coinType).not.toBe(LITECOIN_MAINNET.coinType);
    expect(chainsShareDerivation('wojakcoin-mainnet', 'mainnet')).toBe(false);
    expect(chainsShareDerivation('wojakcoin-mainnet', 'litecoin-mainnet')).toBe(false);
    expect(chainsShareDerivation('wojakcoin-mainnet', 'ravencoin-mainnet')).toBe(false);
    expect(chainsShareDerivation('wojakcoin-mainnet', 'bitcoingold-mainnet')).toBe(false);
  });
});
