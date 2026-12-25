/**
 * @vitest-environment jsdom
 *
 * ONE PASSWORD AT A TIME, on the lock screens of the Android app, on the form that asks for the app password to
 * move the old version's wallets, and on the first screen's offer of an app password. The page draws its busy
 * state before scrypt starts (chain/scryptDrawn.ts), and takes presses from then on: none of them may start a
 * second derivation, or move the screen to another wallet while this one is being opened. The real screens over
 * the real store and wallet service; scrypt is counted, and held where a case holds it; the phone's biometric and
 * lock are the test's own.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const scrypt = vi.hoisted(() => ({
  began: 0,
  holding: false,
  release: () => {},
  held: Promise.resolve() as Promise<void>,
}));
vi.mock('@noble/hashes/scrypt', async (original) => {
  const actual = await original<typeof import('@noble/hashes/scrypt')>();
  return {
    ...actual,
    scryptAsync: async (...args: Parameters<typeof actual.scryptAsync>) => {
      scrypt.began += 1;
      if (scrypt.holding) await scrypt.held;
      return actual.scryptAsync(...args);
    },
  };
});

type Read = { value: string | null; outcome?: 'cancelled' | 'failed' | 'gone' };
const phone = vi.hoisted(() => ({
  /** What the fingerprint's read answers. */
  read: (async () => ({ value: null, outcome: 'cancelled' })) as () => Promise<Read>,
  prompts: 0,
  forgot: 0,
  /** What the phone's own lock answers. */
  lock: 'passed' as 'passed' | 'cancelled',
}));
vi.mock('#platform-native', async (original) => ({
  ...(await original<typeof import('#platform-native')>()),
  nativeHaptic: () => undefined,
  nativePhoneLock: async () => phone.lock,
  nativeBiometric: {
    kind: async () => 'fingerprint',
    save: async () => {},
    has: async () => true,
    read: async () => {
      phone.prompts += 1;
      return phone.read();
    },
    removeAll: async () => void (phone.forgot += 1),
  },
}));
vi.mock('../../services/prices', () => ({ fetchPrices: async () => ({}) }));
/** Each start of the move of the old version's wallets, as the number of scrypts begun before it. */
const moves = vi.hoisted(() => ({ startedAfter: [] as number[] }));
vi.mock('../../services/magicImport', async (original) => {
  const actual = await original<typeof import('../../services/magicImport')>();
  return {
    ...actual,
    runMagicImport: (...args: Parameters<typeof actual.runMagicImport>) => {
      moves.startedAfter.push(scrypt.began);
      return actual.runMagicImport(...args);
    },
  };
});

import { LiveAppLock } from './LiveAppLock';
import { LiveForceAppPassword } from './LiveForceAppPassword';
import { LiveLock } from './LiveLock';
import { LiveMagicImport } from './LiveMagicImport';
import { liveService, useLiveStore } from '../../store/liveStore';
import { LiveWalletService } from '../../services/chain/liveWallet';
import type { ElectrumClient } from '../../services/chain/electrumTypes';
import { forgetPhoneLock } from '../../services/phoneLock';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';

const WORDS = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const LETTER = 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above';
const APP_PW = 'one app password for all';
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

/** `app`: Walk under the app password. `pair`: Walk and Letter, each on its own password, Letter in use.
 *  `bare`: the two with no password at all, Letter in use. */
const worlds: Record<'app' | 'pair' | 'bare', unknown> = { app: null, pair: null, bare: null };
const addresses: Record<string, string> = {};

beforeAll(async () => {
  const made = new MemoryStorageAdapter();
  setStorageForTests(made);
  const svc = new LiveWalletService(offline);
  await svc.import(WORDS, 'Walk-pw', 'mainnet', 'Walk');
  addresses.Walk = svc.getAddress(0);
  await svc.setAppPassword(APP_PW);
  // Opened once with its own password, the wallet moves under the app's.
  await svc.unlock('Walk-pw');
  expect((await svc.listWallets())[0]!.appProtected).toBe(true);
  worlds.app = structuredClone(await made.get('liveWallets'));
  await made.remove('liveWallets');
  await svc.import(WORDS, 'Walk-pw', 'mainnet', 'Walk');
  await svc.import(LETTER, 'Letter-pw', 'mainnet', 'Letter');
  addresses.Letter = svc.getAddress(0);
  worlds.pair = structuredClone(await made.get('liveWallets'));
  await made.remove('liveWallets');
  await svc.import(WORDS, '', 'mainnet', 'Walk');
  await svc.import(LETTER, '', 'mainnet', 'Letter');
  worlds.bare = structuredClone(await made.get('liveWallets'));
}, 120_000);

