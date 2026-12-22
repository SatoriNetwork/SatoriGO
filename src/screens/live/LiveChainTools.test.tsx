/**
 * @vitest-environment jsdom
 *
 * The page of a chain's own tools: each row says which chains it is for, and Home
 * leads to the page only on a chain that has a row. No other wallet sees any of it.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { Wrench } from 'lucide-react';

vi.mock('../../services/prices', () => ({
  fetchPrices: async () => ({ changes24h: {}, fetchedAt: 0 }),
  parseCoinexTicker: () => undefined,
}));

import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import { NavProvider } from './LiveNav';

class NoNetWebSocket {
  static readonly OPEN = 1;
  constructor() {
    throw new Error('no network in unit tests');
  }
}

const VECTOR_MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const PW = 'correct horse battery staple';

let storeMod: typeof import('../../store/liveStore');
let LiveHome: typeof import('./LiveHome')['LiveHome'];
let LiveChainTools: typeof import('./LiveChainTools')['LiveChainTools'];
let tools: typeof import('./chainTools');
let listed: import('./chainTools').ChainTool[];
const state = () => storeMod.useLiveStore.getState();

const NAV = { tab: 'assets' as const, section: 'home' as const, openTab: () => {}, openSettings: () => {} };

function renderHome(onTools = () => {}) {
  return render(
    <NavProvider value={NAV}>
      <LiveHome onReceive={() => {}} onSend={() => {}} onSelectAsset={() => {}} onSelectTx={() => {}} onTools={onTools} />
    </NavProvider>,
  );
}

const ROW = {
  id: 'probe',
  title: 'Probe tool',
  desc: 'A row for this test',
  icon: Wrench,
  chains: ['evrmore-mainnet', 'evrmore-testnet', 'ravencoin-mainnet'] as const,
  screen: ({ onBack }: { onBack(): void }) => (
    <button type="button" data-testid="probe-screen" onClick={onBack}>
      back
    </button>
  ),
};

const EVRMORE_ROW = {
  ...ROW,
  id: 'evrmore-only',
  title: 'Evrmore tool',
  chains: ['evrmore-mainnet', 'evrmore-testnet'] as const,
};

beforeAll(async () => {
  (globalThis as { WebSocket?: unknown }).WebSocket = NoNetWebSocket;
  storeMod = await import('../../store/liveStore');
  LiveHome = (await import('./LiveHome')).LiveHome;
  LiveChainTools = (await import('./LiveChainTools')).LiveChainTools;
  tools = await import('./chainTools');
});

beforeEach(async () => {
  setStorageForTests(new MemoryStorageAdapter());
  await state().resetLiveWallet();
  await state().init();
  listed = tools.CHAIN_TOOLS.splice(0);
});

afterEach(() => {
  tools.CHAIN_TOOLS.splice(0, tools.CHAIN_TOOLS.length, ...listed);
  state().stopAutoRefresh();
  cleanup();
});

describe('the way from Home to the chain tools', () => {
  it('is not there while the list has no row', async () => {
    await state().importWallet(VECTOR_MNEMONIC, PW, 'My Evrmore', 'mainnet');
    renderHome();
    expect(screen.queryByTestId('live-chain-tools-open')).toBeNull();
  });

  it('is there on Evrmore and on Ravencoin once there is a row', async () => {
    tools.CHAIN_TOOLS.push(ROW);
    for (const chain of ['mainnet', 'ravencoin-mainnet'] as const) {
      await state().resetLiveWallet();
      await state().init();
      await state().importWallet(VECTOR_MNEMONIC, PW, 'Mine', chain);
      const onTools = vi.fn();
      renderHome(onTools);
      fireEvent.click(screen.getByTestId('live-chain-tools-open'));
      expect(onTools).toHaveBeenCalledTimes(1);
      cleanup();
    }
  });

  it('is there for a row of Evrmore alone on Evrmore and its testnet, and not on Ravencoin', async () => {
    tools.CHAIN_TOOLS.push(EVRMORE_ROW);
    for (const [chain, there] of [['mainnet', true], ['testnet', true], ['ravencoin-mainnet', false]] as const) {
      await state().resetLiveWallet();
      await state().init();
      await state().importWallet(VECTOR_MNEMONIC, PW, 'Mine', chain);
      renderHome();
      expect(screen.queryByTestId('live-chain-tools-open') !== null, chain).toBe(there);
      cleanup();
    }
  });

  it('is not there on any other chain', async () => {
    tools.CHAIN_TOOLS.push(ROW);
    for (const chain of ['bitcoin-mainnet', 'neoxa-mainnet'] as const) {
      await state().resetLiveWallet();
      await state().init();
      await state().importWallet(VECTOR_MNEMONIC, PW, 'Mine', chain);
      renderHome();
      expect(screen.queryByTestId('live-chain-tools-open'), chain).toBeNull();
      cleanup();
    }
  });
});

describe('the tools page', () => {
  it('leaves out a row that is not for the chain on screen', async () => {
    tools.CHAIN_TOOLS.push(EVRMORE_ROW, ROW);
    await state().importWallet(VECTOR_MNEMONIC, PW, 'My Ravencoin', 'ravencoin-mainnet');
    render(
      <NavProvider value={NAV}>
        <LiveChainTools onBack={() => {}} />
      </NavProvider>,
    );
    expect(screen.getByTestId('live-chain-tool-probe')).toBeInTheDocument();
    expect(screen.queryByTestId('live-chain-tool-evrmore-only')).toBeNull();
  });

  it('lists a row a tool, opens it, and comes back', async () => {
    tools.CHAIN_TOOLS.push(ROW);
    await state().importWallet(VECTOR_MNEMONIC, PW, 'My Evrmore', 'mainnet');
    const onBack = vi.fn();
    render(
      <NavProvider value={NAV}>
        <LiveChainTools onBack={onBack} />
      </NavProvider>,
    );
    expect(screen.getByRole('heading', { name: 'Evrmore tools' })).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('live-chain-tool-probe'));
    fireEvent.click(screen.getByTestId('probe-screen'));
    expect(screen.getByTestId('live-chain-tool-probe')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
