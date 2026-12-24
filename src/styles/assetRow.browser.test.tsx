/**
 * Home's asset rows with the phone's text set large, laid out by a real browser with the wallet's own stylesheet:
 * jsdom lays nothing out. Skipped where there is no Chrome to ask.
 */
import { readFileSync } from 'node:fs';
import { chromium, type Page } from 'playwright';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, describe, expect, it } from 'vitest';
import { BalanceRow } from '../screens/live/LiveHome';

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

/** The rows on a phone 411 wide, in the roomy list or the dense one, the text at `scale` times its size the way
 *  Android's web view does it: font sizes and line heights grow, no box does. */
async function home(list: string, scale: number): Promise<Page> {
  const page = await browser!.newPage({ viewport: { width: 411, height: 800 } });
  await page.setContent(
    `<!doctype html><html data-native data-theme="dark"><style>${css}</style>` +
      `<body><div class="live-scope"><div class="app-content home-pinned ${list}">${rows(list === 'home-tight')}</div></div></body></html>`,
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

describe.skipIf(!browser)("Home's asset rows", () => {
  afterAll(() => browser?.close());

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