const store = () => useLiveStore.getState();

async function boot(world: keyof typeof worlds, { offered = false } = {}) {
  const at = new MemoryStorageAdapter();
  await at.set('liveWallets', structuredClone(worlds[world]));
  // The person has the fingerprint turned on.
  await at.set('biometricUnlock', true);
  setStorageForTests(at);
  useLiveStore.setState({ phase: 'boot', wallets: [], activeWalletId: null, error: null, appUnlocked: false });
  await store().init();
  await store().loadWallets();
  // With no password at all the app offers one at a launch: here it was declined, and the app locked since,
  // unless the case is about the offer.
  if (offered) {
    expect(store().phase).toBe('force-app-password');
    scrypt.began = 0;
    return;
  }
  if (store().phase === 'force-app-password') {
    await store().declineAppPassword();
    store().lock();
    await store().loadWallets();
  }
  expect(store().phase).toBe(world === 'app' ? 'app-locked' : 'locked');
  scrypt.began = 0;
}

beforeEach(() => {
  scrypt.began = 0;
  scrypt.holding = false;
  moves.startedAfter = [];
  scrypt.held = new Promise<void>((done) => (scrypt.release = done));
  phone.read = async () => ({ value: null, outcome: 'cancelled' });
  phone.prompts = 0;
  phone.forgot = 0;
  phone.lock = 'passed';
  forgetPhoneLock();
  vi.stubGlobal('__NATIVE__', true);
  vi.stubGlobal(
    'WebSocket',
    class {
      constructor() {
        throw new Error('no network in unit tests');
      }
    },
  );
});

afterEach(() => {
  scrypt.release();
  cleanup();
  store().lock();
  store().stopAutoRefresh();
  vi.unstubAllGlobals();
  useLiveStore.setState({ phase: 'boot', wallets: [], activeWalletId: null, error: null, appUnlocked: false });
});

/** A moment for whatever a press set going to get as far as it will. */
const moment = () => act(() => new Promise<void>((done) => setTimeout(done, 100)));
const letScryptRun = () => {
  scrypt.holding = false;
  scrypt.release();
};
const type = (field: string, password: string) => fireEvent.change(screen.getByTestId(field), { target: { value: password } });
const unlockButton = () => screen.getByRole('button', { name: 'Unlock' });
const fingerprint = () => screen.getByTestId('live-biometric-unlock');

/** What is open: the wallet's name, and the address the page shows. */
async function open() {
  const wallets = await liveService().listWallets();
  return {
    phase: store().phase,
    name: wallets.find((w) => w.id === liveService().activeWalletId())?.name,
    address: store().address,
    walletOpen: liveService().isUnlocked(),
  };
}
const opened = (name: 'Walk' | 'Letter') => ({ phase: 'ready', name, address: addresses[name], walletOpen: true });

