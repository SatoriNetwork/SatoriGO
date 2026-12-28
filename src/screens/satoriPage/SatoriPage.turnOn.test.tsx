/**
 * @vitest-environment jsdom
 *
 * Where the Satori section is React Native's (the shell's switch), choosing the Satori tab asks, once, whether
 * to turn Satori on for the open account. A yes hands the phone the account's two Satori keys and the alias's
 * link: the same, byte for byte, as the web view's way makes. The words and the key are BIP-39's test words
 * ("abandon" eleven times, "about") and their first account, published and worthless.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import vector from '../../../satori-native/src/keys/vector.json';
import type { NativeSatoriKeys, NativeSatoriPage, SatoriKeysEntry } from '../../platform/types';
import { LiveWalletService } from '../../services/chain/liveWallet';
import type { ElectrumClient } from '../../services/chain/electrumTypes';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import { useLiveStore } from '../../store/liveStore';
import { pressPhoneBack } from '../../test/pressBack';
import type { DappHostSession } from '../dapp/DappApproval';
import { NavProvider } from '../live/LiveNav';
import SatoriPageHost from './SatoriPageHost';
import { SatoriSite } from './SatoriSite';

vi.mock('../../services/chain/engine', async (orig) => ({
  ...(await orig<typeof import('../../services/chain/engine')>()),
  loadEvmModules: async () => import('../../services/chain/evm'),
}));

const phone = vi.hoisted(() => ({ keys: null as NativeSatoriKeys | null }));
/** Each private key handed to the Base signing code: the very buffer, and what was in it. */
const handed = vi.hoisted(() => [] as { buffer: Uint8Array; held: string }[]);
vi.mock('../../services/chain/evm', async (orig) => {
  const real = await orig<typeof import('../../services/chain/evm')>();
  const note = (buffer: Uint8Array) => void handed.push({ buffer, held: Buffer.from(buffer).toString('hex') });
  return {
    ...real,
    privateKeyToEvmKey: (key: Uint8Array) => (note(key), real.privateKeyToEvmKey(key)),
    personalSignBytes: (message: Uint8Array, key: Uint8Array) => (note(key), real.personalSignBytes(message, key)),
  };
});
vi.mock('#platform-native', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  get nativeSatoriKeys() {
    return phone.keys;
  },
}));

const WORDS = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const ACCOUNT = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
const OTHER = '0x1111111111111111111111111111111111111111';
/** What the web view's way gives for ACCOUNT: the section's test reads the same file back (vector.test.js). */
const ENTRY: SatoriKeysEntry = vector;
const ISSUED = ENTRY.created;
const REFUSAL = 'Your phone could not save this. Satori was not turned on. Try again.';

const offlineClient = {
  connect: async () => {},
  isConnected: () => false,
  endpoint: () => 'wss://fake',
  close: () => {},
  request: async () => {
    throw new Error('no network in unit tests');
  },
  setPoolChain: () => {},
} as unknown as ElectrumClient;

/** The phone's Satori keys: the switch, and what was put. */
function fakeKeys(on = true) {
  const kept: string[] = [];
  const put: SatoriKeysEntry[] = [];
  const keys: NativeSatoriKeys = {
    rename: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
    removeAll: vi.fn(async () => undefined),
    on: vi.fn(async () => on),
    list: vi.fn(async () => [...kept]),
    put: vi.fn(async (entry) => {
      put.push(entry);
      kept.push(entry.address.toLowerCase());
    }),
  };
  return { keys, kept, put };
}

let covered: boolean[];
/** The section's view as the shell keeps it: in sight while it is on the tab with nothing asked over it. `shows`
 *  counts its comings into sight, at each of which it looks at its accounts again. */
