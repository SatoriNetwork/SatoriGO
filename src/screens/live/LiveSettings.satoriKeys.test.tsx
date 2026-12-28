/**
 * @vitest-environment jsdom
 *
 * Settings > Satori, where the Satori section is React Native's (the shell's switch): for the open account, on
 * (the Satori tab's own question and yes) and off. The words are BIP-39's test words ("abandon" eleven times,
 * "about"), published and worthless.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { NativeSatoriKeys, SatoriKeysEntry } from '../../platform/types';

const phone = vi.hoisted(() => ({ keys: null as NativeSatoriKeys | null }));
vi.mock('#platform-native', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  get nativeSatoriKeys() {
    return phone.keys;
  },
}));
vi.mock('../../services/prices', () => ({ fetchPrices: async () => ({}) }));
vi.mock('../../services/chain/engine', async (original) => ({
  ...(await original<typeof import('../../services/chain/engine')>()),
  loadEvmModules: async () => await import('../../services/chain/evm'),
}));

import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import { liveService, useLiveStore } from '../../store/liveStore';
import { pressPhoneBack } from '../../test/pressBack';
import { LiveSettings } from './LiveSettings';
import { NavProvider } from './LiveNav';

const WORDS = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const ACCOUNT = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
const ALIAS = '2659fd5925c4c94454eae5a9ec5cdc523d1bd6f841f321b6ca351fd678fd15a1';
const OFF_SAYS = 'This phone no longer predicts for this account, and a stake made with it stays staked on Base.';
const NEEDS_BASE = 'Satori works with the account that is open in your wallet. Open one with Base, then come back.';

const NAV = { tab: 'assets' as const, section: 'settings' as const, openTab: () => {}, openSettings: () => {} };

/** The phone's Satori keys: the switch, and what is on. */
function fakeKeys(on = true) {
  const kept = new Set<string>();
  const put: SatoriKeysEntry[] = [];
  const keys: NativeSatoriKeys = {
    on: async () => on,
    list: async () => [...kept],
    put: async (entry) => {
      put.push(entry);
      kept.add(entry.address.toLowerCase());
    },
    rename: async () => undefined,
    remove: async (address) => void kept.delete(address.toLowerCase()),
    removeAll: async () => kept.clear(),
  };
  return { keys, kept, put };
}

let phoneKeys: ReturnType<typeof fakeKeys>;

const turn = () => act(async () => new Promise<void>((r) => void setImmediate(r)));
const settle = async () => {
  for (let i = 0; i < 5; i++) await turn();
};
async function open(wallet: { family: 'evm' | 'utxo' } = { family: 'evm' }) {
  const id = liveService().activeWalletId()!;
  useLiveStore.setState({
    wallets: [{ id, name: 'Savings', address: ACCOUNT, active: true, passwordless: false, kind: 'seed', ...wallet }] as never,
    activeWalletId: id,
    loadWallets: async () => {},
  });
  render(
    <NavProvider value={NAV}>
      <LiveSettings onBack={() => {}} onOpenAddressBook={() => {}} />
    </NavProvider>,
  );
  await settle();
}
const row = () => screen.queryByTestId('live-settings-row-satori');
const press = async (el: Element) => {
  await act(async () => void fireEvent.click(el));
  await settle();
};
const sheet = () => screen.queryByTestId('satori-keys-sheet');
const theSwitch = () => screen.getByRole('switch', { name: 'Satori for this account' });
const reads = () => theSwitch().getAttribute('aria-checked');
const toSatori = async () => press(row()!);
/** Past the sheet's first second, in which its yes takes no press. */
const sayYes = async () => {
  await act(async () => void vi.advanceTimersByTime(1000));
  await press(screen.getByRole('button', { name: 'Turn on' }));
};

