/**
 * With reduced motion nothing comes in from unseen: whatever the stylesheet animates is simply there, as its entrance
 * would have left it. An entrance cut short still begins unseen, and a phone's web view can keep that first frame up
 * on a screen where nothing else moves: a black screen over a live app. Asked of a real browser, since jsdom runs no
 * CSS animation, and of every rule the stylesheet animates, so that one written later is asked too. Skipped where
 * there is no Chrome to ask.
 */
import { readFileSync } from 'node:fs';
import { chromium, type Page } from 'playwright';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { ScrollMoreCue } from '../components/ScrollMoreCue';

const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch().catch(() => null));
const css = readFileSync(new URL('./global.css', import.meta.url), 'utf8');

/** Who asks for reduced motion: the wallet's own switch (the mark App.tsx puts on the page), the phone's setting
 *  before that mark is there, or nobody. */
type Asked = 'the switch' | 'the phone' | 'nobody';

/** Once the browser has drawn a frame since it was asked. A scroll's timeline is not at work before one. */
const drawn = (page: Page) =>
  page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));

async function phone(asked: Asked, body = ''): Promise<Page> {
  const page = await browser!.newPage({
    viewport: { width: 411, height: 800 },
    reducedMotion: asked === 'the phone' ? 'reduce' : 'no-preference',
  });
  const mark = asked === 'the switch' ? ' data-reduced-motion="true"' : '';
  await page.setContent(`<!doctype html><html data-native data-theme="dark"${mark}><style>${css}</style><body>${body}</body></html>`);
  await drawn(page);
  return page;
}

/** For every rule that animates by the clock, an element it takes in, and what a person sees of it: at once, in the
 *  task that makes it and before any frame, or, with `arrived`, after every entrance has ended. */
const everyAnimated = (page: Page, arrived = false) =>
  page.evaluate((arrived) => {
    const all = (rules: CSSRuleList): CSSStyleRule[] =>
      [...rules].flatMap((r) =>
        r instanceof CSSStyleRule ? [r] : r instanceof CSSGroupingRule ? all(r.cssRules) : [],
      );
    const selectors = all(document.styleSheets[0].cssRules)
      // One that switches animation off names it "none". A shorthand holding a var() names nothing, so the text is asked.
      .filter(
        ({ style }) =>
          style.animationName !== 'none' &&
          /(^|; )animation(-name)?:/.test(style.cssText) &&
          !style.cssText.includes('animation-timeline'),
      )
      .flatMap((r) => r.selectorText.split(',').map((s) => s.trim()));
    const made = selectors.map((selector) => {
      const pseudo = selector.match(/::(before|after)$/)?.[0] ?? null;
      const plain = pseudo ? selector.slice(0, -pseudo.length) : selector;
      let el: Element = document.body;
      for (const part of plain.split(/\s*>\s*|\s+/)) {
        const child = document.createElement(part.match(/^[a-z][a-z0-9]*/)?.[0] ?? 'div');
        for (const [, name] of part.matchAll(/\.([\w-]+)/g)) child.classList.add(name);
        for (const [, name, value] of part.matchAll(/\[([\w-]+)=['"]?([^'"\]]*)['"]?\]/g)) child.setAttribute(name, value);
        el = el.appendChild(child);
      }
      if (!el.matches(plain)) throw new Error(`no element made for ${selector}`);
      return { selector, el, pseudo };
    });
    // One that runs for ever has no end to arrive at: taken off, the element is as its own style has it.
    if (arrived) {
      for (const a of document.getAnimations()) {
        if (Number.isFinite(a.effect!.getComputedTiming().endTime)) a.finish();
        else a.cancel();
      }
    }
    return made.map(({ selector, el, pseudo }) => {
      const style = getComputedStyle(el, pseudo);
      const matrix = new DOMMatrixReadOnly(style.transform === 'none' ? undefined : style.transform);
      return {
        selector,
        opacity: Number(style.opacity),
        transform: [...matrix.toFloat64Array()].map((n) => Math.round(n * 100) / 100),
        willChange: style.willChange,
      };
    });
  }, arrived);

const looks = (seen: Awaited<ReturnType<typeof everyAnimated>>) =>
  seen.map(({ selector, opacity, transform }) => ({ selector, opacity, transform }));

/** The two lists that fade at an edge as they are scrolled, at their top and half way down. */
async function fades(asked: Asked) {
  const rows = '<p>a row</p>'.repeat(40);
  const page = await phone(
    asked,
    `<div class="live-scope"><div class="send-scroll" style="height:200px;overflow:auto">${rows}</div>` +
      `<div class="lock-wallets" style="height:100px;overflow:auto">${rows}</div></div>`,
  );
  const read = () =>
    page.evaluate(() =>
      ['.send-scroll', '.lock-wallets'].flatMap((s) => {
        const style = getComputedStyle(document.querySelector(s)!);
        return [style.getPropertyValue('--scroll-fade-top'), style.getPropertyValue('--scroll-fade')];
      }),
    );
  const top = await read();
  await page.evaluate(() => {
    for (const el of document.querySelectorAll('.send-scroll, .lock-wallets')) el.scrollTop = el.scrollHeight / 2;
  });
  await drawn(page);
  return [top, await read()];
}

describe.skipIf(!browser)('reduced motion', () => {
  afterEach(async () => {
    for (const context of browser!.contexts()) await context.close();
  });
  afterAll(() => browser?.close());

  it.each(['the switch', 'the phone'] as const)(
    'asked for by %s, has everything there at once, as its entrance would have left it',
    async (asked) => {
      const moved = await everyAnimated(await phone('nobody'), true);
      const page = await phone(asked);
      const still = await everyAnimated(page);
      // The net is whole: a plain rule, one written with var() and one on a pseudo-element are all in it.
      expect(still.map((e) => e.selector)).toEqual(expect.arrayContaining(['.wow-in', '.screen-enter', '.welcome-mark::before']));
      expect(looks(still)).toEqual(looks(moved));
      expect(still.filter((e) => e.opacity === 0)).toEqual([]);
      // No layer is held for a motion that never comes.
      expect(still.filter((e) => e.willChange !== 'auto')).toEqual([]);
      expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
    },
  );

  it.each(['the switch', 'the phone'] as const)('asked for by %s, fades nothing in by a transition', async (asked) => {
    const page = await phone(asked, renderToStaticMarkup(<ScrollMoreCue more={false} />));
    const after = await page.evaluate(() => {
      const cue = document.querySelector<HTMLElement>('.scroll-more-cue')!;
      const before = Number(getComputedStyle(cue).opacity); // styled hidden first, or there is nothing to move from
      cue.dataset.more = 'true';
      return { before, at_once: Number(getComputedStyle(cue).opacity), moving: document.getAnimations().length };
    });
    expect(after).toEqual({ before: 0, at_once: 0.85, moving: 0 });
  });

  it('leaves the fade at a scrolled edge, which follows the finger and not the clock', async () => {
    const [top, halfWay] = await fades('nobody');
    // At the top of each list: none at its head, and at its foot the whole fade, 24 px, and the lock list's 20. Said
    // here, so that three pages all read too early cannot pass for the same.
    expect(top).toEqual(['0px', '24px', '0px', '20px']);
    expect(halfWay).not.toEqual(top);
    expect(await fades('the switch')).toEqual([top, halfWay]);
    expect(await fades('the phone')).toEqual([top, halfWay]);
  });
});
