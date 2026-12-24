/**
 * Where else an amount is drawn, on a phone, by a real browser with the wallet's own stylesheet: the
 * asset's own list, a transaction's page, the rewards history's claims and the swap's bar on Home. An
 * amount that is not zero never reads as zero, and the coin's name is never cut. Skipped where there is
 * no Chrome to ask.
 */
import { readFileSync } from 'node:fs';
import { chromium, type Page } from 'playwright';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../services/chain/liveWallet', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/chain/liveWallet')>();
  class LiveWalletService {
    activeWalletFamily() {
      return 'evm';
    }
    evmChainKey() {
      return 'base';
    }
  }
  return { ...actual, LiveWalletService };
});
vi.mock('../services/chain/engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/chain/engine')>();
  return { ...actual, loadEvmModules: async () => await import('../services/chain/evm') };
});
vi.mock('../services/prices', () => ({ fetchPrices: async () => ({}) }));

import { AssetTxRow } from '../screens/live/LiveAssetDetail';
import { LiveTxDetail } from '../screens/live/LiveTxDetail';
import { SwapStatusBar } from '../screens/live/SwapStatusBar';
import { LiveRewardsHistory } from '../screens/live/LiveRewardsHistory';
import { NavProvider } from '../screens/live/LiveNav';
import { useLiveStore } from '../store/liveStore';
import { formatListAmount } from '../services/chain/amounts';
import type { LiveTransaction } from '../services/chain/electrumProvider';

const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch().catch(() => null));
const css = readFileSync(new URL('./global.css', import.meta.url), 'utf8');

// ETH is the chain's own coin, to 18 places, once the store holds the chains: init() loads them
// first, and the rest of it has no wallet to open here.
beforeAll(async () => {
  void useLiveStore.getState().init().catch(() => {});
  await vi.waitFor(() => expect(useLiveStore.getState().evm.chains.length).toBeGreaterThan(0), { timeout: 10_000 });
});
afterAll(() => browser?.close());

const tx = (n: number, asset: string, amount: number, more: Partial<LiveTransaction> = {}): LiveTransaction => ({
  txid: '0x' + String(n).repeat(64),
  asset,
  direction: 'out',
  amount,
  feeEvr: 0,
  status: 'confirmed',
  blockHeight: 1,
  timestamp: Date.UTC(2026, 11, 6, 12, 56),
  counterparty: '0x3535353535353535353535353535353535353535',
  ...more,
});

/** A screen on a phone `width` wide, the text at `scale` times its size the way Android's web view does it. */
async function phone(ui: ReactElement, width: number, scale: number, theme: string): Promise<Page> {
  const page = await browser!.newPage({ viewport: { width, height: 900 } });
  await page.setContent(
    `<!doctype html><html data-native data-theme="${theme}"><style>${css}</style>` +
      `<body><div class="live-scope"><div class="app-content">${renderToStaticMarkup(ui)}</div></div></body></html>`,
  );
  await page.evaluate((scale) => {
    const all = [...document.querySelectorAll<HTMLElement>('body *')].filter((el) => el.style);
    const now = all.map((el) => getComputedStyle(el)).map((s) => [parseFloat(s.fontSize), parseFloat(s.lineHeight)]);
    all.forEach((el, i) => {
      const [font, line] = now[i];
      el.style.setProperty('font-size', `${font * scale}px`, 'important');
      if (!Number.isNaN(line)) el.style.setProperty('line-height', `${line * scale}px`, 'important');
    });
  }, scale);
  return page;
}

/** The text of each element `selector` finds that is cut: by its own box, or by the screen's edge. */
const cut = (page: Page, selector: string) =>
  page.evaluate((selector) => {
    const screen = document.querySelector('.app-content')!.getBoundingClientRect();
    return [...document.querySelectorAll<HTMLElement>(selector)]
      .filter((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const clips = getComputedStyle(el).overflowX !== 'visible' && el.scrollWidth > el.clientWidth + 1;
        return clips || [...range.getClientRects()].some((r) => r.left < screen.left - 0.5 || r.right > screen.right + 0.5);
      })
      .map((el) => el.textContent);
  }, selector);

const SIZES = [
  [411, 1, 'dark'],
  [411, 1, 'light'],
  [411, 1.3, 'dark'],
  [411, 1.3, 'light'],
  [360, 1.3, 'dark'],
] as const;

/** A row of the asset's own list: the payment, its token's places, its title and its figure. */
const ROWS: Array<[LiveTransaction, number, string, string]> = [
  [tx(1, 'ETH', 1e-18), 18, 'Sent', '-<0.00000001 ETH'],
  [tx(2, 'ETH', 0.012345678901234567, { direction: 'in' }), 18, 'Received', '+0.01234567… ETH'],
  [tx(3, 'USDC', 1e-12), 18, 'Sent', '-<0.00000001 USDC'],
  [tx(4, 'WIDENAMEMM', 123456.78901234, { direction: 'in' }), 18, 'Received', '+123,456.789012… WIDENAMEMM'],
  // A long name is at the head of the page, not repeated in the row, as on Home.
  [tx(5, 'JACKDAWTOKEN.COM/WHITEPAPER', 2.5e15, { status: 'pending' }), 8, 'Sent', '-999,999,999,999+'],
  [tx(6, 'WWWWWWWWWWWWWWWW', 5, { direction: 'in' }), 18, 'Received', '+5'],
];

