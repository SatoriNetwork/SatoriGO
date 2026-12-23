/**
 * @vitest-environment jsdom
 *
 * The page of a chain's own tools: each row says which chains it is for, and Home
 * leads to the page only on a chain that has a row. No other wallet sees any of it.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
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

// The message relays in memory: each call of that layer is kept.
vi.mock('../../services/nostr/relays', async () => await import('../../test/fakeRelays'));

// Where the page runs: some rows are offered in the Android app alone (chainTools.ts).
const app = vi.hoisted(() => ({ isAndroid: false }));
vi.mock('#platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#platform-native')>()),
  get isAndroid() {
    return app.isAndroid;
  },
}));

import { getStorage, MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import { fakeRelays } from '../../test/fakeRelays';
import { SAFE_CHAINS } from '../../services/chain/evm/safe';
import type { LiveNetworkId } from '../../services/chain/liveWallet';
import type { EvmChainTarget } from '../../store/evmChains';
import { CHANNEL_CHAINS } from '../../store/channels';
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

const ANDROID_ROW = { ...ROW, id: 'android', title: 'Android tool', androidOnly: true };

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
  app.isAndroid = false;
});

afterEach(() => {
  tools.CHAIN_TOOLS.splice(0, tools.CHAIN_TOOLS.length, ...listed);
  state().stopAutoRefresh();
  cleanup();
});

describe('a tap that names a tool', () => {
  it('opens that tool at once, and Back returns to the list', async () => {
    await state().importWallet(VECTOR_MNEMONIC, PW, 'Mine', 'mainnet');
    tools.CHAIN_TOOLS.push(ROW);
    render(
      <NavProvider value={NAV}>
        <LiveChainTools open="probe" onBack={() => {}} />
      </NavProvider>,
    );
    fireEvent.click(screen.getByTestId('probe-screen'));
    expect(screen.getByTestId('live-chain-tool-probe')).toBeTruthy();
  });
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

  it('is there for an Android-only row in the Android app alone', async () => {
    tools.CHAIN_TOOLS.push(ANDROID_ROW);
    await state().importWallet(VECTOR_MNEMONIC, PW, 'My Evrmore', 'mainnet');
    for (const there of [false, true]) {
      app.isAndroid = there;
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

describe('the app’s own list', () => {
  const EVERY_CHAIN: [LiveNetworkId | EvmChainTarget, string[]][] = [
    ['mainnet', ['mint', 'groups', 'channels']],
    ['testnet', ['mint', 'groups', 'channels']],
    ['ravencoin-mainnet', ['channels']],
    ...Object.keys(SAFE_CHAINS).map((key): [EvmChainTarget, string[]] => [`evm:${key}`, ['safes']]),
  ];

  it.each(EVERY_CHAIN)('on %s, is the Android app’s alone: no row and no way from Home in the extension or the iPhone app', async (network, there) => {
    tools.CHAIN_TOOLS.push(...listed);
    if (network.startsWith('evm:')) for (let i = 0; i < 50 && state().evm.chains.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
    await state().importWallet(VECTOR_MNEMONIC, PW, 'Mine', network);
    await state().loadWallets();
    for (const android of [false, true]) {
      app.isAndroid = android;
      expect(tools.activeChainTools().map((tool) => tool.id), String(android)).toEqual(android ? there : []);
      renderHome();
      expect(screen.queryByTestId('live-chain-tools-open') !== null, String(android)).toBe(android);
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

  it('leaves out an Android-only row anywhere but in the Android app', async () => {
    tools.CHAIN_TOOLS.push(ANDROID_ROW, ROW);
    await state().importWallet(VECTOR_MNEMONIC, PW, 'My Evrmore', 'mainnet');
    for (const there of [false, true]) {
      app.isAndroid = there;
      render(
        <NavProvider value={NAV}>
          <LiveChainTools onBack={() => {}} />
        </NavProvider>,
      );
      expect(screen.getByTestId('live-chain-tool-probe')).toBeInTheDocument();
      expect(screen.queryByTestId('live-chain-tool-android') !== null, String(there)).toBe(there);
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
    app.isAndroid = true;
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

/** The Android app with its whole list and no network. Gives the relays it reaches for, by socket or by address. */
function inTheAndroidApp() {
  let reached: string[];

  beforeEach(() => {
    tools.CHAIN_TOOLS.push(...listed);
    app.isAndroid = true;
    fakeRelays.reset();
    reached = [];
    vi.stubGlobal('WebSocket', class extends NoNetWebSocket {
      constructor(url: string) {
        reached.push(url);
        super();
      }
    });
    // No network: no node, list of relays or price answers.
    vi.stubGlobal('fetch', async (url: unknown) => {
      reached.push(String(url));
      throw new Error('no network in unit tests');
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  return () => reached.filter((url) => /relay\.satorinet|nostr\.satorinet|peer\/relays/.test(url));
}

const settled = () => new Promise((r) => setTimeout(r, 100));

const renderToolsPage = () =>
  render(
    <NavProvider value={NAV}>
      <LiveChainTools onBack={() => {}} />
    </NavProvider>,
  );

describe('Shared wallets, on Evrmore', () => {
  const relays = inTheAndroidApp();
  const row = () => screen.queryByTestId('live-chain-tool-groups');
  const named = () => tools.activeChainTools().filter((t) => t.title === 'Shared wallets').map((t) => t.id);

  it.each(['mainnet', 'testnet'] as const)('is on the tools page of an Evrmore wallet (%s), in the words of the row Safe has', async (chain) => {
    await state().importWallet(VECTOR_MNEMONIC, PW, 'Mine', chain);
    renderToolsPage();
    expect(row()).toHaveTextContent('Shared wallets');
    expect(row()).toHaveTextContent('Several people must sign to spend');
    expect(named()).toEqual(['groups']);
    const says = (id: string) => {
      const tool = tools.CHAIN_TOOLS.find((t) => t.id === id)!;
      return [tool.title, tool.desc, tool.icon];
    };
    expect(says('groups')).toEqual(says('safes'));
  });

  it('is not on Ravencoin, nor on Bitcoin', async () => {
    for (const chain of ['ravencoin-mainnet', 'bitcoin-mainnet'] as const) {
      await state().resetLiveWallet();
      await state().init();
      await state().importWallet(VECTOR_MNEMONIC, PW, 'Mine', chain);
      expect(named(), chain).toEqual([]);
      renderToolsPage();
      expect(row(), chain).toBeNull();
      cleanup();
    }
  });

  it('leaves the EVM networks to the row of Safe, which stands there once', async () => {
    for (const key of Object.keys(SAFE_CHAINS)) {
      await state().resetLiveWallet();
      await state().init();
      for (let i = 0; i < 50 && state().evm.chains.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
      await state().importWallet(VECTOR_MNEMONIC, PW, 'Mine', `evm:${key}`);
      await state().loadWallets();
      expect(named(), key).toEqual(['safes']);
    }
  });

  it('is the Android app alone: not the extension, not the iPhone app', async () => {
    app.isAndroid = false;
    await state().importWallet(VECTOR_MNEMONIC, PW, 'Mine', 'mainnet');
    renderToolsPage();
    expect(screen.getByTestId('live-chain-tools')).toBeInTheDocument();
    expect(row()).toBeNull();
  });

  it('asks no relay and writes nothing for them until the row is tapped, which opens the list', async () => {
    await state().importWallet(VECTOR_MNEMONIC, PW, 'Mine', 'mainnet');
    const kept = async () => (await getStorage().keys()).filter((key) => key.startsWith('group'));

    renderHome();
    await settled();
    expect(screen.getByTestId('live-chain-tools-open')).toBeInTheDocument();
    cleanup();
    renderToolsPage();
    await settled();
    expect(row()).toBeInTheDocument();
    expect(fakeRelays.calls).toEqual([]);
    expect(relays()).toEqual([]);
    expect(await kept()).toEqual([]);

    fireEvent.click(row()!);
    expect(screen.getByRole('heading', { name: 'Shared wallets' })).toBeInTheDocument();
    await waitFor(() => expect(fakeRelays.calls.some((call) => 'read' in call)).toBe(true));
    expect(await screen.findByTestId('live-groups-empty')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('live-safe-back'));
    expect(row()).toBeInTheDocument();
  });
});

describe('Payment channels, on Evrmore and Ravencoin', () => {
  const relays = inTheAndroidApp();
  const row = () => screen.queryByTestId('live-chain-tool-channels');
  const offered = () => tools.activeChainTools().map((tool) => tool.id);

  /** A wallet of the vector phrase on this network, as the only one. */
  async function on(network: LiveNetworkId | EvmChainTarget) {
    await state().resetLiveWallet();
    await state().init();
    if (network.startsWith('evm:')) for (let i = 0; i < 50 && state().evm.chains.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
    await state().importWallet(VECTOR_MNEMONIC, PW, 'Mine', network);
    await state().loadWallets();
  }

  it.each<[LiveNetworkId, string[]]>([
    ['mainnet', ['mint', 'groups', 'channels']],
    ['testnet', ['mint', 'groups', 'channels']],
    // Its page has this one row: no asset is made there and no shared wallet.
    ['ravencoin-mainnet', ['channels']],
  ])('on %s, Home leads to the tools and the row is among them, in plain words', async (network, all) => {
    await on(network);
    const onTools = vi.fn();
    renderHome(onTools);
    fireEvent.click(screen.getByTestId('live-chain-tools-open'));
    expect(onTools).toHaveBeenCalledTimes(1);
    cleanup();
    renderToolsPage();
    expect(offered()).toEqual(all);
    expect(row()).toHaveTextContent('Payment channels');
    expect(row()!.textContent).not.toMatch(/multisig|commitment|p2sh|script|magic/i);
  });

  it('is on no chain but those the store opens channels on', () => {
    expect(tools.CHAIN_TOOLS.find((tool) => tool.id === 'channels')!.chains).toBe(CHANNEL_CHAINS);
  });

  it('is not on Bitcoin, which has no tools, nor on any EVM network', async () => {
    await on('bitcoin-mainnet');
    expect(offered()).toEqual([]);
    renderHome();
    expect(screen.queryByTestId('live-chain-tools-open')).toBeNull();
    cleanup();
    await on('evm:base');
    for (const { key } of state().evm.chains) {
      await on(`evm:${key}`);
      expect(offered(), key).not.toContain('channels');
    }
  }, 60_000);

  it('is the Android app alone: not the extension, not the iPhone app, where Ravencoin has no tools', async () => {
    app.isAndroid = false;
    await on('mainnet');
    renderToolsPage();
    expect(screen.getByTestId('live-chain-tools')).toBeInTheDocument();
    expect(row()).toBeNull();
    cleanup();
    await on('ravencoin-mainnet');
    expect(offered()).toEqual([]);
    renderHome();
    expect(screen.queryByTestId('live-chain-tools-open')).toBeNull();
  });

  it.each<LiveNetworkId>(['mainnet', 'ravencoin-mainnet'])('on %s, asks no relay and writes nothing for them until the row is tapped, which opens the list', async (network) => {
    await on(network);
    const kept = async () => (await getStorage().keys()).filter((key) => key.startsWith('channels'));

    renderHome();
    await settled();
    expect(screen.getByTestId('live-chain-tools-open')).toBeInTheDocument();
    cleanup();
    renderToolsPage();
    await settled();
    expect(row()).toBeInTheDocument();
    expect(fakeRelays.calls).toEqual([]);
    expect(relays()).toEqual([]);
    expect(await kept()).toEqual([]);

    fireEvent.click(row()!);
    expect(screen.getByRole('heading', { name: 'Payment channels' })).toBeInTheDocument();
    await waitFor(() => expect(fakeRelays.calls.some((call) => 'read' in call)).toBe(true));
    expect(await screen.findByTestId('live-channels-empty')).toBeInTheDocument();
    // An empty list is told to nobody.
    expect(fakeRelays.calls.some((call) => 'publish' in call)).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(row()).toBeInTheDocument();
  });
});
