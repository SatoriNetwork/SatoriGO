/**
 * @vitest-environment jsdom
 *
 * Settings > Network, what is typed in: a server of another chain is refused at Add, never marked Online, and
 * one saved before is listed with the reason; a server that does not answer is listed with a sentence that says
 * so; a ws:// one is not added; an explorer address that is none is not saved. Real store and
 * LiveWalletService; the servers answer by their host, and a host not named here never does.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('../../services/prices', () => ({ fetchPrices: async () => ({}) }));

import { getStorage, MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import { chainHeader } from '../../test/electrumChain';
import type { ChainId } from '../../services/chain/chainParams';
import { NavProvider } from './LiveNav';

const HOSTS: Record<string, ChainId> = { 'evr.test': 'evrmore-mainnet', 'rvn.test': 'ravencoin-mainnet' };
/** Every method asked of each host. */
let asked: Record<string, string[]> = {};
/** A host named here opens only once its promise is done. */
let held: Record<string, Promise<void>> = {};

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
    const open = () => {
      if (!HOSTS[this.host]) {
        this.readyState = 3;
        this.onerror?.({});
        return;
      }
      this.readyState = 1;
      this.onopen?.({});
    };
    void Promise.resolve(held[this.host]).then(() => setTimeout(open));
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
let LiveTxDetail: (typeof import('./LiveTxDetail'))['LiveTxDetail'];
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
  LiveTxDetail = (await import('./LiveTxDetail')).LiveTxDetail;
});

beforeEach(async () => {
  asked = {};
  held = {};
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
    expect(screen.queryByTestId('live-server-unanswered')).toBeNull();
    expect(screen.getByTestId<HTMLInputElement>('live-server-input').value).toBe('');
  }, 30_000);

  it('is not added to the list of the network moved to while it was asked', async () => {
    await state().importWallet(PHRASE, PW, 'Other', 'mainnet');
    await openNetwork('ravencoin-mainnet');
    let answer = () => {};
    held['rvn.test'] = new Promise<void>((done) => (answer = done));
    add('wss://rvn.test:50004');
    await act(() => state().switchChain('mainnet'));
    const evrmore = state().electrumServers;
    answer();
    await waitFor(() => expect(screen.getByTestId('live-server-add').textContent).toBe('Add'));
    expect(state().electrumServers).toEqual(evrmore);
    expect(await getStorage().get('electrumServers:ravencoin-mainnet')).toBeFalsy();
    expect(await refusal()).toBe('The network changed meanwhile. Add the server again.');
  }, 30_000);
});

const UNANSWERED = 'Added, but that server did not answer, so it is not used until it does.';
const unanswered = () => screen.queryByTestId('live-server-unanswered')?.textContent ?? null;

describe('a server that does not answer at Add', () => {
  afterEach(() => {
    delete HOSTS['late.test'];
  });

  it('is listed and saved, and the page says in a sentence that it is not used until it answers', async () => {
    await openNetwork('ravencoin-mainnet');
    add('hello');
    await waitFor(() => expect(unanswered()).toBe(UNANSWERED));
    expect(state().electrumServers).toContain('wss://hello:50004');
    expect(await getStorage().get('electrumServers:ravencoin-mainnet')).toContain('wss://hello:50004');
    expect(screen.getByTestId<HTMLInputElement>('live-server-input').value).toBe('');
    expect(screen.queryByTestId('live-server-error')).toBeNull();
    fireEvent.click(screen.getByLabelText('Remove wss://hello:50004'));
    expect(unanswered()).toBeNull();
  }, 30_000);

  it('the sentence goes at the next Add, one that is refused too', async () => {
    await openNetwork('ravencoin-mainnet');
    add('hello');
    await waitFor(() => expect(unanswered()).toBe(UNANSWERED));
    add('not a server');
    expect(await refusal()).toBe('Enter a valid wss:// server, e.g. wss://rvnx.satorinet.io:443');
    expect(unanswered()).toBeNull();
  }, 30_000);

  it('the sentence goes when the server answers after all', async () => {
    await openNetwork('ravencoin-mainnet');
    add('wss://late.test:50004');
    await waitFor(() => expect(unanswered()).toBe(UNANSWERED));
    HOSTS['late.test'] = 'ravencoin-mainnet';
    fireEvent.click(screen.getByTestId('live-server-check'));
    await waitFor(() => expect(rowOf('late.test').textContent).toContain('Online'));
    expect(unanswered()).toBeNull();
  }, 30_000);
});