beforeEach(async () => {
  setStorageForTests(new MemoryStorageAdapter());
  useLiveStore.getState().lock();
  await liveService().reset();
  await liveService().import(WORDS, 'password123', 'mainnet', undefined, '', { family: 'evm' });
  phoneKeys = fakeKeys();
  phone.keys = phoneKeys.keys;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('Settings > Satori', () => {
  it('is a row titled Satori, in Basic mode too, only where the switch is on', async () => {
    await open();
    expect(row()!.querySelector('.row-title')!.textContent).toBe('Satori');
    cleanup();
    phone.keys = fakeKeys(false).keys;
    await open();
    expect(row()).toBeNull();
    cleanup();
    phone.keys = null;
    await open();
    expect(row()).toBeNull();
  });

  it('shows no row until the shell has said the switch is on, nor where it cannot say', async () => {
    for (const on of [() => new Promise<boolean>(() => {}), async () => Promise.reject(new Error('no answer'))]) {
      phoneKeys.keys.on = on;
      await open();
      expect(row()).toBeNull();
      cleanup();
    }
  });

  it('does not show an account as off where the phone cannot say which are on: no switch, and why', async () => {
    phoneKeys.kept.add(ACCOUNT.toLowerCase());
    phoneKeys.keys.list = async () => Promise.reject(new Error('the folder cannot be listed'));
    await open();
    await toSatori();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.getByRole('alert').textContent).toBe('Could not read which accounts have Satori on.');
  });

  it('turns it off also where the choice cannot be remembered', async () => {
    phoneKeys.kept.add(ACCOUNT.toLowerCase());
    await open();
    await toSatori();
    const storage = (await import('../../services/storage')).getStorage();
    const set = storage.set.bind(storage);
    vi.spyOn(storage, 'set').mockImplementation(async (key, value) => {
      if (key === 'satoriNotNow') throw new Error('full');
      await set(key, value);
    });
    await press(theSwitch());
    expect([...phoneKeys.kept]).toEqual([]);
    expect(reads()).toBe('false');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('turns Satori on for the open account by the tab’s own question and yes', async () => {
    await open();
    await toSatori();
    expect(reads()).toBe('false');
    await press(theSwitch());
    expect(sheet()).toHaveTextContent('Turn Satori on for this account?');
    expect(sheet()).toHaveTextContent('Savings');
    await sayYes();
    expect(phoneKeys.put.map((e) => [e.address, e.name, e.alias])).toEqual([[ACCOUNT, 'Savings', ALIAS]]);
    expect(sheet()).toBeNull();
    expect(reads()).toBe('true');
  });

  it('asks again from here after a Not now; the phone’s Back is a Not now', async () => {
    await open();
    await toSatori();
    await press(theSwitch());
    pressPhoneBack();
    await settle();
    expect(sheet()).toBeNull();
    expect(reads()).toBe('false');
    await press(theSwitch());
    await sayYes();
    expect(reads()).toBe('true');
  });

  it('turns it off, saying what that leaves, and the tab does not ask about it again', async () => {
    phoneKeys.kept.add(ACCOUNT.toLowerCase());
    phoneKeys.kept.add('0x' + '11'.repeat(20));
    await open();
    await toSatori();
    expect(reads()).toBe('true');
    expect(screen.queryByText(OFF_SAYS)).toBeNull();
    await press(theSwitch());
    expect([...phoneKeys.kept]).toEqual(['0x' + '11'.repeat(20)]);
    expect(reads()).toBe('false');
    expect(screen.getByRole('status').textContent).toBe(OFF_SAYS);
    expect(await (await import('../../services/storage')).getStorage().get('satoriNotNow')).toEqual([ACCOUNT.toLowerCase()]);
  });

  it('says why where the phone did not turn it off, and stays on', async () => {
    const refusal = 'Your phone could not turn Satori off. Try again.';
    phoneKeys.kept.add(ACCOUNT.toLowerCase());
    phoneKeys.keys.remove = async () => Promise.reject(new Error(refusal));
    await open();
    await toSatori();
    await press(theSwitch());
    expect(screen.getByRole('alert').textContent).toBe(refusal);
    expect(reads()).toBe('true');
    expect(screen.queryByText(OFF_SAYS)).toBeNull();
  });

  it('says what an account with no Base needs, with no switch', async () => {
    await open({ family: 'utxo' });
    await toSatori();
    expect(screen.getByText(NEEDS_BASE)).toBeTruthy();
    expect(screen.queryByRole('switch')).toBeNull();
  });
});
