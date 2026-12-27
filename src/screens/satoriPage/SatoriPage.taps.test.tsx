/**
 * @vitest-environment jsdom
 *
 * A site that has been taken over asks for what it likes, when it likes. In the Satori tab: a yes takes no
 * press in its first second on the screen, typed data asks the password where a send does, and nothing is
 * asked of the person while they are elsewhere in the app.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryStorageAdapter, getStorage, setStorageForTests } from '../../services/storage';
import type { NativeSatoriPage, SatoriPageLoad } from '../../platform/types';
import { useLiveStore } from '../../store/liveStore';
import type { DappHostSession } from '../dapp/DappApproval';
import { NavProvider } from '../live/LiveNav';
import SatoriPageHost from './SatoriPageHost';
import { SatoriSite } from './SatoriSite';

vi.mock('#worker-evm', async () => {
  const real = await import('../../services/chain/evm');
  return { loadWorkerEvm: async () => ({ ...real, createEvmProvider: () => ({ rpc: { call: vi.fn() } }) }) };
});
vi.mock('../../services/chain/engine', async (orig) => ({
  ...(await orig<typeof import('../../services/chain/engine')>()),
  loadEvmModules: async () => import('../../services/chain/evm'),
}));
vi.mock('../../store/evmChains', () => ({
  loadEvmChainInfos: async () => [
    { key: 'base', chainId: 8453, displayName: 'Base', nativeTicker: 'ETH', nativeDecimals: 18, defaultTokens: [] },
    { key: 'ethereum', chainId: 1, displayName: 'Ethereum', nativeTicker: 'ETH', nativeDecimals: 18, defaultTokens: [] },
  ],
}));

const ORIGIN = 'https://app.satorinet.io';
const ADDR = '0x1111111111111111111111111111111111111111';
const LINK = '0x5361746f72693a206c696e6b'; // "Satori: link"
/** A permit for USDC on Base: what a taken-over site would put under a second tap. */
const PERMIT = JSON.stringify({
  domain: { name: 'USD Coin', version: '2', chainId: 8453, verifyingContract: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' },
  primaryType: 'Permit',
  types: {
    Permit: [
      { name: 'owner', type: 'address' },
      { name: 'spender', type: 'address' },
      { name: 'value', type: 'uint256' },
      { name: 'nonce', type: 'uint256' },
      { name: 'deadline', type: 'uint256' },
    ],
  },
  message: { owner: ADDR, spender: '0x2222222222222222222222222222222222222222', value: '1', nonce: '0', deadline: '2000000000' },
});

function fakePage() {
  let listener: ((text: string, origin: string) => void) | null = null;
  const heard: unknown[] = [];
  const covered: boolean[] = [];
  // The shell's word that the view is gone: at once, as with no view, or kept back until [say]. An
  // uncovering asked while it is kept back is never answered, as one overtaken is not.
  let holding = false;
  const unsaid: (() => void)[] = [];
  const stands = new Set<(load: SatoriPageLoad) => void>(); // the tab's screen listens too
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
      return new Promise<void>((said) => {
        if (!holding) said();
        else if (on) unsaid.push(said);
      });
    },
    show: () => undefined,
    hide: () => undefined,
    reload: () => undefined,
    onLoad: (fn) => {
      stands.add(fn);
      return () => void stands.delete(fn);
    },
    onWallet: () => () => undefined,
  };
  return {
    seam,
    heard,
    covered: () => covered.at(-1) === true,
    asks: () => covered.length,
    closes: () => act(async () => stands.forEach((fn) => fn('closed'))),
    hold: () => void (holding = true),
    say: () => act(async () => unsaid.shift()?.()),
    says: (id: string, method: string, params?: unknown) =>
      act(async () => listener?.(JSON.stringify({ id, method, params }), ORIGIN)),
    /** The waiting request is turned down and the next one taken before the app's page draws again. */
    follows: (id: string, method: string, params?: unknown) =>
      act(async () => {
        fireEvent.click(screen.getByTestId('dapp-reject'));
        listener?.(JSON.stringify({ id, method, params }), ORIGIN);
        await new Promise<void>((r) => void setImmediate(r));
      }),
  };
}