describe.each([
  ['the app lock', 'app', LiveAppLock, 'live-app-unlock', APP_PW, 'Walk'],
  ['a wallet lock', 'pair', LiveLock, 'live-unlock', 'Letter-pw', 'Letter'],
] as const)('%s, one password at a time', (_, world, Screen, field, password, name) => {
  async function shown() {
    await boot(world);
    render(<Screen />);
    // The screen asks for the fingerprint by itself first; here the person closes that prompt.
    await waitFor(() => expect(phone.prompts).toBe(1));
    await moment();
  }

  it('holds the fingerprint button while a typed password is tried', async () => {
    await shown();
    phone.read = async () => ({ value: password });
    scrypt.holding = true;
    type(field, password);
    fireEvent.click(unlockButton());
    await waitFor(() => expect(scrypt.began).toBe(1));
    expect(fingerprint()).toBeDisabled();
    fireEvent.click(fingerprint());
    await moment();
    expect(phone.prompts).toBe(1);
    expect(scrypt.began).toBe(1);
    letScryptRun();
    await waitFor(() => expect(store().phase).toBe('ready'));
    expect(await open()).toEqual(opened(name));
    expect(scrypt.began).toBe(1);
  });

  it('holds Unlock while the fingerprint password is tried', async () => {
    await shown();
    phone.read = async () => ({ value: password });
    // Something typed already, so that a press would have a password to try.
    type(field, password);
    scrypt.holding = true;
    fireEvent.click(fingerprint());
    await waitFor(() => expect(scrypt.began).toBe(1));
    const unlock = screen.getByTestId(field).closest('form')!.querySelector('button[type="submit"]')!;
    expect(unlock).toBeDisabled();
    fireEvent.click(unlock);
    await moment();
    expect(scrypt.began).toBe(1);
    letScryptRun();
    await waitFor(() => expect(store().phase).toBe('ready'));
    expect(await open()).toEqual(opened(name));
    expect(scrypt.began).toBe(1);
  });

  it('drops the fingerprint password that comes while a typed one is tried', async () => {
    await shown();
    let answer!: (read: Read) => void;
    phone.read = () => new Promise<Read>((done) => (answer = done));
    fireEvent.click(fingerprint());
    await waitFor(() => expect(phone.prompts).toBe(2));
    scrypt.holding = true;
    type(field, password);
    fireEvent.click(unlockButton());
    await waitFor(() => expect(scrypt.began).toBe(1));
    await act(async () => answer({ value: password }));
    await moment();
    expect(scrypt.began).toBe(1);
    expect(phone.forgot).toBe(0);
    letScryptRun();
    await waitFor(() => expect(store().phase).toBe('ready'));
    expect(await open()).toEqual(opened(name));
    expect(scrypt.began).toBe(1);
  });

  it("opens by the typed password while the phone's prompt never answers", async () => {
    await shown();
    phone.read = () => new Promise<Read>(() => {});
    fireEvent.click(fingerprint());
    await waitFor(() => expect(phone.prompts).toBe(2));
    expect(unlockButton()).toBeEnabled();
    type(field, password);
    fireEvent.click(unlockButton());
    await waitFor(() => expect(store().phase).toBe('ready'));
    expect(await open()).toEqual(opened(name));
    expect(scrypt.began).toBe(1);
  });

  it('gives both buttons back after a wrong password', async () => {
    await shown();
    type(field, 'not the password');
    fireEvent.click(unlockButton());
    await waitFor(() => expect(screen.getByText('Incorrect password. Try again.')).toBeInTheDocument());
    await waitFor(() => expect(unlockButton()).toBeEnabled());
    expect(fingerprint()).toBeEnabled();
    expect(liveService().isUnlocked()).toBe(false);
    expect(scrypt.began).toBe(1);
  });
});

describe('a wallet lock, "Change" while a password is tried', () => {
  it('is held, so that the page ends on the wallet the password was for', async () => {
    await boot('pair');
    render(<LiveLock />);
    await waitFor(() => expect(phone.prompts).toBe(1));
    await moment();
    scrypt.holding = true;
    type('live-unlock', 'Letter-pw');
    fireEvent.click(unlockButton());
    await waitFor(() => expect(scrypt.began).toBe(1));
    expect(screen.getByTestId('live-lock-change')).toBeDisabled();
    fireEvent.click(screen.getByTestId('live-lock-change'));
    expect(screen.queryByTestId('live-lock-wallets')).not.toBeInTheDocument();
    letScryptRun();
    await waitFor(() => expect(store().phase).toBe('ready'));
    expect(await open()).toEqual(opened('Letter'));
    expect(scrypt.began).toBe(1);
  });
});

