/**
 * A result page (sent, claimed, made and the like) that is longer than the screen, laid out by a real browser with
 * the wallet's own stylesheet: jsdom lays nothing out. Skipped where there is no Chrome to ask.
 */
import { readFileSync } from 'node:fs';
import { chromium, type Page } from 'playwright';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, describe, expect, it } from 'vitest';
import { Outcome } from '../screens/live/channelParts';

const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch().catch(() => null));
const css = readFileSync(new URL('./global.css', import.meta.url), 'utf8');

/** The page on a phone's screen of this height, still: what moves as it comes in is left where it ends. */
async function phone(height: number, screen: string): Promise<Page> {
  const page = await browser!.newPage({ viewport: { width: 411, height } });
  await page.setContent(
    `<!doctype html><html data-native data-theme="dark"><style>${css}</style>` +
      `<style>*{animation:none!important}</style><body><div class="live-scope">${screen}</div></body></html>`,
  );
  return page;
}

const sent = renderToStaticMarkup(
  <Outcome title="Payment" heading="Payment sent" testId="result" txid={'ab'.repeat(32)} onDone={() => {}}>
    {Array.from({ length: 4 }, (_, i) => (
      <p key={i}>A line about the payment that is long enough to take two lines of a phone.</p>
    ))}
  </Outcome>,
);

/** The tick's size; how far the page starts below the top of what scrolls, unscrolled; how far it ends above its
 *  bottom, scrolled to the end; and how far there is to scroll. */
const measure = (page: Page) =>
  page.evaluate(() => {
    const box = document.querySelector('.app-content')!;
    const result = document.querySelector('.result-screen')!;
    const tick = document.querySelector<HTMLElement>('.result-icon')!;
    const view = box.getBoundingClientRect();
    box.scrollTop = 0;
    const above = result.firstElementChild!.getBoundingClientRect().top - view.top;
    box.scrollTop = box.scrollHeight;
    const below = view.bottom - result.lastElementChild!.getBoundingClientRect().bottom;
    return { tick: [tick.offsetWidth, tick.offsetHeight], above, below, toScroll: box.scrollHeight - box.clientHeight };
  });

describe.skipIf(!browser)('a result page', () => {
  afterAll(() => browser?.close());

  it.each([520, 360])('longer than a screen %i high keeps the tick round and can be scrolled from end to end', async (height) => {
    const { tick, above, below, toScroll } = await measure(await phone(height, sent));
    expect(tick).toEqual([74, 74]);
    expect(above).toBeGreaterThanOrEqual(0);
    expect(below).toBeGreaterThanOrEqual(0);
    expect(toScroll).toBeGreaterThan(0);
  });

  it('that fits stands in the middle of the screen, with nothing to scroll', async () => {
    const { tick, above, below, toScroll } = await measure(await phone(900, sent));
    expect(tick).toEqual([74, 74]);
    expect(toScroll).toBe(0);
    expect(above).toBeGreaterThan(50);
    expect(Math.abs(above - below)).toBeLessThan(20);
  });

  it('that is only a spinner, standing in the frame itself, still fills it', async () => {
    const page = await phone(520, '<div class="app-frame"><div class="result-screen"><span class="spinner lg"></span></div></div>');
    expect(await page.evaluate(() => document.querySelector<HTMLElement>('.result-screen')!.offsetHeight)).toBe(520);
  });
});