const personal = vi.fn(async () => ({ address: ADDR, signature: '0xsigned' }));
const typed = vi.fn(async () => ({ address: ADDR, signature: '0xtyped' }));
const verifyPassword = vi.fn(async (password: string) => password === 'right');

let page: ReturnType<typeof fakePage>;
interface Now {
  unlocked?: boolean;
  onTab?: boolean;
  sendNeedsPassword?: boolean;
}
/** The app as far as this goes: the Satori tab's own screen when the person is on it, the host always. */
const app = ({ unlocked = true, onTab = true, sendNeedsPassword = false }: Now = {}) => (
  <NavProvider value={{ tab: 'network', section: 'home', openTab: vi.fn(), openSettings: vi.fn() }}>
    {onTab && <SatoriSite page={page.seam} />}
    <SatoriPageHost
      page={page.seam}
      session={
        {
          service: { personalSignEvm: personal, signTypedDataEvm: typed, getAddress: () => ADDR },
          unlocked,
          activeWalletId: 'w1',
          sendNeedsPassword,
          verifyPassword,
        } as unknown as DappHostSession
      }
    />
  </NavProvider>
);

// The second's clock is the test's own; what loads (storage, the engine) runs as it does.
const turn = () => act(async () => new Promise<void>((r) => void setImmediate(r)));
const pass = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));
const drawn = async (id: string) => {
  const until = Date.now() + 10_000;
  while (!screen.queryByTestId(id) && Date.now() < until) await turn();
  return screen.getByTestId(id) as HTMLButtonElement;
};
const press = (id: string) => act(async () => void fireEvent.click(screen.getByTestId(id)));
const answers = async (n: number) => {
  const until = Date.now() + 10_000;
  while (page.heard.length < n && Date.now() < until) await turn();
};
const takesNoPress = () => (screen.getByTestId('dapp-approve') as HTMLButtonElement).disabled;
/** Where the sheet ends: above the app's bar, or at the window's lower edge. */
const foot = () => screen.getByTestId('dapp-host-overlay').style.bottom;
const ABOVE_THE_BAR = 'var(--satori-bar-room, 0px)';
/** A second from here, no sooner, the yes takes a press. */
const armsInASecond = async () => {
  expect(takesNoPress()).toBe(true);
  await pass(999);
  expect(takesNoPress()).toBe(true);
  await pass(1);
  expect(takesNoPress()).toBe(false);
};
const connected = () => getStorage().set('dappEvmApprovedOrigins', [{ origin: ORIGIN, walletId: 'w1', chainKey: 'base' }]);
let visibility: DocumentVisibilityState;

