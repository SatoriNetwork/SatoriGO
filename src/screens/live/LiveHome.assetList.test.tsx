/**
 * @vitest-environment jsdom
 *
 * LiveHome's ASSET LIST: the three things that decide what the user sees in it
 * and in what order.
 *
 *   - ORDER (assetOrder.ts, unit-tested on its own): value and trust first, the
 *     alphabet only as a tie-break, and the list RE-SORTS when prices or trust
 *     verdicts land after the first render.
 *   - "Hide zero balances": a persisted view filter that never touches the
 *     native coin and always says how many rows it took out.
 *   - The 24h change chip beside a row's fiat value.
 *
 * No wallet is imported and no network is touched: LiveHome reads everything it
 * needs from the store, so injecting state is both faster and a more honest test
 * of the rendering than driving a real import would be.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';

// Prices are decorative and hit the network — stub so init()'s fire-and-forget
// fetch is inert (the same stub the other LiveHome tests use).
vi.mock('../../services/prices', () => ({
  fetchPrices: async () => ({ changes24h: {}, fetchedAt: 0 }),
  parseCoinexTicker: () => undefined,
}));

import { MemoryStorageAdapter, setStorageForTests, type KeyValueStorage } from '../../services/storage';
import { setTokenLogos } from '../../store/tokenLogoRegistry';
import type { LiveAssetBalance } from '../../services/chain/electrumProvider';
import { NavProvider } from './LiveNav';
import { useSettingsStore } from '../../store/settingsStore';
import { SATORI_BASE_TOKEN } from '../../services/assetNotes';
import type { EvmChainInfo } from '../../store/evmChains';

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

/** Terse asset row. Amounts are whole units; assets are 1e8-scaled on-chain. */
function asset(name: string, whole: number, isNative = false): LiveAssetBalance {
  return {
    name,
    amountBase: BigInt(Math.round(whole * 1e8)),
    scale: 8,
    decimals: 8,
    isNative,
  };
}

/** The asset names currently rendered, in DOM order. */
function rowNames(): string[] {
  return screen
    .getAllByTestId(/^live-asset-row-/)
    .map((el) => el.getAttribute('data-testid')!.replace('live-asset-row-', ''));
}

/** Base as the active EVM chain with the official SATORI contract among its
 *  default tokens: the one state in which a SATORI row is the Base token and
 *  reads the gateway's `SATORI` quote. */
function officialSatoriOnBase() {
  const base = {
    key: 'base',
    chainId: 8453,
    displayName: 'Base',
    nativeTicker: 'ETH',
    nativeDecimals: 18,
    defaultTokens: [{ address: SATORI_BASE_TOKEN, symbol: 'SATORI', decimals: 18 }],
  } as unknown as EvmChainInfo;
  return {
    evm: { ...state().evm, chains: [base], activeChainKey: base.key },
    evmTokens: { tracked: [], discovered: [] },
  };
}

beforeAll(async () => {
  (globalThis as { WebSocket?: unknown }).WebSocket = NoNetWebSocket;
  storeMod = await import('../../store/liveStore');
  LiveHome = (await import('./LiveHome')).LiveHome;
});

beforeEach(async () => {
  storage = new MemoryStorageAdapter();
  setStorageForTests(storage);
  setTokenLogos([]);
  await state().resetLiveWallet();
  await state().init();
});

afterEach(() => {
  state().stopAutoRefresh();
  setTokenLogos([]);
  cleanup();
});

