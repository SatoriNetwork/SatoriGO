/**
 * @vitest-environment jsdom
 *
 * Home's line after the move: some of the SATORI of these words is on Base, on the addresses of their
 * Evrmore keys. The real move, store, wallet service, engine and app screens, over a scripted Evrmore
 * server and the fake Base of the sweep's tests, gone the person's way. No network.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const hoisted = vi.hoisted(() => ({
  /** Script hashes with history on Evrmore, and on Ravencoin. */
  used: new Set<string>(),
  /** Script hashes whose history the Evrmore server does not give. */
  silent: new Set<string>(),
  /** The Android app as it is after "Not now": it opens by the phone's own lock. */
  phone: false,
  /** Not the Android app: there are no keys of the old app's to read (platform/native.off.ts). */
  elsewhere: false,
  usedOnRavencoin: new Set<string>(),
}));

vi.mock('../../services/chain/engine', async (original) => ({
  ...(await original<typeof import('../../services/chain/engine')>()),
  loadEvmModules: async () => await import('../../services/chain/evm'),
}));

vi.mock('../../services/chain/electrumClient', async (original) => ({
  ...(await original<typeof import('../../services/chain/electrumClient')>()),
  createElectrumClient: (_servers: unknown, options?: { chainId?: string }) => {
    let chain = options?.chainId;
    return {
      connect: async () => {},
      isConnected: () => true,
      endpoint: () => 'wss://fake',
      close: () => {},
      setPoolChain: (next: string) => {
        chain = next;
      },
      request: async (method: string, params: unknown[] = []) => {
        const used = chain === 'ravencoin-mainnet' ? hoisted.usedOnRavencoin : hoisted.used;
        if (method === 'blockchain.scripthash.get_history') {
          if (hoisted.silent.has(String(params[0]))) throw new Error('socket closed mid-request');
          return used.has(String(params[0])) ? [{ tx_hash: 'a'.repeat(64), height: 1 }] : [];
        }
        if (method === 'blockchain.scripthash.get_balance') return { confirmed: 0, unconfirmed: 0 };
        if (method === 'blockchain.scripthash.listunspent') return [];
        if (method === 'blockchain.estimatefee') return 0.0001;
        throw new Error(`unexpected ${method}`);
      },
    };
  },
}));

vi.mock('#platform-native', async (original) => ({
  ...(await original<typeof import('#platform-native')>()),
  // The read of the Evrmore addresses, which Rewards shows, is the Android app's alone (liveStore.ts).
  isAndroid: true,
  nativePhoneLock: async () => 'passed' as const,
  // Home draws its two lines about the move where the old app's keys can be read (LiveHome.tsx).
  get nativeMagicKeys() {
    return hoisted.elsewhere ? null : { read: async () => ({ status: 'none' as const }), finish: async () => {} };
  },
}));
vi.mock('../../services/phoneLock', async (original) => ({
  ...(await original<typeof import('../../services/phoneLock')>()),
  get opensByPhoneLock() {
    return hoisted.phone;
  },
  passPhoneLock: async () => true,
}));

vi.mock('../../services/prices', async (original) => ({
  ...(await original<typeof import('../../services/prices')>()),
  fetchPrices: async () => ({ changes24h: {}, fetchedAt: 0 }),
}));

