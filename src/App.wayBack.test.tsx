/**
 * @vitest-environment jsdom
 *
 * A forgotten app password, on a phone that still has the old version's keys: the way in from the locked
 * screen. The real app, store, wallet service, move and way back; the phone (its lock, the old version's
 * keys, its storage) and the servers are stand-ins.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { MagicKeptAnswer, MagicKeysAnswer, PhoneLockAnswer } from './platform/types';

const hoisted = vi.hoisted(() => ({
  read: vi.fn<(again?: boolean) => Promise<MagicKeysAnswer>>(),
  kept: vi.fn<() => Promise<MagicKeptAnswer>>(),
  finish: vi.fn<() => Promise<void>>(),
  lock: vi.fn<() => Promise<PhoneLockAnswer>>(),
  /** The Satori tab, where a test has one. */
  tab: null as object | null,
}));

vi.mock('./screens/satoriPage/SatoriSite', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  get satoriSiteTab() {
    return hoisted.tab;
  },
}));

vi.mock('#platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#platform-native')>()),
  nativeMagicKeys: { read: hoisted.read, kept: hoisted.kept, finish: hoisted.finish },
  nativePhoneLock: hoisted.lock,
}));

// The suite builds without the EVM engine; every build of the app has it, and a test here makes a Base wallet.
vi.mock('./services/chain/engine', async (original) => ({
  ...(await original<typeof import('./services/chain/engine')>()),
  loadEvmModules: async () => await import('./services/chain/evm'),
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

import { App } from './App';
import { pressPhoneBack } from './test/pressBack';
import { LiveWalletService, type LiveWalletsStore } from './services/chain/liveWallet';
import { magicTold, planMagicImport, runMagicImport } from './services/magicImport';
import { MemoryStorageAdapter, setStorageForTests } from './services/storage';
import { forgetPhoneLock, passPhoneLock, phoneLockPassed } from './services/phoneLock';
import { liveService, useLiveStore } from './store/liveStore';
import { askOldVersionAgain, useOldVersionAgain } from './store/oldVersionAgain';
import { shortAccountAddress } from './screens/live/walletGroups';

// Phrases BIP39 publishes among its test vectors.
const LETTER = 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above';
const LEGAL = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const ABANDON = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const ZOO = 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong';
const PASSWORD = 'the app password';
const VALUES = { mnemonics: JSON.stringify([LETTER, LEGAL]) };
const BRING = "Bring in the old version's wallets again";

/** The phone's storage. `spoil` sees each write of the wallet record: it may throw, or answer what to write. */
class Phone extends MemoryStorageAdapter {
  writes = 0;
  spoil: (record: LiveWalletsStore, write: number) => LiveWalletsStore | void | Promise<void> = () => undefined;

  override async set(key: string, value: unknown): Promise<void> {
    if (key !== 'liveWallets') return super.set(key, value);
    const other = await this.spoil(structuredClone(value as LiveWalletsStore), ++this.writes);
    return super.set(key, other ?? value);
  }

  record = async () => (await this.get<LiveWalletsStore>('liveWallets'))!;
}

const state = () => useLiveStore.getState();
const until = (check: () => unknown) => vi.waitFor(check, { timeout: 60_000, interval: 25 });
const found: MagicKeysAnswer = { status: 'found', values: VALUES, unreadable: [] };

type Kept = [string, unknown][];
/** A phone as the move left it, the app password set; and one with wallets made here since. Neither has a
 *  recovery code: `withCode` is the same phone with one made. */
let moved: Kept;
let since: Kept;
let phone: Phone;
let code: string;
let coded: LiveWalletsStore['appKey'];
/** Has the move been marked over? */
let over: boolean;

const snapshot = async (from: MemoryStorageAdapter): Promise<Kept> =>
  Promise.all((await from.keys()).map(async (key): Promise<[string, unknown]> => [key, await from.get(key)]));

beforeAll(async () => {
  const first = new MemoryStorageAdapter();
  setStorageForTests(first);
  const svc = new LiveWalletService();
  await runMagicImport(svc, planMagicImport(VALUES).items);
  expect(await svc.setAppPassword(PASSWORD)).toBe(true);
  await svc.migratePasswordlessWallets();
  await first.set('magicImport', { in: ['words-0', 'words-1'], told: 'told before' });
  moved = await snapshot(first);
  // A wallet made since, a second one that shares a name with a moved one, and a network added since.
  await svc.import(ABANDON, '', 'mainnet', 'Made since');
  await svc.import(ZOO, '', 'mainnet', 'Wallet 2');
  await svc.import(LETTER, '', 'bitcoin-mainnet', 'Wallet 1 (Bitcoin)');
  await svc.migratePasswordlessWallets();
  since = await snapshot(first);
  const made = await svc.createRecoveryCode(PASSWORD);
  if (!made.ok) throw new Error('no recovery code');
  code = made.code;
  coded = (await first.get<LiveWalletsStore>('liveWallets'))!.appKey;
  svc.lockApp();
}, 300_000);

const withCode = (kept: Kept): Kept =>
  kept.map(([key, value]) => [key, key === 'liveWallets' ? { ...(value as LiveWalletsStore), appKey: coded } : value]);

/** `kept`, the wallets of these names never on the phone. */
const lacking = (kept: Kept, ...names: string[]): Kept =>
  kept.map(([key, value]) => {
    const record = value as LiveWalletsStore;
    return [key, key === 'liveWallets' ? { ...record, wallets: record.wallets.filter((w) => !names.includes(w.name)) } : value];
  });

async function boot(kept: Kept = since): Promise<void> {
  phone = new Phone();
  for (const [key, value] of kept) await phone.set(key, value);
  phone.writes = 0;
  setStorageForTests(phone);
  render(<App />);
  await until(() => expect(screen.getByTestId('live-app-lock-forgot')).toBeInTheDocument());
}

beforeEach(() => {
  over = true;
  hoisted.read.mockReset();
  hoisted.read.mockImplementation(async (again) => (again || !over ? found : { status: 'done' }));
  hoisted.kept.mockReset();
  hoisted.kept.mockResolvedValue({ status: 'kept' });
  hoisted.finish.mockReset();
  hoisted.finish.mockImplementation(async () => {
    over = true;
  });
  hoisted.lock.mockReset();
  hoisted.lock.mockResolvedValue('passed');
  hoisted.tab = null;
});

afterEach(async () => {
  cleanup();
  Reflect.deleteProperty(document, 'visibilityState');
  vi.restoreAllMocks();
  state().stopAutoRefresh();
  await act(async () => state().lock());
  forgetPhoneLock();
  useLiveStore.setState(useLiveStore.getInitialState(), true);
  useOldVersionAgain.setState(useOldVersionAgain.getInitialState(), true);
});

const press = async (name: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
};
const forgot = () => press('Forgot your password?');
const row = () => screen.queryByRole('button', { name: BRING });
const tick = () => act(async () => new Promise<void>((done) => setTimeout(done, 50)));

/** The app goes out of sight, or comes back. */
async function sight(visibility: 'hidden' | 'visible'): Promise<void> {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

/** From the locked screen to the page before the press. */
async function toPage(): Promise<void> {
  await forgot();
  await until(() => expect(row()).toBeInTheDocument());
  await press(BRING);
  await until(() => expect(screen.getByTestId('live-magic-import-ask')).toBeInTheDocument());
}

/** "Bring them in", to whatever end. */
async function bring(end: 'found' | 'back' | 'failed' = 'found', button = 'Bring them in'): Promise<HTMLElement> {
  await press(button);
  await until(() => {
    if (end === 'found') expect(screen.getByTestId('live-magic-import-summary')).toBeInTheDocument();
    else expect(screen.getByTestId(`live-magic-import-${end}`)).toBeInTheDocument();
  });
  return screen.getByTestId(`live-magic-import-${end}`);
}

/** Every wallet the app password locked opens under it, as before. */
async function passwordOpensAll(): Promise<void> {
  const svc = new LiveWalletService();
  expect(await svc.unlockApp(PASSWORD)).toBe(true);
  for (const wallet of (await phone.record()).wallets) {
    svc.lock();
    svc.adoptWallet(wallet.id);
    expect(await svc.unlock('')).toBe(true);
    expect(svc.getAddress()).toBe(wallet.address);
  }
  svc.lockApp();
}

const note = () => phone.get('magicImport');

describe('the way back past a forgotten app password, from the locked screen', () => {
  it('is offered only on a phone that answers it has the old version\'s keys', async () => {
    await boot();
    const answers: (() => Promise<MagicKeptAnswer>)[] = [
      async () => ({ status: 'none' }),
      async () => ({ status: 'failed' }),
      // Kept, and never to be opened again: nothing can be brought in.
      async () => ({ status: 'lost' }),
      async () => Promise.reject(new Error('no plugin')),
      () => new Promise<MagicKeptAnswer>(() => undefined),
    ];
    for (const answer of answers) {
      hoisted.kept.mockImplementation(answer);
      await forgot();
      await tick();
      expect(row()).toBeNull();
      await press('Back to the password');
    }
    hoisted.kept.mockImplementation(async () => ({ status: 'kept' }));
    await forgot();
    await until(() => expect(row()).toBeInTheDocument());
  }, 180_000);

  it('draws no version line over the choices behind "Forgot your password?"', async () => {
    await boot();
    expect(screen.getByTestId('live-lock-version')).toBeInTheDocument();
    await forgot();
    expect(screen.queryByTestId('live-lock-version')).toBeNull();
    await press('Back to the password');
    expect(screen.getByTestId('live-lock-version')).toBeInTheDocument();
  }, 180_000);

  it('asks the phone\'s lock first: refused, the keys are not read and nothing is written', async () => {
    await boot();
    const before = JSON.stringify(await snapshot(phone));
    hoisted.lock.mockResolvedValue('cancelled');
    await forgot();
    await until(() => expect(row()).toBeInTheDocument());
    await press(BRING);
    await until(() => expect(screen.getByRole('alert')).toHaveTextContent("asks your phone's lock first, and the check was closed"));
    expect(hoisted.read.mock.calls.filter(([again]) => again)).toEqual([]);
    expect(JSON.stringify(await snapshot(phone))).toBe(before);
    // Pressed again, it asks again.
    hoisted.lock.mockResolvedValue('passed');
    await press(BRING);
    await until(() => expect(screen.getByTestId('live-magic-import-ask')).toBeInTheDocument());
    expect(hoisted.lock).toHaveBeenCalledTimes(2);
  }, 180_000);

  it('writes nothing before "Bring them in", and the way back to the password leaves all as it was', async () => {
    await boot();
    const before = JSON.stringify(await phone.record());
    await toPage();
    await tick();
    expect(phone.writes).toBe(0);
    expect(screen.queryByTestId('live-magic-import-working')).toBeNull();
    await press('Back to the password');
    await until(() => expect(screen.getByTestId('live-app-lock-forgot')).toBeInTheDocument());
    expect(state().phase).toBe('app-locked');
    expect(JSON.stringify(await phone.record())).toBe(before);
    expect(await note()).toEqual({ in: ['words-0', 'words-1'], told: 'told before' });
    expect(hoisted.finish).not.toHaveBeenCalled();
    await passwordOpensAll();
    // Handed on: the next press asks the phone's lock again.
    expect(phoneLockPassed()).toBe(false);
    await toPage();
    expect(hoisted.lock).toHaveBeenCalledTimes(2);
  }, 180_000);

  it('lists what was found, and by name what will not come back', async () => {
    await boot();
    await toPage();
    const page = screen.getByTestId('live-magic-import-ask');
    expect(page).toHaveTextContent('We found 2 wallets from the old version');
    expect(page).toHaveTextContent('They come back without the app password. After that, the app offers to set a new one.');
    const { wallets } = await phone.record();
    for (const key of ['words-0', 'words-1']) {
      expect(within(page).getByTestId(`live-magic-wallet-${key}`)).toBeInTheDocument();
    }
    const left = within(page).getByTestId('live-magic-way-back-left');
    expect(left).toHaveTextContent('2 wallets will not come back');
    expect(left).toHaveTextContent('not even if you remember the password');
    expect(left).toHaveTextContent('Try your password first.');
    expect(left).toHaveTextContent(
      'The app password locks them, and the old version does not have them. After this they are not in the app any more, not even if you remember the password later.',
    );
    expect(left).toHaveTextContent(
      'Their recovery phrases bring them back. A backup file does too, but one saved under this app password asks for that password as well.',
    );
    const lines = within(left).getAllByRole('listitem').map((li) => li.textContent);
    const address = (name: string) => wallets.filter((w) => w.name === name).at(-1)!.address;
    // The address only where two on this page share a name: "Wallet 2" is also the old version's.
    expect(lines).toEqual(['Made since · Evrmore', `Wallet 2 · Evrmore${address('Wallet 2')}`]);
  }, 180_000);

  it('speaks of one wallet as one', async () => {
    await boot(lacking(since, 'Wallet 2', 'Wallet 1 (Bitcoin)'));
    await toPage();
    expect(screen.getByTestId('live-magic-way-back-left')).toHaveTextContent(
      'The app password locks it, and the old version does not have it. After this it is not in the app any more, not even if you remember the password later.',
    );
    expect(screen.getByTestId('live-magic-way-back-left')).toHaveTextContent(
      'Its recovery phrase brings it back. A backup file does too, but one saved under this app password asks for that password as well.',
    );
  }, 180_000);

  // The old version may well have them: what could not be read is not known to be missing from it.
  for (const { many, values, unreadable, without, says } of [
    {
      many: 'several wallets',
      values: { mnemonics: JSON.stringify([LETTER, 'not a phrase']) },
      unreadable: [],
      without: [],
      says: "The app password locks them, and they are not among the old version's wallets that could be read. After this they are not in the app any more, not even if you remember the password later.",
    },
    {
      many: 'one wallet',
      values: VALUES,
      unreadable: ['wifs'],
      without: ['Wallet 2', 'Wallet 1 (Bitcoin)'],
      says: "The app password locks it, and it is not among the old version's wallets that could be read. After this it is not in the app any more, not even if you remember the password later.",
    },
  ]) {
    it(`does not say the old version lacks ${many} where some of its keys could not be read`, async () => {
      hoisted.read.mockImplementation(async (again) => (again ? { status: 'found', values, unreadable } : { status: 'done' }));
      await boot(lacking(since, ...without));
      await toPage();
      const left = screen.getByTestId('live-magic-way-back-left');
      expect(left).toHaveTextContent(says);
      expect(left).not.toHaveTextContent('does not have');
    }, 180_000);
  }

  const again = () => screen.getByTestId('live-magic-way-back-again');

  it('does not say a wallet of a phrase that comes back is lost: it says how to add it again, with no warning', async () => {
    await boot(lacking(since, 'Made since', 'Wallet 2'));
    await toPage();
    const page = screen.getByTestId('live-magic-import-ask');
    expect(screen.queryByTestId('live-magic-way-back-left')).toBeNull();
    expect(page).not.toHaveTextContent(/will not come back|Try your password/);
    expect(again()).not.toHaveClass('warning');
    expect(again()).toHaveTextContent('Not lost: add it again afterwards');
    expect(within(again()).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Wallet 1 (Bitcoin) · Bitcoin']);
    expect(again()).toHaveTextContent('It is made from the same recovery phrase as Wallet 1, which will be in the app, so what is in it is not lost.');
    expect(again()).toHaveTextContent('To add it again, open Wallet 1, tap the network name at the top of the home screen and choose Bitcoin under Add a network.');
    expect(again()).not.toHaveTextContent('Add account');
    expect(page).toHaveTextContent('These come back:');
  }, 180_000);

  it('counts and warns of the lost ones alone, beside one that can be added again', async () => {
    await boot(lacking(since, 'Wallet 2'));
    await toPage();
    expect(screen.getByTestId('live-magic-way-back-left')).toHaveTextContent('1 wallet will not come back');
    expect(screen.getByTestId('live-magic-way-back-left')).not.toHaveTextContent('Bitcoin');
    expect(again()).toHaveTextContent('Wallet 1 (Bitcoin)');
  }, 180_000);

  it('says of a Base wallet and a second account there how each is added again', async () => {
    const mine = new MemoryStorageAdapter();
    for (const [key, value] of moved) await mine.set(key, value);
    setStorageForTests(mine);
    const svc = new LiveWalletService();
    expect(await svc.unlockApp(PASSWORD)).toBe(true);
    await svc.import(LETTER, '', 'mainnet', 'Wallet 1 (EVM)', '', { family: 'evm' });
    await svc.addEvmAccount('Account 2');
    await svc.migratePasswordlessWallets();
    const kept = await snapshot(mine);
    svc.lockApp();
    await boot(kept);
    await toPage();
    expect(screen.queryByTestId('live-magic-way-back-left')).toBeNull();
    expect(again()).toHaveTextContent('Not lost: add them again afterwards');
    expect(within(again()).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Wallet 1 (EVM) · BaseSame recovery phrase as Wallet 1',
      'Account 2 · BaseSame recovery phrase as Wallet 1',
    ]);
    expect(again()).toHaveTextContent('Each is made from the recovery phrase of a wallet that will be in the app, so what is in them is not lost.');
    expect(again()).toHaveTextContent('To add one again, open the wallet named with it, tap the network name at the top of the home screen and choose its network under Add a network.');
    expect(again()).toHaveTextContent("For a second or later account, open the wallet named with it, choose its network at the top of the home screen, then tap the wallet's name and Add account.");
  }, 180_000);

  /** A phone as the move left it from the old version's `values`, Base added since to the second one's words,
   *  and where `second` a second account there too. */
  async function withBase(values: Record<string, string>, second = false): Promise<Kept> {
    const mine = new MemoryStorageAdapter();
    setStorageForTests(mine);
    const svc = new LiveWalletService();
    await runMagicImport(svc, planMagicImport(values).items);
    expect(await svc.setAppPassword(PASSWORD)).toBe(true);
    await svc.migratePasswordlessWallets();
    await svc.import(LEGAL, '', 'mainnet', 'Savings (EVM)', '', { family: 'evm' });
    if (second) await svc.addEvmAccount('Account 2');
    await svc.migratePasswordlessWallets();
    await mine.set('magicImport', { in: ['words-0', 'words-1'], told: 'told before' });
    const kept = await snapshot(mine);
    svc.lockApp();
    return kept;
  }

  const named = (first: string) => ({ ...VALUES, walletNames: JSON.stringify({ [LETTER]: first, [LEGAL]: 'Savings' }) });
  const reads = (values: Record<string, string>) =>
    hoisted.read.mockImplementation(async (again) => (again ? { status: 'found', values, unreadable: [] } : { status: 'done' }));

  it.each([
    { when: 'two old wallets are called Savings', first: 'Savings', old: named('Savings'), shared: true },
    { when: 'both were renamed Savings here', first: 'Savings', old: VALUES, shared: true },
    { when: 'nobody shares the name', first: 'Holiday', old: named('Holiday'), shared: false },
  ])('says which wallet to open, with its short address only where it must: $when', async ({ first, old, shared }) => {
    reads(old);
    await boot(await withBase(named(first)));
    await toPage();
    const [one, two] = planMagicImport(VALUES).items;
    const called = shared ? `Savings (${shortAccountAddress(two.address!)})` : 'Savings';
    expect(again()).toHaveTextContent(`It is made from the same recovery phrase as ${called}, which will be in the app`);
    expect(again()).toHaveTextContent(`To add it again, open ${called}, tap the network name`);
    expect(again()).not.toHaveTextContent(shortAccountAddress(one.address!));
  }, 180_000);

  it('says it in each row too, where there are several to add', async () => {
    reads(named('Savings'));
    await boot(await withBase(named('Savings'), true));
    await toPage();
    const called = `Savings (${shortAccountAddress(planMagicImport(VALUES).items[1].address!)})`;
    expect(within(again()).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      `Savings (EVM) · BaseSame recovery phrase as ${called}`,
      `Account 2 · BaseSame recovery phrase as ${called}`,
    ]);
  }, 180_000);

  it('says nothing of the kind where nothing will be left behind', async () => {
    await boot(moved);
    await toPage();
    expect(screen.queryByTestId('live-magic-way-back-left')).toBeNull();
    expect(screen.getByTestId('live-magic-import-ask')).not.toHaveTextContent(/will not come back|Try your password/);
  }, 180_000);

  // The press takes the app password's record, and the recovery code lies in it.
  const STOPS = 'Your recovery code stops working in the app then. Keep it: a backup file you saved before may ask for it.';

  it('with a code made, says beside the password that the recovery code goes too', async () => {
    await boot(withCode(since));
    await toPage();
    const left = screen.getByTestId('live-magic-way-back-left');
    expect.soft(left).toHaveTextContent('Try your password or your recovery code first.');
    expect.soft(left).toHaveTextContent('not even if you remember the password or find the recovery code later.');
    expect.soft(screen.getByTestId('live-magic-import-ask')).toHaveTextContent(`the app offers to set a new one. ${STOPS}`);
  }, 180_000);

  it('with no code made, says nothing of one', async () => {
    await boot();
    await toPage();
    expect(screen.getByTestId('live-magic-way-back-left')).toBeInTheDocument();
    expect(screen.getByTestId('live-magic-import-ask')).not.toHaveTextContent(/recovery code/i);
  }, 180_000);

  it('with a code made and every wallet back, still says the code stops working', async () => {
    await boot(withCode(moved));
    await toPage();
    expect(screen.queryByTestId('live-magic-way-back-left')).toBeNull();
    expect(screen.getByTestId('live-magic-import-ask')).toHaveTextContent(STOPS);
  }, 180_000);

  /** `kept`, the old version's second wallet there as one the person typed in, under a password of its own. */
  async function underItsOwnPassword(kept: Kept): Promise<Kept> {
    const typed = new MemoryStorageAdapter();
    for (const [key, value] of lacking(kept, 'Wallet 2', 'Wallet 2 (Ravencoin)')) await typed.set(key, value);
    setStorageForTests(typed);
    const svc = new LiveWalletService();
    await svc.import(LEGAL, 'its own password', 'mainnet', 'Wallet 2');
    await svc.import(LEGAL, 'its own password', 'ravencoin-mainnet', 'Wallet 2 (Ravencoin)');
    return snapshot(typed);
  }
  const OWN = 'Already here, under the password you gave it.';

  it('does not say of a wallet under a password of its own that it comes back, beside one that does', async () => {
    await boot(await underItsOwnPassword(since));
    await toPage();
    const page = screen.getByTestId('live-magic-import-ask');
    expect(page).toHaveTextContent('We found 2 wallets from the old version');
    expect(page).toHaveTextContent('One of them comes back without the app password. After that, the app offers to set a new one.');
    expect(page).not.toHaveTextContent(/It comes|They come|These come/);
    expect(within(page).getByTestId('live-magic-wallet-words-1')).toHaveTextContent(OWN);
    const coming = within(page).getByTestId('live-magic-wallet-words-0');
    expect(coming).not.toHaveTextContent(OWN);
    // The words over those that come back are over them alone.
    expect(within(page).getByText('This one comes back:').closest('p')!.nextElementSibling).toBe(coming);
    // The button is named for the one that comes back, and the run's end is as the page said it.
    const done = await bring('found', 'Bring it in');
    expect(within(done).getByTestId('live-magic-wallet-words-1')).toHaveTextContent(OWN);
    expect(within(done).getByTestId('live-magic-wallet-words-0')).toHaveTextContent('Checked');
  }, 180_000);

  it('counts those that come back where there are more beside one under a password of its own', async () => {
    const kept = await underItsOwnPassword(since);
    hoisted.read.mockImplementation(async (again) =>
      again ? { status: 'found', values: { mnemonics: JSON.stringify([LETTER, LEGAL, ZOO]) }, unreadable: [] } : { status: 'done' },
    );
    await boot(kept);
    await toPage();
    const page = screen.getByTestId('live-magic-import-ask');
    expect(page).toHaveTextContent('We found 3 wallets from the old version');
    expect(page).toHaveTextContent('2 of them come back without the app password. After that, the app offers to set a new one.');
  }, 180_000);

  it('promises no wallet back where the only one is here under a password of its own', async () => {
    const kept = await underItsOwnPassword(since);
    hoisted.read.mockImplementation(async (again) =>
      again ? { status: 'found', values: { mnemonics: JSON.stringify([LEGAL]) }, unreadable: [] } : { status: 'done' },
    );
    await boot(kept);
    await toPage();
    const page = screen.getByTestId('live-magic-import-ask');
    expect(page).toHaveTextContent('We found 1 wallet from the old version');
    expect(within(page).getByTestId('live-magic-wallet-words-0')).toHaveTextContent(OWN);
    expect(page).toHaveTextContent('This takes the app password off.');
    // No wallet without a password is left here to offer a new one for, so none is promised.
    expect(page).not.toHaveTextContent(/After that|without the app password|This one comes|These come/);
    expect(screen.queryByRole('button', { name: /^Bring (it|them) in$/ })).toBeNull();
    // What the press still does there: the app password goes, what it locked is set aside, and theirs opens as before.
    await bring('found', 'Remove the app password');
    const record = await phone.record();
    expect(record.appKey).toBeUndefined();
    expect(record.setAside).toHaveLength(1);
    const svc = new LiveWalletService();
    svc.adoptWallet(record.wallets.find((w) => w.name === 'Wallet 2')!.id);
    expect(await svc.unlock('its own password')).toBe(true);
    svc.lock();
    // No offer of a new app password: the wallet asks its own.
    await press('Continue');
    await until(() => expect(state().phase).toBe('locked'));
  }, 180_000);

  it('runs once however often it is pressed', async () => {
    await boot();
    await toPage();
    const button = screen.getByRole('button', { name: 'Bring them in' });
    await act(async () => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
    await until(() => expect(screen.getByTestId('live-magic-import-summary')).toBeInTheDocument());
    await tick();
    expect(phone.writes).toBe(1);
    expect((await phone.record()).setAside).toHaveLength(1);
  }, 180_000);

  it('brings them in: home with no password, the offer made, one ask of the lock at the press and one at the offer, and no move screen again', async () => {
    await boot();
    // A phone whose move was never marked over: only then does a next launch look again.
    over = false;
    await toPage();
    hoisted.lock.mockClear();
    const done = await bring();
    expect(done).toHaveTextContent('Both wallets are now in the new version.');
    expect(hoisted.finish).not.toHaveBeenCalled();
    await press('Continue');
    await until(() => expect(state().phase).toBe('force-app-password'));
    expect(hoisted.finish).toHaveBeenCalledTimes(1);
    await press('Not now');
    await until(() => expect(screen.getByTestId('live-address')).toBeInTheDocument());
    expect(state().phase).toBe('ready');
    // The press's pass went with the run, though nobody left: "Not now" is asked.
    expect(hoisted.lock).toHaveBeenCalledTimes(1);
    const svc = new LiveWalletService();
    for (const wallet of (await phone.record()).wallets) {
      svc.lock();
      svc.adoptWallet(wallet.id);
      expect(await svc.unlock('')).toBe(true);
    }
    cleanup();
    await act(async () => state().lock());
    useLiveStore.setState(useLiveStore.getInitialState(), true);
    hoisted.read.mockClear();
    render(<App />);
    await until(() => expect(screen.getByTestId('live-address')).toBeInTheDocument());
    expect(screen.queryByTestId('live-magic-import-found')).toBeNull();
    expect(hoisted.read.mock.calls.filter(([again]) => again)).toEqual([]);
  }, 180_000);

  it('owes a Ravencoin wallet that never was there and could not be made, which the next open makes', async () => {
    await boot(lacking(since, 'Wallet 1 (Ravencoin)'));
    await toPage();
    const real = LiveWalletService.prototype.import;
    const failing = vi.spyOn(LiveWalletService.prototype, 'import').mockImplementation(function (this: LiveWalletService, ...args) {
      if (args[0] === LETTER && args[2] === 'ravencoin-mainnet') return Promise.reject(new Error('no room'));
      return real.apply(this, args);
    });
    await bring();
    failing.mockRestore();
    over = false;
    await press('Continue');
    await until(() => expect(state().phase).toBe('force-app-password'));
    expect(await note()).toMatchObject({ owed: ['words-0'] });
    expect(hoisted.finish).not.toHaveBeenCalled();
    cleanup();
    useLiveStore.setState(useLiveStore.getInitialState(), true);
    render(<App />);
    await until(() => expect(screen.getByTestId('live-magic-import-summary')).toBeInTheDocument());
    expect((await phone.record()).wallets.filter((w) => w.network === 'ravencoin-mainnet')).toHaveLength(2);
  }, 180_000);

  /** A new wallet's secret as the phone will not give it back. */
  const spoiled = (record: LiveWalletsStore): LiveWalletsStore => {
    // Another wallet's secret under its name: it opens, at another address.
    record.wallets[record.wallets.length - 1].vault = record.wallets[0].vault;
    return record;
  };
  const ends = [
    {
      end: 'short',
      says: ['Nothing was changed', 'This wallet from the old version could not be brought in, so none were.', 'still locks your wallets'],
      arrange: () => {
        const real = LiveWalletService.prototype.import;
        vi.spyOn(LiveWalletService.prototype, 'import').mockImplementation(function (this: LiveWalletService, ...args) {
          if (args[0] === LEGAL) return Promise.reject(new Error('no room'));
          return real.apply(this, args);
        });
      },
    },
    {
      end: 'failed',
      says: ['It did not work just now', 'Nothing was changed', 'Try again'],
      arrange: () => {
        phone.spoil = () => {
          throw new Error('no space');
        };
      },
    },
    {
      end: 'undone',
      says: ['Everything is as it was', 'A wallet did not open', 'put back'],
      arrange: () => {
        phone.spoil = (record, write) => (write === 1 ? spoiled(record) : undefined);
      },
    },
    {
      end: 'stuck',
      says: ['Some wallets may not open', 'still kept on this phone', 'Do not uninstall this app or clear its data'],
      arrange: () => {
        phone.spoil = (record, write) => {
          if (write > 1) throw new Error('no space');
          return spoiled(record);
        };
      },
    },
  ];
  for (const { end, says, arrange } of ends) {
    it(`says what happened where the end is ${end}, and leaves the note as it was, with no marker`, async () => {
      await boot();
      over = false;
      await toPage();
      arrange();
      const view = await bring('back');
      for (const words of says) expect(view).toHaveTextContent(words);
      expect(view).not.toHaveTextContent('now in the new version');
      if (end === 'short') {
        expect(within(view).getByTestId('live-magic-wallet-words-1')).toHaveTextContent('Wallet 2');
        expect(within(view).queryByTestId('live-magic-wallet-words-0')).toBeNull();
      }
      phone.spoil = () => undefined;
      // Stuck, there is no app password left to type.
      await press(end === 'stuck' ? 'Continue' : 'Back to the password');
      await until(() => expect(screen.queryByTestId('live-magic-import-back')).toBeNull());
      expect(phoneLockPassed()).toBe(false);
      await until(() => expect(state().phase).toBe(end === 'stuck' ? 'force-app-password' : 'app-locked'));
      expect(await note()).toEqual({ in: ['words-0', 'words-1'], told: 'told before' });
      expect(hoisted.finish).not.toHaveBeenCalled();
      if (end === 'stuck') expect((await phone.record()).setAside).toHaveLength(1);
      else await passwordOpensAll();
    }, 180_000);
  }

  describe('killed before the page after the write is drawn', () => {
    /** "Bring them in" on a phone with `answer` for its old keys, and the app opened again on the disk as it was
     *  when the move's note was written: what a kill there leaves. With no note written, as it was at the page. */
    async function killed(kept: Kept, answer: MagicKeysAnswer): Promise<Kept> {
      hoisted.read.mockImplementation(async (again) => (again || !over ? answer : { status: 'done' }));
      await boot(kept);
      await toPage();
      let disk: Kept | undefined;
      const set = phone.set.bind(phone);
      vi.spyOn(phone, 'set').mockImplementation(async (key, value) => {
        await set(key, value);
        if (key === 'magicImport') disk ??= await snapshot(phone);
      });
      await bring();
      disk ??= await snapshot(phone);
      await reopened(disk);
      return disk;
    }

    async function reopened(disk?: Kept): Promise<void> {
      cleanup();
      forgetPhoneLock();
      useLiveStore.setState(useLiveStore.getInitialState(), true);
      useOldVersionAgain.setState(useOldVersionAgain.getInitialState(), true);
      if (disk) {
        phone = new Phone();
        for (const [key, value] of disk) await phone.set(key, value);
        setStorageForTests(phone);
      }
      render(<App />);
    }

    it('with a list unreadable: the next open shows the page with the warning, brings nothing in twice, and the open after Continue does not', async () => {
      // The note of a move that told of that list, and went on: the next open had nothing new to it.
      const told = magicTold(planMagicImport(VALUES).items, { 'words-0': 'moved', 'words-1': 'moved' }, ['wifs']);
      over = false;
      const disk = await killed(
        since.map(([key, value]) => [key, key === 'magicImport' ? { in: ['words-0', 'words-1'], told } : value]),
        { status: 'found', values: VALUES, unreadable: ['wifs'] },
      );
      await until(() => expect(screen.getByTestId('live-magic-import-summary')).toBeInTheDocument());
      expect(screen.getByTestId('live-magic-import-warning')).toHaveTextContent('could not be read, so a wallet may be missing here');
      const written = disk.find(([key]) => key === 'liveWallets')![1] as LiveWalletsStore;
      expect((await phone.record()).wallets).toEqual(written.wallets);
      await press('Continue');
      await until(async () => expect(await note()).toEqual({ in: ['words-0', 'words-1'], told, owed: [] }));
      await reopened();
      await until(() => expect(state().phase).toBe('force-app-password'));
      expect(screen.queryByTestId('live-magic-import-found')).toBeNull();
    }, 180_000);

    it('with every key read and the move over: the next open says nothing', async () => {
      await killed(since, found);
      await until(() => expect(state().phase).toBe('force-app-password'));
      expect(screen.queryByTestId('live-magic-import-found')).toBeNull();
    }, 180_000);
  });

  for (const status of ['lost', 'failed'] as const) {
    it(`goes back with the phone's lock to be passed again where the keys are ${status}`, async () => {
      await boot();
      hoisted.read.mockImplementation(async (again) => (again ? { status } : { status: 'done' }));
      await forgot();
      await until(() => expect(row()).toBeInTheDocument());
      await press(BRING);
      await until(() => expect(screen.getByTestId(`live-magic-import-${status}`)).toBeInTheDocument());
      await press('Back to the password');
      await until(() => expect(screen.getByTestId('live-app-lock-forgot')).toBeInTheDocument());
      expect(phoneLockPassed()).toBe(false);
      expect(await note()).toEqual({ in: ['words-0', 'words-1'], told: 'told before' });
    }, 180_000);
  }

  it('takes leaving the app on the page before the press for "Back to the password"', async () => {
    await boot();
    const before = JSON.stringify(await phone.record());
    await toPage();
    await sight('hidden');
    await until(() => expect(screen.getByTestId('live-app-lock-forgot')).toBeInTheDocument());
    expect(screen.queryByTestId('live-magic-import-ask')).toBeNull();
    expect(phoneLockPassed()).toBe(false);
    expect(JSON.stringify(await phone.record())).toBe(before);
  }, 180_000);

  it('is not thrown out by the phone\'s own lock prompt hiding the app', async () => {
    await boot();
    hoisted.lock.mockImplementation(async () => {
      await sight('hidden');
      return 'passed';
    });
    // The answer comes before the app is in sight again.
    await toPage();
    await sight('visible');
    await tick();
    expect(screen.getByTestId('live-magic-import-ask')).toBeInTheDocument();
  }, 180_000);

  it('locks the app on the way off "bring in again", as at a launch, with nobody having left it', async () => {
    await boot();
    await act(async () => void (await state().unlockApp(PASSWORD)));
    await until(() => expect(screen.getByTestId('live-address')).toBeInTheDocument());
    await act(async () => askOldVersionAgain());
    await until(() => expect(screen.getByTestId('live-magic-import-summary')).toBeInTheDocument());
    await press('Continue');
    await until(() => expect(screen.getByTestId('live-app-lock-forgot')).toBeInTheDocument());
    expect(state().phase).toBe('app-locked');
    expect(liveService().appUnlocked()).toBe(false);
    expect(phoneLockPassed()).toBe(false);
  }, 180_000);

  /** The read past the password, answered by hand: one way in for each press. */
  function readByHand(): ((answer: MagicKeysAnswer) => void)[] {
    const answers: ((answer: MagicKeysAnswer) => void)[] = [];
    hoisted.read.mockImplementation((again) => (again ? new Promise((done) => answers.push(done)) : Promise.resolve({ status: 'done' })));
    return answers;
  }

  /** From the locked screen to the spinner, the keys still being read. */
  async function toSpinner(): Promise<void> {
    await forgot();
    await until(() => expect(row()).toBeInTheDocument());
    await press(BRING);
    await until(() => expect(screen.getByTestId('live-magic-import-reading')).toBeInTheDocument());
  }

  const lockScreen = () => until(() => expect(screen.getByTestId('live-app-lock-forgot')).toBeInTheDocument());

  it('takes leaving the app on the spinner for "Back to the password", and the read that answers then changes nothing', async () => {
    await boot();
    const before = JSON.stringify(await phone.record());
    const answers = readByHand();
    await toSpinner();
    await sight('hidden');
    await lockScreen();
    expect(phoneLockPassed()).toBe(false);
    await act(async () => answers[0](found));
    await sight('visible');
    await tick();
    expect(screen.queryByTestId(/^live-magic-import/)).toBeNull();
    expect(JSON.stringify(await phone.record())).toBe(before);
  }, 180_000);

  it('is not thrown off the spinner by the lock\'s prompt closing late, and is once it has been seen', async () => {
    await boot();
    readByHand();
    hoisted.lock.mockImplementation(async () => {
      await sight('hidden');
      return 'passed';
    });
    await toSpinner();
    // Hidden still, and said so again: never seen, so nothing was left.
    await sight('hidden');
    await sight('visible');
    expect(screen.getByTestId('live-magic-import-reading')).toBeInTheDocument();
    await sight('hidden');
    await lockScreen();
  }, 180_000);

  it('lets no late read close the screen that the next press opened', async () => {
    await boot();
    const answers = readByHand();
    await toSpinner();
    await sight('hidden');
    await lockScreen();
    await sight('visible');
    await toSpinner();
    // The first press's read comes back, with the answer that closes a screen.
    await act(async () => answers[0]({ status: 'none' }));
    await tick();
    expect(screen.getByTestId('live-magic-import-reading')).toBeInTheDocument();
    await act(async () => answers[1](found));
    await until(() => expect(screen.getByTestId('live-magic-import-ask')).toBeInTheDocument());
  }, 180_000);

  it('does not stop for leaving the app once the run works, or after it', async () => {
    await boot();
    await toPage();
    let release!: () => void;
    phone.spoil = () => new Promise<void>((done) => (release = done));
    await press('Bring them in');
    await until(() => expect(phone.writes).toBe(1));
    await sight('hidden');
    expect(screen.getByTestId('live-magic-import-working')).toBeInTheDocument();
    await act(async () => release());
    await until(() => expect(screen.getByTestId('live-magic-import-summary')).toBeInTheDocument());
    await sight('visible');
    await sight('hidden');
    expect(screen.getByTestId('live-magic-import-summary')).toBeInTheDocument();
    // The run has ended: whoever presses next is asked.
    expect(phoneLockPassed()).toBe(false);
  }, 180_000);

  it.each([
    ['one that will not come back', 'Wallet 1 (Bitcoin)', ['Wallet 1 (Bitcoin)']],
    ['one that comes back', 'Wallet 1', []],
  ])('says what the Satori tab keeps in the row of the wallet it is connected to and in no other, %s: %s', async (_which, name, inRows) => {
    const keeps = "The Satori tab goes on listing this wallet and keeps the keys Satori made from it, which can spend ETH you sent to Satori's own address but none of this wallet's money.";
    hoisted.tab = {};
    const record = since.find(([key]) => key === 'liveWallets')![1] as LiveWalletsStore;
    const { id } = record.wallets.find((w) => w.name === name)!;
    await boot([...since, ['dappEvmApprovedOrigins', [{ origin: 'https://app.satorinet.io', walletId: id }]]]);
    await toPage();
    await tick();
    // Lost or to be added again: the row of each says it.
    const rows = within(screen.getByTestId('live-magic-import-ask')).getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(rows.filter((li) => li.textContent!.includes(keeps)).map((li) => li.textContent!.split(' · ')[0])).toEqual(inRows);
    // Nor anywhere else on the page.
    expect(screen.getByTestId('live-magic-import-ask').textContent!.split('Satori tab')).toHaveLength(inRows.length + 1);
  }, 180_000);

  it('does not list a damaged entry as coming back, and says a wallet may be missing', async () => {
    await boot(moved);
    const keys = (phrases: string[]) =>
      hoisted.read.mockImplementation(async (again) =>
        again ? { status: 'found', values: { mnemonics: JSON.stringify(phrases) }, unreadable: [] } : { status: 'done' },
      );
    keys([LETTER, 'not a phrase']);
    await toPage();
    const page = screen.getByTestId('live-magic-import-ask');
    expect(page).toHaveTextContent('We found 1 wallet from the old version');
    expect(page).toHaveTextContent('It comes back without the app password. After that, the app offers to set a new one.');
    expect(page).toHaveTextContent('This one comes back:');
    expect(page).toHaveTextContent('could not be read, so a wallet may be missing here');
    expect(within(page).getByTestId('live-magic-wallet-words-0')).toBeInTheDocument();
    expect(within(page).queryByTestId('live-magic-wallet-words-1')).toBeNull();
    expect(screen.getByRole('button', { name: 'Bring it in' })).toBeInTheDocument();
    await press('Back to the password');
    // With no other key there is nothing to bring.
    keys(['not a phrase']);
    await forgot();
    await until(() => expect(row()).toBeInTheDocument());
    await press(BRING);
    await until(() => expect(screen.getByTestId('live-magic-import-lost')).toHaveTextContent('cannot be opened'));
    expect(screen.queryByRole('button', { name: /^Bring (it|them) in$/ })).toBeNull();
  }, 180_000);

  it('can be tried again after it did not work', async () => {
    await boot();
    await toPage();
    phone.spoil = () => {
      throw new Error('no space');
    };
    await bring('back');
    phone.spoil = () => undefined;
    hoisted.lock.mockClear();
    await press('Try again');
    await until(() => expect(screen.getByTestId('live-magic-import-ask')).toBeInTheDocument());
    // The press's pass went with the run, though nobody left.
    expect(hoisted.lock).toHaveBeenCalledTimes(1);
    await bring();
  }, 180_000);

  /** "Try again" on the screen in sight, after the app was left there: the phone's lock first, the screen kept
   *  where it does not let it. */
  async function retryAsksTheLock(screenOf: 'back' | 'failed'): Promise<void> {
    hoisted.lock.mockClear();
    hoisted.lock.mockResolvedValue('cancelled');
    hoisted.read.mockClear();
    await press('Try again');
    expect(hoisted.lock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alert')).toHaveTextContent("asks your phone's lock first, and the check was closed");
    expect(screen.getByTestId(`live-magic-import-${screenOf}`)).toBeInTheDocument();
    expect(hoisted.read).not.toHaveBeenCalled();
    hoisted.lock.mockResolvedValue('passed');
    hoisted.read.mockImplementation(async (again) => (again ? found : { status: 'done' }));
    await press('Try again');
    await until(() => expect(screen.getByTestId('live-magic-import-ask')).toBeInTheDocument());
    expect(hoisted.lock).toHaveBeenCalledTimes(2);
  }

  it('asks the phone\'s lock again at "Try again" where the keys could not be read, nobody having left', async () => {
    await boot();
    hoisted.read.mockImplementation(async (again) => (again ? { status: 'failed' } : { status: 'done' }));
    await forgot();
    await until(() => expect(row()).toBeInTheDocument());
    await press(BRING);
    await until(() => expect(screen.getByTestId('live-magic-import-failed')).toBeInTheDocument());
    await retryAsksTheLock('failed');
  }, 180_000);

  it('asks it too where the run did not work, left there or ended with nobody looking', async () => {
    await boot();
    await toPage();
    const noSpace = () => {
      throw new Error('no space');
    };
    phone.spoil = noSpace;
    await bring('back');
    await sight('hidden');
    await sight('visible');
    phone.spoil = () => undefined;
    await retryAsksTheLock('back');
    let fail!: () => void;
    phone.spoil = () => new Promise<void>((_done, reject) => (fail = () => reject(new Error('no space'))));
    const writes = phone.writes;
    await press('Bring them in');
    await until(() => expect(phone.writes).toBe(writes + 1));
    await sight('hidden');
    // Nothing of it while the run works.
    expect(phoneLockPassed()).toBe(true);
    await act(async () => fail());
    await until(() => expect(screen.getByTestId('live-magic-import-back')).toBeInTheDocument());
    await sight('visible');
    phone.spoil = () => undefined;
    await retryAsksTheLock('back');
  }, 180_000);

  it('leaves the ordinary "again" as it was when the app is left at "Try again"', async () => {
    await boot();
    await passPhoneLock();
    hoisted.read.mockImplementation(async (again) => (again ? { status: 'failed' } : { status: 'done' }));
    await act(async () => useOldVersionAgain.setState({ asked: true }));
    await until(() => expect(screen.getByTestId('live-magic-import-failed')).toBeInTheDocument());
    await sight('hidden');
    await sight('visible');
    expect(phoneLockPassed()).toBe(true);
    hoisted.lock.mockClear();
    hoisted.read.mockClear();
    await press('Try again');
    await until(() => expect(hoisted.read).toHaveBeenCalled());
    expect(hoisted.lock).not.toHaveBeenCalled();
  }, 180_000);

  it('cannot be pressed under an unlock that is still at work', async () => {
    await boot();
    let answer!: (ok: boolean) => void;
    vi.spyOn(liveService(), 'unlockApp').mockImplementation(() => new Promise<boolean>((done) => (answer = done)));
    fireEvent.change(screen.getByTestId('live-app-unlock'), { target: { value: 'not it' } });
    await press('Unlock');
    await forgot();
    await until(() => expect(row()).toBeInTheDocument());
    expect(row()).toBeDisabled();
    await press(BRING);
    expect(hoisted.lock).not.toHaveBeenCalled();
    await act(async () => answer(false));
    expect(row()).toBeEnabled();
  }, 180_000);

  it('cannot be pressed under a recovery code that is still at work', async () => {
    await boot(withCode(since));
    let answer!: () => void;
    vi.spyOn(liveService(), 'unlockWithRecoveryCode').mockImplementation(
      () => new Promise((done) => (answer = () => done({ ok: false, reason: 'wrong-code' }))),
    );
    await forgot();
    await press('I have my recovery code');
    for (const [id, value] of [['live-recover-code-input', code], ['live-recover-new-pw', 'a new password'], ['live-recover-new-pw2', 'a new password']]) {
      fireEvent.change(screen.getByTestId(id), { target: { value } });
    }
    await press('Open the wallet');
    fireEvent.click(screen.getByTestId('live-recover-code-back'));
    await until(() => expect(row()).toBeInTheDocument());
    expect(row()).toBeDisabled();
    await act(async () => answer());
    expect(row()).toBeEnabled();
  }, 180_000);

  it('cannot be pressed under a restore that is still at work', async () => {
    setStorageForTests(new MemoryStorageAdapter());
    const other = new LiveWalletService();
    await other.import(ZOO, '', 'mainnet', 'From a file');
    const { text } = await other.exportBackup('file password');
    await boot();
    let fail!: () => void;
    const write = vi
      .spyOn(liveService(), 'applyRestore')
      .mockImplementation(() => new Promise((_done, reject) => (fail = () => reject(new Error('no space')))));
    await forgot();
    await press('I have a backup file');
    const chosen = new File([text], 'backup.json', { type: 'application/json' });
    Object.defineProperty(chosen, 'text', { value: async () => text });
    await act(async () => void fireEvent.change(screen.getByTestId('live-rec-restore-file'), { target: { files: [chosen] } }));
    await until(() => expect(screen.getByTestId('live-rec-restore-pw')).toBeInTheDocument());
    fireEvent.change(screen.getByTestId('live-rec-restore-pw'), { target: { value: 'file password' } });
    await act(async () => void fireEvent.click(screen.getByTestId('live-rec-restore-read')));
    await until(() => expect(screen.getByTestId('live-rec-restore-preview')).toBeInTheDocument());
    await act(async () => void fireEvent.click(screen.getByTestId('live-rec-restore-replace')));
    await until(() => expect(write).toHaveBeenCalled());
    // Back is off, and the phone's does nothing: the button that brings them in is not reached.
    const back = screen.getByTestId('live-recover-file-back');
    expect(back).toBeDisabled();
    pressPhoneBack();
    fireEvent.click(back);
    await tick();
    expect(row()).toBeNull();
    await act(async () => fail());
    await until(() => expect(back).toBeEnabled());
  }, 180_000);

  it('leaves the ordinary "again" asking the app password, as it did', async () => {
    await boot();
    // Asked from inside, with the app's key gone (another window locked it).
    await act(async () => useOldVersionAgain.setState({ asked: true }));
    await until(() => expect(screen.getByTestId('live-magic-import-password')).toBeInTheDocument());
    expect(screen.queryByTestId('live-magic-import-ask')).toBeNull();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
  }, 180_000);
});
