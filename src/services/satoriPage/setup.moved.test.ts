// @vitest-environment jsdom
//
// The app's script in the Satori page (public/satori-page-setup.js) once the site has this phone's
// wallet and the app gives the page no account any more: it asks to connect again, and a yes for another
// account takes the site there by its own calls. The first Setup's ask is setup.test.ts.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = readFileSync(path.join(here, '../../../public/satori-page-setup.js'), 'utf8');
const tick = () => new Promise((r) => setTimeout(r, 5));

let asked: string[];
let answer: () => Promise<unknown>;
type SiteWindow = Window & { satori?: unknown; __satoriGoEvmProvider?: unknown };
const site = window as SiteWindow;

/** The last page's listeners on the window, which a page that loads anew does not have. */
const heard = vi.spyOn(window, 'addEventListener');
const forget = () => {
  for (const [type, listener] of heard.mock.calls) window.removeEventListener(type, listener);
  heard.mockClear();
};
const screen = async (name: string) => {
  document.body.dataset.screen = name;
  await tick();
};

describe('the site’s wallet is this phone’s, and the app gives the page no account any more', () => {
  const MINE = '0xAAaaAAaaAAaaAAaaAAaaAAaaAAaaAAaaAAaaAAaa';
  const OTHER = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  type Listed = { id: number; address: string | null; active: boolean };
  let listed: Listed[];
  let status: { screen: string; walletKind: string | null; wallet: string | null; connected: { relay: boolean } | null };
  let held: string[];
  let give: () => Promise<string[]>;
  let calls: string[];

  beforeEach(() => {
    forget();
    localStorage.clear();
    asked = [];
    answer = async () => ({});
    status = { screen: 'home', walletKind: 'connected', wallet: MINE, connected: { relay: false } };
    listed = [{ id: 1, address: MINE, active: true }];
    held = [];
    give = async () => [OTHER];
    calls = [];
    site.satori = {
      connectWallets: async () => void asked.push('find'),
      connect: async (rdns: string) => {
        asked.push(`connect ${rdns}`);
        return answer();
      },
      status: async () => status,
      wallets: async () => ({ wallets: listed }),
      addWallet: async () => void calls.push('add'),
      switchWallet: async (id: number) => void calls.push(`switch ${id}`),
    };
    site.__satoriGoEvmProvider = {
      request: async ({ method }: { method: string }) => {
        if (method === 'eth_accounts') return held;
        calls.push(method);
        return give();
      },
    };
  });
  /** A page of the site's, loaded: the app's script put in, the site coming to `name`. */
  const opened = async (name = 'home') => {
    forget();
    document.body.replaceWith(document.createElement('body'));
    new Function(source)();
    await screen(name);
  };
  const told = async (data: string[]) => {
    window.dispatchEvent(new MessageEvent('message', { data: { source: 'satorigo-evm-content', event: 'accountsChanged', data }, source: window }));
    await tick();
  };

  it('asks at Home; a yes for an account the site has no wallet of adds one, and connects it on its Setup', async () => {
    await opened();
    expect(calls).toEqual(['eth_requestAccounts', 'add']);

    // The page the site loads then: the new wallet's Setup, beside the first. An old no is no bar to it.
    localStorage.setItem('satorigo-app-asked', '1');
    listed = [{ id: 1, address: MINE, active: false }, { id: 2, address: null, active: true }];
    await opened('setup');
    expect(asked).toEqual(['find', 'connect io.satorinet.go']);

    // Once: a later Setup of one more wallet is the person's.
    await opened('setup');
    expect(asked).toHaveLength(2);
  });

  it('a yes for an account the site has goes to that wallet', async () => {
    listed.push({ id: 3, address: OTHER.toUpperCase().replace('0X', '0x'), active: false });
    await opened();
    expect(calls).toEqual(['eth_requestAccounts', 'switch 3']);
  });

  it('a wallet left without an account is used before one more is added', async () => {
    listed.push({ id: 2, address: null, active: false });
    await opened();
    expect(calls).toEqual(['eth_requestAccounts', 'switch 2']);
    expect(localStorage.getItem('satorigo-app-moving')).toBe('1');
  });

  it('a yes for the same account moves nothing', async () => {
    give = async () => [MINE.toLowerCase()];
    await opened();
    expect(calls).toEqual(['eth_requestAccounts']);
  });

  it('is asked at the app’s word too, one ask at a time, and not while the page holds an account', async () => {
    held = [MINE];
    await opened();
    await told([MINE]);
    expect(calls).toEqual([]);
    held = [];
    give = () => new Promise(() => undefined);
    await told([]);
    await told([]);
    expect(calls).toEqual(['eth_requestAccounts']);
  });

  it('a no moves nothing, and the app’s next word asks again', async () => {
    give = async () => Promise.reject(Object.assign(new Error('no'), { code: 4001 }));
    await opened();
    expect(calls).toEqual(['eth_requestAccounts']);
    await told([]);
    expect(calls).toEqual(['eth_requestAccounts', 'eth_requestAccounts']);
  });

  it.each([
    ['a wallet in the site itself', { walletKind: 'sealed', connected: null }],
    ['a wallet app elsewhere', { connected: { relay: true } }],
    ['Setup', { screen: 'setup', wallet: null, walletKind: null, connected: null }],
    ['a site still starting', { screen: 'loading' }],
  ])('is not asked for %s', async (_what, change) => {
    Object.assign(status, change);
    await opened();
    await told([]);
    expect(calls).toEqual([]);
  });

  it('a no to the new wallet’s link leaves its Setup to the person, and is not taken for a no to the first Setup', async () => {
    await opened();
    listed = [{ id: 1, address: MINE, active: false }, { id: 2, address: null, active: true }];
    answer = async () => Promise.reject(Object.assign(new Error('no'), { code: 4001 }));
    await opened('setup');
    await opened('setup');
    expect(asked).toHaveLength(2);
    expect(localStorage.getItem('satorigo-app-asked')).toBeNull();
  });

  it('a link not signed for another reason is asked at the next opening', async () => {
    await opened();
    listed = [{ id: 1, address: MINE, active: false }, { id: 2, address: null, active: true }];
    answer = async () => Promise.reject(Object.assign(new Error('locked'), { code: 4100 }));
    await opened('setup');
    await opened('setup');
    expect(asked).toHaveLength(4);
  });
});