beforeEach(async () => {
  setStorageForTests(new MemoryStorageAdapter());
  await getStorage().set('liveWallets', {
    version: 1,
    activeId: 'w1',
    wallets: [{ id: 'w1', name: 'Mine', address: ADDR, family: 'evm', vault: { version: 1 } }],
  });
  page = fakePage();
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  personal.mockClear();
  typed.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a yes takes no press in its first second', () => {
  it.each([
    ['Connect', 'eth_requestAccounts', undefined],
    ['Sign', 'personal_sign', [LINK, ADDR]],
    ['Switch', 'wallet_switchEthereumChain', [{ chainId: '0x1' }]],
  ])('%s: nothing before it has been there a second, and then it does', async (_name, method, params) => {
    if (method !== 'eth_requestAccounts') await connected();
    render(app());
    await page.says('r', method, params);
    await drawn('dapp-approve');
    expect(takesNoPress()).toBe(true);
    await press('dapp-approve');
    await pass(999);
    expect(takesNoPress()).toBe(true);
    expect(page.heard.filter((m) => (m as { id?: string }).id === 'r')).toEqual([]);
    expect(personal).not.toHaveBeenCalled();
    await pass(1);
    expect(takesNoPress()).toBe(false);
    await press('dapp-approve');
    await answers(1);
    expect(page.heard).toContainEqual(expect.objectContaining({ id: 'r' }));
    expect(page.heard).not.toContainEqual(expect.objectContaining({ error: expect.anything() }));
  });

  it.each([
    ['Connect', 'eth_requestAccounts', undefined],
    ['Sign', 'personal_sign', [LINK, ADDR]],
  ])('%s: Reject takes one at once, while the yes still waits', async (_name, method, params) => {
    if (method !== 'eth_requestAccounts') await connected();
    render(app());
    await page.says('r', method, params);
    await drawn('dapp-reject');
    expect(takesNoPress()).toBe(true);
    await press('dapp-reject');
    await answers(1);
    expect(page.heard).toEqual([{ id: 'r', error: expect.objectContaining({ code: 4001 }) }]);
    expect(personal).not.toHaveBeenCalled();
  });

  it('the second starts at the shell’s word that the view is gone: a sheet still covered counts nothing', async () => {
    page.hold();
    render(app());
    await page.says('c', 'eth_requestAccounts');
    await drawn('dapp-approve');
    await pass(5000);
    expect(takesNoPress()).toBe(true);
    await page.say();
    await armsInASecond();
  });

  it('for one that waited behind the lock, the second starts when the lock opens', async () => {
    const view = render(app({ unlocked: false }));
    await page.says('c', 'eth_requestAccounts');
    await pass(5000);
    view.rerender(app());
    await drawn('dapp-approve');
    expect(takesNoPress()).toBe(true);
    await pass(1000);
    expect(takesNoPress()).toBe(false);
  });

  it('for one drawn while the app was away, the second starts when the app is back', async () => {
    visibility = 'hidden';
    render(app());
    await page.says('c', 'eth_requestAccounts');
    await drawn('dapp-approve');
    await pass(5000);
    expect(takesNoPress()).toBe(true);
    visibility = 'visible';
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
    expect(takesNoPress()).toBe(true);
    await pass(1000);
    expect(takesNoPress()).toBe(false);
  });

  it('for one already armed when the app was left, a new second starts when the app is back', async () => {
    const turns = async (to: DocumentVisibilityState) => {
      visibility = to;
      await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
    };
    render(app());
    await page.says('c', 'eth_requestAccounts');
    await drawn('dapp-approve');
    await pass(1000);
    expect(takesNoPress()).toBe(false);
    await turns('hidden');
    await turns('visible');
    expect(takesNoPress()).toBe(true);
    await press('dapp-approve');
    await pass(999);
    expect(takesNoPress()).toBe(true);
    expect(page.heard).toEqual([]);
    await pass(1);
    await press('dapp-approve');
    await answers(1);
    expect(page.heard).toEqual([expect.objectContaining({ id: 'c' })]);
    expect(page.heard).not.toContainEqual(expect.objectContaining({ error: expect.anything() }));
  });
});

describe('the shell’s word of an asking since ended', () => {
  it.each([
    ['said, the sheet whole and its yes armed', true],
    ['still on its way', false],
  ])('%s: the next one’s sheet ends above the bar and its yes is dead until a word of its own', async (_name, said) => {
    page.hold();
    render(app());
    await page.says('c', 'eth_requestAccounts');
    await drawn('dapp-approve');
    if (said) {
      await page.say();
      await armsInASecond();
    }
    await press('dapp-reject');
    await answers(1);
    await page.says('d', 'eth_requestAccounts');
    await drawn('dapp-approve');
    if (!said) await page.say(); // the first one's word, late
    await pass(5000);
    expect(foot()).toBe(ABOVE_THE_BAR);
    expect(takesNoPress()).toBe(true);
    await page.say();
    expect(foot()).toBe('0px');
    await armsInASecond();
  });
});

