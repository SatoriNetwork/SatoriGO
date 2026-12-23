// @vitest-environment jsdom
//
// What the Android app adds to its Satori page besides the wallet
// (public/satori-page-setup.js): the app's light or dark, and on the site's
// first Setup, with nobody yet, the site's own calls asking to connect.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = readFileSync(path.join(here, '../../../public/satori-page-setup.js'), 'utf8');
const tick = () => new Promise((r) => setTimeout(r, 5));

let asked: string[];
let wallets: { address: string | null }[];
let answer: () => Promise<unknown>;
type SiteWindow = Window & { satori?: unknown; satoriAppTheme?: string };
const site = window as SiteWindow;

const load = () => new Function(source)();
const screen = async (name: string) => {
  document.body.dataset.screen = name;
  await tick();
};

beforeEach(async () => {
  // Each test's page is new: the last one's watch ends with its body.
  document.body.replaceWith(document.createElement('body'));
  localStorage.clear();
  asked = [];
  wallets = [{ address: null }];
  answer = async () => ({});
  delete site.satoriAppTheme;
  site.satori = {
    wallets: async () => ({ wallets }),
    connectWallets: async () => void asked.push('find'),
    connect: async (rdns: string) => {
      asked.push(`connect ${rdns}`);
      return answer();
    },
  };
});

describe('the first Setup, with nobody yet', () => {
  it('asks to connect this wallet by the site’s own calls, once', async () => {
    load();
    await screen('loading');
    expect(asked).toEqual([]);
    await screen('setup');
    await screen('loading');
    await screen('setup');
    expect(asked).toEqual(['find', 'connect io.satorinet.go']);
  });

  it('asks at once on a page already at Setup', async () => {
    await screen('setup');
    load();
    await tick();
    expect(asked).toHaveLength(2);
  });

  it('a no is not asked again by itself, at this opening or a later one', async () => {
    answer = async () => Promise.reject(Object.assign(new Error('Declined in the wallet app.'), { code: 4001 }));
    load();
    await screen('setup');
    expect(asked).toHaveLength(2);
    document.body.replaceWith(document.createElement('body'));
    load();
    await screen('setup');
    expect(asked).toHaveLength(2);
  });

  it.each([
    ['a wallet that cannot connect, or is locked', 4100],
    ['the port gone', 4900],
    ['another ask already open', -32002],
    ['the site’s own failure, with no code', undefined],
  ])('what is not the person’s no is asked at the next opening: %s', async (_why, code) => {
    answer = async () => Promise.reject(Object.assign(new Error('failed'), { code }));
    load();
    await screen('setup');
    document.body.replaceWith(document.createElement('body'));
    load();
    await screen('setup');
    expect(asked).toHaveLength(4);
  });

  it('one never answered (the app closed) is asked at the next opening', async () => {
    answer = () => new Promise(() => undefined);
    load();
    await screen('setup');
    document.body.replaceWith(document.createElement('body'));
    load();
    await screen('setup');
    expect(asked).toHaveLength(4);
  });
});

describe('elsewhere', () => {
  it('a neuron that is set up is left alone', async () => {
    load();
    await screen('home');
    expect(asked).toEqual([]);
  });

  it('Setup of one more wallet, beside one the site has, is left to the person', async () => {
    wallets = [{ address: '0x1' }, { address: null }];
    load();
    await screen('setup');
    expect(asked).toEqual([]);
  });
});

describe('light and dark', () => {
  it('follows the app’s choice, kept where the site reads it before it draws', () => {
    for (const theme of ['light', 'dark']) {
      site.satoriAppTheme = theme;
      load();
      expect(localStorage.getItem('satori-theme')).toBe(theme);
    }
  });

  it('with no choice said, the site’s own is kept', () => {
    localStorage.setItem('satori-theme', 'light');
    load();
    expect(localStorage.getItem('satori-theme')).toBe('light');
  });
});
