/**
 * @vitest-environment jsdom
 *
 * A start on which the phone's store refuses a read. In the Android app it ends on main.tsx's page for a screen
 * that cannot be drawn, never on a screen drawn without what was not read. The real root (main.tsx), app, store,
 * wallet service, move and NativeStorageAdapter; the phone's two stores, the old version's keys, its lock and
 * the servers are stand-ins.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import type { MagicKeysAnswer } from './platform/types';

const app = vi.hoisted(() => ({ android: true, read: vi.fn<() => Promise<MagicKeysAnswer>>() }));

vi.mock('#platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#platform-native')>()),
  get isAndroid() {
    return app.android;
  },
  get nativeMagicKeys() {
    return app.android ? { read: app.read, kept: async () => ({ status: 'kept' }), finish: async () => {} } : null;
  },
  get nativePhoneLock() {
    return app.android ? async () => 'passed' : null;
  },
}));

// Servers that hold nothing.
vi.mock('./services/chain/electrumClient', async (original) => {
  const { scriptedClient, served } = await import('./test/scriptedServer');
  return {
    ...(await original<typeof import('./services/chain/electrumClient')>()),
    createElectrumClient: () => scriptedClient(async (method, params = []) => served(method, params)),
  };
});

vi.mock('./services/prices', async (original) => (await import('./test/scriptedServer')).withNoPrices(await original<object>()));

import { PhoneStore } from './test/refusingPhone';
import { LiveWalletService } from './services/chain/liveWallet';
import { planMagicImport, runMagicImport } from './services/magicImport';
import { declineOffer } from './services/phoneLock';
import { NativeStorageAdapter, setStorageForTests } from './services/storage';

// Phrases BIP39 publishes among its test vectors.
const LETTER = 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above';
const LEGAL = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const VALUES = { mnemonics: JSON.stringify([LETTER, LEGAL]) };

type Kept = { secure: [string, string][]; plain: [string, string][] };
/** A phone as the move left it, with an app password; and one where "Not now" was said to it. */
let withPassword: Kept;
let notNow: Kept;
let secure: PhoneStore;
let plain: PhoneStore;

async function made(finish: (svc: LiveWalletService) => Promise<void>): Promise<Kept> {
  const s = new PhoneStore();
  const p = new PhoneStore();
  setStorageForTests(new NativeStorageAdapter(s, p));
  const svc = new LiveWalletService();
  await runMagicImport(svc, planMagicImport(VALUES).items);
  await finish(svc);
  svc.lockApp();
  return { secure: [...s.map], plain: [...p.map] };
}

beforeAll(async () => {
  withPassword = await made(async (svc) => {
    expect(await svc.setAppPassword('the app password')).toBe(true);
    await svc.migratePasswordlessWallets();
  });
  notNow = await made(async () => declineOffer());
}, 300_000);

function phone(kept: Kept = { secure: [], plain: [] }): void {
  secure = new PhoneStore(kept.secure);
  plain = new PhoneStore(kept.plain);
}

/** The app loaded anew on this phone, as at a launch or after "Open again": main.tsx and every module afresh. */
async function open(): Promise<void> {
  vi.resetModules();
  const storage = await import('./services/storage');
  storage.setStorageForTests(new storage.NativeStorageAdapter(secure, plain));
  document.body.innerHTML = '<div id="root"></div>';
  await act(async () => {
    await import('./main');
  });
}

/** The screen a person has in front of them. */
function seen(): string {
  const id = (name: string) => screen.queryByTestId(name) !== null;
  if (id('could-not-show')) return 'could not be shown';
  if (id('live-magic-import-failed')) return "the move's own words";
  if (id('live-onboarding')) return 'the page for new people';
  if (id('live-app-lock')) return 'app password screen';
  if (id('live-force-app-password')) return 'set an app password';
  if (id('live-lock')) return 'Wallet locked';
  if (id('live-address')) return 'home';
  return document.querySelector('.spinner.lg') ? 'spinner' : 'something else';
}

const settle = (ms = 500) => act(() => new Promise<void>((r) => setTimeout(r, ms)));

/** Comes to that screen, and stays on it. */
async function lands(on: string): Promise<void> {
  await vi.waitFor(() => expect(seen()).toBe(on), { timeout: 30_000, interval: 25 });
  await settle();
  expect(seen()).toBe(on);
}

