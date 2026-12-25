/**
 * @vitest-environment jsdom
 *
 * The Swap screen over the real store's STATE with its swap actions replaced by
 * spies: what the screen asks the store for, what it lets the user confirm, and
 * what it refuses to. The routing, the calldata and the broadcast are covered in
 * evmSwap.test.ts and liveStore.swap.test.ts; nothing here touches a network.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { phoneLanguage } from '../../test/phoneLanguage';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import { NavProvider } from './LiveNav';
import type { SwapPlan, SwapQuote, SwapState, SwapToken } from '../../store/evmSwap';
import type { EvmChainInfo } from '../../store/evmChains';
import { pressEveryBack, pressEveryTab, pressPhoneBack, unanswered } from '../../test/pressBack';

// The engine is there for the one test that asks the swap's builder for its own words.
vi.mock('../../services/chain/engine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/chain/engine')>()),
  loadEvmModules: async () => await import('../../services/chain/evm'),
}));

class NoNetWebSocket {
  static readonly OPEN = 1;
  constructor() {
    throw new Error('no network in unit tests');
  }
}

const ME = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
const USDC_ADDR = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const SATORI_ADDR = '0xd0a5bFF2789230b0fb1Bd989fc7CE7084c947E17';
const JUNK_ADDR = '0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359';
const ROUTER = '0x2626664c2603336E57B271c5C0b26F421741e481';
const USDC: SwapToken = { address: USDC_ADDR, symbol: 'USDC', decimals: 6 };
const SATORI: SwapToken = { address: SATORI_ADDR, symbol: 'SATORI', decimals: 18 };

const BASE: EvmChainInfo = {
  key: 'base',
  chainId: 8453,
  displayName: 'Base',
  nativeTicker: 'ETH',
  nativeDecimals: 18,
  explorerTxUrl: 'https://basescan.org/tx/{txid}',
  homepage: 'https://example.test',
  young: false,
  recentlyAdded: false,
  feeModel: 'eip1559',
  l1DataFee: true,
  indexer: null,
  alchemy: false,
  trustWalletChain: null,
  tokenListSlug: 'base',
  defaultTokens: [
    { address: USDC_ADDR, symbol: 'USDC', decimals: 6 },
    { address: SATORI_ADDR, symbol: 'SATORI', decimals: 18 },
  ],
  swap: true,
};

const QUOTE: SwapQuote = {
  chainKey: 'base',
  from: ME,
  tokenIn: USDC,
  tokenOut: SATORI,
  amountIn: 2_000_000n,
  amountOut: 6_500_000_000_000_000_000n,
  feeBps: 0,
  hops: [{ tokenIn: USDC_ADDR, tokenOut: SATORI_ADDR, fee: 3000 }],
  impactBps: 40,
  needsApproval: false,
  quotedAt: 0,
};

const FEE = { type: 'eip1559' as const, maxFeePerGas: 10n, maxPriorityFeePerGas: 1n };
const FEE_QUOTE = { fee: FEE, gasEstimate: 1n, gasLimit: 2n, baseFeePerGas: 5n, l1DataFee: 0n, estimatedTotal: 1_000n, maxTotal: 2_000n };
const CALL = {
  chainKey: 'base',
  chainId: 8453,
  from: ME,
  value: 0n,
  data: new Uint8Array([1, 2, 3, 4]),
  level: 'normal' as const,
  quotes: { slow: FEE_QUOTE, normal: FEE_QUOTE, fast: FEE_QUOTE },
  quote: FEE_QUOTE,
  unsigned: { chainId: 8453, to: ROUTER, value: 0n, data: new Uint8Array([1, 2, 3, 4]), gasLimit: 2n, fee: FEE },
  shortfall: null,
  capRefusal: null,
};
const swapPlan = (impactBps: number | null): SwapPlan =>
  ({
    ...CALL,
    to: ROUTER,
    description: 'Swap 2 USDC for at least 6.4 SATORI on Uniswap.',
    kind: 'swap',
    tokenIn: USDC,
    tokenOut: SATORI,
    amountIn: 2_000_000n,
    amountOut: 6_500_000_000_000_000_000n,
    minimumOut: 6_400_000_000_000_000_000n,
    feeBps: 0,
    feeAmount: 0n,
    plannedAt: Date.now(),
    viaPermit: false,
    slippageBps: 50,
    impactBps,
    hops: QUOTE.hops,
  }) as SwapPlan;
const APPROVE_PLAN = {
  ...CALL,
  to: USDC_ADDR,
  description: 'Allow Uniswap to take exactly 2 USDC from this address for your swap.',
  kind: 'approve',
  tokenIn: USDC,
  amountIn: 2_000_000n,
} as SwapPlan;

type LiveStoreModule = typeof import('../../store/liveStore');
let storeMod: LiveStoreModule;
let LiveSwap: typeof import('./LiveSwap')['LiveSwap'];
const state = () => storeMod.useLiveStore.getState();

const NAV_VALUE = { tab: 'assets' as const, section: 'home' as const, openTab: () => {}, openSettings: () => {} };
const spies = {
  quoteSwap: vi.fn(async () => null),
  swapAllowanceReady: vi.fn(async () => false),
  planSwap: vi.fn(async () => null),
  confirmSwap: vi.fn(),
  clearSwap: vi.fn(),
  clearSwapPlan: vi.fn(),
  selectSwapFeeLevel: vi.fn(async () => {}),
  arm: vi.fn(),
};

function setup(swap: Partial<SwapState> = {}, chain: EvmChainInfo = BASE) {
  storeMod.useLiveStore.setState({
    ...spies,
    evm: { ...state().evm, chains: [chain], activeChainKey: chain.key },
    address: ME,
    requirePasswordToSend: false,
    assets: [
      { name: 'ETH', amountBase: 10n ** 17n, scale: 18, decimals: 18, isNative: true },
      { name: 'USDC', amountBase: 5_000_000n, scale: 6, decimals: 6, isNative: false },
    ],
    evmTokens: { tracked: [{ address: JUNK_ADDR, symbol: 'JUNK', decimals: 18, trusted: false }], discovered: [] },
    swap: { quote: null, quoting: false, plan: null, planning: false, permitAsk: false, error: null, ...swap },
  } as never);
  const onBack = vi.fn();
  const onDone = vi.fn();
  render(
    <NavProvider value={NAV_VALUE}>
      <LiveSwap onBack={onBack} onDone={onDone} />
    </NavProvider>,
  );
  return { onBack, onDone };
}

/** Open one side's token list and choose a token from it. */
const pick = (testId: string, value: string) => {
  fireEvent.click(screen.getByTestId(testId));
  fireEvent.click(screen.getByTestId(`live-swap-option-${value}`));
};
const USDC_KEY = USDC_ADDR.toLowerCase();
const SATORI_KEY = SATORI_ADDR.toLowerCase();
/** The form as a user leaves it before a quote: 2 USDC for SATORI. */
const fill = (amount = '2') => {
  pick('live-swap-token-in', USDC_KEY);
  pick('live-swap-token-out', SATORI_KEY);
  fireEvent.change(screen.getByTestId('live-swap-amount'), { target: { value: amount } });
};
const button = () => screen.getByTestId('live-swap-review-btn') as HTMLButtonElement;