import { HDKey } from '@scure/bip32';
import { mnemonicToSeedSync } from '@scure/bip39';
import { sha256 } from '@noble/hashes/sha256';
import { base58check } from '@scure/base';
import { liveService, useLiveStore } from '../../store/liveStore';
import { resetEvmProvidersForTests } from '../../store/evmBalances';
import { EVRMORE_MAINNET, RAVENCOIN_MAINNET } from '../../services/chain/chainParams';
import { publicKeyToEvmAddress } from '../../services/chain/evm';
import { addressToScript, deriveAddress, scriptToElectrumScripthash } from '../../services/chain/keys';
import { evmAddressOfWords, planMagicImport, runMagicImport } from '../../services/magicImport';
import { magicSatoriRead } from '../../services/magicUsed';
import { getStorage, MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import { SatoriChain } from '../../test/satoriChain';
import { LiveApp } from './LiveApp';
import { SatoriOnEvrmore } from './LiveSatoriSweep';
import { resetMagicSatoriLineForTests } from './MagicSatoriLine';
import { resetMagicUsedLineForTests } from './MagicUsedLine';

/** Phrases BIP39 publishes among its test vectors, never to be funded. */
const WORDS = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const OTHER_WORDS = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const APP_PASSWORD = 'one password for the whole wallet';
const WIF = base58check(sha256).encode(Uint8Array.from([0x80, ...new Uint8Array(32).fill(0x2a), 1]));
const ONE = 10n ** 18n;
const SAYS = 'Some of your SATORI is waiting on Base.See it';

const state = () => useLiveStore.getState();
const line = () => screen.queryByTestId('live-satori-on-base');
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 300))));

/** Where the Evrmore address at `change`/`index` of `words` is used, and the Base address of its key. */
function evrmore(change: 0 | 1, index: number, words = WORDS): { base: string; used(): void; silent(): void } {
  const seed = mnemonicToSeedSync(words);
  const hash = scriptToElectrumScripthash(addressToScript(deriveAddress(seed, EVRMORE_MAINNET, 0, change, index).address));
  return {
    base: publicKeyToEvmAddress(HDKey.fromMasterSeed(seed).derive(`m/44'/175'/0'/${change}/${index}`).publicKey!),
    used: () => hoisted.used.add(hash),
    silent: () => hoisted.silent.add(hash),
  };
}
const usedOnRavencoinToo = () => {
  const address = deriveAddress(mnemonicToSeedSync(WORDS), RAVENCOIN_MAINNET, 0, 0, 0).address;
  hoisted.usedOnRavencoin.add(scriptToElectrumScripthash(addressToScript(address)));
};

let base: SatoriChain;
/** Requests to Base that ask what an address can claim. */
let asks: number;
/** Base does not answer that one; or keeps its answer until this is done. */
let down: boolean;
let held: Promise<void> | null;

const kept = async () => (await getStorage().get<{ id: string; chain: string; addresses: string[]; found?: true }[]>('magicUsed')) ?? [];
const ofBase = async () => (await kept()).filter((e) => e.chain === 'base');

const says = () => vi.waitFor(() => expect(line()?.textContent).toBe(SAYS), { timeout: 30_000 });
/** Home has had its sync and its scan, the look-up its time, and there is no line. */
async function noLine(): Promise<void> {
  await synced();
  await settle();
  expect(screen.getByTestId('live-address')).toBeInTheDocument();
  expect(line()).toBeNull();
}
const synced = () =>
  act(async () => {
    await vi.waitFor(() => expect(state().lastSyncAt !== null && state().addressScan.owed === undefined && !state().addressScan.scanning).toBe(true), {
      timeout: 30_000,
    });
  });

/** The old app held these; this one is installed over it, opened, and the app password set. */
async function install(words: string[] = [WORDS], values: Record<string, string> = {}): Promise<void> {
  const items = planMagicImport({ mnemonics: JSON.stringify(words), ...values }).items;
  expect(Object.values(await runMagicImport(liveService(), items))).toEqual(items.map(() => 'moved'));
  render(<LiveApp />);
  await vi.waitFor(() => expect(state().phase).toBe('force-app-password'), { timeout: 30_000 });
  await act(async () => {
    expect((await state().completeForcedAppPassword(APP_PASSWORD)).ok).toBe(true);
    await state().finishForcedAppPassword();
  });
  expect(state().phase).toBe('ready');
}

