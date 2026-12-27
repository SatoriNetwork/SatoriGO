/**
 * @vitest-environment jsdom
 *
 * Settings > Connected sites > Disconnect, for the Satori tab: the whole way, run together. The page's
 * three scripts (public/) stand on a played port, the site is its own calls played, and the wallet's
 * side is the host, the bridge and Settings as they are.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

vi.mock('#worker-evm', async () => {
  const real = await import('../../services/chain/evm');
  return { loadWorkerEvm: async () => ({ ...real, createEvmProvider: () => ({ rpc: { call: vi.fn() } }) }) };
});
vi.mock('../../services/prices', () => ({ fetchPrices: async () => ({}) }));

import { MemoryStorageAdapter, getStorage, setStorageForTests } from '../../services/storage';
import type { NativeSatoriPage } from '../../platform/types';
import type { DappHostSession } from '../dapp/DappApproval';
import { NavProvider } from '../live/LiveNav';
import { useStandsInFront } from './tabFront';

const ORIGIN = 'https://app.satorinet.io';
const MINE = '0x1111111111111111111111111111111111111111';
const SECOND = '0x2222222222222222222222222222222222222222';
const here = path.dirname(fileURLToPath(import.meta.url));
const script = (name: string) => readFileSync(path.join(here, '../../../public', name), 'utf8');

/** The web view's port, played: what the page says reaches the wallet, what the wallet says the page. */
const port = {
  postMessage(text: string) {
    said.push(JSON.parse(text) as { method: string });
    setTimeout(() => wallet?.(text, ORIGIN), 0);
  },
  onmessage: null as ((event: { data: unknown }) => void) | null,
};
let wallet: ((text: string, origin: string) => void) | null = null;
const said: { method: string }[] = [];
const heard: { event?: string; data?: unknown }[] = [];
const seam: NativeSatoriPage = {
  onMessage(fn) {
    wallet = fn;
    return () => void (wallet = null);
  },
  send(text) {
    heard.push(JSON.parse(text));
    port.onmessage?.({ data: text });
  },
  cover: async () => undefined,
  show: () => undefined,
  hide: () => undefined,
  reload: () => undefined,
  onLoad: () => () => undefined,
  onWallet: () => () => undefined,
};

/** The site: on Home with the first account connected, and no wallet of its own for the second. */
const moved = vi.fn<(how: string) => void>();
const site = {
  status: async () => ({ screen: 'home', walletKind: 'connected', wallet: MINE, connected: { found: true, relay: false } }),
  wallets: async () => ({ active: 1, wallets: [{ id: 1, address: MINE, active: true }] }),
  addWallet: async () => moved('add'),
  switchWallet: async (id: number) => moved(`switch ${id}`),
};

const service = { getAddress: () => SECOND, satoriDerivedKeys: () => ({}) };
const session = (activeWalletId: string) =>
  ({ service, unlocked: true, activeWalletId, sendNeedsPassword: false, verifyPassword: async () => true }) as unknown as DappHostSession;

function OnTheTab() {
  useStandsInFront();
  return null;
}
const settle = () => act(async () => new Promise((r) => setTimeout(r, 30)));

let SatoriPageHost: (typeof import('./SatoriPageHost'))['default'];
let LiveSettings: (typeof import('../live/LiveSettings'))['LiveSettings'];
let store: typeof import('../../store/liveStore').useLiveStore;

beforeAll(async () => {
  setStorageForTests(new MemoryStorageAdapter());
  await getStorage().set('liveWallets', {
    version: 1,
    activeId: 'w1',
    wallets: [
      { id: 'w1', name: 'Mine', address: MINE, family: 'evm', vault: { version: 1 } },
      { id: 'w2', name: 'Second', address: SECOND, family: 'evm', vault: { version: 1 } },
    ],
  });
  await getStorage().set('dappEvmApprovedOrigins', [{ origin: ORIGIN, walletId: 'w1', chainKey: 'base' }]);
  SatoriPageHost = (await import('./SatoriPageHost')).default;
  LiveSettings = (await import('../live/LiveSettings')).LiveSettings;
  store = (await import('../../store/liveStore')).useLiveStore;
  // jsdom's postMessage leaves event.source empty; a browser sets it to the posting window, and the
  // page's scripts take a message only from their own.
  window.postMessage = ((message: unknown) => {
    setTimeout(() => window.dispatchEvent(new MessageEvent('message', { data: message, source: window })), 0);
  }) as typeof window.postMessage;
});
afterEach(() => {
  cleanup();
  heard.length = 0;
  said.length = 0;
  moved.mockClear();
});

