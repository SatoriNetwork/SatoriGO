/**
 * @vitest-environment jsdom
 *
 * Settings and Diagnostics count wallets as the person does (walletsBySecret.ts): a wallet used on
 * two chains is two entries in the list and one wallet.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

vi.mock('../../services/prices', () => ({ fetchPrices: async () => ({}) }));

import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import { NavProvider } from './LiveNav';

const NAV = { tab: 'assets' as const, section: 'settings' as const, openTab: () => {}, openSettings: () => {} };
let LiveSettings: (typeof import('./LiveSettings'))['LiveSettings'];
let store: typeof import('../../store/liveStore').useLiveStore;

// Two phrases of BIP39's own test vectors: each one's address on Evrmore and on Ravencoin.
const PHRASE = ['EWEUJKE86ckaDtogr2HMirk9hDdjGvWeqP', 'RNMktFGuGVGEJba2WMGxpF6PgqbCT7Ajp6'];
const OTHER = ['EMc6LdHEHRtTLRZgPQEJoEtUonJbX2D9Ew', 'RDjNvZL1TJQ7R8L23jDutdEioQG4eTC38V'];

const entry = (id: string, name: string, network: string, address: string) => ({
  id,
  name,
  network,
  address,
  createdAt: 1,
  active: id === 'w-1',
  kind: 'seed' as const,
  passwordless: false,
  family: 'utxo' as const,
});
const onBoth = (id: string, name: string, [evrmore, ravencoin]: string[]) => [
  entry(id, name, 'mainnet', evrmore!),
  entry(`${id}-rvn`, `${name} (Ravencoin)`, 'ravencoin-mainnet', ravencoin!),
];

function show(wallets: ReturnType<typeof entry>[]) {
  // Settings reads the wallets as it opens, and this storage holds none: it would empty the list.
  store.setState({ wallets, activeWalletId: 'w-1', loadWallets: async () => {} });
  store.getState().setSettingsMode('expert');
  render(
    <NavProvider value={NAV}>
      <LiveSettings onBack={() => {}} onOpenAddressBook={() => {}} />
    </NavProvider>,
  );
}

beforeAll(async () => {
  setStorageForTests(new MemoryStorageAdapter());
  store = (await import('../../store/liveStore')).useLiveStore;
  LiveSettings = (await import('./LiveSettings')).LiveSettings;
});

afterEach(cleanup);

describe('how many wallets this phone holds', () => {
  const two = [...onBoth('w-1', 'Wallet 1', PHRASE), ...onBoth('w-2', 'Wallet 2', OTHER)];
  const rowSaying = () => screen.getByTestId('live-settings-row-wallets').textContent;
  const diagnosed = () => {
    fireEvent.click(screen.getByTestId('live-settings-row-diagnostics'));
    return within(screen.getByText('Across all chains').closest('.list-row') as HTMLElement);
  };

  it('Settings counts a wallet once, however many chains it is used on', () => {
    show(two);
    expect(rowSaying()).toContain('2 wallets · rename or remove');
  });

  it('says "1 wallet" of one wallet on two chains', () => {
    show(onBoth('w-1', 'Wallet 1', PHRASE));
    expect(rowSaying()).toContain('1 wallet · rename or remove');
  });

  it('Diagnostics gives the same count', () => {
    show(two);
    expect(diagnosed().getByText(/^\d+$/).textContent).toBe('2');
  });
});
