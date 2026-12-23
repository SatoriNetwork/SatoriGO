/**
 * @vitest-environment jsdom
 *
 * The old app let two wallets have one name. Where such a name is all that says which wallet is
 * picked, removed or spent from, the short address stands beside it; a name nobody shares is as it was.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('../../services/prices', () => ({ fetchPrices: async () => ({}) }));
vi.mock('../../services/chain/engine', async (original) => ({
  ...(await original<typeof import('../../services/chain/engine')>()),
  loadEvmModules: async () => await import('../../services/chain/evm'),
}));

import { add, fresh, WORDS_A, WORDS_B, WORDS_C } from '../../test/wordsStore';
import { useLiveStore } from '../../store/liveStore';
import type { WalletSummary } from '../../services/chain/liveWallet';
import { LiveHome } from './LiveHome';
import { LiveLock } from './LiveLock';
import { NavProvider } from './LiveNav';
import { LiveSettings } from './LiveSettings';
import { MyWalletsPicker } from './RecipientPickers';
import { shortAccountAddress } from './walletGroups';

afterEach(cleanup);

const ONE = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
const TWO = '0x6Fac4D18c912343BF86fa7049364Dd4E424Ab9C0';
const THREE = '0xb6716976A3ebe8D39aCEB04372f22Ff8e6802D7A';

describe('the chips of "My wallets"', () => {
  const wallets = [
    { id: '1', name: 'Savings', address: ONE },
    { id: '2', name: 'Savings', address: TWO },
    { id: '3', name: 'Spending', address: THREE },
  ];
  const chip = (i: number) => screen.getByTestId(`t-wallet-${i}`);
  const show = () => render(<MyWalletsPicker wallets={wallets} current="" onPick={() => {}} testIdPrefix="t" />);

  it('two of one name each show their short address, and say it', () => {
    show();
    for (const [i, address] of [ONE, TWO].entries()) {
      const named = `Savings (${shortAccountAddress(address)})`;
      expect(chip(i).textContent).toBe(named);
      expect(chip(i).getAttribute('aria-label')).toBe(`Send to my wallet ${named}`);
    }
  });

  it('a name nobody shares is the name alone', () => {
    show();
    expect(chip(2).textContent).toBe('Spending');
    expect(chip(2).getAttribute('aria-label')).toBe('Send to my wallet Spending');
    expect(chip(2).querySelectorAll('span')).toHaveLength(1);
  });
});

/** Two sets of words called "Savings", and a third, on screen, called "Spending". */
async function namesakes() {
  const s = await fresh();
  const b = await add(s, WORDS_B, 'Savings');
  const a = await add(s, WORDS_A, 'Savings');
  const other = await add(s, WORDS_C, 'Spending');
  const short = (id: string) => shortAccountAddress(s().wallets.find((w) => w.id === id)!.address);
  return { a, b, other, short };
}

const nav = { tab: 'assets' as const, section: 'settings' as const, openTab: () => {}, openSettings: () => {} };
const settings = () =>
  render(
    <NavProvider value={nav}>
      <LiveSettings onBack={() => {}} onOpenAddressBook={() => {}} />
    </NavProvider>,
  );

describe('removing from home', () => {
  const ask = (row: number) => {
    cleanup();
    render(
      <NavProvider value={nav}>
        <LiveHome onReceive={() => {}} onSend={() => {}} onSelectAsset={() => {}} onSelectTx={() => {}} />
      </NavProvider>,
    );
    fireEvent.click(screen.getByTestId('live-wallet-switcher'));
    fireEvent.click(screen.getByTestId(`live-wallet-more-${row}`));
    fireEvent.click(screen.getByTestId(`live-wallet-delete-${row}`));
  };

  it('the question says which of two, and of a name nobody shares nothing more', async () => {
    const { b, short } = await namesakes();
    ask(0);
    expect(screen.getByText(`Remove "Savings" (${short(b)})?`)).toBeTruthy();
    // The third wallet cannot be removed while it is on screen: another is opened.
    await useLiveStore.getState().switchWallet(b);
    ask(2);
    expect(screen.getByText('Remove "Spending"?')).toBeTruthy();
  }, 120_000);
});

describe('Settings', () => {
  it('each row of two of one name carries its address, and Remove asks with it', async () => {
    const { a, b, other, short } = await namesakes();
    useLiveStore.getState().setSettingsMode('expert');
    settings();
    fireEvent.click(screen.getByTestId('live-settings-row-wallets'));
    for (const id of [a, b]) {
      expect(screen.getByTestId(`live-settings-wallet-${id}`).textContent).toContain(`Evrmore (${short(id)})`);
      for (const said of ['aria-label', 'title']) expect(screen.getByTestId(`live-wallet-remove-${id}`).getAttribute(said)).toBe(`Remove Savings (${short(id)})`);
    }
    expect(screen.getByTestId(`live-settings-wallet-${other}`).textContent).toContain('Evrmore · ');
    expect(screen.getByTestId(`live-wallet-remove-${other}`).getAttribute('aria-label')).toBe('Remove Spending');
    fireEvent.click(screen.getByTestId(`live-wallet-remove-${a}`));
    expect(await screen.findByText(`Remove "Savings" (${short(a)})?`)).toBeTruthy();
  }, 120_000);

  it('a connected site says which of two it spends from', async () => {
    const { a, other, short } = await namesakes();
    useLiveStore.setState({
      loadConnectedSites: async () => {},
      connectedSites: [a, other].map((walletId) => ({ origin: `https://${walletId}.example`, walletId })) as never,
    });
    useLiveStore.getState().setSettingsMode('expert');
    settings();
    fireEvent.click(screen.getByTestId('live-settings-row-sites'));
    expect(screen.getByTestId('live-site-wallet-0').textContent).toBe(`Savings (${short(a)}) · Evrmore`);
    expect(screen.getByTestId('live-site-wallet-1').textContent).toBe('Spending · Evrmore');
  }, 120_000);
});

describe('the lock screen', () => {
  const account = (seed: string, name: string, hdIndex: number, address: string): WalletSummary => ({
    id: `${seed}${hdIndex}`, name, address, hdIndex, seedGroup: seed, network: 'evm', family: 'evm', kind: 'seed',
    createdAt: 1, active: false, passwordless: false,
  });

  it('a row that stands for several accounts says which of two seeds of one name', () => {
    useLiveStore.setState({
      phase: 'locked',
      activeWalletId: 'x0',
      wallets: [
        account('x', 'Savings', 0, ONE), account('x', 'Savings 2', 1, THREE),
        account('y', 'Savings', 0, TWO), account('y', 'Savings 3', 1, THREE),
        // A seed's own accounts under its name do not make it a namesake.
        account('z', 'Spending', 0, THREE), account('z', 'Spending', 1, ONE),
      ],
    });
    render(<LiveLock />);
    fireEvent.click(screen.getByTestId('live-lock-change'));
    const sub = (i: number) => screen.getByTestId(`live-lock-group-sub-${i}`).textContent;
    expect(sub(0)).toContain(`(${shortAccountAddress(ONE)}) · 2 accounts · unlocks Account 1`);
    expect(sub(1)).toContain(`(${shortAccountAddress(TWO)}) · 2 accounts · unlocks Account 1`);
    expect(sub(2)).not.toContain('(');
  });
});