// The next one is another thing to read: none of the first's second is its own.
describe('a request that follows another before the view is back', () => {
  const first = async () => {
    await connected();
    page.hold();
    render(app());
    await page.says('a', 'personal_sign', [LINK, ADDR]);
    await drawn('dapp-approve');
    await page.say();
    await armsInASecond();
  };

  it('with the asking never ended, is whole at once and counts its own second', async () => {
    await first();
    const asked = page.asks();
    await page.follows('b', 'personal_sign', [LINK, ADDR]);
    expect(page.asks()).toBe(asked); // the view was never asked back
    await drawn('dapp-approve');
    expect(foot()).toBe('0px');
    await armsInASecond();
  });

  it('with the uncovering still waited for, is whole at its own word and counts its own second', async () => {
    await first();
    await press('dapp-reject');
    await answers(1);
    expect(page.covered()).toBe(false);
    await page.says('b', 'personal_sign', [LINK, ADDR]);
    await drawn('dapp-approve');
    await page.say();
    expect(foot()).toBe('0px');
    await armsInASecond();
  });
});

describe('typed data asks the password where a send asks it', () => {
  const asks = async (now: Now, method: string, params: unknown[]) => {
    await connected();
    render(app(now));
    await page.says('s', method, params);
    await drawn('dapp-approve');
    await pass(1000);
  };
  const type = (value: string) => act(async () => void fireEvent.change(screen.getByTestId('dapp-password'), { target: { value } }));

  it('with the send password on: a wrong one signs nothing, the right one signs', async () => {
    await asks({ sendNeedsPassword: true }, 'eth_signTypedData_v4', [ADDR, PERMIT]);
    await type('wrong');
    await press('dapp-approve');
    expect((await drawn('dapp-error')).textContent).toBe('Incorrect password.');
    expect(typed).not.toHaveBeenCalled();
    expect(page.heard).toEqual([]);

    await type('right');
    await press('dapp-approve');
    await answers(1);
    expect(page.heard).toEqual([{ id: 's', result: '0xtyped' }]);
    expect(typed).toHaveBeenCalledTimes(1);
  });

  it('with it off, none is asked', async () => {
    await asks({}, 'eth_signTypedData_v4', [ADDR, PERMIT]);
    expect(screen.queryByTestId('dapp-password')).toBeNull();
    await press('dapp-approve');
    await answers(1);
    expect(page.heard).toEqual([{ id: 's', result: '0xtyped' }]);
  });

  it('a message (personal_sign) asks none, as before', async () => {
    await asks({ sendNeedsPassword: true }, 'personal_sign', [LINK, ADDR]);
    expect(screen.queryByTestId('dapp-password')).toBeNull();
    await press('dapp-approve');
    await answers(1);
    expect(page.heard).toEqual([{ id: 's', result: '0xsigned' }]);
  });
});

describe('the page asks while the person is elsewhere in the app', () => {
  const overlay = () => screen.queryByTestId('dapp-host-overlay');

  it('nothing is shown or answered until they open the Satori tab; what is public is answered all the same', async () => {
    const view = render(app({ onTab: false }));
    await page.says('p', 'eth_accounts');
    await page.says('c', 'eth_requestAccounts');
    await pass(5000);
    expect(overlay()).toBeNull();
    expect(page.covered()).toBe(true);
    expect(page.heard).toEqual([{ id: 'p', result: [] }]);

    view.rerender(app());
    await drawn('dapp-approve');
    expect(page.covered()).toBe(true);
    expect(takesNoPress()).toBe(true);
    await pass(1000);
    await press('dapp-approve');
    await answers(2);
    expect(page.heard).toContainEqual({ id: 'c', result: [ADDR] });
  });

  it('the screen moving off the tab takes the question with it, and it waits', async () => {
    const view = render(app());
    await page.says('c', 'eth_requestAccounts');
    await drawn('dapp-approve');
    view.rerender(app({ onTab: false }));
    expect(overlay()).toBeNull();
    expect(page.covered()).toBe(true);
    expect(page.heard).toEqual([]);
    view.rerender(app());
    await drawn('dapp-approve');
  });
});