describe('the Satori tab’s site, disconnected in Settings', () => {
  it('tells the page, which asks again; the ask offers the account then open, and a yes takes the site to it', async () => {
    const view = render(<SatoriPageHost page={seam} session={session('w1')} />);
    Object.assign(window, { satoriGoPort: port, satori: site });
    for (const name of ['satori-page-relay.js', 'inpage-evm.js', 'satori-page-setup.js']) window.eval(script(name));
    document.body.dataset.screen = 'home';
    await settle();
    // Connected: nothing is asked of anyone.
    expect(said.map((m) => m.method)).not.toContain('eth_requestAccounts');

    await store.getState().loadWallets();
    store.getState().setSettingsMode('expert');
    const settings = render(
      <NavProvider value={{ tab: 'assets', section: 'settings', openTab: () => {}, openSettings: () => {} }}>
        <LiveSettings onBack={() => {}} onOpenAddressBook={() => {}} />
      </NavProvider>,
    );
    fireEvent.click(screen.getByTestId('live-settings-row-sites'));
    const row = await screen.findByTestId('live-site-0');
    expect(within(row).getByText(ORIGIN)).toBeTruthy();
    expect(screen.getByTestId('live-site-wallet-0').textContent).toContain('Mine');

    await act(async () => fireEvent.click(screen.getByTestId('live-site-disconnect-0')));
    await settle();
    expect(heard).toContainEqual({ event: 'accountsChanged', data: [] });
    expect(said.map((m) => m.method)).toContain('eth_requestAccounts');
    // The person is in Settings: the ask waits.
    expect(screen.queryByTestId('dapp-approval')).toBeNull();

    // They open their other wallet, then the Satori tab.
    settings.unmount();
    view.rerender(<SatoriPageHost page={seam} session={session('w2')} />);
    render(<OnTheTab />);
    await waitFor(() => expect(screen.getByTestId('dapp-wallet-name').textContent).toBe('Second'));
    expect(moved).not.toHaveBeenCalled();
    await waitFor(() => expect((screen.getByTestId('dapp-approve') as HTMLButtonElement).disabled).toBe(false), { timeout: 3000 });
    await act(async () => fireEvent.click(screen.getByTestId('dapp-approve')));
    await waitFor(() => expect(moved).toHaveBeenCalledWith('add'));
    expect(await getStorage().get('dappEvmApprovedOrigins')).toEqual([{ origin: ORIGIN, walletId: 'w2', chainKey: 'base' }]);
  });

  it('after a no, asks again once the person opens another account, and not before', async () => {
    const view = render(<SatoriPageHost page={seam} session={session('w1')} />);
    await act(async () => store.getState().loadWallets());
    await getStorage().set('dappEvmApprovedOrigins', [{ origin: ORIGIN, walletId: 'w1', chainKey: 'base' }]);
    await act(async () => store.getState().loadConnectedSites());
    render(<OnTheTab />);
    await act(async () => store.getState().disconnectSite(ORIGIN, 'w1'));
    await waitFor(() => expect((screen.getByTestId('dapp-reject') as HTMLButtonElement).disabled).toBe(false), { timeout: 3000 });
    await act(async () => fireEvent.click(screen.getByTestId('dapp-reject')));
    await settle();
    expect(screen.queryByTestId('dapp-approval')).toBeNull();

    view.rerender(<SatoriPageHost page={seam} session={session('w2')} />);
    await waitFor(() => expect(screen.getByTestId('dapp-wallet-name').textContent).toBe('Second'));
  });
});
