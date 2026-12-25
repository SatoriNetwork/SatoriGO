/**
 * @vitest-environment jsdom
 *
 * What is still under way for the wallet on screen when "Bring in the old version's wallets again" is
 * pressed. The real app, store, wallet service and move; the phone's plugin and the servers are stand-ins,
 * and a server's answer can be held back.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { MagicKeysAnswer } from './platform/types';

const hoisted = vi.hoisted(() => ({
  read: vi.fn<(again?: boolean) => Promise<MagicKeysAnswer>>(),
  /** Coins and history by script hash. */
  coins: new Map<string, number>(),
  used: new Set<string>(),
  /** Reads held back until let go, by method and script hash. */
  held: new Map<string, Promise<void>>(),
  waiting: new Set<string>(),
}));

vi.mock('#platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#platform-native')>()),
  nativeMagicKeys: { read: hoisted.read, kept: async () => ({ status: 'kept' }), finish: async () => {} },
}));

vi.mock('./services/chain/electrumClient', async (original) => {
  const { scriptedClient, seen, served } = await import('./test/scriptedServer');
  return {
    ...(await original<typeof import('./services/chain/electrumClient')>()),
    createElectrumClient: () =>
      scriptedClient(async (method, params = []) => {
        const [hash] = params as [string];
        const held = hoisted.held.get(`${method} ${hash}`);
        if (held) {
          hoisted.waiting.add(`${method} ${hash}`);
          await held;
        }
        // Here history is not what the coins say, and a script hash's coins are one number.
        if (method === 'blockchain.scripthash.get_history') return hoisted.used.has(hash) ? seen() : [];
        const value = hoisted.coins.get(hash);
        return served(method, params, value ? [{ tx_hash: 'a'.repeat(64), tx_pos: 0, height: 1, value }] : []);
      }),
  };
});

vi.mock('./services/prices', async (original) => (await import('./test/scriptedServer')).withNoPrices(await original<object>()));

import { App } from './App';
import type { MoneroWalletHost } from './services/chain/monero/scanner';
import { evrmoreAddressOfWords, planMagicImport, runMagicImport } from './services/magicImport';
import { EVRMORE_MAINNET } from './services/chain/chainParams';
import { addressToScript, deriveAddress, encodeWif, mnemonicToSeed, scriptToElectrumScripthash } from './services/chain/keys';
import { getStorage, MemoryStorageAdapter, setStorageForTests } from './services/storage';
import { loadBalanceCache } from './store/balanceCache';
import { liveService, useLiveStore } from './store/liveStore';
import { useOldVersionAgain } from './store/oldVersionAgain';

// Phrases BIP39 publishes among its test vectors, and a key made for this test.
const LETTER = 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above';
const LEGAL = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const WIF = encodeWif(new Uint8Array(32).fill(7), EVRMORE_MAINNET, true);
const VALUES = { mnemonics: JSON.stringify([LETTER, LEGAL]), wifs: JSON.stringify([WIF]) };
const A = evrmoreAddressOfWords(LETTER);
const hashOf = (address: string) => scriptToElectrumScripthash(addressToScript(address));

const state = () => useLiveStore.getState();
const wallet = async (name: string) => (await liveService().listWallets()).find((w) => w.name === name)!;
const until = (check: () => unknown) => vi.waitFor(check, { timeout: 60_000, interval: 50 });
const pause = () => act(async () => new Promise<void>((done) => setTimeout(done, 1500)));
/** How many receive addresses the disk has for a wallet. */
const counted = async (name: string) =>
  (await getStorage().get<{ wallets: { name: string; addressCount?: number }[] }>('liveWallets'))!.wallets.find((w) => w.name === name)!.addressCount ?? 1;
/** The EVR saved for an address, which is what it opens on. */
const saved = async (address: string) => (await loadBalanceCache('mainnet', address))?.rows.map((r) => [r.name, String(r.amountBase)]);

/** A read held back; the call lets it go. */
function hold(method: string, address: string) {
  let go = () => {};
  const key = `${method} ${hashOf(address)}`;
  hoisted.held.set(key, new Promise<void>((done) => (go = done)));
  return {
    reached: () => until(() => expect(hoisted.waiting).toContain(key)),
    go: () => {
      hoisted.held.delete(key);
      go();
    },
  };
}

