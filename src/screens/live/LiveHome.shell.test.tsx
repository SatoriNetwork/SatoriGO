/**
 * @vitest-environment jsdom
 *
 * Home's header in the phone app: the extension's "Open in a separate window"
 * button is not there (a phone has no window to open), and it still is in the
 * extension. The phone app is `<html data-native>` (src/platform/shell.ts).
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';

// Prices are decorative and hit the network. Stub so init()'s fire-and-forget
// fetch is inert (the same stub the other LiveHome tests use).
vi.mock('../../services/prices', () => ({
  fetchPrices: async () => ({ changes24h: {}, fetchedAt: 0 }),
  parseCoinexTicker: () => undefined,
}));

import { MemoryStorageAdapter, setStorageForTests, type KeyValueStorage } from '../../services/storage';
import { NavProvider } from './LiveNav';

class NoNetWebSocket {
  static readonly OPEN = 1;
  constructor() {
    throw new Error('no network in unit tests');
  }
}

type LiveStoreModule = typeof import('../../store/liveStore');
type LiveHomeModule = typeof import('./LiveHome');
let storeMod: LiveStoreModule;
let LiveHome: LiveHomeModule['LiveHome'];
let storage: KeyValueStorage;
const state = () => storeMod.useLiveStore.getState();

const NAV_VALUE = { tab: 'assets' as const, section: 'home' as const, openTab: () => {}, openSettings: () => {} };
function renderHome() {
  return render(
    <NavProvider value={NAV_VALUE}>
      <LiveHome onReceive={() => {}} onSend={() => {}} onSelectAsset={() => {}} onSelectTx={() => {}} />
    </NavProvider>,
  );
}

beforeAll(async () => {
  (globalThis as { WebSocket?: unknown }).WebSocket = NoNetWebSocket;
  storeMod = await import('../../store/liveStore');
  const mod = await import('./LiveHome');
  LiveHome = mod.LiveHome;
});

beforeEach(async () => {
  storage = new MemoryStorageAdapter();
  setStorageForTests(storage);
  await state().resetLiveWallet();
  await state().init();
});

afterEach(() => {
  state().stopAutoRefresh();
  cleanup();
});

describe('LiveHome footer version line', () => {
  it('names the app: Satori GO in the extension, Satori in the phone app', () => {
    renderHome();
    expect(screen.getByText(`Satori GO v${__APP_VERSION__}`)).toBeInTheDocument();
    cleanup();

    document.documentElement.dataset.native = 'true';
    try {
      renderHome();
      expect(screen.getByText(`Satori v${__APP_VERSION__}`)).toBeInTheDocument();
      expect(screen.queryByText(`Satori GO v${__APP_VERSION__}`)).toBeNull();
    } finally {
      delete document.documentElement.dataset.native;
    }
  });
});

describe('LiveHome header, "Open in a separate window"', () => {
  it('is in the extension header', () => {
    renderHome();
    expect(screen.getByTestId('live-detach-btn')).toBeInTheDocument();
  });

  it('is not in the phone app header, whose lock button stays', () => {
    document.documentElement.dataset.native = 'true';
    try {
      renderHome();
      expect(screen.queryByTestId('live-detach-btn')).toBeNull();
      expect(screen.queryByLabelText('Open in a separate window')).toBeNull();
      expect(screen.getByTestId('live-lock-btn')).toBeInTheDocument();
    } finally {
      delete document.documentElement.dataset.native;
    }
  });
});
