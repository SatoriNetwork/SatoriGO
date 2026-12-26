// What the Android app puts into a Satori page for the site's daily run
// (public/satori-page-daily.js): the word that this app starts the run, and how
// the app asks for it. The page's window and the app's port are played here.

import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

const source = () => readFileSync(new URL('../../../public/satori-page-daily.js', import.meta.url), 'utf8');

const NEXT = 1_800_000_000;
const daily = {
  next: NEXT as number | null,
  last: { wallets: [{ address: '0x1111111111111111111111111111111111111111', name: 'Savings' }] },
};

interface Page {
  satoriGoDaily?: boolean;
  satoriGoAsk?: (run: boolean) => Promise<void>;
  satoriGoJobPort?: { postMessage: (text: string) => void };
  satori?: unknown;
  top?: unknown;
}

const site = () => ({
  runDaily: vi.fn(async (): Promise<Record<string, unknown>> => ({ ran: true, left: 1, wallets: daily.last.wallets })),
  status: vi.fn(async (): Promise<Record<string, unknown>> => ({ screen: 'home', daily })),
});

/** A page with the script put into it. */
function load({ port = true, framed = false } = {}) {
  const sent: unknown[] = [];
  const page: Page = port ? { satoriGoJobPort: { postMessage: (text) => void sent.push(JSON.parse(text)) } } : {};
  page.top = framed ? {} : page;
  new Function('window', 'setTimeout', source())(page, (fn: () => void) => setTimeout(fn, 0));
  return { page, sent };
}

describe('the word that this app starts the daily run', () => {
  it('is said as the script runs, before anything of the site’s', () => {
    expect(load().page.satoriGoDaily).toBe(true);
  });

  it.each([
    ['with no port of the app’s', { port: false }],
    ['in a frame inside the page', { framed: true }],
  ])('is not said %s, and nothing can be asked there', (_where, how) => {
    const { page } = load(how);
    expect(page.satoriGoDaily).toBeUndefined();
    expect(page.satoriGoAsk).toBeUndefined();
  });
});

describe('asked for the day’s run', () => {
  it('starts it by the site’s own call, then says how it went and when the next would start', async () => {
    const { page, sent } = load();
    const satori = site();
    page.satori = satori;
    await page.satoriGoAsk!(true);
    expect(satori.runDaily).toHaveBeenCalledTimes(1);
    expect(satori.runDaily.mock.invocationCallOrder[0]).toBeLessThan(satori.status.mock.invocationCallOrder[0]);
    // How many wallets, never which: no address or name leaves the page.
    expect(sent).toEqual([{ ran: true, left: 1, wallets: 1, next: NEXT }]);
  });

  it('says why where it did not run', async () => {
    const { page, sent } = load();
    const satori = site();
    satori.runDaily.mockResolvedValue({ ran: false, why: 'not due' });
    page.satori = satori;
    await page.satoriGoAsk!(true);
    expect(sent).toEqual([{ ran: false, why: 'not due', next: NEXT }]);
  });

  it('waits for the site’s calls, which are there once its own script has run', async () => {
    const { page, sent } = load();
    const asked = page.satoriGoAsk!(true);
    await new Promise((r) => setTimeout(r, 10));
    expect(sent).toEqual([]);
    page.satori = site();
    await asked;
    expect(sent).toHaveLength(1);
  });

  it('gives up on a page whose calls never come, and says it failed', async () => {
    const { page, sent } = load();
    await page.satoriGoAsk!(true);
    expect(sent).toEqual([{ failed: true }]);
  });

  it('says it failed where the site’s call threw', async () => {
    const { page, sent } = load();
    const satori = site();
    satori.runDaily.mockRejectedValue(new Error('no'));
    page.satori = satori;
    await page.satoriGoAsk!(true);
    expect(sent).toEqual([{ failed: true }]);
  });
});

describe('asked what stands', () => {
  it('reads the site’s status and starts nothing', async () => {
    const { page, sent } = load();
    const satori = site();
    page.satori = satori;
    await page.satoriGoAsk!(false);
    expect(satori.runDaily).not.toHaveBeenCalled();
    expect(sent).toEqual([{ next: NEXT }]);
  });

  it.each([
    ['the run is off, or no time is saved yet', { daily: { ...daily, next: null } }],
    ['the site has no daily run', {}],
  ])('says there is no next start where %s', async (_why, status) => {
    const { page, sent } = load();
    const satori = site();
    satori.status.mockResolvedValue(status);
    page.satori = satori;
    await page.satoriGoAsk!(false);
    expect(sent).toEqual([{ next: null }]);
  });

  it('says nothing where the status could not be read: that is not the same as no next start', async () => {
    const { page, sent } = load();
    const satori = site();
    satori.status.mockRejectedValue(new Error('no'));
    page.satori = satori;
    await page.satoriGoAsk!(false);
    expect(sent).toEqual([]);
  });
});