beforeAll(async () => {
  (globalThis as { WebSocket?: unknown }).WebSocket = NoNetWebSocket;
  setStorageForTests(new MemoryStorageAdapter());
  storeMod = await import('../../store/liveStore');
  LiveSwap = (await import('./LiveSwap')).LiveSwap;
});

beforeEach(() => {
  Object.values(spies).forEach((spy) => spy.mockClear());
});

afterEach(() => {
  cleanup();
});

describe("LiveSwap's token list under a finger", () => {
  it('stays open when a press on a row is released outside it, and the next tap chooses', () => {
    setup();
    fireEvent.click(screen.getByTestId('live-swap-token-out'));
    const row = screen.getByTestId(`live-swap-option-${USDC_KEY}`);
    const backdrop = screen.getByTestId('live-swap-sheet').parentElement!;
    fireEvent.pointerDown(row);
    fireEvent.click(backdrop);
    expect(screen.getByTestId('live-swap-sheet')).toBeTruthy();
    fireEvent.click(row);
    expect(screen.queryByTestId('live-swap-sheet')).toBeNull();
    expect(screen.getByTestId('live-swap-token-out')).toHaveTextContent('USDC');
  });
});

describe("LiveSwap's token list and the phone's keyboard", () => {
  afterEach(() => vi.unstubAllGlobals());

  const openList = () => {
    setup();
    fireEvent.click(screen.getByTestId('live-swap-token-out'));
    return screen.getByTestId('live-swap-search');
  };

  it('has the keys in its search in a browser', () => {
    expect(openList()).toBe(document.activeElement);
  });

  it('opens with the keyboard down in the app, the list in full view', () => {
    vi.stubGlobal('__NATIVE__', true);
    expect(openList()).not.toBe(document.activeElement);
  });

  // With no field focused there is no Escape for the list: Back is the tap beside it.
  it("in the app, is closed by one press of the phone's Back, scrolled or not", () => {
    vi.stubGlobal('__NATIVE__', true);
    openList();
    const row = screen.getByTestId(`live-swap-option-${USDC_KEY}`);
    fireEvent.pointerDown(row);
    fireEvent.pointerCancel(row); // the scroll takes the finger: no click follows
    pressPhoneBack();
    expect(screen.queryByTestId('live-swap-sheet')).toBeNull();
  });
});

describe("LiveSwap's dollars for SATORI on Base", () => {
  const prices = (base?: number) => {
    const rows = {
      SATORIEVR: { usd: 0.121, asOf: Date.now() },
      ...(base === undefined ? {} : { SATORI: { usd: base, asOf: Date.now() } }),
    };
    storeMod.useLiveStore.setState({
      prices: Object.fromEntries(Object.entries(rows).map(([k, q]) => [k, q.usd])),
      priceTable: rows,
    } as never);
  };
  const receiveDollars = () => document.querySelectorAll('.swap-leg-sub')[1].firstElementChild!.textContent;
  afterEach(() => storeMod.useLiveStore.setState({ prices: {}, priceTable: {} } as never));

  it("are the SATORI quote's, not SATORIEVR's", () => {
    setup({ quote: QUOTE });
    act(() => void prices(0.2));
    fill();
    expect(receiveDollars()).toBe('$1.30'); // 6.5 SATORI
  });

  it('are absent until that quote has been read once', () => {
    setup({ quote: QUOTE });
    act(() => void prices());
    fill();
    expect(receiveDollars()).toBe('');
  });
});

