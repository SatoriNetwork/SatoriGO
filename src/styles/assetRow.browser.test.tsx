/**
 * Home's asset rows, and the rows of a coin's own list, with the phone's text set large, laid out by a real browser
 * with the wallet's own stylesheet: jsdom lays nothing out. Skipped where there is no Chrome to ask.
 */
import { readFileSync } from 'node:fs';
import { chromium, type Page } from 'playwright';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, describe, expect, it } from 'vitest';
import { AssetTxRow, LiveAssetDetail } from '../screens/live/LiveAssetDetail';
import { BalanceRow } from '../screens/live/LiveHome';
import { NavProvider } from '../screens/live/LiveNav';
import type { LiveTransaction } from '../services/chain/electrumProvider';
import { useLiveStore } from '../store/liveStore';

const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch().catch(() => null));
const css = readFileSync(new URL('./global.css', import.meta.url), 'utf8');

const coin = (name: string) => ({ name, amountBase: 0n, scale: 8, decimals: 8, isNative: name === 'EVR' });
const rows = (compact: boolean) =>
  renderToStaticMarkup(
    <>
      <BalanceRow compact={compact} asset={coin('EVR')} nativeTicker="EVR" fiatPrice={{ value: 1, currency: 'USD' }} change24h={-9.6} />
      <BalanceRow compact={compact} asset={coin('SATORIEVR')} nativeTicker="EVR" pricesLoaded />
      <BalanceRow compact={compact} asset={coin('SATORI')} nativeTicker="EVR" pricesLoaded onClaim={() => {}} />
    </>,
  );

/** `body` on a phone `width` wide, the text at `scale` times its size the way Android's web view does it: font
 *  sizes and line heights grow, no box does. */
async function phone(body: string, width: number, scale: number): Promise<Page> {
  const page = await browser!.newPage({ viewport: { width, height: 800 }, reducedMotion: 'reduce' });
  await page.setContent(
    `<!doctype html><html data-native data-theme="dark"><style>${css}</style>` +
      `<body><div class="live-scope">${body}</div></body></html>`,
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

/** The rows on a phone 411 wide, in the roomy list or the dense one. */
const home = (list: string, scale: number) =>
  phone(`<div class="app-content home-pinned ${list}">${rows(list === 'home-tight')}</div>`, 411, scale);

/** What on a row's second line does not have the height its text needs, or reaches out of the line that clips it. */
const cut = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.asset-sub > *, .asset-figures > .token-meta')]
      .filter((el) => {
        const box = el.parentElement!.matches('.asset-sub') ? el.parentElement! : el;
        const inner = el.getBoundingClientRect();
        const outer = box.getBoundingClientRect();
        const line = parseFloat(getComputedStyle(el).lineHeight);
        return outer.height < line - 0.1 || inner.top < outer.top - 0.1 || inner.bottom > outer.bottom + 0.1;
      })
      .map((el) => el.textContent),
  );

const heights = (page: Page, what: string) =>
  page.evaluate((what) => [...document.querySelectorAll<HTMLElement>(what)].map((el) => el.getBoundingClientRect().height), what);

afterAll(() => browser?.close());

describe.skipIf(!browser)("Home's asset rows", () => {
  it.each(['', 'home-tight'])('cut nothing with large text (%s)', async (list) => {
    expect(await cut(await home(list, 1.3))).toEqual([]);
  });

  it.each([
    ['', 13, 48],
    ['home-tight', 12, 36],
  ])('keep their heights with text at its own size (%s)', async (list, line, row) => {
    const page = await home(list, 1);
    expect(await heights(page, '.asset-sub')).toEqual([line, line, line]);
    expect(await heights(page, '.asset-row')).toEqual([row, row, row]);
    expect(await cut(page)).toEqual([]);
  });
});

// A name can have 31 characters. A row writes twelve digits of an amount and "…" for the rest (rowFigure.ts).
const NAME = 'WIDE_MAMMOTH_WOMBAT_MUSEUM_MAPS';
const AMOUNT = '123,456,789,012…';
const WHEN = 1_725_000_000_000;
const DATE = new Date(WHEN).toLocaleDateString();

/** A coin's page with one transaction in its list: the whole screen, so the row is as wide as it is in the app. */
function coinPage(more: Partial<LiveTransaction>): string {
  const tx: LiveTransaction = {
    txid: 'ab'.repeat(32), asset: NAME, direction: 'in', amount: 123456789012.5, feeEvr: 0,
    status: 'confirmed', blockHeight: 1, timestamp: WHEN, counterparty: '', ...more,
  };
  // A server render reads the store's first state, not what setState puts in it.
  Object.assign(useLiveStore.getInitialState(), { txs: [tx] });
  return renderToStaticMarkup(
    <NavProvider value={{ tab: 'assets', section: 'home', openTab: () => {}, openSettings: () => {} }}>
      <LiveAssetDetail
        asset={{ name: NAME, amountBase: 0n, scale: 8, decimals: 8, isNative: false }}
        onBack={() => {}}
        onReceive={() => {}}
        onSend={() => {}}
        onSelectTx={() => {}}
      />
    </NavProvider>,
  );
}

/** What the row's amount starts with and what its line under the title says, and what is wrong with the row: a
 *  letter of the amount's number, of that line or of the title's marks that is cut off (by an edge or a "...") or
 *  under something else, a part of the left side that runs into the amount, or anything wider than its place
 *  that is not cut with "...". `digits` is how many letters the number has: the name after it may be cut. */
const read = (page: Page, digits: number) =>
  page.evaluate((digits) => {
    const row = document.querySelector('[data-testid^="live-tx-row-"]')!;
    row.scrollIntoView({ block: 'center' });
    const [, left, amount] = row.children;
    const [title, under] = left.children;
    const dots = document.createElement('canvas').getContext('2d')!;
    const cutByDots = (el: Element, right: number): boolean => {
      if (el === row) return false;
      const style = getComputedStyle(el);
      if (style.textOverflow === 'ellipsis' && el.scrollWidth > el.clientWidth) {
        dots.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        if (right > el.getBoundingClientRect().right - dots.measureText('\u2026').width + 0.5) return true;
      }
      return cutByDots(el.parentElement!, right);
    };
    const wrong: string[] = [];
    const look = (part: Element, letters = Infinity) => {
      const walker = document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
        for (let i = 0; i < node.data.length && letters > 0; i++, letters--) {
          if (node.data[i] === ' ') continue;
          const range = document.createRange();
          range.setStart(node, i);
          range.setEnd(node, i + 1);
          const box = range.getBoundingClientRect();
          const y = (box.top + box.bottom) / 2;
          // 1.5 in from each edge: a hit test goes by whole pixels, and 1 in can land on the letter's neighbour.
          const seen = [box.left + 1.5, box.right - 1.5].every((x) => document.elementFromPoint(x, y) === node!.parentElement);
          if (!seen || cutByDots(node.parentElement!, box.right)) wrong.push(`${node.data[i]} of "${node.data}" is cut`);
        }
      }
    };
    look(amount, digits);
    look(under);
    [...title.children].slice(1).forEach((mark) => look(mark));
    const sum = amount.getBoundingClientRect();
    for (const part of [...title.children, under]) {
      const box = part.getBoundingClientRect();
      if (box.right > sum.left + 0.5 && box.bottom > sum.top + 0.5 && box.top < sum.bottom - 0.5) {
        wrong.push(`"${part.textContent}" reaches under the amount`);
      }
    }
    for (const el of [row, ...row.querySelectorAll('*')]) {
      if (el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow !== 'ellipsis') {
        wrong.push(`"${el.textContent}" is wider than its place, with no "..."`);
      }
    }
    return { amount: amount.textContent!.slice(0, digits), under: under.textContent, wrong };
  }, digits);

