/**
 * @vitest-environment jsdom
 *
 * The Satori page's requests in the wallet's own window: the approval screen for
 * the one that needs the person, nothing of it while the wallet is locked, and
 * their answer back to the page.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryStorageAdapter, getStorage, setStorageForTests } from '../../services/storage';
import type { NativeSatoriPage, SatoriPageLoad } from '../../platform/types';
import type { DappHostSession } from '../dapp/DappApproval';
import SatoriPageHost from './SatoriPageHost';
import { useStandsInFront } from './tabFront';
import { SatoriPage } from './SatoriPage';

// The real engine, with the read provider faked (no network in unit tests).
vi.mock('#worker-evm', async () => {
  const real = await import('../../services/chain/evm');
  return { loadWorkerEvm: async () => ({ ...real, createEvmProvider: () => ({ rpc: { call: vi.fn() } }) }) };
});

const ORIGIN = 'https://app.satorinet.io';
const ADDR = '0x1111111111111111111111111111111111111111';
const LINK = '0x5361746f72693a206c696e6b'; // "Satori: link"

/** The page's end of the seam: what it says goes in, what the wallet answers is kept. */
function fakePage() {
  const covered: boolean[] = [];
  let stands: ((load: SatoriPageLoad) => void) | null = null;
  // The shell's word that the view is gone: at once, as with no view, or kept back until [say].
  let holding = false;
  const unsaid: (() => void)[] = [];
  let listener: ((text: string, origin: string) => void) | null = null;
  const heard: unknown[] = [];
  const seam: NativeSatoriPage = {
    onMessage(fn) {
      listener = fn;
      return () => {
        listener = null;
      };
    },
    send: (text) => void heard.push(JSON.parse(text)),
    cover: (on) => {
      covered.push(on);
      return new Promise<void>((said) => (holding && on ? unsaid.push(said) : said()));
    },
    show: () => undefined,
    hide: () => undefined,
    reload: () => undefined,
    onLoad: (fn) => {
      stands = fn;
      return () => {
        stands = null;
      };
    },
    onWallet: () => () => undefined,
  };
  return {
    seam,
    heard,
    /** Whether the wallet has the page out of its way now. */
    covered: () => covered.at(-1) === true,
    hold: () => void (holding = true),
    say: () => act(async () => unsaid.shift()?.()),
    listening: () => listener !== null,
    says: (id: string, method: string, params?: unknown, origin = ORIGIN) =>
      act(async () => listener?.(JSON.stringify({ id, method, params }), origin)),
    sends: (text: string) => act(async () => listener?.(text, ORIGIN)),
    /** The shell's word of how the page stands. */
    stands: (load: SatoriPageLoad) => act(async () => stands?.(load)),
  };
}

const sign = vi.fn(async () => ({ address: ADDR, signature: '0xsigned' }));
const PAIR = { alias: 'a1'.repeat(32), nostr: 'b2'.repeat(32) };
const service = { personalSignEvm: sign, getAddress: () => ADDR, satoriDerivedKeys: () => PAIR };
const session = (unlocked: boolean, activeWalletId = 'w1') =>
  ({
    service,
    unlocked,
    activeWalletId,
    sendNeedsPassword: false,
    verifyPassword: async () => true,
  }) as unknown as DappHostSession;

let page: ReturnType<typeof fakePage>;
const approval = () => screen.queryByTestId('dapp-approval');
const connections = () => getStorage().get<unknown[]>('dappEvmApprovedOrigins');
const show = (unlocked = true) => render(<SatoriPageHost page={page.seam} session={session(unlocked)} />);
/** As a person does: once the button takes a press (a yes, after its first second). */
const tap = async (id: string) => {
  await waitFor(() => expect((screen.getByTestId(id) as HTMLButtonElement).disabled).toBe(false), { timeout: 3000 });
  await act(async () => fireEvent.click(screen.getByTestId(id)));
};
/** The tab's own screen, which says it is in front for as long as it is drawn: the person is on the tab. */
function OnTheTab() {
  useStandsInFront();
  return null;
}

beforeEach(async () => {
  setStorageForTests(new MemoryStorageAdapter());
  await getStorage().set('liveWallets', {
    version: 1,
    activeId: 'w1',
    wallets: [{ id: 'w1', name: 'Mine', address: ADDR, family: 'evm', vault: { version: 1 } }],
  });
  page = fakePage();
  sign.mockClear();
  render(<OnTheTab />);
});
afterEach(() => cleanup());