describe('LiveHome asset list order', () => {
  it('puts the native coin first, then value, then holdings, and sinks spam and empties', async () => {
    storeMod.useLiveStore.setState({
      assets: [
        asset('(t.me/s/US_POOL) claim', 1),
        asset('EMPTYTOKEN', 0),
        asset('SATORI', 100),
        asset('ZULU', 3),
        asset('EVR', 5, true),
      ],
      pinnedAssets: [],
      hiddenAssets: [],
      prices: { SATORI: 0.23 },
      ...officialSatoriOnBase(),
    });
    setTokenLogos([
      { symbol: '(t.me/s/US_POOL) claim', trusted: false },
      { symbol: 'ZULU', trusted: true },
    ]);

    renderHome();

    expect(rowNames()).toEqual([
      'EVR', // native, always first
      'SATORI', // the only priced holding ($23)
      'ZULU', // held, listed
      '(t.me/s/US_POOL) claim', // held but NOT in the registry
      'EMPTYTOKEN', // zero balance
    ]);
  });

  it('re-sorts when a price arrives after the first render', async () => {
    storeMod.useLiveStore.setState({
      assets: [asset('EVR', 1, true), asset('AAA', 4), asset('SATORI', 50)],
      pinnedAssets: [],
      hiddenAssets: [],
      prices: {},
      ...officialSatoriOnBase(),
    });

    renderHome();
    // No prices yet: the two holdings are simply alphabetical.
    expect(rowNames()).toEqual(['EVR', 'AAA', 'SATORI']);

    storeMod.useLiveStore.setState({ prices: { SATORI: 0.23 } });
    await waitFor(() => expect(rowNames()).toEqual(['EVR', 'SATORI', 'AAA']));
  });

  it('a SATORIEVR key in the feed neither prices SATORIEVR nor lifts it in the order', async () => {
    storeMod.useLiveStore.setState({
      assets: [asset('EVR', 1, true), asset('AAA', 4), asset('SATORIEVR', 50)],
      pinnedAssets: [],
      hiddenAssets: [],
      prices: { SATORIEVR: 0.23 },
      priceTable: { SATORIEVR: { usd: 0.23 } },
      priceChanges24h: { SATORIEVR: 3.1 },
    });

    renderHome();
    expect(rowNames()).toEqual(['EVR', 'AAA', 'SATORIEVR']);
    expect(screen.queryByTestId('live-asset-usd-SATORIEVR')).toBeNull();
    expect(screen.queryByTestId('live-asset-change-SATORIEVR')).toBeNull();
  });

  it('re-sorts when the trust registry answers after the first render', async () => {
    storeMod.useLiveStore.setState({
      assets: [asset('EVR', 1, true), asset('$CLAIM', 2), asset('WETH', 2)],
      pinnedAssets: [],
      hiddenAssets: [],
      prices: {},
    });

    renderHome();
    // Nothing checked yet: both are "unknown", so the alphabet decides and the
    // spam name wins, exactly as it used to.
    expect(rowNames()).toEqual(['EVR', '$CLAIM', 'WETH']);

    // The registry probe lands — the list must re-sort without a re-render from
    // anywhere else (trust lives in an external store, not in the live store).
    setTokenLogos([
      { symbol: '$CLAIM', trusted: false },
      { symbol: 'WETH', trusted: true },
    ]);
    await waitFor(() => expect(rowNames()).toEqual(['EVR', 'WETH', '$CLAIM']));
  });
});