describe('LiveSwap and a price that is old', () => {
  const DAY = 86_400_000;
  const prices = (ethAge: number, satAge: number) =>
    storeMod.useLiveStore.setState({
      prices: { ETH: 1449.34, SATORI: 0.2 },
      priceTable: {
        ETH: { usd: 1449.34, asOf: Date.now() - ethAge },
        SATORI: { usd: 0.2, asOf: Date.now() - satAge },
      },
    } as never);
  const payEth = () => {
    pick('live-swap-token-out', SATORI_KEY);
    fireEvent.change(screen.getByTestId('live-swap-amount'), { target: { value: '0.01' } });
  };
  afterEach(() => storeMod.useLiveStore.setState({ prices: {}, priceTable: {} } as never));

  it('says once how old the price behind the dollars is', () => {
    setup();
    act(() => void prices(8 * DAY, 0));
    payEth();
    expect(screen.getByTestId('live-swap-pay-fiat')).toHaveTextContent('$14.49');
    expect(screen.getAllByTestId('live-old-price')).toHaveLength(1);
    expect(screen.getByTestId('live-old-price')).toHaveTextContent('This price is 8 days old.');
  });

  it('counts the side received: an old price there is said though the one paid is fresh', () => {
    const eth: SwapToken = { address: null, symbol: 'ETH', decimals: 18 };
    setup({ quote: { ...QUOTE, tokenIn: eth, amountIn: 10n ** 16n } });
    act(() => void prices(60_000, 8 * DAY));
    payEth();
    expect(screen.getByTestId('live-swap-pay-fiat')).toHaveTextContent('$14.49');
    expect(document.querySelectorAll('.swap-leg-sub')[1]).toHaveTextContent('$1.30');
    expect(screen.getAllByTestId('live-old-price')).toHaveLength(1);
    expect(screen.getByTestId('live-old-price')).toHaveTextContent('Prices here are up to 8 days old.');
  });

  it('reads a comma by the phone\'s language: its dollars under the amount, and none under a refused one', () => {
    setup();
    act(() => void prices(0, 0));
    payEth();
    const type = () => fireEvent.change(screen.getByTestId('live-swap-amount'), { target: { value: '0,01' } });
    phoneLanguage('de-DE');
    type();
    expect(screen.getByTestId('live-swap-pay-fiat')).toHaveTextContent('$14.49');
    fireEvent.change(screen.getByTestId('live-swap-amount'), { target: { value: '' } });
    phoneLanguage('en-US');
    type();
    expect(screen.queryByTestId('live-swap-pay-fiat')?.textContent ?? '').toBe('');
    expect(button().textContent).toBe('Enter a valid amount');
  });

  it('says nothing while it is fresh, or before any dollars are on the screen', () => {
    setup();
    act(() => void prices(8 * DAY, 0));
    expect(screen.queryByTestId('live-old-price')).toBeNull();
    act(() => void prices(60_000, 0));
    payEth();
    expect(screen.getByTestId('live-swap-pay-fiat')).toHaveTextContent('$14.49');
    expect(screen.queryByTestId('live-old-price')).toBeNull();
  });
});