let second = '';
/** Every scan the service was asked for, as it ends. */
let scans: Promise<unknown>[] = [];

beforeEach(async () => {
  setStorageForTests(new MemoryStorageAdapter());
  hoisted.read.mockReset();
  hoisted.read.mockImplementation(async (again) => (again ? { status: 'found', values: VALUES, unreadable: [] } : { status: 'done' }));
  hoisted.held.clear();
  hoisted.waiting.clear();
  // Wallet A has 5 EVR, and a second address with history, which a scan has yet to find.
  second = deriveAddress(await mnemonicToSeed(LETTER), EVRMORE_MAINNET, 0, 0, 1).address;
  hoisted.coins = new Map([
    [hashOf(A), 500_000_000],
    [hashOf(evrmoreAddressOfWords(LEGAL)), 700_000_000],
  ]);
  hoisted.used = new Set([hashOf(A), hashOf(second)]);
  scans = [];
  const svc = liveService();
  const real = svc.discoverUsedAddresses.bind(svc);
  vi.spyOn(svc, 'discoverUsedAddresses').mockImplementation((options) => {
    const run = real(options);
    scans.push(run.catch(() => undefined));
    return run;
  });
});

afterEach(async () => {
  cleanup();
  state().stopAutoRefresh();
  await act(async () => state().lock());
  useLiveStore.setState(useLiveStore.getInitialState(), true);
  // A test that failed in the middle of the move leaves the move asked for: the next would start on it.
  useOldVersionAgain.setState({ asked: false });
  vi.restoreAllMocks();
});

/** The old version's wallets moved, an app password set, the app open on A. */
async function installed(): Promise<void> {
  await runMagicImport(liveService(), planMagicImport(VALUES).items);
  render(<App />);
  await until(() => expect(state().phase).toBe('force-app-password'));
  await act(async () => {
    expect((await state().completeForcedAppPassword('the app password')).ok).toBe(true);
    await state().finishForcedAppPassword();
  });
  await until(() => expect(state().phase).toBe('ready'));
  expect(state().address).toBe(A);
}

async function remove(...names: string[]): Promise<void> {
  for (const name of names) {
    const { id } = await wallet(name);
    await act(async () => state().removeWallet(id));
  }
}

async function press(): Promise<void> {
  await act(async () => state().addWalletStart());
  await act(async () => {
    fireEvent.click(await screen.findByRole('button', { name: "Bring in the old version's wallets again" }));
  });
}

async function goOn(): Promise<void> {
  await until(() => expect(screen.getByTestId('live-magic-import-summary')).toBeInTheDocument());
  fireEvent.click(screen.getByText('Continue'));
  // Off the move the app is locked, as at a launch.
  await until(() => expect(state().phase).toBe('app-locked'));
  await act(async () => void (await state().unlockApp('the app password')));
  await until(() => expect(state().phase).toBe('ready'));
  await until(() => expect(screen.getByTestId('live-address')).toBeInTheDocument());
}

/** Lets `then` happen in the middle of the move, as it is about to make the first wallet. */
function midMove(then: () => Promise<void>): void {
  const svc = liveService();
  const real = svc.import.bind(svc);
  vi.spyOn(svc, 'import').mockImplementationOnce(async (...args) => {
    await then();
    await real(...args);
  });
}

/** What the store holds of a wallet. */
const onScreen = () => ({ address: state().address, addresses: state().addresses, assets: state().assets, scan: state().addressScan });
const NOTHING = { address: '', addresses: [], assets: [], scan: { scanning: false, scanned: 0, result: null, error: null } };

/** A, opened again, is as its own: its two addresses, its balance, nothing of another's. Its look was cut
 *  short, so what was read of it until then is not saved for the next open. */
async function aIsItsOwn(): Promise<void> {
  expect(await counted('Wallet 1')).toBe(2);
  expect(await saved(A)).toBeUndefined();
  const { id } = await wallet('Wallet 1');
  await act(async () => state().switchWallet(id));
  await until(() => expect(state().addresses.map((a) => a.address).slice(0, 2)).toEqual([A, second]));
  await until(() => expect(state().assets.map((r) => String(r.amountBase))).toEqual(['500000000']));
}

