/**
 * @vitest-environment jsdom
 *
 * A WALLET'S OWN PASSWORD SET, CHANGED OR TAKEN OFF IS KNOWN AT ONCE, with no restart: by the store's wallet
 * list, by what a send asks and by the lock screen. In the Android app on a phone with a lock. The real store
 * over the real wallet service and real scrypt. BIP39's own vectors.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';

vi.mock('#platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#platform-native')>()),
  nativePhoneLock: async () => 'passed' as const,
  nativeHaptic: () => undefined,
}));
vi.mock('../../services/prices', () => ({ fetchPrices: async () => ({}) }));
vi.mock('../../services/chain/engine', async (original) => ({
  ...(await original<typeof import('../../services/chain/engine')>()),
  loadEvmModules: async () => await import('../../services/chain/evm'),
}));

import { getStorage } from '../../services/storage';
import { useLiveStore } from '../../store/liveStore';
import { OWN_PW, ownPasswordWallet } from '../../test/oldAppWallets';
import { APP_PW } from '../../test/protectedWallet';
import { add, fresh, WORDS_A } from '../../test/wordsStore';
import { LiveLock } from './LiveLock';
import { useSendAsks } from './pageParts';

vi.setConfig({ testTimeout: 180_000 });

const NEW_PW = 'the password just set';
const SLOW = { timeout: 60_000 };
const state = () => useLiveStore.getState();
const listed = () => state().wallets.find((w) => w.id === state().activeWalletId)!;
const box = () => screen.queryByPlaceholderText('Enter your password');
const openButton = () => screen.queryByRole('button', { name: 'Open wallet' });

function type(password: string) {
  fireEvent.change(box()!, { target: { value: password } });
  fireEvent.submit(box()!.closest('form')!);
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  state().stopAutoRefresh();
});

describe("a wallet's own password, known to the running app at once", () => {
  it('set on a wallet that had none: sends ask it, the lock screen has its box and it opens', async () => {
    const s = await fresh();
    await add(s, WORDS_A, 'Wallet');
    state().setRequirePasswordToSend(true);
    expect(listed().passwordless).toBe(true);

    expect(await state().changePassword('', NEW_PW)).toEqual({ ok: true });

    expect(listed().passwordless, 'the list the store holds').toBe(false);
    const asks = renderHook(() => useSendAsks()).result.current;
    expect(asks.askPassword, 'a send asks it').toBe(true);
    expect(await asks.passes('another password')).toBe(false);
    expect(await asks.passes(NEW_PW)).toBe(true);

    state().lock();
    render(<LiveLock />);
    expect(openButton(), 'no way in with nothing typed').toBeNull();
    type(NEW_PW);
    await waitFor(() => expect(state().phase).toBe('ready'), SLOW);
  });

  it('changed, then taken off: the new one opens, and then "Open wallet" with no box', async () => {
    const s = await fresh();
    await ownPasswordWallet(s);
    state().setRequirePasswordToSend(true);

    expect(await state().changePassword(OWN_PW, NEW_PW)).toEqual({ ok: true });
    state().lock();
    render(<LiveLock />);
    type(OWN_PW);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Incorrect password.'), SLOW);
    type(NEW_PW);
    await waitFor(() => expect(state().phase).toBe('ready'), SLOW);
    cleanup();

    expect(await state().changePassword(NEW_PW, '')).toEqual({ ok: true });

    expect(listed().passwordless, 'the list the store holds').toBe(true);
    expect(renderHook(() => useSendAsks()).result.current.askPassword, 'a send asks none').toBe(false);
    state().lock();
    render(<LiveLock />);
    expect(box(), 'no password box').toBeNull();
    fireEvent.click(openButton()!);
    await waitFor(() => expect(state().phase).toBe('ready'), SLOW);
  });

  it('a lock lands while an unlock moves the wallet under the app password: the list says it moved', async () => {
    const s = await fresh();
    const id = await ownPasswordWallet(s);
    expect((await state().setAppPassword(APP_PW)).ok).toBe(true);
    const storage = getStorage();
    const set = storage.set.bind(storage);
    storage.set = async (key, value) => {
      await set(key, value);
      const wallets = (value as { wallets?: { id: string; vault: { version?: number } }[] } | null)?.wallets;
      if (wallets?.some((w) => w.id === id && w.vault.version === 2)) state().lock();
    };

    expect(await state().unlock(OWN_PW)).toBe(false);

    expect(state().phase).toBe('app-locked');
    await waitFor(() => expect(listed().appProtected, 'the list the store holds').toBe(true));
  });
});