describe('LiveSwap, what stands in the way of a swap', () => {
  const coin = (amountBase: bigint) => ({ name: 'ETH', amountBase, scale: 18, decimals: 18, isNative: true });
  const usdc = { name: 'USDC', amountBase: 100_000_000n, scale: 6, decimals: 6, isNative: false };
  const balances = (assets: unknown[], loadingRefresh = false) => act(() => void storeMod.useLiveStore.setState({ assets, loadingRefresh } as never));
  const noGas = () => screen.queryByTestId('live-swap-no-gas');
  /** The words the swap itself refuses with, asked of its own builder: it stops before it reads anything. */
  const swapsOwnWords = async () => {
    const { buildSwapApprovePlan } = await import('../../store/evmSwap');
    return buildSwapApprovePlan({ provider: {} as never, chain: BASE, quote: QUOTE, nativeBalanceBase: 0n }).then(
      () => 'no refusal',
      (err: Error) => err.message,
    );
  };

  it('a token paid from an address with no ETH: said on the form, and Review is off; nothing is said while the balance is read', async () => {
    const words = await swapsOwnWords();
    expect(words).toContain('no ETH on Base');
    setup({ quote: { ...QUOTE, needsApproval: true } });
    balances([], true);
    fill();
    expect(noGas()).toBeNull();
    expect(button().disabled).toBe(false);

    balances([coin(0n), usdc]);
    expect(noGas()?.textContent).toBe(words);
    expect(button().textContent).toBe('Review swap');
    expect(button().disabled).toBe(true);
    fireEvent.click(button());
    expect(spies.planSwap).not.toHaveBeenCalled();

    balances([coin(1n), usdc]);
    expect(noGas()).toBeNull();
    expect(button().disabled).toBe(false);

    // ETH itself paid: the button's own "Not enough ETH" says it.
    balances([coin(0n), usdc]);
    pick('live-swap-token-in', 'native');
    fireEvent.change(screen.getByTestId('live-swap-amount'), { target: { value: '1' } });
    expect(button().textContent).toBe('Not enough ETH');
    expect(noGas()).toBeNull();
  });

  it("an amount it will not read says why under the field, in parseAmount's words, with no dollar value", () => {
    phoneLanguage('en-US');
    setup();
    act(() => void storeMod.useLiveStore.setState({ prices: { ETH: 1000 }, priceTable: { ETH: { usd: 1000, asOf: Date.now() } } } as never));
    pick('live-swap-token-out', SATORI_KEY);
    const why = () => screen.queryByTestId('live-swap-amount-error');
    const fiat = () => screen.getByTestId('live-swap-pay-fiat').textContent;
    const type = (value: string) => fireEvent.change(screen.getByTestId('live-swap-amount'), { target: { value } });
    type('0.025');
    expect(why()).toBeNull();
    expect(fiat()).toBe('$25.00');

    const notDigits = 'Enter a valid amount, digits and one decimal point only.';
    const refused = (typed: string, words: string) => {
      type(typed);
      expect(why()?.textContent).toBe(words);
      expect(why()?.getAttribute('role')).toBe('alert');
      expect(why()?.closest('.swap-leg')).toBe(screen.getByTestId('live-swap-amount').closest('.swap-leg'));
      expect(fiat()).toBe('');
    };
    refused('0.0250000000000000001', 'Too many decimal places: this coin has at most 18.');
    refused('abc', notDigits);
    refused('1,5', notDigits);
    type('');
    expect(why()).toBeNull();
    // Someone typing .5 is told nothing at the first key.
    type('.');
    expect(why()).toBeNull();
    type('.5');
    expect(why()).toBeNull();

    pick('live-swap-token-in', USDC_KEY);
    refused('25.1234567', 'Too many decimal places: this coin has at most 6.');
    act(() => void storeMod.useLiveStore.setState({ prices: {}, priceTable: {} } as never));
  });
});