describe('at the press', () => {
  it('the wallet is left before the move asks for anything: nothing of it on screen, the service locked, the app still unlocked', async () => {
    await installed();
    let answer = () => {};
    const answered = new Promise<void>((done) => (answer = done));
    const read = hoisted.read.getMockImplementation()!;
    hoisted.read.mockImplementation(async (again) => {
      if (again) await answered;
      return read(again);
    });
    await press();
    await until(() => expect(screen.getByTestId('live-magic-import-reading')).toBeInTheDocument());
    expect(onScreen()).toEqual(NOTHING);
    expect([liveService().isUnlocked(), liveService().appUnlocked()]).toEqual([false, true]);
    answer();
    await goOn();
    expect(state().address).toBe(A);
  }, 180_000);
});

describe('a scan under way at the press', () => {
  it('let go in the middle of the move, puts nothing on the screen', async () => {
    const scan = hold('blockchain.scripthash.get_history', deriveAddress(await mnemonicToSeed(LETTER), EVRMORE_MAINNET, 0, 0, 1).address);
    await installed();
    await scan.reached();
    await remove('Wallet 2', 'Wallet 2 (Ravencoin)');
    let seen: ReturnType<typeof onScreen> | undefined;
    midMove(async () => {
      scan.go();
      await Promise.all(scans);
      await pause();
      seen = onScreen();
    });
    await press();
    await goOn();
    expect(seen).toEqual(NOTHING);
    expect(await counted('Wallet 2')).toBe(1);
    await aIsItsOwn();
  }, 180_000);

  it('let go after Continue, writes nothing into the wallet opened after', async () => {
    const scan = hold('blockchain.scripthash.get_history', deriveAddress(await mnemonicToSeed(LETTER), EVRMORE_MAINNET, 0, 0, 1).address);
    await installed();
    await scan.reached();
    // A single key's Ravencoin wallet runs no scan of its own, which would take the old one's place.
    await remove('Keypair 1 (Ravencoin)');
    await press();
    await goOn();
    expect(state().activeWalletId).toBe((await wallet('Keypair 1 (Ravencoin)')).id);
    const before = onScreen();
    scan.go();
    await act(async () => void (await Promise.all(scans)));
    await pause();
    expect(state().addressScan).toEqual(NOTHING.scan);
    expect([state().address, state().addresses]).toEqual([before.address, before.addresses]);
    await aIsItsOwn();
  }, 180_000);

  it('that the unlock still owes does not start while the move is at work', async () => {
    // The open's first read is not back, so the scan it owes has not begun.
    const read = hold('blockchain.scripthash.listunspent', A);
    await installed();
    await read.reached();
    await remove('Wallet 2', 'Wallet 2 (Ravencoin)');
    expect(scans).toEqual([]);
    let started = -1;
    midMove(async () => {
      read.go();
      await pause();
      started = scans.length;
    });
    await press();
    await goOn();
    expect(started).toBe(0);
  }, 180_000);
});

describe('a Monero wallet on screen at the press', () => {
  it('one press shows the move at once, and a worker slow to close locks nothing in the middle of it', async () => {
    await installed();
    await remove('Wallet 2', 'Wallet 2 (Ravencoin)');
    // Its close saves the scan first, which takes a phone seconds.
    let closed = () => {};
    const closing = new Promise<void>((done) => (closed = done));
    const close = vi.fn(() => closing);
    useLiveStore.setState((s) => ({ monero: { ...s.monero, host: { walletId: 'monero', close } as unknown as MoneroWalletHost } }));
    let locks = -1;
    midMove(async () => {
      const locked = vi.spyOn(liveService(), 'lock');
      closed();
      await pause();
      locks = locked.mock.calls.length;
      locked.mockRestore();
    });
    await press();
    expect(document.querySelector('[data-testid^="live-magic-import"]')).not.toBeNull();
    expect(close).toHaveBeenCalled();
    await goOn();
    expect(locks).toBe(0);
    expect((await liveService().listWallets()).map((w) => w.name)).toEqual(expect.arrayContaining(['Wallet 2', 'Wallet 2 (Ravencoin)']));
  }, 180_000);
});