describe('the Satori page asks, the wallet is open', () => {
  it('asking for the account shows the approval screen, and yes gives the page the address', async () => {
    show();
    await page.says('c', 'eth_requestAccounts');
    await waitFor(() => expect(screen.getByTestId('dapp-wallet-name').textContent).toBe('Mine'));
    expect(screen.getByTestId('dapp-origin').textContent).toBe(ORIGIN);
    expect(page.heard).toEqual([]);

    await tap('dapp-approve');
    expect(page.heard).toEqual([{ id: 'c', result: [ADDR] }]);
    expect(await connections()).toEqual([{ origin: ORIGIN, walletId: 'w1', chainKey: 'base' }]);
    expect(approval()).toBeNull();
  });

  it('the link to sign is shown as its words, and yes signs it with the open wallet', async () => {
    await getStorage().set('dappEvmApprovedOrigins', [{ origin: ORIGIN, walletId: 'w1', chainKey: 'base' }]);
    show();
    await page.says('s', 'personal_sign', [LINK, ADDR]);
    await waitFor(() => expect(screen.getByTestId('dapp-sign-message').textContent).toBe('Satori: link'));
    await tap('dapp-approve');
    expect(page.heard).toEqual([{ id: 's', result: '0xsigned' }]);
    expect(sign).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('dapp-password')).toBeNull();
  });

  it('no tells the page so, binds nothing, and it can ask again', async () => {
    show();
    await page.says('c', 'eth_requestAccounts');
    await tap('dapp-reject');
    expect(page.heard).toEqual([{ id: 'c', error: expect.objectContaining({ code: 4001 }) }]);
    expect(await connections()).toBeUndefined();
    expect(approval()).toBeNull();

    await page.says('again', 'eth_requestAccounts');
    await waitFor(() => expect(approval()).toBeTruthy());
  });
});

describe('the wallet is locked', () => {
  it('nothing that needs the person is shown or answered until it is open, then it is asked', async () => {
    const view = show(false);
    await page.says('p', 'eth_accounts');
    await page.says('c', 'eth_requestAccounts');
    expect(page.heard).toEqual([{ id: 'p', result: [] }]);
    expect(screen.queryByTestId('dapp-host-overlay')).toBeNull();

    view.rerender(<SatoriPageHost page={page.seam} session={session(true)} />);
    await waitFor(() => expect(approval()).toBeTruthy());
    await tap('dapp-approve');
    expect(page.heard).toContainEqual({ id: 'c', result: [ADDR] });
  });

  it('locking while a request is on the screen takes it off, and it waits', async () => {
    const view = show();
    await page.says('c', 'eth_requestAccounts');
    await waitFor(() => expect(approval()).toBeTruthy());
    view.rerender(<SatoriPageHost page={page.seam} session={session(false)} />);
    expect(screen.queryByTestId('dapp-host-overlay')).toBeNull();
    expect(page.heard).toEqual([]);
    view.rerender(<SatoriPageHost page={page.seam} session={session(true)} />);
    await waitFor(() => expect(approval()).toBeTruthy());
  });
});

describe('the page itself', () => {
  it('is out of the way while the wallet asks, and back after the answer', async () => {
    show();
    expect(page.covered()).toBe(false);
    await page.says('c', 'eth_requestAccounts');
    await waitFor(() => expect(page.covered()).toBe(true));
    await tap('dapp-reject');
    expect(page.covered()).toBe(false);
  });

  it('is covered already for a request that waits behind the lock', async () => {
    show(false);
    await page.says('c', 'eth_requestAccounts');
    expect(page.covered()).toBe(true);
  });
});

// The shell closes the page for the day's run where it is out of sight (Daily.kt). A page that loads or
// fails is the same view still.
describe('the page is closed, for a run made out of sight', () => {
  it('what it asked goes with it: the sheet goes, nothing is answered and nothing connected', async () => {
    show();
    await page.says('c', 'eth_requestAccounts');
    await waitFor(() => expect(approval()).toBeTruthy());
    await page.stands('loading');
    await page.stands('failed');
    expect(approval()).toBeTruthy();
    await page.stands('closed');
    expect(screen.queryByTestId('dapp-host-overlay')).toBeNull();
    expect(page.covered()).toBe(false);
    expect(page.heard).toEqual([]);
    expect(await connections()).toBeUndefined();
  });

  it('a signature that waited behind the lock is not asked after the unlock', async () => {
    await getStorage().set('dappEvmApprovedOrigins', [{ origin: ORIGIN, walletId: 'w1', chainKey: 'base' }]);
    const view = show(false);
    await page.says('s', 'personal_sign', [LINK, ADDR]);
    await page.stands('closed');
    view.rerender(<SatoriPageHost page={page.seam} session={session(true)} />);
    expect(screen.queryByTestId('dapp-host-overlay')).toBeNull();
    expect(sign).not.toHaveBeenCalled();
  });
});