describe('a ws:// server', () => {
  it('is not turned into wss://: a sentence says so, and nothing is asked, listed or saved', async () => {
    await openNetwork('ravencoin-mainnet');
    const before = state().electrumServers;
    add(' WS://rvn.test:50004');
    expect(await refusal()).toBe('This app connects only over wss://, so a ws:// server was not added.');
    expect(state().electrumServers).toEqual(before);
    expect(await getStorage().get('electrumServers:ravencoin-mainnet')).toBeFalsy();
    expect(asked['rvn.test'] ?? []).not.toContain('server.version');
    expect(screen.getByTestId<HTMLInputElement>('live-server-input').value).toBe(' WS://rvn.test:50004');
  }, 30_000);
});

describe('the block explorer address', () => {
  const NOT_SAVED = 'Not saved: it needs to start with https:// and have {txid} in it.';
  const field = () => screen.getByTestId<HTMLInputElement>('live-explorer-input');
  const type = (value: string) => fireEvent.change(field(), { target: { value } });
  const kept = () => getStorage().get('explorerUrlTemplate:ravencoin-mainnet');

  it.each([
    'hello',
    'http://example.com/tx/{txid}',
    'https://example.com/tx/',
    'example.com/tx/{txid}',
    'https://example.com/a b/{txid}',
  ])('%j is not saved: a sentence says why, and the old one stays', async (bad) => {
    await openNetwork('ravencoin-mainnet');
    const old = state().explorerUrlTemplate;
    type(bad);
    expect(field().value).toBe(bad);
    expect(screen.getByRole('alert').textContent).toBe(NOT_SAVED);
    expect(state().explorerUrlTemplate).toBe(old);
    expect(await kept()).toBeFalsy();
  }, 30_000);

  it('an https:// one with {txid} is saved, and the sentence goes', async () => {
    await openNetwork('ravencoin-mainnet');
    type('https://example.com/tx/');
    type(' https://example.com/tx/{txid} ');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(field().value).toBe('https://example.com/tx/{txid}');
    expect(state().explorerUrlTemplate).toBe('https://example.com/tx/{txid}');
    await waitFor(async () => expect(await kept()).toBe('https://example.com/tx/{txid}'));
  }, 30_000);

  /** Where a transaction's own page sends "View on explorer". */
  const linkOfATransaction = () => {
    act(() =>
      storeMod.useLiveStore.setState({
        txs: [{ txid: 'abc123', direction: 'in', asset: 'RVN', amount: 1, feeEvr: 0, counterparty: '', timestamp: 0, status: 'confirmed', blockHeight: 1 }],
      }),
    );
    const page = render(
      <NavProvider value={{ tab: 'activity', section: 'settings', openTab: () => {}, openSettings: () => {} }}>
        <LiveTxDetail txid="abc123" onBack={() => {}} />
      </NavProvider>,
    );
    const href = page.getByTestId('live-tx-explorer').getAttribute('href');
    page.unmount();
    return href;
  };

  it("emptied, it is the chain's own explorer again, at once and when opened again", async () => {
    await openNetwork('ravencoin-mainnet');
    const own = storeMod.DEFAULT_EXPLORER_URL_RVN.replace('{txid}', 'abc123');
    type('https://example.com/tx/{txid}');
    expect(linkOfATransaction()).toBe('https://example.com/tx/abc123');
    type('');
    // The box stays empty: refilled under the finger, a paste would join the two addresses.
    expect(field().value).toBe('');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(linkOfATransaction()).toBe(own);
    await waitFor(async () => expect(await kept()).toBe(''));
    await state().loadWallets();
    expect(linkOfATransaction()).toBe(own);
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