/** The same, and "Not now" said to the app password: the wallets have none. */
async function installNotNow(before: () => Promise<void> = async () => {}, ends = 'moved'): Promise<void> {
  hoisted.phone = true;
  await before();
  const items = planMagicImport({ mnemonics: JSON.stringify([WORDS]) }).items;
  expect(Object.values(await runMagicImport(liveService(), items))).toEqual([ends]);
  render(<LiveApp />);
  await vi.waitFor(() => expect(state().phase).toBe('force-app-password'), { timeout: 30_000 });
  await act(async () => state().declineAppPassword());
}

/** The app is closed and started again. */
async function nextStart(): Promise<void> {
  cleanup();
  state().stopAutoRefresh();
  await act(async () => state().lock());
  resetMagicUsedLineForTests();
  resetMagicSatoriLineForTests();
  render(<LiveApp />);
  await act(async () => {
    expect(await state().unlockApp(APP_PASSWORD)).toBe(true);
  });
  await vi.waitFor(() => expect(state().phase).toBe('ready'), { timeout: 30_000 });
}

const toWallet = (id: string) =>
  act(async () => {
    await state().switchWallet(id);
    expect(state().phase).toBe('ready');
  });
const press = async () => void (await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'See it' }))));
const onRewards = () => vi.waitFor(() => expect(screen.getByTestId('live-rewards')).toBeInTheDocument(), { timeout: 30_000 });
const cardShown = () => vi.waitFor(() => expect(screen.getByTestId('live-sweep-found')).toBeInTheDocument(), { timeout: 30_000 });
const back = () => act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Back' })));
/** The wallet in use. */
const inUse = () => state().wallets.find((w) => w.id === state().activeWalletId)!;
const baseAccounts = () => state().wallets.filter((w) => w.family === 'evm');

beforeEach(async () => {
  setStorageForTests(new MemoryStorageAdapter());
  resetMagicUsedLineForTests();
  resetMagicSatoriLineForTests();
  resetEvmProvidersForTests();
  hoisted.used.clear();
  hoisted.silent.clear();
  hoisted.usedOnRavencoin.clear();
  hoisted.phone = false;
  hoisted.elsewhere = false;
  base = new SatoriChain();
  asks = 0;
  down = false;
  held = null;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (String(init?.body).includes('77d58e32')) {
      asks++;
      await held;
      if (down) throw new TypeError('Failed to fetch');
    }
    return base.fetch(url, init);
  });
  await state().resetLiveWallet();
});