// The view may end above the app's bar, the site having none: a sheet drawn over that bar before the view has
// gone would leave the site's page with neither under it.
describe('what is asked over the tab', () => {
  const foot = () => screen.getByTestId('dapp-host-overlay').style.bottom;

  it('ends above the app’s bar until the shell says the view is gone, and then at the window’s lower edge', async () => {
    page.hold();
    show();
    await page.says('1', 'eth_requestAccounts');
    await waitFor(() => expect(approval()).not.toBeNull());
    expect(foot()).toBe('var(--satori-bar-room, 0px)');
    await page.say();
    expect(foot()).toBe('0px');
  });
});

describe('the Satori site’s keys', () => {
  it('are answered from the wallet as it is now: open, locked, open again', async () => {
    await getStorage().set('dappEvmApprovedOrigins', [{ origin: ORIGIN, walletId: 'w1', chainKey: 'base' }]);
    const view = show();
    await page.says('a', 'satori_derivedKeys', [ADDR]);
    view.rerender(<SatoriPageHost page={page.seam} session={session(false)} />);
    await page.says('b', 'satori_derivedKeys', [ADDR]);
    view.rerender(<SatoriPageHost page={page.seam} session={session(true)} />);
    await page.says('c', 'satori_derivedKeys', [ADDR]);
    await waitFor(() => expect(page.heard).toHaveLength(3));
    expect(page.heard).toEqual([
      { id: 'a', result: PAIR },
      { id: 'b', error: expect.objectContaining({ code: 4100 }) },
      { id: 'c', result: PAIR },
    ]);
    expect(approval()).toBeNull();
  });
});

describe('connecting in the Satori tab', () => {
  const ADDR2 = '0x2222222222222222222222222222222222222222';
  beforeEach(() =>
    getStorage().set('liveWallets', {
      version: 1,
      activeId: 'w1',
      wallets: [
        { id: 'w1', name: 'Mine', address: ADDR, family: 'evm', vault: { version: 1 } },
        { id: 'w2', name: 'Second', address: ADDR2, family: 'evm', vault: { version: 1 } },
        { id: 'btc', name: 'Coins', address: 'bc1qexample', family: 'utxo', network: 'bitcoin-mainnet', vault: { version: 1 } },
      ],
    }),
  );
  const open = async (activeWalletId: string) => {
    render(<SatoriPageHost page={page.seam} session={session(true, activeWalletId)} />);
    await page.says('c', 'eth_requestAccounts');
    await waitFor(() => expect(approval()).toBeTruthy());
  };

  it('is for the account that is open: no other is offered', async () => {
    await open('w2');
    expect(screen.queryByTestId('dapp-wallet-picker')).toBeNull();
    expect(screen.getByTestId('dapp-wallet-name').textContent).toBe('Second');
    await tap('dapp-approve');
    expect(page.heard).toEqual([{ id: 'c', result: [ADDR2] }]);
    expect(await connections()).toEqual([{ origin: ORIGIN, walletId: 'w2', chainKey: 'base' }]);
  });

  it('with an account open that Satori cannot use, offers none and says which to open', async () => {
    await open('btc');
    expect(screen.queryByTestId('dapp-wallet-picker')).toBeNull();
    expect(screen.queryByTestId('dapp-wallet-name')).toBeNull();
    expect(screen.getByTestId('dapp-no-evm-wallet').textContent).toBe(
      'Satori connects the account that is open in your wallet. Open one with Base, then connect again.',
    );
    expect(screen.queryByTestId('dapp-satori-keys')).toBeNull();
    // Past the first second, in which no yes takes a press: this one never does.
    await act(async () => new Promise((r) => setTimeout(r, 1100)));
    expect((screen.getByTestId('dapp-approve') as HTMLButtonElement).disabled).toBe(true);
  });

  it('says in a sentence that the keys come from this account and come back with it', async () => {
    await open('w1');
    expect(screen.getByTestId('dapp-satori-keys').textContent).toBe(
      'Satori makes its own keys from this account, so they come back when you restore your wallet.',
    );
  });
});