describe('a wallet with no password, picked again in the list while it is the one in use', () => {
  async function pickedAgain({ holding = false } = {}) {
    await boot('bare');
    scrypt.holding = holding;
    render(<LiveLock />);
    fireEvent.click(screen.getByTestId('live-lock-change'));
    const row = screen.getAllByRole('button', { pressed: true })[0]!;
    fireEvent.click(row);
  }

  it('shows the button at work before the key is derived, and opens it', async () => {
    await pickedAgain({ holding: true });
    await waitFor(() => expect(scrypt.began).toBe(1));
    const button = screen.getByTestId('live-lock-open-passwordless');
    expect(button).toBeDisabled();
    expect(button.querySelector('.spinner')).not.toBeNull();
    expect(screen.getByTestId('live-lock-change')).toBeDisabled();
    letScryptRun();
    await waitFor(() => expect(store().phase).toBe('ready'));
    expect(await open()).toEqual(opened('Letter'));
    expect(scrypt.began).toBe(1);
  });

  it("says why the phone's lock kept it shut, as the button does", async () => {
    phone.lock = 'cancelled';
    await pickedAgain();
    await waitFor(() => expect(screen.getByTestId('live-unlock-error')).toHaveTextContent(/the check was closed/));
    await waitFor(() => expect(screen.getByTestId('live-lock-open-passwordless')).toBeEnabled());
    expect(store().phase).toBe('locked');
    expect(liveService().isUnlocked()).toBe(false);
    expect(scrypt.began).toBe(0);
  });
});

describe("the old version's password form, one password at a time", () => {
  const keys = {
    read: async () => ({ status: 'found' as const, values: { mnemonics: JSON.stringify([LETTER]) }, unreadable: [] }),
    kept: async () => ({ status: 'kept' as const }),
    finish: async () => undefined,
  };
  async function shown() {
    await boot('app');
    render(<LiveMagicImport keys={keys} onDone={() => undefined} />);
    await screen.findByTestId('live-magic-password');
    // The screen asks for the fingerprint by itself first; here the person closes that prompt.
    await waitFor(() => expect(phone.prompts).toBe(1));
    await moment();
  }
  const typed = () => screen.getByTestId('live-magic-password');
  /** The wallets the phone had and was given: the one there before, and the old version's, moved in once. */
  async function movedOnce() {
    await screen.findByTestId('live-magic-import-summary');
    const held = (await liveService().listWallets()).map((w) => w.address);
    expect(held.filter((a) => a === addresses.Walk)).toHaveLength(1);
    expect(held.filter((a) => a === addresses.Letter)).toHaveLength(1);
    expect(liveService().appUnlocked()).toBe(true);
    // One move, after the one scrypt of the password (the move derives keys of its own).
    expect(moves.startedAfter).toEqual([1]);
  }

  it('holds the fingerprint button while a typed password is tried, and moves once', async () => {
    await shown();
    phone.read = async () => ({ value: APP_PW });
    scrypt.holding = true;
    type('live-magic-password', APP_PW);
    fireEvent.click(unlockButton());
    await waitFor(() => expect(scrypt.began).toBe(1));
    expect(fingerprint()).toBeDisabled();
    fireEvent.click(fingerprint());
    await moment();
    expect(phone.prompts).toBe(1);
    expect(scrypt.began).toBe(1);
    letScryptRun();
    await movedOnce();
  });

  it('holds Unlock while the fingerprint password is tried, and moves once', async () => {
    await shown();
    phone.read = async () => ({ value: APP_PW });
    type('live-magic-password', APP_PW);
    scrypt.holding = true;
    fireEvent.click(fingerprint());
    await waitFor(() => expect(scrypt.began).toBe(1));
    const unlock = typed().closest('form')!.querySelector('button[type="submit"]')!;
    expect(unlock).toBeDisabled();
    fireEvent.click(unlock);
    await moment();
    expect(scrypt.began).toBe(1);
    letScryptRun();
    await movedOnce();
  });

  it('drops the fingerprint password that comes while a typed one is tried: one move', async () => {
    await shown();
    let answer!: (read: Read) => void;
    phone.read = () => new Promise<Read>((done) => (answer = done));
    fireEvent.click(fingerprint());
    await waitFor(() => expect(phone.prompts).toBe(2));
    scrypt.holding = true;
    type('live-magic-password', APP_PW);
    fireEvent.click(unlockButton());
    await waitFor(() => expect(scrypt.began).toBe(1));
    await act(async () => answer({ value: APP_PW }));
    await moment();
    expect(scrypt.began).toBe(1);
    expect(phone.forgot).toBe(0);
    expect(screen.queryByText('Incorrect password. Try again.')).not.toBeInTheDocument();
    letScryptRun();
    await movedOnce();
  });

  it('drops a form sent while the fingerprint password is tried: the field stays as it is, and nothing is said', async () => {
    await shown();
    phone.read = async () => ({ value: APP_PW });
    type('live-magic-password', 'typed meanwhile');
    scrypt.holding = true;
    fireEvent.click(fingerprint());
    await waitFor(() => expect(scrypt.began).toBe(1));
    // The form itself, as a press that got in before the button was held would send it.
    fireEvent.submit(typed().closest('form')!);
    await moment();
    expect(scrypt.began).toBe(1);
    expect(typed()).toHaveValue('typed meanwhile');
    expect(screen.queryByText('Incorrect password. Try again.')).not.toBeInTheDocument();
    letScryptRun();
    await movedOnce();
  });

  it("moves by the typed password while the phone's prompt never answers", async () => {
    await shown();
    phone.read = () => new Promise<Read>(() => {});
    fireEvent.click(fingerprint());
    await waitFor(() => expect(phone.prompts).toBe(2));
    expect(screen.getByTestId('live-magic-password')).toBeEnabled();
    type('live-magic-password', APP_PW);
    fireEvent.click(unlockButton());
    await movedOnce();
  });

  /** The form again, or still, with nothing left at work on it. */
  async function free() {
    type('live-magic-password', APP_PW);
    await waitFor(() => expect(unlockButton()).toBeEnabled());
    expect(unlockButton().querySelector('.spinner')).toBeNull();
    expect(fingerprint()).toBeEnabled();
  }

  it.each([
    ['a wrong password', async () => type('live-magic-password', 'not the password'), async () => {}],
    [
      'a lock in the middle',
      async () => type('live-magic-password', APP_PW),
      async () => liveService().lockApp(),
    ],
  ] as const)('leaves nothing held after %s', async (_, enter, meanwhile) => {
    await shown();
    scrypt.holding = true;
    await enter();
    fireEvent.click(unlockButton());
    await waitFor(() => expect(scrypt.began).toBe(1));
    await meanwhile();
    letScryptRun();
    await waitFor(() => expect(typed()).toHaveValue(''));
    await free();
    expect(liveService().appUnlocked()).toBe(false);
    expect(moves.startedAfter).toEqual([]);
  });

  it('leaves nothing held after a try that could not be read, once it is tried again', async () => {
    await shown();
    vi.spyOn(liveService(), 'unlockApp').mockRejectedValueOnce(new Error('Could not read the vault entry'));
    type('live-magic-password', APP_PW);
    fireEvent.click(unlockButton());
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await screen.findByTestId('live-magic-password');
    await free();
    expect(moves.startedAfter).toEqual([]);
  });
});