// At twice the text's size a long figure and the left side no longer share a row.
const phones = [...[360, 411].flatMap((width) => [1, 1.3].map((scale) => [width, scale])), [360, 2]];

describe.skipIf(!browser)("a coin's page: a row too narrow for all it says", () => {
  const cases: [string, Partial<LiveTransaction>, string, string][] = [
    ['received', {}, '+', DATE],
    ['sent', { direction: 'out' }, '-', DATE],
    ['made', { destroyedNative: 500 }, '+', `${DATE} · 500 EVR destroyed`],
    ['pending', { status: 'pending' }, '+', DATE],
    ['made and pending', { destroyedNative: 500, status: 'pending' }, '+', `${DATE} · 500 EVR destroyed`],
  ];

  describe.each(phones)('%i wide, text at %f times', (width, scale) => {
    it.each(cases)('cuts no digit and nothing under the title (%s)', async (_what, more, sign, under) => {
      const page = await phone(coinPage(more), width, scale);
      const amount = sign + AMOUNT;
      expect(await read(page, amount.length)).toEqual({ amount, under, wrong: [] });
      await page.close();
    });
  });
});

// A token on its way in with no verdict yet has two marks beside its title (foldedActivity.tsx).
describe.skipIf(!browser)("a coin's page: a row with two marks", () => {
  const tx: LiveTransaction = {
    txid: 'ab'.repeat(32), asset: 'USDC', direction: 'in', amount: 123456789012.5, feeEvr: 0,
    status: 'pending', blockHeight: 0, timestamp: WHEN, counterparty: '',
  };
  const row = renderToStaticMarkup(<AssetTxRow tx={tx} decimals={8} onOpen={() => {}} quiet="unchecked" />);

  it.each(phones)('%i wide, text at %f times: cuts neither them nor the title', async (width, scale) => {
    const page = await phone(`<div class="app-content">${row}</div>`, width, scale);
    const amount = '+' + AMOUNT;
    expect(await read(page, amount.length)).toEqual({ amount, under: DATE, wrong: [] });
    expect(await page.getByText('Received', { exact: true }).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.close();
  });
});
