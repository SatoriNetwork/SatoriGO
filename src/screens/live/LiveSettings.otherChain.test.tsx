/**
 * @vitest-environment jsdom
 *
 * Settings > Network with a server of another chain: refused at Add, never marked Online, and one saved
 * before is listed with the reason. Real store and LiveWalletService; the servers answer by their host.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('../../services/prices', () => ({ fetchPrices: async () => ({}) }));

import { getStorage, MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import { chainHeader } from '../../test/electrumChain';
import type { ChainId } from '../../services/chain/chainParams';
import { NavProvider } from './LiveNav';

const HOSTS: Record<string, ChainId> = { 'evr.test': 'evrmore-mainnet', 'rvn.test': 'ravencoin-mainnet' };
/** Every method asked of each host. */
let asked: Record<string, string[]> = {};

class Servers {
  static readonly OPEN = 1;
  readyState = 0;
  onopen: ((e: unknown) => void) | null = null;
  onmessage: ((e: unknown) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  onclose: ((e: unknown) => void) | null = null;
  private readonly host: string;
  constructor(url: string) {
    this.host = new URL(url).hostname;
    setTimeout(() => {
      if (!HOSTS[this.host]) {
        this.readyState = 3;
        this.onerror?.({});
        return;
      }
      this.readyState = 1;
      this.onopen?.({});
    });
  }
  send(data: string): void {
    const { id, method, params } = JSON.parse(data);
    (asked[this.host] ??= []).push(method);
    const result =
      method === 'server.version'
        ? ['ElectrumX', '1.6']
        : method === 'blockchain.block.header'
          ? chainHeader(HOSTS[this.host], params[0])
          : method === 'blockchain.headers.subscribe'
            ? { height: 4_000_000 }
            : [];
    setTimeout(() => this.onmessage?.({ data: JSON.stringify({ id, result }) }));
  }
  close(): void {
    this.readyState = 3;
  }
}

const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const PW = 'password123';

type StoreModule = typeof import('../../store/liveStore');
let storeMod: StoreModule;
let LiveSettings: (typeof import('./LiveSettings'))['LiveSettings'];
const state = () => storeMod.useLiveStore.getState();

async function openNetwork(network: 'mainnet' | 'ravencoin-mainnet' | 'bitcoin-mainnet' | 'neoxa-mainnet') {
  await state().importWallet(PHRASE, PW, 'Mine', network);
  await state().loadWallets();
  state().setSettingsMode('expert');
  render(
    <NavProvider value={{ tab: 'assets', section: 'settings', openTab: () => {}, openSettings: () => {} }}>
      <LiveSettings onBack={() => {}} onOpenAddressBook={() => {}} />
    </NavProvider>,
  );
  fireEvent.click(screen.getByTestId('live-settings-row-network'));
  // Opening Settings reloads the wallets and their lists: that ends before anything is typed.
  await state().loadWallets();
}

function add(url: string): void {
  fireEvent.change(screen.getByTestId('live-server-input'), { target: { value: url } });
  fireEvent.click(screen.getByTestId('live-server-add'));
}

const refusal = () => waitFor(() => screen.getByTestId('live-server-error').textContent!);
const rowOf = (url: string) =>
  Array.from(document.querySelectorAll<HTMLElement>('[data-testid^="live-server-"][data-gateway]')).find((row) =>
    row.textContent?.includes(url),
  )!;

beforeAll(async () => {
  (globalThis as { WebSocket?: unknown }).WebSocket = Servers;
  storeMod = await import('../../store/liveStore');
  LiveSettings = (await import('./LiveSettings')).LiveSettings;
});

beforeEach(async () => {
  asked = {};
  setStorageForTests(new MemoryStorageAdapter());
  await state().resetLiveWallet();
  await state().init();
});

afterEach(() => {
  state().stopAutoRefresh();
  cleanup();
});

describe('a server of another chain', () => {
  it('is refused at Add in a sentence, and neither listed nor saved', async () => {
    await openNetwork('ravencoin-mainnet');
    const before = state().electrumServers;
    add('wss://evr.test:50004');
    expect(await refusal()).toBe('That server is not on the Ravencoin network, so it was not added.');
    expect(state().electrumServers).toEqual(before);
    expect(await getStorage().get('electrumServers:ravencoin-mainnet')).toBeFalsy();
    expect(screen.getByTestId<HTMLInputElement>('live-server-input').value).toBe('wss://evr.test:50004');
  }, 30_000);

  it('saved before is listed as not used, never Online, and asked nothing of the wallet', async () => {
    await getStorage().set('electrumServers:ravencoin-mainnet', ['wss://evr.test:50004']);
    await openNetwork('ravencoin-mainnet');
    await waitFor(() => expect(rowOf('evr.test').textContent).toContain('Not on the Ravencoin network. Not used.'));
    expect(rowOf('evr.test').textContent).not.toContain('Online');
    await state().refresh({ silent: true });
    expect([...new Set(asked['evr.test'])].sort()).toEqual(['blockchain.block.header', 'server.version']);
  }, 30_000);

  it('one of the chain itself is added and marked Online', async () => {
    await openNetwork('ravencoin-mainnet');
    add('wss://rvn.test:50004');
    await waitFor(() => expect(rowOf('rvn.test')?.textContent).toContain('Online'));
    expect(screen.queryByTestId('live-server-error')).toBeNull();
    expect(screen.getByTestId<HTMLInputElement>('live-server-input').value).toBe('');
  }, 30_000);
});

describe("the add box's example", () => {
  it.each([
    ['mainnet', 'wss://electrumx1.satorinet.io:50004'],
    ['ravencoin-mainnet', 'wss://rvnx.satorinet.io:443'],
    ['bitcoin-mainnet', 'wss://btc.electrum1.cipig.net:30000'],
    // No public server is known for it: the form alone, never another chain's server.
    ['neoxa-mainnet', 'wss://host:50004'],
  ] as const)('is a server of the chain in hand: %s', async (network, example) => {
    await openNetwork(network);
    add('not a server');
    expect(await refusal()).toBe(`Enter a valid wss:// server, e.g. ${example}`);
  }, 30_000);
});