describe('the first screen, the rows that show a phrase', () => {
  async function shown() {
    await boot('bare', { offered: true });
    render(<LiveForceAppPassword />);
  }
  const rows = () => screen.getAllByTestId(/^live-force-app-password-reveal-/);
  /** A press on each row opens no sheet and derives nothing. */
  async function held() {
    expect(rows()).toHaveLength(2);
    for (const row of rows()) {
      expect(row).toBeDisabled();
      fireEvent.click(row);
    }
    await moment();
    expect(screen.queryByTestId('live-reveal-modal')).not.toBeInTheDocument();
    expect(scrypt.began).toBe(1);
  }

  it('are held while Set is at work', async () => {
    await shown();
    type('live-force-app-pw-new', APP_PW);
    type('live-force-app-pw-confirm', APP_PW);
    scrypt.holding = true;
    fireEvent.click(screen.getByTestId('live-force-app-pw-submit'));
    await waitFor(() => expect(scrypt.began).toBe(1));
    await held();
    letScryptRun();
    await screen.findByTestId('live-force-app-password-done', undefined, { timeout: 20_000 });
    const list = await liveService().listWallets();
    expect(list.map((w) => [w.name, w.address, w.appProtected])).toEqual([
      ['Walk', addresses.Walk, true],
      ['Letter', addresses.Letter, true],
    ]);
  });

  it('are held while "Not now" is at work', async () => {
    await shown();
    scrypt.holding = true;
    fireEvent.click(screen.getByTestId('live-force-app-pw-not-now'));
    await waitFor(() => expect(scrypt.began).toBe(1));
    await held();
    letScryptRun();
    await waitFor(() => expect(store().phase).toBe('ready'));
    expect(await open()).toEqual(opened('Letter'));
    expect(scrypt.began).toBe(1);
  });
});