let view_: { on: boolean; inSight: boolean; shows: number };
const look = () => {
  const inSight = view_.on && !covered.at(-1);
  if (inSight && !view_.inSight) view_.shows++;
  view_.inSight = inSight;
};
const page: NativeSatoriPage = {
  onMessage: () => () => undefined,
  send: () => undefined,
  cover: async (on) => {
    covered.push(on);
    look();
  },
  show: () => {
    view_.on = true;
    look();
  },
  hide: () => {
    view_.on = false;
    look();
  },
  reload: () => undefined,
  onLoad: () => () => undefined,
  onWallet: () => () => undefined,
};

let svc: LiveWalletService;
let phoneKeys: ReturnType<typeof fakeKeys>;

interface Now {
  unlocked?: boolean;
  onTab?: boolean;
  id?: string;
}
/** The app as far as this goes: the Satori tab's own screen when the person is on it, the host always. */
const app = ({ unlocked = true, onTab = true, id = svc.activeWalletId()! }: Now = {}) => (
  <NavProvider value={{ tab: 'network', section: 'home', openTab: vi.fn(), openSettings: vi.fn() }}>
    {onTab && <SatoriSite page={page} />}
    <SatoriPageHost page={page} session={{ service: svc, unlocked, activeWalletId: id } as unknown as DappHostSession} />
  </NavProvider>
);

const turn = () => act(async () => new Promise<void>((r) => void setImmediate(r)));
/** Long enough for whatever is asked of the phone to be answered. */
const settle = async () => {
  for (let i = 0; i < 5; i++) await turn();
};
const sheet = () => screen.queryByTestId('satori-keys-sheet');
const press = async (name: string) => {
  await act(async () => void fireEvent.click(screen.getByRole('button', { name })));
  await settle();
};
/** Past the sheet's first second, in which its yes takes no press. */
const turnOn = async () => {
  await act(async () => void vi.advanceTimersByTime(1000));
  vi.setSystemTime(ISSUED * 1000 + 400);
  await press('Turn on');
};
/** Away to another tab and back. */
const chooseAgain = async (view: ReturnType<typeof render>, now: Now = {}) => {
  view.rerender(app({ ...now, onTab: false }));
  await settle();
  view.rerender(app(now));
  await settle();
};
const open = async (now: Now = {}) => {
  const view = render(app(now));
  await settle();
  return view;
};