describe('LiveHome privacy mode (hide balances)', () => {
  it('the eye beside the hero masks the hero, the total, every row amount and the activity amounts; persists; the eye toggles back', async () => {
    storeMod.useLiveStore.setState({
      assets: [asset('EVR', 12.5, true), asset('HELD', 7)],
      pinnedAssets: [],
      hiddenAssets: [],
      prices: { EVR: 2 },
      txs: [
        { txid: '0x' + 'ab'.repeat(32), asset: 'EVR', direction: 'in', amount: 3, feeEvr: 0, status: 'confirmed', blockHeight: 1, timestamp: 1_700_000_000, counterparty: 'EXabc' },
      ],
    });
    renderHome();
    expect(state().hideBalances).toBe(false);
    expect(screen.getByTestId('live-balance-hero')).toHaveTextContent('12.5');
    expect(screen.getByTestId('live-balance-HELD')).toHaveTextContent('7');

    fireEvent.click(screen.getByTestId('live-hide-balances'));
    await waitFor(() => expect(state().hideBalances).toBe(true));
    expect(screen.getByTestId('live-balance-hero')).not.toHaveTextContent('12.5');
    expect(screen.getByTestId('live-balance-hero')).toHaveTextContent('••••');
    expect(screen.getByTestId('live-balance-HELD')).toHaveTextContent('••••');
    expect(screen.getByTestId('total-balance')).toHaveTextContent('••••');
    expect(screen.getByTestId('live-hide-balances')).toHaveAttribute('aria-pressed', 'true');
    // Persisted under its own key.
    expect(await (await import('../../services/storage')).getStorage().get<boolean>('ui:hideBalances')).toBe(true);

    fireEvent.click(screen.getByTestId('live-hide-balances'));
    await waitFor(() => expect(state().hideBalances).toBe(false));
    expect(screen.getByTestId('live-balance-hero')).toHaveTextContent('12.5');
  });
});

describe('LiveHome "hide zero balances"', () => {
  const withEmpties = {
    assets: [asset('EVR', 0, true), asset('USDC', 0), asset('HELD', 7), asset('SPARE', 0)],
    pinnedAssets: [],
    hiddenAssets: [],
    prices: {},
  };

  it('is off by default: every row shows and there is no note', async () => {
    storeMod.useLiveStore.setState(withEmpties);
    renderHome();

    expect(state().hideZeroBalances).toBe(false);
    expect(rowNames()).toEqual(['EVR', 'HELD', 'SPARE', 'USDC']);
    expect(screen.queryByTestId('live-hidden-zero-note')).toBeNull();
    expect(screen.getByTestId('live-hide-zero')).toHaveAttribute('aria-pressed', 'false');
  });

  it('hides the empty rows (never the native coin), counts them, and the note puts them back', async () => {
    storeMod.useLiveStore.setState(withEmpties);
    renderHome();

    fireEvent.click(screen.getByTestId('live-hide-zero'));

    // EVR is empty too, and stays: a wallet must show the coin it is a wallet for.
    await waitFor(() => expect(rowNames()).toEqual(['EVR', 'HELD']));
    expect(screen.getByTestId('live-hide-zero')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('live-hidden-zero-note')).toHaveTextContent(
      '2 tokens with zero balance hidden',
    );

    // The note is itself the way back.
    fireEvent.click(screen.getByTestId('live-hidden-zero-note'));
    await waitFor(() => expect(rowNames()).toEqual(['EVR', 'HELD', 'SPARE', 'USDC']));
    expect(screen.queryByTestId('live-hidden-zero-note')).toBeNull();
  });

  it('says "1 token" for a single hidden row', async () => {
    storeMod.useLiveStore.setState({
      assets: [asset('EVR', 2, true), asset('USDC', 0), asset('HELD', 7)],
      pinnedAssets: [],
      hiddenAssets: [],
      prices: {},
    });
    renderHome();

    fireEvent.click(screen.getByTestId('live-hide-zero'));

    await waitFor(() =>
      expect(screen.getByTestId('live-hidden-zero-note')).toHaveTextContent(
        '1 token with zero balance hidden',
      ),
    );
  });

  it('persists globally: the flag is written, and init() reads it back', async () => {
    storeMod.useLiveStore.setState(withEmpties);
    renderHome();

    fireEvent.click(screen.getByTestId('live-hide-zero'));
    await waitFor(async () => expect(await storage.get('ui:hideZeroBalances')).toBe(true));

    // A fresh boot on the same storage starts with the rows already hidden.
    cleanup();
    await state().init();
    expect(state().hideZeroBalances).toBe(true);
  });
});

