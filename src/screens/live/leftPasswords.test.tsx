/**
 * @vitest-environment jsdom
 *
 * A wallet removed from the phone, or moved to the app password, has no password of its own any more, so
 * none is left saved behind the fingerprint. One left behind kept the phone from making a new key pair
 * once the old one was gone, so the fingerprint button did nothing, after the right password too.
 *
 * The screens, the store, the wallet service and its records are the real ones. The phone's biometric is
 * stubbed with the two rules of BiometricVault.kt and BiometricKey.kt that matter here (their own tests
 * hold the real ones): only a wallet's saved password is ever dropped by `keepWallets`, and where the
 * pair is gone none is made while another slot's password is saved.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const phone = vi.hoisted(() => ({
  saved: new Map<string, string>(),
  /** The phone's key pair deleted, as Android 12 and up does with the screen lock. */
  pairGone: false,
  /** An iPhone or older build whose plugin has no such method. */
  noMethod: false,
  wiped: 0,
  /** Every slot a password was saved under. */
  writes: [] as string[],
}));

vi.mock('#platform-native', async (original) => ({
  ...(await original<typeof import('#platform-native')>()),
  nativeHaptic: () => undefined,
  nativeBiometric: {
    kind: async () => 'fingerprint',
    save: async (slot: string, password: string) => {
      if (phone.pairGone && [...phone.saved.keys()].some((other) => other !== slot)) throw new Error('no biometric key');
      phone.pairGone = false;
      phone.writes.push(slot);
      phone.saved.set(slot, password);
    },
    has: async (slot: string) => phone.saved.has(slot),
    read: async (slot: string) => (phone.pairGone ? { value: null, outcome: 'failed' } : { value: phone.saved.get(slot)! }),
    keepWallets: async (kept: string[]) => {
      if (phone.noMethod) throw new Error('"SecureVault.keepWalletBiometric()" is not implemented on ios');
      for (const slot of [...phone.saved.keys()]) if (slot.startsWith('wallet:') && !kept.includes(slot)) phone.saved.delete(slot);
    },
    removeAll: async () => {
      phone.wiped++;
      phone.saved.clear();
    },
  },
}));

vi.mock('../../services/prices', () => ({ fetchPrices: async () => ({}) }));

import { LiveAppLock } from './LiveAppLock';
import { LiveLock } from './LiveLock';
import { liveService, useLiveStore } from '../../store/liveStore';
import { LiveWalletService } from '../../services/chain/liveWallet';
import type { ElectrumClient } from '../../services/chain/electrumTypes';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';

const APP_PW = 'the app password';
const OWN_PW = 'a password of its own';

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

const ids: Record<string, string> = {};
const record: [string, unknown][] = [];
let storage: MemoryStorageAdapter;

/** Two wallets with their own password, one with none, and one under the app password. */
beforeAll(async () => {
  const first = new MemoryStorageAdapter();
  setStorageForTests(first);
  const svc = new LiveWalletService(offline);
  await svc.import('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about', OWN_PW, 'mainnet', 'Own');
  await svc.import('zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong', OWN_PW, 'mainnet', 'Other');
  await svc.import('legal winner thank year wave sausage worth useful legal winner thank yellow', '', 'mainnet', 'None');
  await svc.setAppPassword(APP_PW);
  await svc.import('letter advice cage absurd amount doctor acoustic avoid letter advice cage above', APP_PW, 'mainnet', 'Moved');
  await svc.unlock(APP_PW);
  for (const w of await svc.listWallets()) ids[w.name] = w.id;
  for (const key of await first.keys()) record.push([key, await first.get(key)]);
}, 120_000);