describe('LiveSwap', () => {
  it('says so on a chain with no pinned Uniswap deployment, and asks for nothing', () => {
    setup({}, { ...BASE, key: 'epix', displayName: 'Epix', swap: false });
    expect(screen.getByText('Swapping is not available on this network.')).toBeTruthy();
    expect(screen.queryByTestId('live-swap-amount')).toBeNull();
  });

  it('asks for a quote once two tokens and an amount are in, in base units of the token paid', async () => {
    setup();
    pick('live-swap-token-in', USDC_KEY);
    pick('live-swap-token-out', SATORI_KEY);
    fireEvent.change(screen.getByTestId('live-swap-amount'), { target: { value: '2' } });
    await waitFor(() => expect(spies.quoteSwap).toHaveBeenCalledTimes(1), { timeout: 8000 });
    expect(spies.quoteSwap).toHaveBeenCalledWith(USDC, SATORI, 2_000_000n);
  }, 15_000);

  it('asks for 1.5 of the token on a phone that writes decimals with a comma, for 1,5 typed', async () => {
    phoneLanguage('de-DE');
    setup();
    fill('1,5');
    await waitFor(() => expect(spies.quoteSwap).toHaveBeenCalledWith(USDC, SATORI, 1_500_000n), { timeout: 8000 });
  }, 15_000);

  it('refuses an amount above the balance before any review', () => {
    setup({ quote: QUOTE });
    fill('6');
    expect(button().textContent).toBe('Not enough USDC');
    expect(button().disabled).toBe(true);
    expect(screen.getByTestId('live-swap-amount').getAttribute('aria-invalid')).toBe('true');
  });

  it('shows the quote, and plans the next step with the chosen slippage', () => {
    setup({ quote: QUOTE });
    fill();
    expect(screen.getByTestId('live-swap-quote-out').textContent).toBe('6.5');
    expect(screen.getByTestId('live-swap-details-toggle').textContent).toContain('1 USDC ≈ 3.25 SATORI');
    expect(screen.getByTestId('live-swap-quote-impact').textContent).toContain('0.4%');
    expect(screen.queryByTestId('live-swap-impact-warning')).toBeNull();
    // Slippage sits behind the header control, the rest behind the rate line.
    expect(screen.queryByTestId('live-swap-slippage-100')).toBeNull();
    fireEvent.click(screen.getByTestId('live-swap-settings'));
    fireEvent.click(screen.getByTestId('live-swap-slippage-100'));
    expect(screen.queryByTestId('live-swap-details')).toBeNull();
    fireEvent.click(screen.getByTestId('live-swap-details-toggle'));
    expect(screen.getByTestId('live-swap-details').textContent).toContain('USDC › SATORI');
    expect(screen.getByTestId('live-swap-details').textContent).toContain('6.435 SATORI'); // 1% under 6.5
    expect(button().textContent).toBe('Review swap');
    fireEvent.click(button());
    expect(spies.planSwap).toHaveBeenCalledWith(100);
  });

  it('a price the network did not answer: the button says Try again and asks again', () => {
    setup({ error: 'Base is unreachable right now. Try again.', unreachable: true });
    fill();
    expect(button().textContent).toBe('Try again');
    expect(button().disabled).toBe(false);
    fireEvent.click(button());
    expect(spies.quoteSwap).toHaveBeenCalledWith(USDC, SATORI, 2_000_000n);
    expect(spies.planSwap).not.toHaveBeenCalled();
  });

  it('no route at all: the button stays off', () => {
    setup({ error: 'Uniswap has no route from USDC to SATORI on Base for this amount.' });
    fill();
    expect(button().textContent).toBe('No swap available');
    expect(button().disabled).toBe(true);
  });

  it('leaves the approval question to the review, and warns about a thin pool', () => {
    setup({ quote: { ...QUOTE, needsApproval: true, impactBps: 850 } });
    fill();
    expect(button().textContent).toBe('Review swap');
    expect(screen.getByTestId('live-swap-quote-impact').className).toContain('warn');
    expect(screen.getByTestId('live-swap-impact-warning').textContent).toContain('8.5% less');
  });

  it('warns about a token the wallet cannot vouch for, with its contract', () => {
    setup();
    pick('live-swap-token-out', JUNK_ADDR.toLowerCase());
    expect(screen.getByTestId('live-swap-unverified').textContent).toContain(JUNK_ADDR);
    pick('live-swap-token-out', SATORI_KEY);
    expect(screen.queryByTestId('live-swap-unverified')).toBeNull();
  });

  it('review: leads with the trade, folds the rest, and a confirmed swap leaves for Home', async () => {
    spies.confirmSwap.mockResolvedValue({ txid: '0xabc', explorerUrl: 'https://basescan.org/tx/0xabc', chainKey: 'base', kind: 'swap' });
    const { onDone, onBack } = setup({ quote: QUOTE, plan: swapPlan(40) });
    expect(screen.getByTestId('live-swap-review-pay').textContent).toContain('2 USDC');
    expect(screen.getByTestId('live-swap-review-receive').textContent).toContain('6.5 SATORI');
    expect(screen.getByTestId('live-swap-review-minimum').textContent).toBe('At least 6.4 SATORI');
    expect(screen.getByTestId('live-swap-review-fee').textContent).toContain('Network fee');
    // The router address, the route and the speed are one tap away, not gone.
    expect(screen.getByTestId('live-swap-review').textContent).not.toContain(ROUTER);
    fireEvent.click(screen.getByTestId('live-swap-review-more'));
    expect(screen.getByTestId('live-swap-review-details').textContent).toContain(ROUTER);
    expect(screen.getByTestId('live-swap-review-details').textContent).toContain('USDC › SATORI');
    expect(screen.getByTestId('live-swap-review-details').textContent).toContain('Fast');
    expect(screen.queryByTestId('live-swap-ack-impact')).toBeNull();
    // Require password to send is off: no tick, no password, the button is live.
    expect(screen.queryByTestId('live-swap-arm')).toBeNull();
    expect(screen.queryByTestId('live-swap-password')).toBeNull();
    expect(screen.getByTestId('live-send-notice').textContent).toContain('This sends a real transaction on');
    const confirm = screen.getByTestId('live-swap-confirm') as HTMLButtonElement;
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(onBack).not.toHaveBeenCalled();
    expect(spies.arm.mock.calls.map((c) => c[0])).toEqual([true, false]);
    expect(spies.confirmSwap).toHaveBeenCalledWith(false);
  });

  it('review: with Require password to send on, the swap needs the tick and the password', async () => {
    const verifyPassword = vi.fn(async () => true);
    setup({ quote: QUOTE, plan: swapPlan(40) });
    act(() => storeMod.useLiveStore.setState({ requirePasswordToSend: true, verifyPassword } as never));
    expect(screen.queryByTestId('live-send-notice')).toBeNull();
    const confirm = screen.getByTestId('live-swap-confirm') as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.click(screen.getByTestId('live-swap-arm'));
    expect(confirm.disabled).toBe(false);
    fireEvent.change(screen.getByTestId('live-swap-password'), { target: { value: 'pw' } });
    fireEvent.click(confirm);
    await waitFor(() => expect(spies.confirmSwap).toHaveBeenCalledTimes(1));
    expect(verifyPassword).toHaveBeenCalledWith('pw');
  });

  it('review: a swap carrying a signed permit says the approval is inside it', () => {
    setup({ quote: QUOTE, plan: swapPlan(40) });
    expect(screen.queryByTestId('live-swap-review-permit')).toBeNull();
    cleanup();
    setup({ quote: QUOTE, plan: { ...swapPlan(40), viaPermit: true } as SwapPlan });
    expect(screen.getByTestId('live-swap-review-permit').textContent).toContain('Signed for exactly this amount');
    expect(screen.queryByTestId('live-swap-step-note')).toBeNull();
  });

  it('review: a high or unmeasured price impact needs its own tick', () => {
    setup({ quote: QUOTE, plan: swapPlan(2100) });
    const confirm = screen.getByTestId('live-swap-confirm') as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    expect(screen.getByTestId('live-swap-review').textContent).toContain('moves the price by 21%');
    fireEvent.click(screen.getByTestId('live-swap-ack-impact'));
    expect(confirm.disabled).toBe(false);
    cleanup();
    setup({ quote: QUOTE, plan: swapPlan(null) });
    expect(screen.getByTestId('live-swap-review-impact').textContent).toContain('Could not be measured');
    expect(screen.getByTestId('live-swap-ack-impact')).toBeTruthy();
  });

  it('review: a plan the account cannot pay for cannot be confirmed', () => {
    setup({ quote: QUOTE, plan: { ...swapPlan(40), shortfall: 'Not enough ETH for the fee.' } as SwapPlan });
    expect((screen.getByTestId('live-swap-confirm') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('live-swap-shortfall').textContent).toContain('Not enough ETH');
  });

  it('approval: says it is step 1 of 2, then waits for the chain instead of claiming the swap is done', async () => {
    spies.confirmSwap.mockImplementation(async () => {
      storeMod.useLiveStore.setState({ swap: { ...state().swap, plan: null } });
      return { txid: '0xdef', explorerUrl: 'x', chainKey: 'base', kind: 'approve' };
    });
    const view = setup({ quote: { ...QUOTE, needsApproval: true }, plan: APPROVE_PLAN });
    expect(screen.getByTestId('live-swap-step-note').textContent).toContain('Step 1 of 2');
    expect(screen.queryByTestId('live-swap-review-receive')).toBeNull();
    expect(screen.getByTestId('live-swap-confirm').textContent).toBe('Approve USDC');
    expect(screen.getByTestId('live-swap-review-pay').textContent).toContain('2 USDC');
    fireEvent.click(screen.getByTestId('live-swap-confirm'));
    await waitFor(() => expect(screen.getByTestId('live-swap-waiting-approval')).toBeTruthy());
    // Still on the swap page: the second step is done here.
    expect(view.onDone).not.toHaveBeenCalled();
    expect((screen.getByTestId('live-swap-review-btn') as HTMLButtonElement).disabled).toBe(true);
  });

  it('an approval the node did not answer stays under review with the reason, to be pressed again', async () => {
    const words = 'Base did not answer, so it is not known yet whether this was sent. Press again to check. It cannot be sent twice.';
    spies.confirmSwap.mockRejectedValueOnce(new Error(words));
    setup({ quote: { ...QUOTE, needsApproval: true }, plan: APPROVE_PLAN });
    fireEvent.click(screen.getByTestId('live-swap-confirm'));
    await waitFor(() => expect(screen.getByTestId('live-swap-confirm-error').textContent).toBe(words));
    expect((screen.getByTestId('live-swap-confirm') as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByTestId('live-swap-waiting-approval')).toBeNull();
  });

  it.each(['sent', 'refused'] as const)('Back while it is unanswered changes nothing, and the screen tells it was %s', async (end) => {
    const node = unanswered<{ txid: string; explorerUrl: string; chainKey: string; kind: 'swap' }>();
    spies.confirmSwap.mockReturnValue(node.answer);
    const view = setup({ quote: QUOTE, plan: swapPlan(10) });
    fireEvent.click(screen.getByTestId('live-swap-confirm'));

    pressEveryBack();
    expect(spies.clearSwapPlan).not.toHaveBeenCalled();
    expect(screen.getByTestId('live-swap-review')).toBeTruthy();

    if (end === 'sent') {
      node.sent({ txid: '0xabc', explorerUrl: 'https://basescan.org/tx/0xabc', chainKey: 'base', kind: 'swap' });
      await waitFor(() => expect(view.onDone).toHaveBeenCalledTimes(1)); // Home, where the bar tells it
    } else {
      node.refused(new Error('the chain said no'));
      expect((await screen.findByTestId('live-swap-confirm-error')).textContent).toBe('the chain said no');
    }
  });

  it('a bottom tab changes nothing while it is unanswered, and leaves once the answer is on the screen', async () => {
    const node = unanswered<{ txid: string; explorerUrl: string; chainKey: string; kind: 'swap' }>();
    spies.confirmSwap.mockReturnValue(node.answer);
    const openTab = vi.spyOn(NAV_VALUE, 'openTab');
    const openSettings = vi.spyOn(NAV_VALUE, 'openSettings');
    setup({ quote: QUOTE, plan: swapPlan(10) });
    fireEvent.click(screen.getByTestId('live-swap-confirm'));

    pressEveryTab();
    expect(openTab).not.toHaveBeenCalled();
    expect(openSettings).not.toHaveBeenCalled();

    node.refused(new Error('the chain said no'));
    await screen.findByTestId('live-swap-confirm-error');
    pressEveryTab();
    expect(openTab.mock.calls).toEqual([['assets'], ['activity'], ['network']]);
    expect(openSettings).toHaveBeenCalledTimes(1);
    openTab.mockRestore();
    openSettings.mockRestore();
  });

  it('a token list out of reach is said in words', async () => {
    const searchEvmTokens = vi.fn(async () => ({ ok: false as const, error: 'token list unreachable' }));
    setup();
    storeMod.useLiveStore.setState({ searchEvmTokens });
    fireEvent.click(screen.getByTestId('live-swap-token-out'));
    fireEvent.change(screen.getByTestId('live-swap-search'), { target: { value: 'degen' } });
    fireEvent.click(screen.getByTestId('live-swap-search-go'));
    await waitFor(() => expect(screen.getByTestId('live-swap-sheet').textContent).toContain('Could not reach the token list. Try again, or paste the contract address.'));
    expect(screen.getByTestId('live-swap-sheet').textContent).not.toContain('token list unreachable');
  });

  it('permit: asks before anything is signed, and passes the answer on', () => {
    setup({ quote: { ...QUOTE, needsApproval: true }, permitAsk: true });
    const ask = screen.getByTestId('live-swap-permit-ask');
    expect(ask.textContent).toContain('exactly 2 USDC');
    expect(spies.planSwap).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('live-swap-permit-sign'));
    expect(spies.planSwap).toHaveBeenLastCalledWith(50, 'sign');
    fireEvent.click(screen.getByTestId('live-swap-permit-approve'));
    expect(spies.planSwap).toHaveBeenLastCalledWith(50, 'approve');
    expect(spies.clearSwapPlan).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(ask, { key: 'Escape' })).toBe(false); // taken: Android Back asks that way
    expect(spies.clearSwapPlan).toHaveBeenCalledTimes(1);
  });

  it('approval wait: reads only the allowance, and asks for the full quote once it is there', async () => {
    spies.confirmSwap.mockImplementation(async () => {
      storeMod.useLiveStore.setState({ swap: { ...state().swap, plan: null } });
      return { txid: '0xdef', explorerUrl: 'x', chainKey: 'base', kind: 'approve' };
    });
    spies.swapAllowanceReady.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    // The form as it stands while an approval is under review: filled, quoted.
    setup({ quote: { ...QUOTE, needsApproval: true } });
    fill();
    await waitFor(() => expect(spies.quoteSwap).toHaveBeenCalledTimes(1), { timeout: 8000 });
    spies.quoteSwap.mockClear();
    spies.quoteSwap.mockImplementation(async () => {
      storeMod.useLiveStore.setState({ swap: { ...state().swap, quote: QUOTE } });
      return null;
    });
    act(() => storeMod.useLiveStore.setState({ swap: { ...state().swap, plan: APPROVE_PLAN } }));
    fireEvent.click(screen.getByTestId('live-swap-confirm'));
    await waitFor(() => expect(screen.getByTestId('live-swap-waiting-approval')).toBeTruthy());
    await waitFor(() => expect(spies.swapAllowanceReady).toHaveBeenCalledTimes(1), { timeout: 6000 });
    // Not there yet: nothing but the allowance was asked for.
    expect(spies.quoteSwap).not.toHaveBeenCalled();
    await waitFor(() => expect(spies.quoteSwap).toHaveBeenCalledTimes(1), { timeout: 6000 });
    expect(spies.swapAllowanceReady).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(screen.queryByTestId('live-swap-waiting-approval')).toBeNull());
    expect(spies.quoteSwap).toHaveBeenCalledTimes(1);
    spies.quoteSwap.mockImplementation(async () => null);
  }, 30000);

  it('Back from the review drops the plan and keeps the quote; leaving clears everything', () => {
    const { onBack } = setup({ quote: QUOTE, plan: swapPlan(40) });
    fireEvent.click(screen.getByText('Back'));
    expect(spies.clearSwapPlan).toHaveBeenCalledTimes(1);
    expect(onBack).not.toHaveBeenCalled();
    cleanup();
    expect(spies.clearSwap).toHaveBeenCalled();
  });

  it('a look-alike token is named with its address and never borrows the real token\'s balance', () => {
    setup();
    // The same tracked, unvouched contract, now calling itself USDC.
    storeMod.useLiveStore.setState({
      evmTokens: { tracked: [{ address: JUNK_ADDR, symbol: 'USDC', decimals: 6, trusted: false }], discovered: [] },
    } as never);
    cleanup();
    render(
      <NavProvider value={NAV_VALUE}>
        <LiveSwap onBack={() => {}} />
      </NavProvider>,
    );
    fireEvent.click(screen.getByTestId('live-swap-token-in'));
    expect(screen.getByTestId(`live-swap-option-${USDC_KEY}`).textContent).toBe('USDC5');
    expect(screen.getByTestId(`live-swap-option-${JUNK_ADDR.toLowerCase()}`).textContent).toBe('UUSDC (0xfB69…d359)Not verified') // a letter badge, then the label;
    fireEvent.click(screen.getByTestId(`live-swap-option-${JUNK_ADDR.toLowerCase()}`));
    expect(screen.getByTestId('live-swap-token-in').textContent).toBe('UUSDC (0xfB69…d359)'); // a letter, not USDC's mark
    expect(screen.queryByTestId('live-swap-balance')).toBeNull();
    expect(screen.queryByTestId('live-swap-max')).toBeNull();
    // The real one still shows its own.
    pick('live-swap-token-in', USDC_KEY);
    expect(screen.getByTestId('live-swap-balance').textContent).toBe('Balance 5 · Max');
  });

  it('review: a swap priced more than two minutes ago cannot be confirmed until it is priced again', () => {
    setup({ quote: QUOTE, plan: { ...swapPlan(40), plannedAt: Date.now() - 121_000 } as SwapPlan });
    expect((screen.getByTestId('live-swap-confirm') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('live-swap-stale').textContent).toContain('out of date');
    fireEvent.click(screen.getByTestId('live-swap-replan'));
    expect(spies.planSwap).toHaveBeenCalledWith(50, undefined);
    // A permit swap was agreed to already: pricing it again does not ask twice.
    cleanup();
    spies.planSwap.mockClear();
    setup({ quote: QUOTE, plan: { ...swapPlan(40), viaPermit: true, plannedAt: Date.now() - 121_000 } as SwapPlan });
    fireEvent.click(screen.getByTestId('live-swap-replan'));
    expect(spies.planSwap).toHaveBeenCalledWith(50, 'sign');
  });

  it('where pending swaps are public it says so and offers no wide slippage', () => {
    setup({}, { ...BASE, key: 'ethereum', displayName: 'Ethereum' });
    expect(screen.getByTestId('live-swap-mempool-note').textContent).toContain('trading bots');
    fireEvent.click(screen.getByTestId('live-swap-settings'));
    expect(screen.queryByTestId('live-swap-slippage-300')).toBeNull();
    expect(screen.getByTestId('live-swap-slippage-100')).toBeTruthy();
    cleanup();
    setup();
    expect(screen.queryByTestId('live-swap-mempool-note')).toBeNull();
    fireEvent.click(screen.getByTestId('live-swap-settings'));
    expect(screen.getByTestId('live-swap-slippage-300')).toBeTruthy();
  });

  it('shows the wallet fee only when there is one, and stops saying there is none', () => {
    setup({ quote: QUOTE });
    expect(screen.queryByTestId('live-swap-quote-wallet-fee')).toBeNull();
    expect(screen.getByTestId('live-swap').textContent).toContain('takes no fee');
    cleanup();
    setup({ quote: { ...QUOTE, feeBps: 25 } });
    expect(screen.getByTestId('live-swap-quote-wallet-fee').textContent).toContain('0.25%');
    expect(screen.getByTestId('live-swap').textContent).not.toContain('takes no fee');
    cleanup();
    setup({ quote: QUOTE, plan: { ...swapPlan(40), feeBps: 25, feeAmount: 16_000_000_000_000_000n } as SwapPlan });
    expect(screen.getByTestId('live-swap-review-wallet-fee').textContent).toContain('0.016 SATORI');
  });

  it('the button names what is still missing, one thing at a time', () => {
    setup();
    expect(button().textContent).toBe('Choose a token');
    expect(screen.getByTestId('live-swap-token-out').textContent).toBe('Choose token');
    pick('live-swap-token-out', SATORI_KEY);
    expect(button().textContent).toBe('Enter an amount');
    fireEvent.change(screen.getByTestId('live-swap-amount'), { target: { value: 'abc' } });
    expect(button().textContent).toBe('Enter a valid amount');
    fireEvent.change(screen.getByTestId('live-swap-amount'), { target: { value: '0.01' } });
    expect(button().textContent).toBe('Getting a price...');
    expect(button().disabled).toBe(true);
    expect(screen.getByTestId('live-swap-quote-out').textContent).toBe('0');
  });

  it('choosing the other side\'s token swaps the two, and the flip button does the same', () => {
    setup();
    pick('live-swap-token-out', SATORI_KEY);
    pick('live-swap-token-in', SATORI_KEY);
    expect(screen.getByTestId('live-swap-token-in').textContent).toContain('SATORI');
    expect(screen.getByTestId('live-swap-token-out').textContent).toContain('ETH');
    fireEvent.click(screen.getByTestId('live-swap-flip'));
    expect(screen.getByTestId('live-swap-token-in').textContent).toContain('ETH');
    expect(screen.getByTestId('live-swap-token-out').textContent).toContain('SATORI');
    // The list closes on a choice and on a click outside it.
    expect(screen.queryByTestId('live-swap-sheet')).toBeNull();
    fireEvent.click(screen.getByTestId('live-swap-token-in'));
    fireEvent.click(screen.getByTestId('live-swap-sheet').parentElement!);
    expect(screen.queryByTestId('live-swap-sheet')).toBeNull();
  });

  it('the coin has no Max, a token does', () => {
    setup();
    expect(screen.queryByTestId('live-swap-max')).toBeNull();
    pick('live-swap-token-in', USDC_KEY);
    fireEvent.click(screen.getByTestId('live-swap-max'));
    expect((screen.getByTestId('live-swap-amount') as HTMLInputElement).value).toBe('5');
  });
});
