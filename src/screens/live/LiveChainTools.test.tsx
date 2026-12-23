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

// The EVM engine is there, so an EVM account has its chain; Home reads no balance.
vi.mock('../../services/chain/engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/chain/engine')>();
  return { ...actual, loadEvmModules: async () => await import('../../services/chain/evm') };
});
vi.mock('../../store/evmBalances', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../store/evmBalances')>()),
  refreshEvmWallet: async () => null,
}));

// Where the page runs: the relay answers the Android app alone (platform/native.ts).
const app = vi.hoisted(() => ({ reachesRelay: false }));
vi.mock('#platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#platform-native')>()),
  get reachesRelay() {
    return app.reachesRelay;
  },
}));

import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import { SAFE_CHAINS } from '../../services/chain/evm/safe';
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

const RELAY_ROW = { ...ROW, id: 'relay', title: 'Relay tool', needsRelay: true };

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
  app.reachesRelay = false;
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

  it('is there for a row that needs the relay only in the Android app, which alone reaches it', async () => {
    tools.CHAIN_TOOLS.push(RELAY_ROW);
    await state().importWallet(VECTOR_MNEMONIC, PW, 'My Evrmore', 'mainnet');
    for (const there of [false, true]) {
      app.reachesRelay = there;
      renderHome();
      expect(screen.queryByTestId('live-chain-tools-open') !== null, String(there)).toBe(there);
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

  it('leaves out a row that needs the relay anywhere but in the Android app', async () => {
    tools.CHAIN_TOOLS.push(RELAY_ROW, ROW);
    await state().importWallet(VECTOR_MNEMONIC, PW, 'My Evrmore', 'mainnet');
    for (const there of [false, true]) {
      app.reachesRelay = there;
      render(
        <NavProvider value={NAV}>
          <LiveChainTools onBack={() => {}} />
        </NavProvider>,
      );
      expect(screen.getByTestId('live-chain-tool-probe')).toBeInTheDocument();
      expect(screen.queryByTestId('live-chain-tool-relay') !== null, String(there)).toBe(there);
      cleanup();
    }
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

describe('Shared wallets, on the networks Safe is on', () => {
  const SAFE_KEYS = Object.keys(SAFE_CHAINS);
  const safes = () => tools.CHAIN_TOOLS.find((t) => t.id === 'safes');

  beforeEach(() => {
    tools.CHAIN_TOOLS.push(...listed);
    // No network: Safe's service and the nodes do not answer.
    vi.stubGlobal('fetch', async () => {
      throw new Error('no network in unit tests');
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** An account of the vector phrase on this EVM chain, once the store knows the chains. */
  async function onEvm(key: string) {
    await state().resetLiveWallet();
    await state().init();
    for (let i = 0; i < 50 && state().evm.chains.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
    await state().importWallet(VECTOR_MNEMONIC, PW, 'Mine', `evm:${key}`);
    await state().loadWallets();
  }

  const renderTools = (onBack = () => {}) =>
    render(
      <NavProvider value={NAV}>
        <LiveChainTools onBack={onBack} />
      </NavProvider>,
    );

  it('names the networks of SAFE_CHAINS, which the row may not import, and no others', () => {
    expect([...safes()!.evmChains!].sort()).toEqual(Object.keys(SAFE_CHAINS).sort());
  });

  it.each(Object.keys(SAFE_CHAINS))('leads from Home to the tools on %s', async (key) => {
    await onEvm(key);
    const onTools = vi.fn();
    renderHome(onTools);
    fireEvent.click(screen.getByTestId('live-chain-tools-open'));
    expect(onTools).toHaveBeenCalledTimes(1);
  });

  it('is not on Epix, nor on any other EVM network this build knows, nor on Bitcoin', async () => {
    await onEvm('base');
    const others = state().evm.chains.map((c) => c.key).filter((key) => !SAFE_KEYS.includes(key));
    expect(others).toContain('epix');
    for (const key of others) {
      await onEvm(key);
      renderHome();
      expect(screen.queryByTestId('live-chain-tools-open'), key).toBeNull();
      cleanup();
    }
    await state().resetLiveWallet();
    await state().init();
    await state().importWallet(VECTOR_MNEMONIC, PW, 'Mine', 'bitcoin-mainnet');
    renderHome();
    expect(screen.queryByTestId('live-chain-tools-open')).toBeNull();
  }, 60_000);

  it('is not shown on Evrmore, whose tools page keeps its own', async () => {
    await state().importWallet(VECTOR_MNEMONIC, PW, 'My Evrmore', 'mainnet');
    renderTools();
    expect(screen.getByTestId('live-chain-tool-mint')).toBeInTheDocument();
    expect(screen.queryByTestId('live-chain-tool-safes')).toBeNull();
  });

  it('opens the list, and Back goes to the tools and then to Home', async () => {
    await onEvm('base');
    const onBack = vi.fn();
    renderTools(onBack);
    expect(screen.getByRole('heading', { name: 'Base tools' })).toBeInTheDocument();
    const row = screen.getByTestId('live-chain-tool-safes');
    expect(row).toHaveTextContent('Shared wallets');
    fireEvent.click(row);
    expect(await screen.findByTestId('live-safes-about')).toHaveTextContent(/several people must sign/);
    fireEvent.click(screen.getByTestId('live-safe-back'));
    expect(screen.getByTestId('live-chain-tools')).toBeInTheDocument();
    expect(screen.queryByTestId('live-safes-about')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