afterEach(() => {
  cleanup();
  state().stopAutoRefresh();
  state().lock();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('who is told', () => {
  it('a moved wallet with SATORI to claim, on its Evrmore home and on the Base home of its words', async () => {
    base.owe(evrmore(0, 0).base, 5n * ONE);
    await install();
    await says();
    expect(inUse().network).toBe('mainnet');
    expect(asks).toBe(1);
    // Only public addresses are kept.
    expect(await ofBase()).toEqual([{ id: inUse().id, chain: 'base', addresses: [evmAddressOfWords(WORDS)], found: true }]);

    await act(async () => expect((await state().enableChain('evm:base', '')).ok).toBe(true));
    await says();
  }, 120_000);

  it('not another wallet beside a moved one that is told', async () => {
    base.owe(evrmore(0, 0).base, 5n * ONE);
    base.owe(evrmore(0, 0, OTHER_WORDS).base, 5n * ONE);
    await install();
    await says();
    await act(async () => state().importWallet(OTHER_WORDS, '', 'Mine'));
    await noLine();
    await act(async () => expect((await state().enableChain('evm:base', '')).ok).toBe(true));
    await settle();
    expect(line()).toBeNull();
    expect(asks).toBeGreaterThan(0);
  }, 120_000);

  it('nobody else: not a wallet added by hand, not a moved single key, and Base is not asked for them', async () => {
    base.owe(evrmore(0, 0, OTHER_WORDS).base, 5n * ONE);
    await install([], { wifs: JSON.stringify([WIF]) });
    await noLine();
    await act(async () => state().importWallet(OTHER_WORDS, '', 'Mine'));
    await noLine();
    expect(asks).toBe(0);
    expect(await ofBase()).toEqual([]);
  }, 120_000);
});

describe('where SATORI is', () => {
  it('on a change address the scan has yet to find, lying there', async () => {
    evrmore(0, 1).used();
    evrmore(1, 0).used();
    base.hold(evrmore(1, 0).base, ONE);
    await install();
    await says();
    expect(asks).toBe(1);
    await nextStart();
    await says();
    // Said at once from what was found: not asked again.
    expect(asks).toBe(1);
  }, 120_000);

  it('nowhere: no line, and not asked at the next start', async () => {
    await install();
    await noLine();
    await vi.waitFor(async () => expect(await ofBase()).toEqual([]));
    expect(asks).toBe(1);
    await nextStart();
    await noLine();
    expect(asks).toBe(1);
  }, 120_000);

  it('Base does not answer: no line now, asked again at the next start and not before', async () => {
    base.owe(evrmore(0, 0).base, 5n * ONE);
    down = true;
    await install();
    await noLine();
    // The request may be tried on more than one server: what counts is that no other follows.
    await vi.waitFor(() => expect(asks).toBeGreaterThan(0));
    await settle();
    const tried = asks;
    expect(await ofBase()).toHaveLength(1);
    down = false;
    const first = inUse().id;
    await act(async () => state().importWallet(OTHER_WORDS, '', 'Mine'));
    await toWallet(first);
    await noLine();
    expect(asks).toBe(tried);
    await nextStart();
    await toWallet(first);
    await says();
    expect(asks).toBe(tried + 1);
  }, 120_000);

  it('one address unread and the rest empty is not nothing: asked again', async () => {
    base.owe(evrmore(0, 0).base, 5n * ONE);
    base.spoil = (address) => address === evrmore(0, 0).base.toLowerCase();
    await install();
    await noLine();
    expect(await ofBase()).toHaveLength(1);
    base.spoil = () => false;
    await nextStart();
    await says();
  }, 120_000);

  it('one address unread and another with SATORI: the line', async () => {
    evrmore(0, 1).used();
    base.owe(evrmore(0, 1).base, ONE);
    base.spoil = (address) => address === evrmore(0, 0).base.toLowerCase();
    await install();
    await says();
  }, 120_000);

  it('nothing found while the scan is not whole is not nothing: asked again', async () => {
    base.owe(evrmore(0, 1).base, ONE);
    evrmore(0, 1).silent();
    await install();
    await vi.waitFor(() => expect(asks).toBe(1), { timeout: 30_000 });
    await settle();
    expect(line()).toBeNull();
    expect(await ofBase()).toHaveLength(1);
    hoisted.silent.clear();
    evrmore(0, 1).used();
    await nextStart();
    await says();
  }, 120_000);

  it('another wallet opened while Base is asked ends it quietly', async () => {
    base.owe(evrmore(0, 0).base, 5n * ONE);
    let answer = () => {};
    held = new Promise<void>((resolve) => (answer = resolve));
    await install();
    await vi.waitFor(() => expect(asks).toBe(1), { timeout: 30_000 });
    await act(async () => state().importWallet(OTHER_WORDS, '', 'Mine'));
    answer();
    await settle();
    expect((await ofBase())[0].found).toBeUndefined();
  }, 120_000);

  it('a lock while Base is asked ends it quietly, and the next start asks', async () => {
    base.owe(evrmore(0, 0).base, 5n * ONE);
    let answer = () => {};
    held = new Promise<void>((resolve) => (answer = resolve));
    await install();
    await vi.waitFor(() => expect(asks).toBe(1), { timeout: 30_000 });
    await act(async () => state().lock());
    answer();
    await settle();
    expect((await ofBase())[0].found).toBeUndefined();
    held = null;
    await nextStart();
    await says();
  }, 120_000);
});

describe('two moved wallets', () => {
  const second = () => state().wallets.find((w) => w.name === 'Wallet 2')!.id;
  const ofSecond = async () => (await ofBase()).find((e) => e.id === second());
  /** The other line's look-up, of the wallet not on screen, is over. */
  const otherAsked = (id: string) =>
    vi.waitFor(async () => expect((await kept()).filter((e) => e.id === id && e.chain === 'evrmore-mainnet' && !e.found)).toEqual([]), {
      timeout: 30_000,
    });

  it("the second used on Evrmore, no SATORI anywhere: the other line's finding is not taken for SATORI", async () => {
    evrmore(0, 0, OTHER_WORDS).used();
    await install([WORDS, OTHER_WORDS]);
    await otherAsked(second());
    expect((await ofSecond())?.found).toBeUndefined();
    await toWallet(second());
    await noLine();
  }, 120_000);

  it('the second with no history on its first addresses: the other line’s nothing does not take it off', async () => {
    base.owe(evrmore(0, 0, OTHER_WORDS).base, 5n * ONE);
    await install([WORDS, OTHER_WORDS]);
    await otherAsked(second());
    expect(await ofSecond()).toBeDefined();
  }, 120_000);

  it('the second, opened in the same run, is told; the first, come back to, is not asked again', async () => {
    base.owe(evrmore(0, 0).base, 5n * ONE);
    base.spoil = (address) => address === evrmore(0, 0).base.toLowerCase();
    base.owe(evrmore(0, 0, OTHER_WORDS).base, 5n * ONE);
    await install([WORDS, OTHER_WORDS]);
    await vi.waitFor(() => expect(asks).toBeGreaterThan(0), { timeout: 30_000 });
    await noLine();
    const first = inUse().id;
    await toWallet(second());
    await says();
    const asked = asks;
    await toWallet(first);
    await noLine();
    expect(asks).toBe(asked);
  }, 120_000);
});

describe('See it', () => {
  it('makes the Base account of these words where there is none, opens Rewards on it, and ends the line for good', async () => {
    base.owe(evrmore(0, 0).base, 5n * ONE);
    await install();
    await says();
    expect(baseAccounts()).toEqual([]);
    await press();
    await onRewards();
    expect(inUse().address).toBe(evmAddressOfWords(WORDS));
    await cardShown();
    await vi.waitFor(async () => expect(await ofBase()).toEqual([]));
    await back();
    await settle();
    expect(line()).toBeNull();
    await toWallet(state().wallets.find((w) => w.name === 'Wallet 1')!.id);
    await noLine();
  }, 120_000);

  it('opens the Base account the words have already, whatever it is called, and makes no other', async () => {
    base.owe(evrmore(0, 0).base, 5n * ONE);
    await install([WORDS], { 'daily.evmMnemonic': WORDS });
    await says();
    const daily = baseAccounts();
    expect(daily.map((w) => w.name)).toEqual(['Satori Daily']);
    await press();
    await onRewards();
    expect(inUse().id).toBe(daily[0].id);
    expect(baseAccounts()).toHaveLength(1);
  }, 120_000);

  it('never opens the Base account of other words, even one named like this wallet’s, and makes this one’s', async () => {
    base.owe(evrmore(0, 0).base, 5n * ONE);
    await install();
    await says();
    await act(async () => state().importWallet(OTHER_WORDS, '', 'Wallet 1 (EVM)', 'evm:base'));
    const other = inUse().id;
    await toWallet(state().wallets.find((w) => w.name === 'Wallet 1')!.id);
    await says();
    await press();
    await onRewards();
    expect(inUse().id).not.toBe(other);
    expect(inUse().address).toBe(evmAddressOfWords(WORDS));
    expect(baseAccounts()).toHaveLength(2);
  }, 120_000);

  it.each(['seedGroup', 'seedId'] as const)('opens the Base account of these words stored without its %s, as an older version stored it, and makes no second', async (field) => {
    base.owe(evrmore(0, 0).base, 5n * ONE);
    await install();
    await says();
    const mine = inUse().id;
    await press();
    await onRewards();
    const account = inUse().id;
    await back();
    await toWallet(mine);
    await says();
    const store = (await getStorage().get<{ wallets: { id: string; seedGroup?: string; seedId?: string }[]; rev: number }>('liveWallets'))!;
    delete store.wallets.find((w) => w.id === account)![field];
    await getStorage().set('liveWallets', { ...store, rev: store.rev + 1 });
    await act(async () => state().loadWallets());
    await press();
    await onRewards();
    expect(inUse().id).toBe(account);
    expect(baseAccounts()).toHaveLength(1);
  }, 120_000);

  it('two wallets of one name: each is given the Base account of its own words, with no renaming', async () => {
    base.owe(evrmore(0, 0).base, 5n * ONE);
    base.owe(evrmore(0, 0, OTHER_WORDS).base, 5n * ONE);
    await install([WORDS, OTHER_WORDS], { walletNames: JSON.stringify({ [WORDS]: 'Savings', [OTHER_WORDS]: 'Savings' }) });
    const [first, second] = state().wallets.filter((w) => w.name === 'Savings');
    const accounts = () => baseAccounts().map((w) => ({ id: w.id, address: w.address }));
    await says();
    expect(inUse().id).toBe(first.id);
    await press();
    await onRewards();
    expect(inUse().address).toBe(evmAddressOfWords(WORDS));
    const ofFirst = accounts();
    await back();

    await toWallet(second.id);
    await says();
    await press();
    await onRewards();
    expect(inUse().address).toBe(evmAddressOfWords(OTHER_WORDS));
    expect(accounts()).toEqual([...ofFirst, { id: inUse().id, address: evmAddressOfWords(OTHER_WORDS) }]);
    await cardShown();
  }, 180_000);

  it('after "Not now" to the app password, asks for none: the Base account has none either', async () => {
    base.owe(evrmore(0, 0).base, 5n * ONE);
    await installNotNow();
    await says();
    expect(inUse().passwordless).toBe(true);
    await press();
    await onRewards();
    expect(document.querySelector('input[type="password"]')).toBeNull();
    expect(inUse().address).toBe(evmAddressOfWords(WORDS));
    expect(inUse().passwordless).toBe(true);
    expect(state().appPasswordSet).toBe(false);
  }, 120_000);

  it('asks for the password of a wallet that has one of its own', async () => {
    base.owe(evrmore(0, 0).base, 5n * ONE);
    const own = 'a password of this wallet alone';
    await installNotNow(() => liveService().import(WORDS, own, 'mainnet', 'Mine'), 'own');
    await vi.waitFor(() => expect(state().phase).toBe('locked'), { timeout: 30_000 });
    await act(async () => expect(await state().unlock(own)).toBe(true));
    await says();
    await press();
    await vi.waitFor(() => expect(document.querySelector('input[type="password"]')).not.toBeNull(), { timeout: 30_000 });
  }, 120_000);

  it('with a password of its own and its name taken, asks for that password, and the other account is not opened', async () => {
    base.owe(evrmore(0, 0).base, 5n * ONE);
    const own = 'a password of this wallet alone';
    await installNotNow(() => liveService().import(WORDS, own, 'mainnet', 'Mine'), 'own');
    await vi.waitFor(() => expect(state().phase).toBe('locked'), { timeout: 30_000 });
    await act(async () => expect(await state().unlock(own)).toBe(true));
    const mine = inUse().id;
    await act(async () => state().importWallet(OTHER_WORDS, '', 'Mine (EVM)', 'evm:base'));
    await act(async () => {
      await state().switchWallet(mine);
      expect(await state().unlock(own)).toBe(true);
    });
    await says();
    await press();
    await vi.waitFor(() => expect(document.querySelector('input[type="password"]')).not.toBeNull(), { timeout: 30_000 });
    expect(inUse().id).toBe(mine);
  }, 120_000);

  it('asks for the password where it takes one, keeps the line when that is left, and goes on to Rewards when given', async () => {
    base.owe(evrmore(0, 0).base, 5n * ONE);
    // Scripted before the app is opened: a read of the hint it had begun on the real service could land
    // after the panel's own and leave it saying that no password is needed.
    vi.spyOn(liveService(), 'sessionKeyOpensActive').mockResolvedValue(false);
    await install();
    await says();
    await press();
    const password = () => document.querySelector<HTMLInputElement>('input[type="password"]');
    await vi.waitFor(() => expect(password()).not.toBeNull(), { timeout: 30_000 });
    await act(async () => void fireEvent.keyDown(document, { key: 'Escape' }));
    expect(password()).toBeNull();
    expect(line()?.textContent).toBe(SAYS);
    expect(await ofBase()).toHaveLength(1);

    await press();
    await vi.waitFor(() => expect(password()).not.toBeNull());
    await act(async () => void fireEvent.change(password()!, { target: { value: APP_PASSWORD } }));
    await act(async () => void fireEvent.submit(password()!.closest('form')!));
    await onRewards();
    expect(inUse().address).toBe(evmAddressOfWords(WORDS));
  }, 120_000);

  it('is gone as well when Rewards was opened another way', async () => {
    base.owe(evrmore(0, 0).base, 5n * ONE);
    await install();
    await says();
    await act(async () => expect((await state().enableChain('evm:base', '')).ok).toBe(true));
    await says();
    const claim = await vi.waitFor(() => screen.getByTestId('live-home-claim'), { timeout: 30_000 });
    await act(async () => void fireEvent.click(claim));
    await cardShown();
    await vi.waitFor(async () => expect(await ofBase()).toEqual([]));
  }, 120_000);
});

describe('SATORI that has gone from there since it was found', () => {
  it('is not told of on the Base home, and Rewards ends the line', async () => {
    base.owe(evrmore(0, 0).base, 5n * ONE);
    await install();
    await says();
    base.owe(evrmore(0, 0).base, 0n);
    await act(async () => expect((await state().enableChain('evm:base', '')).ok).toBe(true));
    await vi.waitFor(() => expect(state().satoriRewards.allotments?.unread).toBe(0), { timeout: 30_000 });
    await vi.waitFor(() => expect(line()).toBeNull());
    expect((await ofBase())[0].found).toBe(true);
    // The read is Rewards' own, so this is what its card does with it.
    render(<SatoriOnEvrmore allotments={state().satoriRewards.allotments!} onBring={() => {}} />);
    await vi.waitFor(async () => expect(await ofBase()).toEqual([]));
  }, 120_000);

  it('but what was never found stays on the record, as such a read may come before the scan', async () => {
    down = true;
    await install();
    await noLine();
    await magicSatoriRead(evmAddressOfWords(WORDS), 'empty');
    expect(await ofBase()).toHaveLength(1);
  }, 120_000);
});

describe('while an Evrmore wallet of the words still owes its scan', () => {
  const second = () => state().wallets.find((w) => w.name === 'Wallet 2')!.id;
  const notAll = (name: string) =>
    `Not all your Evrmore addresses are known yet, so some SATORI may not show here. Open "${name}" on Evrmore, let it finish syncing, then look here again.`;
  const saidOnRewards = () => screen.queryByTestId('live-sweep-card-unscanned')?.textContent;
  const found = () => screen.getByTestId('live-sweep-found').textContent;
  /** Rewards' own read of the open Base account, and its card. */
  const rewardsRead = async () => {
    await vi.waitFor(() => expect(state().satoriRewards.allotments?.unread).toBe(0), { timeout: 30_000 });
    render(<SatoriOnEvrmore allotments={state().satoriRewards.allotments!} onBring={() => {}} />);
    await settle();
  };
  /** Two moved wallets. The words of the second have a Base account of the old app's too, so Base is
   *  opened for them though their Evrmore wallet never was: only its first address is known then. On
   *  that one lies `first`; on the first change address 100 that only the scan finds. */
  const onBaseFirst = async (first: bigint) => {
    const [receive, change] = [evrmore(0, 0, OTHER_WORDS), evrmore(1, 0, OTHER_WORDS)];
    receive.used();
    change.used();
    base.hold(receive.base, first);
    base.hold(change.base, 100n * ONE);
    await install([WORDS, OTHER_WORDS], { 'daily.evmMnemonic': OTHER_WORDS });
    await act(async () => state().openWalletOnChain(baseAccounts()[0].id, 'evm:base'));
  };
  const seeRewards = async () => {
    await says();
    await press();
    await onRewards();
    await cardShown();
  };
  const openItsEvrmoreWallet = async () => {
    await settle();
    await back();
    await toWallet(second());
    await synced();
  };

  it('keeps home’s line, so that the rest is told of once the scan has found it', async () => {
    await onBaseFirst(ONE);
    await seeRewards();
    expect(found()).toBe('1 SATORI');
    await openItsEvrmoreWallet();
    await vi.waitFor(() => expect(line()?.textContent, 'home, once the scan has found the rest').toBe(SAYS), { timeout: 30_000 });
  }, 120_000);

  it('says on Rewards which wallet to open, and once the scan is whole all goes as ever', async () => {
    await onBaseFirst(ONE);
    await seeRewards();
    expect(saidOnRewards()).toBe(notAll('Wallet 2'));
    await openItsEvrmoreWallet();
    await says();
    await press();
    await onRewards();
    await vi.waitFor(() => expect(found()).toBe('101 SATORI'), { timeout: 30_000 });
    expect(saidOnRewards()).toBeUndefined();
    await vi.waitFor(async () => expect((await ofBase()).map((e) => e.id)).not.toContain(second()));
  }, 150_000);

  it('says it where nothing is found so far too', async () => {
    await onBaseFirst(0n);
    await rewardsRead();
    expect(saidOnRewards()).toBe(notAll('Wallet 2'));
    expect(screen.queryByTestId('live-sweep-found')).toBeNull();
    expect((await ofBase()).map((e) => e.id)).toContain(second());
  }, 120_000);

  it('keeps the line through a read that finds the known addresses empty', async () => {
    base.owe(evrmore(0, 0).base, 5n * ONE);
    evrmore(0, 1).used();
    evrmore(0, 1).silent();
    await install();
    await says();
    // Gone from the first address meanwhile, and the others not known.
    base.owe(evrmore(0, 0).base, 0n);
    await act(async () => expect((await state().enableChain('evm:base', '')).ok).toBe(true));
    await rewardsRead();
    expect(saidOnRewards()).toBe(notAll('Wallet 1'));
    expect(await ofBase()).toHaveLength(1);
    // On the Base home too, though the read there found nothing.
    expect(line()?.textContent).toBe(SAYS);
  }, 120_000);
});

describe('with the Ravencoin line', () => {
  it('stands above it', async () => {
    base.owe(evrmore(0, 0).base, 5n * ONE);
    usedOnRavencoinToo();
    await install();
    await says();
    const other = await vi.waitFor(() => screen.getByTestId('live-used-too'), { timeout: 30_000 });
    expect(line()!.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }, 120_000);

  it('is drawn by the Android app alone, and so is that one', async () => {
    base.owe(evrmore(0, 0).base, 5n * ONE);
    usedOnRavencoinToo();
    await install();
    await says();
    await vi.waitFor(() => screen.getByTestId('live-used-too'), { timeout: 30_000 });
    // The same wallets and the same record, in a build that is not the Android app.
    hoisted.elsewhere = true;
    await nextStart();
    await noLine();
    expect(screen.queryByTestId('live-used-too')).toBeNull();
  }, 150_000);
});