// The view does not wait for the person to come to what is asked: it is out of the way from the request to
// its end, so a return to the tab or an unlock puts nothing of the site over the sheet.
describe('the view is covered for as long as a request waits, wherever the person is', () => {
  const LOCKED = { unlocked: false, onTab: false }; // the lock screen stands in the tab's place
  const AWAY: [string, Now][] = [
    ['off the tab', { onTab: false }],
    ['behind the lock', LOCKED],
  ];

  it('is asked off the tab, behind the lock and on it, and to uncover only once none waits', async () => {
    const view = render(app({ onTab: false }));
    await page.says('c', 'eth_requestAccounts');
    for (const now of [{ onTab: false }, LOCKED, {}, { onTab: false }, {}]) {
      view.rerender(app(now));
      expect([page.asks(), page.covered()]).toEqual([2, true]); // the host's first uncovering, then this
    }
    await drawn('dapp-reject');
    await press('dapp-reject');
    await answers(1);
    expect([page.asks(), page.covered()]).toEqual([3, false]);
  });

  it.each(AWAY)('the word heard %s starts no second: back, it runs whole', async (_name, away) => {
    page.hold();
    const view = render(app(away));
    await page.says('c', 'eth_requestAccounts');
    await page.say();
    await pass(5000);
    view.rerender(app());
    await drawn('dapp-approve');
    expect(foot()).toBe('0px');
    await armsInASecond();
  });

  it.each(AWAY)('a sheet up and then %s: still covered, and back it is whole at once and counts anew', async (_name, away) => {
    page.hold();
    const view = render(app());
    await page.says('c', 'eth_requestAccounts');
    await drawn('dapp-approve');
    await page.say();
    await armsInASecond();
    view.rerender(app(away));
    expect(screen.queryByTestId('dapp-host-overlay')).toBeNull();
    expect(page.covered()).toBe(true);
    view.rerender(app());
    await drawn('dapp-approve');
    expect(foot()).toBe('0px');
    await armsInASecond();
  });

  it('for one made on the open tab, asks uncovered, covered at the request and uncovered at its end', async () => {
    render(app());
    expect([page.asks(), page.covered()]).toEqual([1, false]);
    await page.says('c', 'eth_requestAccounts');
    expect([page.asks(), page.covered()]).toEqual([2, true]);
    await drawn('dapp-reject');
    await press('dapp-reject');
    await answers(1);
    expect([page.asks(), page.covered()]).toEqual([3, false]);
  });

  type View = ReturnType<typeof render>;
  it.each<[string, (view: View) => Promise<unknown>]>([
    [
      'Reject',
      async () => {
        await drawn('dapp-reject');
        await press('dapp-reject');
      },
    ],
    [
      'the yes',
      async () => {
        await drawn('dapp-approve');
        await pass(1000);
        await press('dapp-approve');
      },
    ],
    [
      'the page closed for a day’s run',
      async (view) => {
        view.rerender(app({ onTab: false }));
        await page.closes();
      },
    ],
    [
      'the app’s own disconnect',
      async (view) => {
        view.rerender(app({ onTab: false }));
        await getStorage().set('dappEvmApprovedOrigins', []);
        await act(async () => useLiveStore.setState({ connectedSites: [] }));
      },
    ],
  ])('%s uncovers', async (_name, end) => {
    await connected();
    useLiveStore.setState({ connectedSites: [{ family: 'evm', origin: ORIGIN, walletId: 'w1' }] as never });
    const view = render(app());
    await page.says('s', 'personal_sign', [LINK, ADDR]);
    expect(page.covered()).toBe(true);
    await end(view);
    const until = Date.now() + 10_000;
    while (page.covered() && Date.now() < until) await turn();
    expect(page.covered()).toBe(false);
  });
});
