/**
 * @vitest-environment jsdom
 *
 * While a Monero wallet is opening (minutes on a phone) the store has no host yet. Home, Receive and Send
 * say the same of it, against the real store.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, cleanup, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import type { MoneroWalletHost } from '../../services/chain/monero/scanner';

vi.mock('../../store/liveStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../store/liveStore')>();
  return { ...actual, activeFamily: () => 'monero' };
});

vi.mock('../../services/prices', () => ({
  fetchPrices: async () => ({}),
}));

import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import { NavProvider } from './LiveNav';

class NoNetWebSocket {
  static readonly OPEN = 1;
  constructor() {
    throw new Error('no network in unit tests');
  }
}

type LiveStoreModule = typeof import('../../store/liveStore');
let storeMod: LiveStoreModule;
let LiveHome: (typeof import('./LiveHome'))['LiveHome'];
let LiveReceiveMonero: (typeof import('./LiveReceiveMonero'))['LiveReceiveMonero'];
let LiveSendMonero: (typeof import('./LiveSendMonero'))['LiveSendMonero'];
const state = () => storeMod.useLiveStore.getState();

const NAV_VALUE = { tab: 'assets' as const, section: 'home' as const, openTab: () => {}, openSettings: () => {} };
const show = (screenUnderTest: ReactElement) => render(<NavProvider value={NAV_VALUE}>{screenUnderTest}</NavProvider>);
const receive = () => show(<LiveReceiveMonero onBack={() => {}} />);
const send = () => show(<LiveSendMonero onBack={() => {}} onDone={() => {}} />);

/** The colour of the closed note: opening is news ('info'), not open is an error ('danger'). */
const tone = (to: 'receive' | 'send') => screen.getByTestId(`live-xmr-${to}-closed`).className;

function setMonero(monero: Partial<ReturnType<typeof state>['monero']>, rest: Record<string, unknown> = {}) {
  storeMod.useLiveStore.setState((s) => ({ monero: { ...s.monero, ...monero }, ...rest }));
}

beforeAll(async () => {
  (globalThis as { WebSocket?: unknown }).WebSocket = NoNetWebSocket;
  storeMod = await import('../../store/liveStore');
  LiveHome = (await import('./LiveHome')).LiveHome;
  LiveReceiveMonero = (await import('./LiveReceiveMonero')).LiveReceiveMonero;
  LiveSendMonero = (await import('./LiveSendMonero')).LiveSendMonero;
});

beforeEach(async () => {
  setStorageForTests(new MemoryStorageAdapter());
  await state().resetLiveWallet();
  await state().init();
  setMonero({ status: 'opening', host: null, balance: null, sync: null, error: null });
});

afterEach(() => {
  state().stopAutoRefresh();
  cleanup();
});

describe('a Monero wallet that is opening', () => {
  it('is said to be opening on Home', () => {
    show(<LiveHome onReceive={() => {}} onSend={() => {}} onSelectAsset={() => {}} onSelectTx={() => {}} />);
    expect(screen.getByTestId('live-xmr-sync').textContent).toBe('Opening the Monero wallet…');
  });

  it('is said to be opening on Receive, not "not open"', () => {
    receive();
    expect(screen.getByTestId('live-xmr-receive-closed').textContent).toBe('Opening the Monero wallet…');
    expect(tone('receive')).toContain('info');
    expect(tone('receive')).not.toContain('danger');
  });

  it('is said to be opening on Send, not "not open"', () => {
    send();
    expect(screen.getByTestId('live-xmr-send-closed').textContent).toBe('Opening the Monero wallet…');
    expect(tone('send')).toContain('info');
    expect(tone('send')).not.toContain('danger');
  });

  it('gives way to the address on a Receive screen left up, once it is open', async () => {
    receive();
    const host = {
      walletId: 'w1',
      subaddresses: async () => [{ major: 0, minor: 0, address: '4primaryAddress', label: '', used: false }],
    } as unknown as MoneroWalletHost;
    act(() => setMonero({ host }));
    await waitFor(() => expect(screen.getByTestId('live-xmr-receive-address').textContent).toBe('4primaryAddress'));
    expect(screen.queryByTestId('live-xmr-receive-closed')).toBeNull();
  });

  it('gives way to the form on a Send screen left up, once it is open', () => {
    send();
    expect(screen.getByTestId('live-xmr-send-closed').textContent).toBe('Opening the Monero wallet…');
    act(() => setMonero({ host: { walletId: 'w1' } as unknown as MoneroWalletHost }));
    expect(screen.queryByTestId('live-xmr-send-closed')).toBeNull();
    expect(screen.getByTestId('live-xmr-send-submit')).toBeTruthy();
  });

  it('is said not to be open on a Receive screen left up, once the open fails', () => {
    receive();
    expect(screen.getByTestId('live-xmr-receive-closed').textContent).toBe('Opening the Monero wallet…');
    act(() => setMonero({ status: 'error', error: 'The Monero node did not answer.' }));
    expect(screen.getByTestId('live-xmr-receive-closed').textContent).toBe('Your Monero wallet is not open. Unlock it to receive.');
  });
});

describe('a Monero wallet that is not opening', () => {
  beforeEach(() => setMonero({ status: 'error', error: 'The Monero node did not answer.' }));

  it('is still said not to be open on Receive', () => {
    receive();
    expect(screen.getByTestId('live-xmr-receive-closed').textContent).toBe('Your Monero wallet is not open. Unlock it to receive.');
    expect(tone('receive')).toContain('danger');
    expect(tone('receive')).not.toContain('info');
  });

  it('is still said not to be open on Send', () => {
    send();
    expect(screen.getByTestId('live-xmr-send-closed').textContent).toBe('Your Monero wallet is not open. Unlock it to send.');
    expect(tone('send')).toContain('danger');
    expect(tone('send')).not.toContain('info');
  });

  it.each(['closed', 'busy'] as const)('is still said not to be open on Receive and Send when it is %s', (status) => {
    setMonero({ status, error: null });
    receive();
    send();
    expect(screen.getByTestId('live-xmr-receive-closed').textContent).toBe('Your Monero wallet is not open. Unlock it to receive.');
    expect(screen.getByTestId('live-xmr-send-closed').textContent).toBe('Your Monero wallet is not open. Unlock it to send.');
  });
});
