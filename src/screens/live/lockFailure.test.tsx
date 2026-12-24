/**
 * @vitest-environment jsdom
 *
 * A lock screen whose unlock fails: only where the cipher refused the password is it called wrong and a
 * saved one deleted. The key derivation failing (scrypt's memory not to be had on a full phone) keeps
 * every saved password and the button, and the screen says that it could not open.
 *
 * The screens, the store, the wallet service and its records are the real ones. The phone's biometric is
 * stubbed, and scrypt made to fail on demand.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const phone = vi.hoisted(() => ({
  saved: new Map<string, string>(),
  noMemory: false,
}));

vi.mock('@noble/hashes/scrypt', async (original) => {
  const actual = await original<typeof import('@noble/hashes/scrypt')>();
  return {
    ...actual,
    scryptAsync: (...args: Parameters<typeof actual.scryptAsync>) =>
      phone.noMemory ? Promise.reject(new RangeError('Array buffer allocation failed')) : actual.scryptAsync(...args),
  };
});

vi.mock('#platform-native', async (original) => ({
  ...(await original<typeof import('#platform-native')>()),
  nativeHaptic: () => undefined,
  nativeBiometric: {
    kind: async () => 'fingerprint',
    save: async (slot: string, password: string) => void phone.saved.set(slot, password),
    has: async (slot: string) => phone.saved.has(slot),
    read: async (slot: string) => ({ value: phone.saved.get(slot)! }),
    removeAll: async () => phone.saved.clear(),
  },
}));

vi.mock('../../services/prices', () => ({ fetchPrices: async () => ({}) }));

import { LiveAppLock } from './LiveAppLock';
import { LiveLock } from './LiveLock';
import { LiveMagicImport } from './LiveMagicImport';
import { liveService, useLiveStore } from '../../store/liveStore';
import { LiveWalletService } from '../../services/chain/liveWallet';
import type { ElectrumClient } from '../../services/chain/electrumTypes';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';

const WORDS = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const OTHER_WORDS = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const THIRD_WORDS = 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above';
const APP_PW = 'the app password';
const OWN_PW = 'a password of its own';
const WRONG = 'Incorrect password. Try again.';
const SHUT = 'Could not open this wallet. Try again.';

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

const storage = new MemoryStorageAdapter();
const ids: Record<string, string> = {};

/** One wallet with its own password, one with none, and one under the app password. */
beforeAll(async () => {
  setStorageForTests(storage);
  const svc = new LiveWalletService(offline);
  await svc.import(WORDS, OWN_PW, 'mainnet', 'Own');
  await svc.import(OTHER_WORDS, '', 'mainnet', 'None');
  await svc.setAppPassword(APP_PW);
  await svc.import(THIRD_WORDS, APP_PW, 'mainnet', 'Moved');
  // Unlocked while there is an app password, it moves to the app's key.
  await svc.unlock(APP_PW);
  for (const w of await svc.listWallets()) {
    ids[w.name] = w.id;
    expect(!!w.appProtected).toBe(w.name === 'Moved');
  }
  await storage.set('biometricUnlock', true);
}, 120_000);