/** Every read of the wallet record, or only those made to list the wallets. */
const everyRead = () => true;
const theList = (_key: string, stack: string) => /LiveWalletService\.listWallets\b/.test(stack);

const reload = vi.fn();
// Vitest fails a run on a window error nobody listens for, and React raises one for an error a boundary catches too.
const heard = (e: Event) => e.preventDefault();

beforeEach(() => {
  app.android = true;
  app.read.mockResolvedValue({ status: 'done' });
  vi.stubGlobal('location', { ...window.location, reload });
  window.addEventListener('error', heard);
  // React says every error it catches, or does not, on the console.
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  window.removeEventListener('error', heard);
  reload.mockReset();
  app.read.mockReset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const REFUSED = {
  settings: () => (plain.refuse = (key) => key === 'evrdemo:settings'),
  branding: () => (plain.refuse = (key) => key === 'evrdemo:branding'),
  'the wallet record': () => (secure.refuse = everyRead),
  'the list of wallets alone': () => (secure.refuse = theList),
};

describe('the Android app', () => {
  it.each([
    ['settings', 'app password screen'],
    ['branding', 'app password screen'],
    ['the wallet record', 'app password screen'],
    // "Not now" was said: its lock screen would ask for a password these wallets do not have.
    ['the list of wallets alone', 'home'],
  ] as const)('%s refused at the start: the page says nothing was deleted, and "Open again" starts as ever', async (what, then) => {
    phone(then === 'home' ? notNow : withPassword);
    REFUSED[what]();
    await open();

    await lands('could not be shown');
    expect(secure.refused + plain.refused).toBeGreaterThan(0);
    expect(document.body.textContent).toContain('Nothing was deleted.');
    expect(document.body.textContent).toContain('If this comes back every time, your recovery phrase, private key or backup file opens your wallets on another phone.');
    expect(screen.queryByRole('button', { name: 'Create new wallet' })).toBeNull();
    expect(secure.writes).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Open again' }));
    expect(reload).toHaveBeenCalledTimes(1);

    // The store answers again, and the app is loaded anew.
    secure.refuse = plain.refuse = () => false;
    await open();
    await lands(then);
  }, 120_000);

  it('a store that answers: the page for new people for a phone with no wallet, the others as they were', async () => {
    phone();
    await open();
    await lands('the page for new people');
    phone(withPassword);
    await open();
    await lands('app password screen');
    phone(notNow);
    await open();
    await lands('home');
  }, 120_000);

  it('a read refused later, at a refresh, a switch or an unlock, is met as before', async () => {
    phone(notNow);
    await open();
    await lands('home');
    const { useLiveStore } = await import('./store/liveStore');
    const state = useLiveStore.getState;
    const other = state().wallets.find((w) => w.id !== state().activeWalletId)!;

    secure.refuse = everyRead;
    await act(async () => {
      await state().loadWallets();
      await state().refresh();
      await state().switchWallet(other.id);
    });
    await lands('home');
    await act(async () => {
      state().lock();
      await state().unlock('');
    });
    await lands('Wallet locked');
    expect(secure.refused).toBeGreaterThan(0);
  }, 120_000);

  it("the move's screen keeps its own words", async () => {
    phone();
    app.read.mockResolvedValue({ status: 'found', values: VALUES, unreadable: [] });
    secure.refuse = everyRead;
    await open();
    await lands("the move's own words");
  }, 120_000);
});

describe('the iPhone and the extension', () => {
  it.each([
    ['settings', 'spinner'],
    ['branding', 'spinner'],
    ['the wallet record', 'the page for new people'],
    ['the list of wallets alone', 'app password screen'],
  ] as const)('%s refused at the start: as before', async (what, as) => {
    app.android = false;
    phone(withPassword);
    REFUSED[what]();
    // A load of settings that fails there is caught by nothing: the web view would only write it to its log.
    const theirs = process.listeners('unhandledRejection');
    process.removeAllListeners('unhandledRejection');
    process.on('unhandledRejection', () => undefined);
    try {
      await open();
      await vi.waitFor(() => expect(secure.refused + plain.refused).toBeGreaterThan(0), { timeout: 30_000 });
      await settle(2_000);
      await lands(as);
    } finally {
      process.removeAllListeners('unhandledRejection');
      for (const listener of theirs) process.on('unhandledRejection', listener);
    }
  }, 120_000);
});