describe('LiveHome 24h change chip', () => {
  it('shows a signed, coloured percent beside the fiat value, only where one is known', async () => {
    storeMod.useLiveStore.setState({
      assets: [asset('EVR', 10, true), asset('SATORI', 100), asset('OTHER', 5)],
      pinnedAssets: [],
      hiddenAssets: [],
      prices: { SATORI: 0.23 },
      priceChanges24h: { SATORI: 2.4 },
      ...officialSatoriOnBase(),
    });

    renderHome();

    const chip = screen.getByTestId('live-asset-change-SATORI');
    expect(chip).toHaveTextContent('+2.4%');
    expect(chip.getAttribute('style')).toContain('var(--success)');
    // It sits inside the SATORI row, next to that row's fiat value.
    const row = screen.getByTestId('live-asset-row-SATORI');
    expect(within(row).getByTestId('live-asset-usd-SATORI')).toBeInTheDocument();

    // No change known for the others: no chip at all, never a "0.0%" stand-in.
    expect(screen.queryByTestId('live-asset-change-OTHER')).toBeNull();
    expect(screen.queryByTestId('live-asset-change-EVR')).toBeNull();
  });

  it('paints a loss in the danger colour', async () => {
    storeMod.useLiveStore.setState({
      assets: [asset('EVR', 10, true), asset('SATORI', 100)],
      pinnedAssets: [],
      hiddenAssets: [],
      prices: { SATORI: 0.23 },
      priceChanges24h: { SATORI: -0.83 },
      ...officialSatoriOnBase(),
    });

    renderHome();

    const chip = screen.getByTestId('live-asset-change-SATORI');
    expect(chip).toHaveTextContent('-0.8%');
    expect(chip.getAttribute('style')).toContain('var(--danger)');
  });

  it('shows the chip even without a fiat value for the asset', async () => {
    storeMod.useLiveStore.setState({
      assets: [asset('EVR', 10, true), asset('SATORI', 100)],
      pinnedAssets: [],
      hiddenAssets: [],
      prices: {},
      priceChanges24h: { SATORI: 5.56 },
      ...officialSatoriOnBase(),
    });

    renderHome();

    expect(screen.queryByTestId('live-asset-usd-SATORI')).toBeNull();
    // One decimal on a row this size: 5.56 reads as +5.6%.
    expect(screen.getByTestId('live-asset-change-SATORI')).toHaveTextContent('+5.6%');
  });

  it('a SATORI row that is not the Base contract shows neither a price nor a move', async () => {
    storeMod.useLiveStore.setState({
      assets: [asset('EVR', 10, true), asset('SATORI', 100)],
      pinnedAssets: [],
      hiddenAssets: [],
      prices: { SATORI: 0.23 },
      priceChanges24h: { SATORI: 5.56 },
    });

    renderHome();

    expect(screen.queryByTestId('live-asset-usd-SATORI')).toBeNull();
    expect(screen.queryByTestId('live-asset-change-SATORI')).toBeNull();
  });
});

describe('LiveHome list balances: six significant digits, the full figure in the tooltip', () => {
  // 999.999579999999999979 EPIX: an 18-decimal balance that, printed in full,
  // pushed the fiat value under the 24h chip (2026-08-21).
  const epix: LiveAssetBalance = {
    name: 'EPIX',
    amountBase: 999_999_579_999_999_999_979n,
    scale: 18,
    decimals: 18,
    isNative: false,
  };

  it('the row and the hero show the truncated figure, the tooltip every digit', async () => {
    storeMod.useLiveStore.setState({
      // The hero is the chain's native row (8 decimals here): 999.99999999 EVR.
      assets: [asset('EVR', 999.99999999, true), epix],
      pinnedAssets: [],
      hiddenAssets: [],
      prices: { EPIX: 0.00008828 },
      priceChanges24h: { EPIX: -2.3 },
    });

    renderHome();

    const row = screen.getByTestId('live-balance-EPIX');
    expect(row).toHaveTextContent(/^999\.999$/);
    expect(row).toHaveAttribute('title', '999.999579999999999979 EPIX');
    // No fiat and no 24h move on this row: a non-native token is never priced
    // by its name.
    expect(screen.queryByTestId('live-asset-change-EPIX')).toBeNull();
    const hero = screen.getByTestId('live-balance-hero');
    expect(hero).toHaveTextContent(/^999\.999EVR$/);
    expect(hero.textContent).not.toContain('999.9999');
    expect(hero).toHaveAttribute('title', '999.99999999 EVR');
  });

  it('dust is "<0.00000001", never "0"', async () => {
    storeMod.useLiveStore.setState({
      assets: [asset('EVR', 1, true), { ...epix, amountBase: 1n }],
      pinnedAssets: [],
      hiddenAssets: [],
      prices: {},
      priceChanges24h: {},
    });
    renderHome();
    expect(screen.getByTestId('live-balance-EPIX')).toHaveTextContent('<0.00000001');
  });
});