beforeEach(() => {
  vi.stubGlobal('__NATIVE__', true);
  setStorageForTests(storage);
  phone.noMemory = false;
  phone.saved = new Map();
  useLiveStore.setState({ error: null, appPasswordSet: true, appUnlocked: false });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const button = () => screen.queryByTestId('live-biometric-unlock');
const note = () => screen.queryByTestId('live-biometric-note');
const settled = () => new Promise((done) => setTimeout(done, 100));
const type = (field: string, password: string) => {
  const input = screen.getByTestId(field);
  fireEvent.change(input, { target: { value: password } });
  fireEvent.submit(input.closest('form')!);
};

/** The lock screen of one wallet, chosen on the store's own service. */
async function walletLock(name: string) {
  await liveService().switchWallet(ids[name]);
  await useLiveStore.getState().loadWallets();
  expect(useLiveStore.getState().activeWalletId).toBe(ids[name]);
  return <LiveLock />;
}

const keys = {
  read: async () => ({ status: 'found' as const, values: { mnemonics: JSON.stringify([OTHER_WORDS]) }, unreadable: [] }),
  kept: async () => ({ status: 'kept' as const }),
  finish: async () => undefined,
};

describe.each([
  ['the app lock', async () => <LiveAppLock />, 'app', APP_PW, 'live-app-unlock'],
  ['the lock of a wallet under the app password', () => walletLock('Moved'), 'app', APP_PW, 'live-unlock'],
  ['the lock of a wallet with its own password', () => walletLock('Own'), 'own', OWN_PW, 'live-unlock'],
])('%s', (_name, shown, kind, password, field) => {
  const slot = () => (kind === 'app' ? 'app' : `wallet:${ids.Own}`);

  it('keeps the saved passwords and the button when the key cannot be derived, and does not call the password wrong', async () => {
    phone.saved.set(slot(), password).set('wallet:other', 'another');
    const view = await shown();
    phone.noMemory = true;
    render(view);
    await screen.findByText(SHUT, undefined, { timeout: 20_000 });
    await settled();
    expect(phone.saved.size).toBe(2);
    expect(button()).toBeTruthy();
    expect(note()).toBeNull();
    expect(screen.queryByText(WRONG)).toBeNull();
  }, 60_000);

  it('says the same of a typed password, and calls a wrong one wrong', async () => {
    const view = await shown();
    phone.noMemory = true;
    render(view);
    type(field, password);
    await screen.findByText(SHUT, undefined, { timeout: 20_000 });
    expect(screen.queryByText(WRONG)).toBeNull();
    phone.noMemory = false;
    type(field, 'not the password');
    await screen.findByText(WRONG, undefined, { timeout: 20_000 });
  }, 60_000);

  it('deletes a saved password the cipher refuses', async () => {
    phone.saved.set(slot(), 'not the password');
    render(await shown());
    await waitFor(() => expect(note()).toBeTruthy(), { timeout: 20_000 });
    expect(phone.saved.size).toBe(0);
    expect(button()).toBeNull();
    expect(screen.getByText(WRONG)).toBeTruthy();
  }, 60_000);
});

describe('the lock of a wallet with no password', () => {
  it('says that it could not open, where it opens by itself and the key cannot be derived', async () => {
    useLiveStore.setState({ appPasswordSet: false });
    const view = await walletLock('None');
    render(view);
    phone.noMemory = true;
    await useLiveStore.getState().unlock('');
    await screen.findByText(SHUT, undefined, { timeout: 20_000 });
  }, 60_000);
});

describe("the old version's screen", () => {
  it('keeps the saved passwords when the key cannot be derived', async () => {
    phone.saved.set('app', APP_PW).set('wallet:other', 'another');
    phone.noMemory = true;
    render(<LiveMagicImport keys={keys} onDone={() => undefined} />);
    await screen.findByTestId('live-magic-import-failed', undefined, { timeout: 20_000 });
    await settled();
    expect(phone.saved.size).toBe(2);
    expect(screen.queryByText(WRONG)).toBeNull();
    phone.noMemory = false;
    fireEvent.click(screen.getByText('Try again'));
    await screen.findByTestId('live-magic-import-password');
    // Asked again by the screen itself: no note, the button as before.
    await waitFor(() => expect(button()).toBeTruthy());
    expect(note()).toBeNull();
  }, 60_000);

  it('deletes a saved password the cipher refuses', async () => {
    phone.saved.set('app', 'not the password');
    render(<LiveMagicImport keys={keys} onDone={() => undefined} />);
    await waitFor(() => expect(note()).toBeTruthy(), { timeout: 20_000 });
    expect(phone.saved.size).toBe(0);
    expect(screen.getByText(WRONG)).toBeTruthy();
  }, 60_000);
});
