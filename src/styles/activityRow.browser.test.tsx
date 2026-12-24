/**
 * An Activity row on a phone, laid out by a real browser with the wallet's own stylesheet: jsdom lays
 * nothing out. The coin's name is whole, whatever the figure beside it, and the figure is on one line.
 * Skipped where there is no Chrome to ask.
 */
import { readFileSync } from 'node:fs';
import { chromium, type Page } from 'playwright';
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

import { TxRow } from '../screens/live/LiveHome';
import { useLiveStore } from '../store/liveStore';
import type { LiveTransaction } from '../services/chain/electrumProvider';

const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch().catch(() => null));
const css = readFileSync(new URL('./global.css', import.meta.url), 'utf8');

// ETH is the chain's own coin, to 18 places, once the store holds the chains: init() loads them
// first, and the rest of it has no wallet to open here.
beforeAll(async () => {
  void useLiveStore.getState().init().catch(() => {});
  await vi.waitFor(() => expect(useLiveStore.getState().evm.chains.length).toBeGreaterThan(0), { timeout: 10_000 });
});

const row = (n: number, asset: string, amount: number, more: Partial<LiveTransaction> = {}): LiveTransaction => ({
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

/** Each row, with the title and the figure it must read as. */
const ROWS: Array<[LiveTransaction, string, string]> = [
  [row(1, 'ETH', 1e-18), 'Sent ETH', '-<0.00000001 ETH'],
  [row(2, 'ETH', 0.012345678901234567, { direction: 'in' }), 'Received ETH', '+0.01234567… ETH'],
  [row(3, 'SATORIEVR', 123456.78901234, { status: 'pending' }), 'Sent SATORIEVR', '-123,456.79 SATORIEVR'],
  [row(4, 'WIDENAMEMM', 2.5e15), 'Sent WIDENAMEMM', '-999,999,999,999+ WIDENAMEMM'],
  [row(5, 'WWWWWWWWWWWWWWWW', 5, { direction: 'in' }), 'Received WWWWWWWWWWWWWWWW', '+5'],
  [row(6, 'USDC', 1e-12), 'Sent USDC', '-<0.00000001 USDC'],
];

/** The rows on a phone `width` wide, the text at `scale` times its size the way Android's web view does it. */
async function activity(width: number, scale: number, theme: string): Promise<Page> {
  const page = await browser!.newPage({ viewport: { width, height: 900 } });
  const rows = renderToStaticMarkup(
    <>
      {ROWS.map(([tx]) => (
        <TxRow key={tx.txid} tx={tx} />
      ))}
    </>,
  );
  await page.setContent(
    `<!doctype html><html data-native data-theme="${theme}"><style>${css}</style>` +
      `<body><div class="live-scope"><div class="app-content">${rows}</div></div></body></html>`,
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

/** Every row as it is drawn: what it says, what of it is clipped or outside its row, and whether the figure
 *  (the amount up to its first space) stands on one line. */
const drawn = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('[data-testid^="live-tx-row-"]')].map((row) => {
      const [, left, right] = [...row.children] as HTMLElement[];
      const title = left.firstElementChild!.firstElementChild as HTMLElement;
      const amount = right.firstElementChild as HTMLElement;
      const edge = row.getBoundingClientRect();
      const clipped = [title, amount]
        .filter((el) => {
          const box = el.getBoundingClientRect();
          return el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible'
            ? true
            : box.left < edge.left - 0.5 || box.right > edge.right + 0.5;
        })
        .map((el) => el.textContent);
      const first = amount.firstChild!;
      const figure = document.createRange();
      figure.setStart(first, 0);
      figure.setEnd(first, first.textContent!.split(' ')[0].length);
      return {
        title: title.textContent,
        amount: amount.textContent,
        clipped,
        figureLines: figure.getClientRects().length,
        covered: left.getBoundingClientRect().right > right.getBoundingClientRect().left + 0.5,
      };
    }),
  );

describe.skipIf(!browser)("Activity's rows", () => {
  afterAll(() => browser?.close());

  it.each([
    [411, 1, 'dark'],
    [411, 1, 'light'],
    [411, 1.3, 'dark'],
    [411, 1.3, 'light'],
    [360, 1.3, 'dark'],
  ])('show the name whole and the figure on one line (%s px, text %s, %s)', async (width, scale, theme) => {
    expect(await drawn(await activity(width, scale, theme))).toEqual(
      ROWS.map(([, title, amount]) => ({ title, amount, clipped: [], figureLines: 1, covered: false })),
    );
  });
});