describe('the first Setup’s own ask, through the wallet’s screen', () => {
  // By path: under jsdom, URL is the page's own, which node's fs does not take.
  const here = path.dirname(fileURLToPath(import.meta.url));
  const setup = readFileSync(path.join(here, '../../../public/satori-page-setup.js'), 'utf8');
  type SiteWindow = Window & { satori?: unknown };

  /** The page's script, on a site at Setup with nobody yet. The site's connect, as far as the wallet
   *  sees it: it asks for the account and throws what it is told (src/keys/connect.js there). */
  function openSetup() {
    let asks = 0;
    (window as SiteWindow).satori = {
      wallets: async () => ({ wallets: [{ address: null }] }),
      connectWallets: async () => undefined,
      connect: async () => {
        const id = `setup${++asks}`;
        // Waits as long as the person does: with no time limit, a test that fails leaves nothing behind.
        const answer = new Promise<{ error?: { code: number; message: string } }>((resolve) => {
          const send = page.seam.send;
          page.seam.send = (text) => {
            send(text);
            const message = JSON.parse(text);
            if (message.id === id) resolve(message);
          };
        });
        await page.says(id, 'eth_requestAccounts');
        const { error } = await answer;
        if (error) throw Object.assign(new Error(error.message), { code: error.code });
      },
    };
    delete document.body.dataset.screen;
    new Function(setup)();
    document.body.dataset.screen = 'setup';
  }
  const remembered = () => localStorage.getItem('satorigo-app-asked');
  /** The answer is in, and the script has had its turn with it. */
  const answered = async () => {
    await waitFor(() => expect(page.heard).toHaveLength(1));
    await act(async () => new Promise((r) => setTimeout(r, 5)));
  };

  beforeEach(() =>
    getStorage().set('liveWallets', {
      version: 1,
      activeId: 'w1',
      wallets: [
        { id: 'w1', name: 'Mine', address: ADDR, family: 'evm', vault: { version: 1 } },
        { id: 'btc', name: 'Coins', address: 'bc1qexample', family: 'utxo', network: 'bitcoin-mainnet', vault: { version: 1 } },
      ],
    }),
  );
  afterEach(() => {
    delete (window as SiteWindow).satori;
    delete document.body.dataset.screen;
    localStorage.clear();
  });

  it('with a wallet open that cannot connect, closing what it says is no answer: the next opening asks again', async () => {
    render(<SatoriPageHost page={page.seam} session={session(true, 'btc')} />);
    openSetup();
    await waitFor(() => expect(screen.getByTestId('dapp-no-evm-wallet')).toBeTruthy());
    // The way out is no Reject: there is nothing to turn down.
    expect(screen.getByTestId('dapp-reject').textContent).toBe('Close');
    await tap('dapp-reject');
    await answered();
    expect(page.heard).toEqual([
      { id: 'setup1', error: { code: 4100, message: 'Satori connects the account that is open in your wallet. Open one with Base, then connect again.' } },
    ]);
    expect(remembered()).toBeNull();

    openSetup();
    await waitFor(() => expect(approval()).toBeTruthy());
  });

  it('a person’s own no, where they could have said yes, is remembered', async () => {
    render(<SatoriPageHost page={page.seam} session={session(true)} />);
    openSetup();
    await waitFor(() => expect(screen.getByTestId('dapp-wallet-name').textContent).toBe('Mine'));
    await tap('dapp-reject');
    await answered();
    expect(remembered()).toBe('1');
  });
});

describe('the web view’s word on who spoke', () => {
  it('is what the wallet goes by: another origin is refused under its own name, though the site is connected', async () => {
    await getStorage().set('dappEvmApprovedOrigins', [{ origin: ORIGIN, walletId: 'w1', chainKey: 'base' }]);
    show();
    await page.says('s', 'personal_sign', [LINK, ADDR], 'https://evil.example');
    await waitFor(() => expect(page.heard).toEqual([{ id: 's', error: expect.objectContaining({ code: 4100 }) }]));
    expect(approval()).toBeNull();
    expect(page.covered()).toBe(false);
    expect(sign).not.toHaveBeenCalled();
  });
});

describe('the seam', () => {
  it('a text that is no JSON is dropped, and nothing breaks', async () => {
    show();
    await page.sends('not json');
    await page.sends('null');
    expect(page.heard).toEqual([]);
    expect(screen.queryByTestId('dapp-host-overlay')).toBeNull();
  });

  it('stops listening when the screen goes', () => {
    const view = show();
    expect(page.listening()).toBe(true);
    view.unmount();
    expect(page.listening()).toBe(false);
  });

  it('where the shell shows no Satori page (the extension, the iPhone) there is nothing', () => {
    const { container } = render(<SatoriPage session={session(true)} />);
    expect(container.innerHTML).toBe('');
  });
});