describe('LiveHome asset rows carry no remove control', () => {
  it('offers no inline x on any row (removing lives on the asset detail screen)', async () => {
    storeMod.useLiveStore.setState({
      assets: [asset('EVR', 1, true), asset('SATORIEVR', 2), asset('REMOVABLE', 3)],
      pinnedAssets: [],
      hiddenAssets: [],
      prices: {},
    });

    renderHome();

    expect(screen.queryByTestId(/^live-remove-asset-/)).toBeNull();
    expect(screen.queryByLabelText(/^Remove /)).toBeNull();
  });
});

describe('LiveHome fiat figures follow the display currency', () => {
  const PRICED = {
    assets: [asset('EVR', 100, true), asset('SATORI', 10)],
    pinnedAssets: [],
    hiddenAssets: [],
    prices: { EVR: 0.01, SATORI: 0.2 },
    // EVR in all three currencies; SATORI in USD only, so it must be converted
    // with the cross rate.
    priceTable: {
      EVR: { usd: 0.01, eur: 0.0086, pln: 0.037, source: 'coingecko' },
      SATORI: { usd: 0.2, source: 'safetrade' },
    },
  };
  const PRICED_ON_BASE = () => ({ ...PRICED, ...officialSatoriOnBase() });

  afterEach(() => {
    useSettingsStore.setState((s) => ({ settings: { ...s.settings, currency: 'USD' } }));
  });

  it('USD by default', () => {
    storeMod.useLiveStore.setState(PRICED_ON_BASE());
    renderHome();
    expect(screen.getByTestId('live-asset-usd-EVR')).toHaveTextContent('$1.00');
    expect(screen.getByTestId('live-asset-usd-SATORI')).toHaveTextContent('$2.00');
    expect(screen.getByTestId('total-balance')).toHaveTextContent('$3.00');
  });

  it('EUR: the source figure where published, the cross rate where not', () => {
    useSettingsStore.setState((s) => ({ settings: { ...s.settings, currency: 'EUR' } }));
    storeMod.useLiveStore.setState(PRICED_ON_BASE());
    renderHome();
    expect(screen.getByTestId('live-asset-usd-EVR')).toHaveTextContent('€0.86');
    // 10 x 0.2 USD x 0.86 EUR/USD
    expect(screen.getByTestId('live-asset-usd-SATORI')).toHaveTextContent('€1.72');
    expect(screen.getByTestId('total-balance')).toHaveTextContent('€2.58');
  });

  it('PLN is written with zł after the number', () => {
    useSettingsStore.setState((s) => ({ settings: { ...s.settings, currency: 'PLN' } }));
    storeMod.useLiveStore.setState(PRICED_ON_BASE());
    renderHome();
    expect(screen.getByTestId('live-asset-usd-EVR').textContent).toContain('3.70 zł');
    expect(screen.getByTestId('total-balance').textContent).toBe('11.10 zł');
  });

  it('with no cross rate a USD-only price stays USD, and so does the total', () => {
    useSettingsStore.setState((s) => ({ settings: { ...s.settings, currency: 'EUR' } }));
    storeMod.useLiveStore.setState({ ...PRICED_ON_BASE(), priceTable: { EVR: { usd: 0.01 }, SATORI: { usd: 0.2 } } });
    renderHome();
    expect(screen.getByTestId('live-asset-usd-SATORI')).toHaveTextContent('$2.00');
    expect(screen.getByTestId('total-balance')).toHaveTextContent('$3.00');
    expect(screen.getByTestId('total-balance').textContent).not.toContain('€');
  });
});