beforeEach(async () => {
  vi.stubGlobal('__NATIVE__', true);
  storage = new MemoryStorageAdapter();
  for (const [key, value] of record) await storage.set(key, structuredClone(value));
  await storage.set('biometricUnlock', true);
  setStorageForTests(storage);
  phone.saved = new Map();
  phone.pairGone = false;
  phone.noMethod = false;
  phone.wiped = 0;
  phone.writes = [];
  useLiveStore.getState().lock();
  useLiveStore.setState({ error: null, appPasswordSet: true, appUnlocked: false, wallets: [], activeWalletId: null });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const own = () => `wallet:${ids.Own}`;
const other = () => `wallet:${ids.Other}`;
const slots = () => [...phone.saved.keys()].sort();
const sorted = (...names: string[]) => names.sort();
const settled = () => new Promise((done) => setTimeout(done, 100));
const listed = async (name: string) => (await liveService().listWallets()).find((w) => w.id === ids[name]);

const button = () => screen.queryByTestId('live-biometric-unlock');
const note = () => screen.queryByTestId('live-biometric-note');
const type = (field: string, password: string) => {
  const input = screen.getByTestId(field);
  fireEvent.change(input, { target: { value: password } });
  fireEvent.submit(input.closest('form')!);
};

/** The lock screen of `Own`, with the app password held or not: held, unlocking `Own` moves it to it. */
async function ownLock(appUnlocked: boolean) {
  if (appUnlocked) expect(await liveService().unlockApp(APP_PW)).toBe(true);
  await liveService().switchWallet(ids.Own);
  useLiveStore.setState({ wallets: await liveService().listWallets(), activeWalletId: ids.Own, appUnlocked });
  render(<LiveLock />);
}
const opened = () => waitFor(() => expect(useLiveStore.getState().phase).toBe('ready'), { timeout: 30_000 });

describe('a wallet removed from the phone', () => {
  it('leaves no saved password of its own, the others and the app password kept', async () => {
    phone.saved.set('app', APP_PW).set(own(), OWN_PW).set(other(), OWN_PW);
    await useLiveStore.getState().removeWallet(ids.Own);
    expect(await listed('Own')).toBeUndefined();
    expect(slots()).toEqual(sorted('app', other()));
    expect(phone.wiped).toBe(0);
  });

  it('does so for the last wallet too', async () => {
    for (const name of ['Own', 'None', 'Moved']) await useLiveStore.getState().removeWallet(ids[name]);
    phone.saved.set('app', APP_PW).set(other(), OWN_PW);
    await useLiveStore.getState().removeWallet(ids.Other);
    expect(useLiveStore.getState().phase).toBe('onboarding');
    expect(slots()).toEqual(['app']);
    expect(phone.wiped).toBe(0);
  });

  it('goes all the same on a phone whose app has no way to drop one, and nothing saved is deleted', async () => {
    phone.noMethod = true;
    phone.saved.set('app', APP_PW).set(own(), OWN_PW);
    await useLiveStore.getState().removeWallet(ids.Own);
    expect(await listed('Own')).toBeUndefined();
    expect(useLiveStore.getState().error).toBeNull();
    expect(slots()).toEqual(sorted('app', own()));
  });
});

describe('a wallet moved to the app password', () => {
  it('does not have the password typed for it saved', async () => {
    phone.saved.set('app', APP_PW).set(other(), OWN_PW);
    await ownLock(true);
    type('live-unlock', OWN_PW);
    await opened();
    await settled();
    expect((await listed('Own'))?.appProtected).toBe(true);
    expect(phone.writes).toEqual([]);
    expect(slots()).toEqual(sorted('app', other()));
  }, 60_000);

  it('has the one it had deleted, the others kept', async () => {
    // The lock screen asks for the fingerprint by itself, and the saved password opens and moves the wallet.
    phone.saved.set('app', APP_PW).set(own(), OWN_PW).set(other(), OWN_PW);
    await ownLock(true);
    await opened();
    await settled();
    expect((await listed('Own'))?.appProtected).toBe(true);
    expect(slots()).toEqual(sorted('app', other()));
    expect(phone.wiped).toBe(0);
  }, 60_000);

  it('keeps it where the person chose to keep its own password', async () => {
    await ownLock(true);
    fireEvent.click(screen.getByTestId('live-lock-keep-own-password'));
    type('live-unlock', OWN_PW);
    await opened();
    await waitFor(() => expect(phone.saved.get(own())).toBe(OWN_PW));
    expect((await listed('Own'))?.appProtected).toBeFalsy();
  }, 60_000);

  it('keeps it where the app password was not held, so nothing moved', async () => {
    await ownLock(false);
    type('live-unlock', OWN_PW);
    await opened();
    await waitFor(() => expect(phone.saved.get(own())).toBe(OWN_PW));
  }, 60_000);
});

describe('saved passwords left over on a phone', () => {
  it('go when the wallet list is read: of a wallet gone, moved or with no password, and no other', async () => {
    for (const slot of ['app', 'wallet:long-gone', `wallet:${ids.Moved}`, `wallet:${ids.None}`, own(), other()]) phone.saved.set(slot, 'x');
    await useLiveStore.getState().loadWallets();
    await waitFor(() => expect(slots()).toEqual(sorted('app', own(), other())));
    expect(phone.wiped).toBe(0);
  });

  it('stay where the wallet list cannot be read', async () => {
    phone.saved.set('app', 'x').set('wallet:long-gone', 'x');
    vi.spyOn(storage, 'get').mockRejectedValue(new Error('Your phone could not read your wallets just now.'));
    await useLiveStore.getState().loadWallets();
    await settled();
    expect(phone.saved.size).toBe(2);
  });
});

describe('the fingerprint after the screen lock was removed and set again', () => {
  it('works again once the app password is typed, where a wallet with its own password was removed before', async () => {
    phone.saved.set('app', APP_PW).set(own(), OWN_PW);
    await useLiveStore.getState().removeWallet(ids.Own);
    phone.pairGone = true;
    useLiveStore.getState().lock();
    render(<LiveAppLock />);
    await waitFor(() => expect(button()).toBeTruthy());
    await settled();
    fireEvent.click(button()!);
    await waitFor(() => expect(note()?.textContent).toContain('turn Fingerprint off and on again'));
    type('live-app-unlock', APP_PW);
    await waitFor(() => expect(phone.pairGone).toBe(false), { timeout: 30_000 });
    cleanup();
    useLiveStore.getState().lock();
    render(<LiveAppLock />);
    // The saved password opens the app by itself.
    await waitFor(() => expect(useLiveStore.getState().appUnlocked).toBe(true), { timeout: 30_000 });
  }, 120_000);
});