describe.skipIf(!browser)("the asset's own list", () => {
  it.each(SIZES)('says no amount is nothing and cuts no name (%s px, text %s, %s)', async (width, scale, theme) => {
    const page = await phone(
      <>
        {ROWS.map(([row, decimals]) => (
          <AssetTxRow key={row.txid} tx={row} decimals={decimals} onOpen={() => {}} />
        ))}
      </>,
      width,
      scale,
      theme,
    );
    const drawn = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('[data-testid^="live-tx-row-"]')].map((row) => {
        const [, left, right] = [...row.children] as HTMLElement[];
        const title = left.firstElementChild!.firstElementChild as HTMLElement;
        const amount = (right.firstElementChild ?? right) as HTMLElement;
        const first = amount.firstChild!;
        const figure = document.createRange();
        figure.setStart(first, 0);
        figure.setEnd(first, first.textContent!.split(' ')[0].length);
        const words = document.createRange();
        words.selectNodeContents(title);
        return {
          title: title.textContent,
          amount: right.textContent,
          figureLines: figure.getClientRects().length,
          covered: words.getBoundingClientRect().right > right.getBoundingClientRect().left + 0.5,
        };
      }),
    );
    expect(drawn).toEqual(ROWS.map(([, , title, amount]) => ({ title, amount, figureLines: 1, covered: false })));
    expect(await cut(page, '[data-testid^="live-tx-row-"] *')).toEqual([]);
  });
});

/** The page of one payment, the one the store holds. A page drawn here reads the store's first state. */
const detail = (row: LiveTransaction): ReactElement => {
  Object.assign(useLiveStore.getInitialState(), useLiveStore.getState(), { txs: [row] });
  return (
    <NavProvider value={{ tab: 'activity', section: 'home', openTab: () => {}, openSettings: () => {} }}>
      <LiveTxDetail txid={row.txid} onBack={() => {}} />
    </NavProvider>
  );
};

describe.skipIf(!browser)("a transaction's page", () => {
  it.each(SIZES)('says no amount is nothing and cuts no name (%s px, text %s, %s)', async (width, scale, theme) => {
    for (const [row, figure] of [
      [tx(1, 'ETH', 1e-18), '<0.00000001 ETH'],
      [tx(3, 'USDC', 1e-12, { direction: 'in' }), '<0.00000001 USDC'],
      [tx(5, 'JACKDAWTOKEN.COM/WHITEPAPER', 123456.78901234), '123,456.79 JACKDAWTOKEN.COM/WHITEPAPER'],
    ] as const) {
      const page = await phone(detail(row), width, scale, theme);
      const amounts = await page.locator('[data-testid="live-tx-amount"], .sum-val.tnum').allTextContents();
      // The coin's own has every place its page writes; a token's dust is under its 8.
      const whole = row.asset === 'ETH' ? '0.000000000000000001 ETH' : figure;
      expect(amounts.slice(0, 2)).toEqual([`${row.direction === 'in' ? '+' : '−'}${whole}`, whole]);
      expect(await cut(page, '[data-testid="live-tx-amount"], .sum-val')).toEqual([]);
      await page.close();
    }
  });
});

describe.skipIf(!browser)("the rewards history's claims", () => {
  it('say no amount is nothing', async () => {
    const claim = (n: number, amount: number) => tx(n, 'SATORI', amount, { direction: 'in', satoriSource: 'rewards' });
    Object.assign(useLiveStore.getInitialState(), useLiveStore.getState(), {
      address: '0x1111111111111111111111111111111111111111',
      txs: [claim(1, 1e-18), claim(2, 123456.78901234)],
    });
    const page = await phone(
      <NavProvider value={{ tab: 'assets', section: 'home', openTab: () => {}, openSettings: () => {} }}>
        <LiveRewardsHistory onBack={() => {}} />
      </NavProvider>,
      411,
      1,
      'dark',
    );
    expect(await page.locator('[data-testid="live-history-claim"] > div:first-child > span:last-child').allTextContents()).toEqual([
      '<0.00000001 SATORI',
      '123,456.789012… SATORI',
    ]);
    expect(await cut(page, '[data-testid="live-history-claim"] span')).toEqual([]);
  });
});

describe.skipIf(!browser)("the swap's bar", () => {
  it.each(SIZES)('cuts no name (%s px, text %s, %s)', async (width, scale, theme) => {
    Object.assign(useLiveStore.getInitialState(), useLiveStore.getState(), {
      address: '0x1111111111111111111111111111111111111111',
      swapStatus: {
        state: 'pending',
        chainKey: useLiveStore.getState().evm.activeChainKey,
        chainName: 'Base',
        from: '0x1111111111111111111111111111111111111111',
        // As the store writes them when the swap is sent (formatListAmount).
        payAmount: formatListAmount(1n, 18),
        paySymbol: 'WWWWWWWWWWWWWWWW',
        receiveAmount: formatListAmount(1_000000n, 6),
        receiveSymbol: 'WIDENAMEMM',
        explorerUrl: 'https://example.com',
        txid: '0x1',
      },
    });
    const page = await phone(<SwapStatusBar />, width, scale, theme);
    expect(await page.locator('.swap-status-text strong').textContent()).toBe(
      'Swapping <0.00000001 WWWWWWWWWWWWWWWW for WIDENAMEMM',
    );
    expect(await cut(page, '.swap-status-text *')).toEqual([]);
  });
});
