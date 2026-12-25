/**
 * @vitest-environment jsdom
 *
 * Remove and Rename, pressed where they are (Settings and the Home switcher): on a phone that refuses the
 * write the screen says it did not happen, and on one that takes it, nothing. The store and the wallet service
 * are the real ones.
 */
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('../../services/prices', () => ({ fetchPrices: async () => ({}) }));

import { add, fresh, settle, WORDS_A, WORDS_B } from '../../test/wordsStore';
import { getStorage } from '../../services/storage';
import { useLiveStore } from '../../store/liveStore';
import { LiveHome } from './LiveHome';
import { LiveSettings } from './LiveSettings';
import { NavProvider } from './LiveNav';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** Two wallets, "Open" on screen. */
async function twoWallets() {
  const s = await fresh();
  const other = await add(s, WORDS_B, 'Other');
  const open = await add(s, WORDS_A, 'Open');
  await settle(100);
  return { s, open, other };
}

/** And from then on a record that cannot be written. */
async function refusingPhone() {
  const wallets = await twoWallets();
  const storage = getStorage();
  const set = storage.set.bind(storage);
  vi.spyOn(storage, 'set').mockImplementation(async (key, value) => {
    if (key === 'liveWallets') throw new Error('refused');
    await set(key, value);
  });
  return wallets;
}

const inApp = (page: ReactNode) =>
  render(<NavProvider value={{ tab: 'assets', section: 'home', openTab: () => {}, openSettings: () => {} }}>{page}</NavProvider>);
const settingsWallets = () => {
  inApp(<LiveSettings onBack={() => {}} onOpenAddressBook={() => {}} />);
  fireEvent.click(screen.getByTestId('live-settings-row-wallets'));
};
const homeSwitcher = () => {
  inApp(<LiveHome onReceive={() => {}} onSend={() => {}} onSelectAsset={() => {}} onSelectTx={() => {}} />);
  fireEvent.click(screen.getByTestId('live-wallet-switcher'));
};
/** The row of the switcher that is not on screen: the only one with Remove. */
const openOtherRowMenu = () => fireEvent.click(screen.getByRole('button', { name: 'More actions for Other' }));
const confirmRemove = () => fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
const notDone = () => screen.findByTestId('wallet-not-done');
const close = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByTestId('wallet-not-done')).toBeNull());
};

describe('where Remove and Rename are pressed, one that did not happen is said', () => {
  it('Settings, Remove', async () => {
    const { other } = await refusingPhone();
    settingsWallets();
    fireEvent.click(screen.getByTestId(`live-wallet-remove-${other}`));
    confirmRemove();

    const said = await notDone();
    expect(said.textContent).toContain('Not removed');
    expect(said.textContent).toContain('The wallet was not removed. Nothing was changed, please try again.');
    await close();
    expect(screen.getByTestId(`live-settings-wallet-${other}`)).toBeTruthy();
    // Said here, so the next screen that reads the store's error (Send) does not say it again.
    expect(useLiveStore.getState().error).toBeNull();
  }, 120_000);

  it('Settings, Rename', async () => {
    const { other } = await refusingPhone();
    settingsWallets();
    fireEvent.click(screen.getByTestId(`live-wallet-rename-${other}`));
    fireEvent.change(screen.getByDisplayValue('Other'), { target: { value: 'Better' } });
    fireEvent.click(screen.getByTestId(`live-wallet-rename-save-${other}`));

    expect((await notDone()).textContent).toContain('The new name was not saved.');
  }, 120_000);

  it('Home, Remove', async () => {
    await refusingPhone();
    homeSwitcher();
    openOtherRowMenu();
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    confirmRemove();

    expect((await notDone()).textContent).toContain('The wallet was not removed.');
  }, 120_000);

  it('Home, Rename', async () => {
    await refusingPhone();
    homeSwitcher();
    openOtherRowMenu();
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    const input = screen.getByDisplayValue('Other');
    fireEvent.change(input, { target: { value: 'Better' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect((await notDone()).textContent).toContain('The new name was not saved.');
  }, 120_000);
});

/** The store's own Remove or Rename, watched from before the screen is drawn. */
const watch = (action: 'removeWallet' | 'renameWallet') => vi.spyOn(useLiveStore.getState(), action);
/** Till the screen that asked has its answer: before that, no box is no news. */
const answered = async (asked: ReturnType<typeof watch>) => {
  await waitFor(() => expect(asked).toHaveBeenCalled());
  await act(async () => void (await asked.mock.results.at(-1)!.value));
};
const names = () => useLiveStore.getState().wallets.map((w) => w.name);

describe('and one that happened shows no box', () => {
  it('Settings, Remove', async () => {
    const { other } = await twoWallets();
    const asked = watch('removeWallet');
    settingsWallets();
    fireEvent.click(screen.getByTestId(`live-wallet-remove-${other}`));
    confirmRemove();

    await answered(asked);
    expect(names()).toEqual(['Open']);
    expect(screen.queryByTestId('wallet-not-done')).toBeNull();
  }, 120_000);

  it('Settings, Rename', async () => {
    const { other } = await twoWallets();
    const asked = watch('renameWallet');
    settingsWallets();
    fireEvent.click(screen.getByTestId(`live-wallet-rename-${other}`));
    fireEvent.change(screen.getByDisplayValue('Other'), { target: { value: 'Better' } });
    fireEvent.click(screen.getByTestId(`live-wallet-rename-save-${other}`));

    await answered(asked);
    expect(names()).toEqual(['Better', 'Open']);
    expect(screen.queryByTestId('wallet-not-done')).toBeNull();
  }, 120_000);

  it('Home, Remove', async () => {
    await twoWallets();
    const asked = watch('removeWallet');
    homeSwitcher();
    openOtherRowMenu();
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    confirmRemove();

    await answered(asked);
    expect(names()).toEqual(['Open']);
    expect(screen.queryByTestId('wallet-not-done')).toBeNull();
  }, 120_000);

  it('Home, Rename', async () => {
    await twoWallets();
    const asked = watch('renameWallet');
    homeSwitcher();
    openOtherRowMenu();
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    const input = screen.getByDisplayValue('Other');
    fireEvent.change(input, { target: { value: 'Better' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await answered(asked);
    expect(names()).toEqual(['Better', 'Open']);
    expect(screen.queryByTestId('wallet-not-done')).toBeNull();
  }, 120_000);
});