describe('LiveHome and a price that is old', () => {
  const DAY = 86_400_000;
  const set = (evrAge: number, satAge = 0, over: Record<string, unknown> = {}) =>
    storeMod.useLiveStore.setState({
      assets: [asset('EVR', 100, true), asset('SATORI', 10)],
      ...officialSatoriOnBase(),
      pinnedAssets: [],
      hiddenAssets: [],
      hideBalances: false,
      prices: { EVR: 0.01, SATORI: 0.2 },
      priceTable: {
        EVR: { usd: 0.01, asOf: Date.now() - evrAge },
        SATORI: { usd: 0.2, asOf: Date.now() - satAge },
      },
      priceChanges24h: { EVR: -4.9, SATORI: 2 },
      ...over,
    });

  it('says how old it is once, under the total, and still shows the figures', () => {
    set(8 * DAY, 20 * DAY);
    renderHome();
    expect(screen.getAllByTestId('live-old-price')).toHaveLength(1);
    expect(screen.getByTestId('live-old-price')).toHaveTextContent('Prices here are up to 20 days old.');
    expect(screen.getByTestId('total-balance')).toHaveTextContent('$3.00');
    expect(screen.getByTestId('live-asset-usd-EVR')).toHaveTextContent('$1.00');
  });

  it("shows no 24h move for a coin whose price is old: it is not today's", () => {
    set(8 * DAY);
    renderHome();
    expect(screen.queryByTestId('live-asset-change-EVR')).toBeNull();
    expect(screen.getByTestId('live-asset-change-SATORI')).toHaveTextContent('2.0%');
    expect(screen.getByTestId('live-old-price')).toHaveTextContent('Prices here are up to 8 days old.');
  });

  it('says nothing of age while the prices are fresh', () => {
    set(60_000);
    renderHome();
    expect(screen.queryByTestId('live-old-price')).toBeNull();
    expect(screen.getByTestId('live-asset-change-EVR')).toHaveTextContent('4.9%');
  });

  it('says nothing where no figure rests on the old price: hidden balances, or none of that coin', () => {
    set(8 * DAY, 0, { hideBalances: true });
    renderHome();
    expect(screen.queryByTestId('live-old-price')).toBeNull();
    cleanup();

    set(8 * DAY, 0, { assets: [asset('EVR', 0, true), asset('SATORI', 10)] });
    renderHome();
    expect(screen.queryByTestId('live-old-price')).toBeNull();
  });
});

describe('LiveHome header wallet name', () => {
  it('drops the chain tag in the header only, keeping the full name as the tooltip and accessible name', () => {
    storeMod.useLiveStore.setState({
      wallets: [
        {
          id: 'w-tao',
          name: 'Wallet 1 (Bittensor)',
          network: 'tao:mainnet',
          family: 'substrate',
          createdAt: 1,
          active: true,
          kind: 'seed',
          address: '5F' + 'a'.repeat(46),
          passwordless: false,
        },
      ],
      activeWalletId: 'w-tao',
    } as unknown as Parameters<typeof storeMod.useLiveStore.setState>[0]);
    renderHome();
    const label = screen.getByTestId('live-wallet-switcher-name');
    expect(label).toHaveTextContent(/^Wallet 1$/);
    expect(label).toHaveAttribute('title', 'Wallet 1 (Bittensor)');
    expect(screen.getByTestId('live-wallet-switcher')).toHaveAttribute('aria-label', 'Switch wallet, Wallet 1 (Bittensor)');
  });
});