beforeEach(async () => {
  setStorageForTests(new MemoryStorageAdapter());
  svc = new LiveWalletService(offlineClient);
  await svc.import(WORDS, 'password123', 'mainnet', undefined, '', { family: 'evm' });
  useLiveStore.setState({ wallets: [{ id: svc.activeWalletId()!, name: 'Savings', family: 'evm', address: ACCOUNT }] as never });
  phoneKeys = fakeKeys();
  phone.keys = phoneKeys.keys;
  covered = [];
  view_ = { on: false, inSight: false, shows: 0 };
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('turning Satori on for the open account', () => {
  it('asks on the Satori tab, over the section’s view, and Turn on puts exactly the entry the web view’s way makes', async () => {
    await open();
    expect(sheet()).toHaveTextContent('Turn Satori on for this account?');
    expect(sheet()).toHaveTextContent('Savings');
    expect(covered.at(-1)).toBe(true);
    await turnOn();
    expect(phoneKeys.put).toStrictEqual([ENTRY]);
    expect(sheet()).toBeNull();
    expect(covered.at(-1)).toBe(false);
  });

  /** A yes whose keys the phone has not taken yet. → what lets it take them. */
  const slowPhone = () => {
    let take!: () => void;
    const taken = new Promise<void>((resolve) => (take = resolve));
    const put = vi.mocked(phoneKeys.keys.put).getMockImplementation()!;
    vi.mocked(phoneKeys.keys.put).mockImplementationOnce(async (entry) => {
      await taken;
      await put(entry);
    });
    return async () => {
      await act(async () => take());
      await settle();
    };
  };

  it('ends a yes in the section coming into sight: it is out of it while the sheet is up', async () => {
    await open();
    expect(view_.inSight).toBe(false);
    view_.shows = 0;
    await turnOn();
    expect([view_.inSight, view_.shows]).toEqual([true, 1]);
  });

  it('ends a yes in that too where the phone takes it after the person has left the tab or the wallet has locked', async () => {
    for (const away of [{ onTab: false }, { onTab: false, unlocked: false }]) {
      phoneKeys.kept.length = 0;
      const view = await open();
      const take = slowPhone();
      await turnOn();
      view.rerender(app(away));
      await settle();
      await take();
      view_.shows = 0;
      view.rerender(app());
      await settle();
      expect([sheet(), view_.inSight, view_.shows]).toEqual([null, true, 1]);
      cleanup();
    }
  });

  // Shown before the keys are kept, it would find no account and ask for Satori to be set up.
  it('keeps it out of sight after a yes until the phone has the keys', async () => {
    await open();
    const take = slowPhone();
    await turnOn();
    expect(view_.inSight).toBe(false);
    view_.shows = 0;
    await take();
    expect([sheet(), view_.inSight, view_.shows]).toEqual([null, true, 1]);
  });

  it('keeps it out of sight until the phone has the keys, where the tab is come back to first', async () => {
    const view = await open();
    const take = slowPhone();
    await turnOn();
    await chooseAgain(view);
    expect(view_.inSight).toBe(false);
    view_.shows = 0;
    await take();
    expect([sheet(), view_.inSight, view_.shows]).toEqual([null, true, 1]);
  });

  it('does not show the section for a moment before the sheet, when the tab is chosen again', async () => {
    const view = await open();
    await press('Not now'); // no account on at all: it is asked again
    view.rerender(app({ onTab: false }));
    await settle();
    view_.shows = 0;
    view.rerender(app());
    await settle();
    expect(sheet()).not.toBeNull();
    expect(view_.shows).toBe(0); // never in sight on the way to the sheet
  });

  it('gives the section back when there is nothing to ask, when the tab is chosen again', async () => {
    phoneKeys.kept.push(ACCOUNT.toLowerCase());
    const view = await open();
    await chooseAgain(view);
    expect(sheet()).toBeNull();
    expect(covered.at(-1)).toBe(false);
  });

  it('gives the section back when the phone does not answer', async () => {
    phoneKeys.kept.push(ACCOUNT.toLowerCase());
    const view = await open();
    vi.mocked(phoneKeys.keys.list).mockRejectedValue(new Error('no answer'));
    await chooseAgain(view);
    expect(covered.at(-1)).toBe(false);
  });

  it('asks an account once: not again once it is on', async () => {
    const view = await open();
    await turnOn();
    await chooseAgain(view);
    expect(sheet()).toBeNull();
    expect(phoneKeys.put).toHaveLength(1);
  });

  it('remembers Not now for the account while another account is on', async () => {
    phoneKeys.kept.push(OTHER);
    const view = await open();
    await press('Not now');
    expect(sheet()).toBeNull();
    expect(covered.at(-1)).toBe(false);
    await chooseAgain(view);
    expect(sheet()).toBeNull();
    expect(phoneKeys.put).toEqual([]);
  });

  it('asks again after Not now while no account is on at all; the phone’s Back is a Not now', async () => {
    const view = await open();
    pressPhoneBack();
    await settle();
    expect(sheet()).toBeNull();
    await chooseAgain(view);
    expect(sheet()).not.toBeNull();
  });

  it('shows nothing where the switch is off', async () => {
    phoneKeys = fakeKeys(false);
    phone.keys = phoneKeys.keys;
    const view = await open();
    await chooseAgain(view);
    expect(sheet()).toBeNull();
    expect(covered).not.toContain(true);
    expect(phoneKeys.keys.list).not.toHaveBeenCalled();
  });

  it('asks nothing while the wallet is locked, or away from the Satori tab', async () => {
    const view = await open({ unlocked: false });
    expect(sheet()).toBeNull();
    view.rerender(app({ unlocked: false, onTab: false }));
    await settle();
    view.rerender(app({ onTab: false }));
    await settle();
    expect(sheet()).toBeNull();
    expect(phoneKeys.keys.on).not.toHaveBeenCalled();
    view.rerender(app());
    await settle();
    expect(sheet()).not.toBeNull();
    view.rerender(app({ unlocked: false }));
    await settle();
    expect(sheet()).toBeNull();
  });

  it('says on the sheet why the phone did not take it, and takes the next yes', async () => {
    vi.mocked(phoneKeys.keys.put).mockRejectedValueOnce(new Error(REFUSAL));
    await open();
    await turnOn();
    expect(screen.getByRole('alert')).toHaveTextContent(REFUSAL);
    expect(covered.at(-1)).toBe(true);
    await press('Turn on');
    expect(phoneKeys.put).toStrictEqual([ENTRY]);
    expect(sheet()).toBeNull();
  });

  it('turns nothing on where another account has been opened under the sheet', async () => {
    await open();
    // A second account of the same words: it opens with no password, as a tapped notice may open it.
    await svc.addEvmAccount('Spending');
    await turnOn();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'A different account is open now, so Satori was not turned on. Tap Not now, then try again.',
    );
    expect(phoneKeys.put).toEqual([]);
  });

  it('zeroes the private keys a yes makes on the way: the alias’s, and the account’s that signs the link', async () => {
    await open();
    handed.length = 0;
    await turnOn();
    const account = '1ab42cc412b618bdea3a599e3c9bae199ebf030895b039e9db1e30dafb12b727';
    expect(handed.map((k) => k.held)).toEqual([ENTRY.alias, account]);
    for (const { buffer } of handed) expect(buffer.every((b) => b === 0)).toBe(true);
  });

  // An account switched in between would put one account's keys and link under another's address.
  it('lets nothing in between seeing which account is open and reading its keys and signature', async () => {
    await open();
    let waited = false;
    const late: boolean[] = [];
    const address = svc.getAddress.bind(svc);
    const derive = svc.satoriDerivedKeys.bind(svc);
    const sign = svc.personalSignEvm.bind(svc);
    vi.spyOn(svc, 'getAddress').mockImplementationOnce(() => {
      queueMicrotask(() => (waited = true));
      return address();
    });
    vi.spyOn(svc, 'satoriDerivedKeys').mockImplementation(() => (late.push(waited), derive()));
    vi.spyOn(svc, 'personalSignEvm').mockImplementation((message) => (late.push(waited), sign(message)));
    await turnOn();
    expect(late).toEqual([false, false]);
    expect(phoneKeys.put).toStrictEqual([ENTRY]);
  });

  it('logs nothing, by a yes that fails or by one that works', async () => {
    const said = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level));
    vi.mocked(phoneKeys.keys.put).mockRejectedValueOnce(new Error(REFUSAL));
    await open();
    await turnOn();
    await press('Turn on');
    expect(phoneKeys.put).toHaveLength(1);
    for (const spy of said) expect(spy).not.toHaveBeenCalled();
  });

  it('gives an account with no Base the tab’s words for it, while there is nothing else to show', async () => {
    useLiveStore.setState({ wallets: [{ id: 'evr', name: 'Coins', family: 'utxo', address: 'EVRaddress' }] as never });
    const view = await open({ id: 'evr' });
    expect(sheet()).toHaveTextContent(
      'Satori works with the account that is open in your wallet. Open one with Base, then come back.',
    );
    expect(screen.queryByRole('button', { name: 'Turn on' })).toBeNull();
    await press('Close');
    expect(sheet()).toBeNull();
    phoneKeys.kept.push(OTHER);
    await chooseAgain(view, { id: 'evr' });
    expect(sheet()).toBeNull();
    expect(phoneKeys.put).toEqual([]);
  });
});
