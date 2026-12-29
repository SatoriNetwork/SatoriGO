/**
 * @vitest-environment jsdom
 *
 * SATORI on the Evrmore addresses, as a person meets it: the real screen over the real store, wallet
 * service and engine, on the fake Base of the sweep's own tests. No network.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('../../services/chain/engine', async (original) => ({
  ...(await original<typeof import('../../services/chain/engine')>()),
  loadEvmModules: async () => await import('../../services/chain/evm'),
}));

import { ONE, fakeTime, openSweepWallet, type SweepWallet } from '../../test/satoriSweepWallet';
import { pressEveryBack, pressEveryTab } from '../../test/pressBack';
import { APP_PW, openAndProtect } from '../../test/protectedWallet';
import type { SatoriChain } from '../../test/satoriChain';
import * as magicUsed from '../../services/magicUsed';
import type { WalletEntry } from '../../services/chain/liveWallet';
import type { SatoriAllotment } from '../../store/satoriAllotments';
import { formatFeeUp } from '../../store/satoriSweep';
import { NavProvider } from './LiveNav';
import { LiveSatoriSweep, SatoriOnEvrmore } from './LiveSatoriSweep';
import { shortAccountAddress } from './walletGroups';

let t: SweepWallet;
let chain: SatoriChain;
let me: string;
const onBack = vi.fn();
const NAV = { tab: 'assets' as const, section: 'other' as const, openTab: vi.fn(), openSettings: vi.fn() };

/** Time passes, a little at a time, until `shown` is on the screen. */
async function seen(shown: string): Promise<HTMLElement> {
  for (let i = 0; i < 400 && !screen.queryByTestId(shown); i++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
      await new Promise((resolve) => setImmediate(resolve));
    });
  }
  return screen.getByTestId(shown);
}
const open = () =>
  render(
    <NavProvider value={NAV}>
      <LiveSatoriSweep onBack={onBack} />
    </NavProvider>,
  );
const press = (id: string) => fireEvent.click(screen.getByTestId(id));
const text = (id: string) => screen.getByTestId(id).textContent!.replace(/\s+/g, ' ');
const kinds = () => chain.mined.map((tx) => tx.kind);
/** The end's mark: the green check is for SATORI that came, and for nothing else. */
const endMark = () => screen.getByTestId('live-sweep-done').querySelector('.result-icon')!.getAttribute('class');
const ALL = ['claim', 'permit', 'move', 'permit', 'move'];
const NOTHING_LEFT = 'Nothing left to bringThere is no SATORI left on your Evrmore addresses.Done';
/** The same after a run that stopped. */
const NOTHING_LEFT_AFTER_A_RUN = NOTHING_LEFT.replace('addresses.', 'addresses. Look at your balance.');
/** While the Evrmore wallet, here of the same name as its chain, still owes its scan. */
const NOT_ALL =
  'Not all your Evrmore addresses are known yet, so some SATORI may not show here. Open "Evrmore" on Evrmore, let it finish syncing, then look here again.';

beforeAll(async () => {
  t = await openSweepWallet();
  me = t.me.toLowerCase();
});
beforeEach(() => {
  t.newChain();
  ({ chain } = t.w);
  // Two addresses, 14 SATORI, five transactions.
  chain.owe(t.key('0/0'), 5n * ONE);
  chain.owe(t.key('0/2'), 7n * ONE);
  chain.hold(t.key('0/2'), 2n * ONE);
  t.store.setState({ requirePasswordToSend: false });
  vi.clearAllMocks();
  fakeTime();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('on Rewards', () => {
  const place = (claimableBase: bigint | null, heldBase: bigint | null): SatoriAllotment => ({
    path: '',
    address: '',
    claimableBase,
    heldBase,
    outcome: (claimableBase ?? 0n) + (heldBase ?? 0n) > 0n ? 'something' : claimableBase === null || heldBase === null ? 'unanswered' : 'nothing',
  });
  const show = (places: SatoriAllotment[], unscanned: string[] = []) => {
    const unread = places.filter((p) => p.claimableBase === null || p.heldBase === null).length;
    const onBring = vi.fn();
    const { container } = render(<SatoriOnEvrmore allotments={{ mainAddress: me, places, unread, unscanned }} onBring={onBring} />);
    return { container, onBring };
  };

  it('nothing on any address: no row, no line', () => {
    expect(show([place(0n, 0n), place(0n, 0n)]).container).toBeEmptyDOMElement();
  });

  it('says how much in all, on how many addresses, with one button', () => {
    const { onBring } = show([place(5n * ONE, 0n), place(0n, 0n), place(7n * ONE, 2n * ONE)]);
    expect(text('live-sweep-found')).toBe('14 SATORI');
    expect(text('live-sweep-card')).toContain('2 of your Evrmore addresses');
    expect(screen.queryByTestId('live-sweep-card-unread')).toBeNull();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    press('live-sweep-open');
    expect(onBring).toHaveBeenCalledTimes(1);
  });

  it('a wallet that still owes its scan is said and named, beside what was found and alone', () => {
    const owing = [t.state().wallets.find((w) => w.name === 'Evrmore')!.id];
    show([place(5n * ONE, 0n)], owing);
    expect(text('live-sweep-card-unscanned')).toBe(NOT_ALL);
    expect(screen.getByTestId('live-sweep-open')).toBeInTheDocument();
    cleanup();
    show([place(0n, 0n)], owing);
    expect(text('live-sweep-card-unscanned')).toBe(NOT_ALL);
    expect(screen.queryByTestId('live-sweep-open')).toBeNull();
  });

  it('a wallet that owed its scan and was removed since is not counted: nothing is said of it, and home is told', () => {
    const told = vi.spyOn(magicUsed, 'magicSatoriRead');
    const { container } = show([place(0n, 0n)], ['removed']);
    expect(container.textContent).toBe('');
    expect(told).toHaveBeenLastCalledWith(expect.any(String), 'empty');
    cleanup();
    show([place(5n * ONE, 0n)], ['removed']);
    expect(screen.queryByTestId('live-sweep-card-unscanned')).toBeNull();
    expect(screen.getByTestId('live-sweep-card').textContent).not.toContain('Evrmore wallet');
    expect(screen.getByTestId('live-sweep-card').textContent).not.toMatch(/Open +on/);
    expect(told).toHaveBeenLastCalledWith(expect.any(String), 'shown');
  });

  it('of two wallets that owed, one removed since: the other alone is named', () => {
    show([place(0n, 0n)], [t.state().wallets.find((w) => w.name === 'Evrmore')!.id, 'removed']);
    expect(text('live-sweep-card-unscanned')).toBe(NOT_ALL);
  });

  it('an address that did not answer is said, beside what was found and alone', () => {
    show([place(5n * ONE, 0n), place(null, 0n)]);
    expect(text('live-sweep-card-unread')).toMatch(/^1 of your Evrmore addresses could not be read just now, so this may not be all\. .*refresh/);
    cleanup();
    show([place(0n, 0n), place(null, null), place(null, 0n)]);
    expect(text('live-sweep-card-unread')).toMatch(/^2 of your Evrmore addresses could not be read just now, so there may be SATORI there\./);
    expect(screen.queryByTestId('live-sweep-open')).toBeNull();
  });
});

describe('the review', () => {
  it('says before anything is signed what lands, where, in how many transactions, and both fees, the higher one as what must be there', async () => {
    const signs = [vi.spyOn(t.svc, 'signSatoriPermit'), vi.spyOn(t.svc, 'signEvmTransaction')];
    open();
    await seen('live-sweep-review');
    const plan = t.sweep().plan!;
    expect(text('live-sweep-amount')).toContain('14 SATORI');
    expect(text('live-sweep-to')).toContain(t.me);
    expect(text('live-sweep-transactions')).toContain('5');
    expect(text('live-sweep-fee')).toBe(`Likely fee for allabout ${formatFeeUp(plan.feeBase, 18)} ETH`);
    expect(text('live-sweep-max-fee')).toBe(`Must be on the account${formatFeeUp(plan.maxFeeBase, 18)} ETH`);
    expect(plan.maxFeeBase).toBeGreaterThan(plan.feeBase);
    expect(text('live-sweep-review')).toContain('The second figure is not the price.');
    expect(screen.queryByTestId('live-sweep-unread')).toBeNull();
    expect(screen.queryByTestId('live-sweep-unscanned')).toBeNull();
    for (const sign of signs) expect(sign).not.toHaveBeenCalled();
  });

  it('says what could not be read', async () => {
    chain.spoil = (address) => address === t.key('0/2');
    open();
    await seen('live-sweep-review');
    expect(text('live-sweep-amount')).toContain('5 SATORI');
    expect(text('live-sweep-unread')).toMatch(/^1 of your Evrmore addresses could not be read just now/);
  });

  it('with Require password to send on: the tick and the password, and nothing goes for a wrong one', async () => {
    const { wallets, verifyPassword } = t.state();
    t.store.setState({
      requirePasswordToSend: true,
      wallets: wallets.map((w) => ({ ...w, passwordless: false })),
      verifyPassword: async (typed: string) => typed === 'right',
    });
    open();
    await seen('live-sweep-review');
    expect(screen.getByTestId('live-sweep-confirm')).toBeDisabled();
    press('live-sweep-arm');
    fireEvent.change(screen.getByTestId('live-sweep-password'), { target: { value: 'wrong' } });
    await act(async () => press('live-sweep-confirm'));
    expect(screen.getByRole('alert')).toHaveTextContent('Incorrect password');
    expect(chain.mined).toEqual([]);
    fireEvent.change(screen.getByTestId('live-sweep-password'), { target: { value: 'right' } });
    press('live-sweep-confirm');
    await seen('live-sweep-done');
    expect(kinds()).toEqual(ALL);
    t.store.setState({ wallets, verifyPassword });
  });

  it('no ETH: how much to add and to which address, no Confirm; with it there, the same button leads on', async () => {
    chain.eth = 0n;
    open();
    await seen('live-sweep-shortfall');
    expect(text('live-sweep-shortfall')).toMatch(/^Not enough ETH .* this account has 0 ETH\. Add 0\.\d{1,8} ETH\.$/);
    expect(text('live-sweep-add-to')).toContain(t.me);
    // Before the rest of the review, or a small phone shows it only to who scrolls.
    expect(screen.getByTestId('live-sweep-check-again').compareDocumentPosition(screen.getByTestId('live-sweep-amount'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.queryByTestId('live-sweep-confirm')).toBeNull();
    chain.eth = ONE;
    press('live-sweep-check-again');
    await seen('live-sweep-confirm');
    expect(screen.queryByTestId('live-sweep-shortfall')).toBeNull();
  });

  it('does not outlive leaving it', async () => {
    const { unmount } = open();
    await seen('live-sweep-review');
    unmount();
    expect(t.sweep().plan).toBeNull();
  });
});

describe('the run', () => {
  it('says how far it is; no Back and no tab leaves it; and at the end how much came', async () => {
    const held = t.w.node;
    let gate: ReturnType<typeof held.holdNext> | null = null;
    chain.onMined = (_tx, n) => {
      if (n === 2) gate = held.holdNext('eth_estimateGas');
    };
    open();
    await seen('live-sweep-confirm');
    press('live-sweep-confirm');
    await seen('live-sweep-running');
    for (let i = 0; i < 60 && t.sweep().done < 2; i++) await act(async () => void (await vi.advanceTimersByTimeAsync(500)));
    expect(text('live-sweep-progress')).toBe('2 of 5 transactions are through');
    expect(text('live-sweep-running')).toMatch(/takes a while\. Keep the app open/);
    expect(text('live-sweep-running')).toContain('open Rewards again and press Bring it here.');
    pressEveryBack();
    pressEveryTab();
    expect(onBack).not.toHaveBeenCalled();
    expect(NAV.openTab).not.toHaveBeenCalled();
    expect(NAV.openSettings).not.toHaveBeenCalled();
    expect(screen.getByTestId('live-sweep-running')).toBeInTheDocument();

    gate!.release();
    await seen('live-sweep-done');
    expect(text('live-sweep-done')).toBe('Your SATORI is here14 SATORI came to this account. Your balance shows it in a moment.Done');
    expect(chain.held(me)).toBe(14n * ONE);
    fireEvent.click(screen.getByText('Done'));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  async function stopped() {
    open();
    await seen('live-sweep-confirm');
    press('live-sweep-confirm');
    await seen('live-sweep-stopped');
  }

  it('stopped halfway: what is through, that nothing is lost, and one button, which reviews what is left and signs nothing itself', async () => {
    chain.onMined = (_tx, n) => {
      if (n === 3) t.w.node.offline = true;
    };
    await stopped();
    expect(text('live-sweep-error')).toMatch(/^2 of 5 transactions are through and stay so\. .* Try again to bring the rest\.$/);
    expect(text('live-sweep-stopped')).toContain('Nothing is lost');
    expect(screen.queryByTestId('live-sweep-confirm')).toBeNull();

    t.w.node.offline = false;
    press('live-sweep-again');
    await seen('live-sweep-review');
    expect(text('live-sweep-amount')).toContain('9 SATORI');
    expect(text('live-sweep-transactions')).toContain('2');
    expect(kinds()).toEqual(ALL.slice(0, 3));
    press('live-sweep-confirm');
    await seen('live-sweep-done');
    expect(kinds()).toEqual(ALL);
    expect(chain.held(me)).toBe(14n * ONE);
  });

  it('a step Base refuses: plain words, and the node\'s own behind them', async () => {
    chain.refuses = 'move';
    await stopped();
    expect(text('live-sweep-error')).toBe(
      '2 of 5 transactions are through and stay so. Base refused this step, and nothing was sent for it. All there is to do is to try again later.',
    );
    expect(text('live-sweep-reason')).toMatch(/^For whoever helps you: .*execution reverted: not now/);
  });

  it('the last answer lost, and through after all: Try again finds nothing left, and claims nothing came', async () => {
    chain.onMined = (_tx, n) => {
      if (n === 5) t.w.node.lost = t.w.node.offline = true;
    };
    await stopped();
    expect(text('live-sweep-error')).toMatch(/^4 of 5 .* not known yet whether the next one was sent\. Try again to check it/);
    expect(screen.queryByTestId('live-sweep-reason')).toBeNull();
    t.w.node.lost = t.w.node.offline = false;
    press('live-sweep-again');
    // First the answer to the check: it went.
    await seen('live-sweep-stopped');
    expect(text('live-sweep-error')).toBe('Your last transaction on Base was sent. Check Activity before you send another.');
    press('live-sweep-again');
    await seen('live-sweep-done');
    expect(text('live-sweep-done')).toBe(NOTHING_LEFT_AFTER_A_RUN);
    expect(kinds()).toEqual(ALL);
  });

  it('stopped, and then emptied from elsewhere: Try again says nothing left, not that it came here', async () => {
    chain.refuses = 'permit';
    await stopped();
    chain.refuses = null;
    chain.hold(t.key('0/0'), 0n);
    chain.hold(t.key('0/2'), 0n);
    press('live-sweep-again');
    await seen('live-sweep-done');
    expect(text('live-sweep-done')).toBe(NOTHING_LEFT_AFTER_A_RUN);
    expect(chain.held(me)).toBe(0n);
  });

  const NOT_ALL_SEEN =
    'This run did not see the whole sum arrive, and your Evrmore addresses no longer hold it. Look at your balance.';

  /** Reviewed, then `meanwhile`, then Confirm, to the end. */
  async function confirmedAfter(meanwhile: () => void): Promise<string> {
    open();
    await seen('live-sweep-confirm');
    meanwhile();
    press('live-sweep-confirm');
    await seen('live-sweep-done');
    return text('live-sweep-done');
  }

  it('emptied after the review: nothing came, and it is not said to have', async () => {
    const said = await confirmedAfter(() => {
      chain.hold(t.key('0/0'), 0n);
      chain.owe(t.key('0/0'), 0n);
      chain.hold(t.key('0/2'), 0n);
      chain.owe(t.key('0/2'), 0n);
    });
    expect(said).toBe(`Nothing left to bring${NOT_ALL_SEEN}Done`);
    expect(chain.mined).toEqual([]);
  });

  it('taken between the permit and the move: nothing came, and it is not said to have', async () => {
    t.newChain();
    ({ chain } = t.w);
    chain.hold(t.key('0/0'), 5n * ONE);
    chain.onMined = (tx) => {
      if (tx.kind === 'permit') chain.hold(t.key('0/0'), 0n);
    };
    expect(await confirmedAfter(() => {})).toBe(`Nothing left to bring${NOT_ALL_SEEN}Done`);
    expect(chain.held(me)).toBe(0n);
  });

  it('one of two addresses brought, the other gone: that sum, never the reviewed one, and that the rest was not seen', async () => {
    const said = await confirmedAfter(() => {
      chain.hold(t.key('0/2'), 0n);
      chain.owe(t.key('0/2'), 0n);
    });
    expect(said).toBe(`Your SATORI is here5 SATORI came to this account. ${NOT_ALL_SEEN}Done`);
    expect(chain.held(me)).toBe(5n * ONE);
  });

  it('nothing there on opening is not called a success', async () => {
    t.newChain();
    ({ chain } = t.w);
    open();
    await seen('live-sweep-done');
    expect(text('live-sweep-done')).toBe(NOTHING_LEFT);
    expect(endMark()).toBe('result-icon info');
  });
});

describe('while the Evrmore wallet still owes its scan', () => {
  /** As the move leaves a wallet that was never opened. */
  const mark = async (widerScanned: false | undefined) => {
    const kept = (await t.storage.get<{ wallets: WalletEntry[] }>('liveWallets'))!;
    kept.wallets[0].widerScanned = widerScanned;
    await t.storage.set('liveWallets', kept);
  };
  beforeEach(() => mark(false));
  afterEach(() => mark(undefined));

  /** The wallet that owes leaves the list, after the read that found it owing. */
  const removeOwing = () => {
    onTestFinished(() => t.state().loadWallets());
    act(() => t.store.setState({ wallets: t.state().wallets.filter((w) => w.name !== 'Evrmore') }));
  };

  it('the wallet that owed, removed since the read: the review says nothing of it', async () => {
    open();
    await seen('live-sweep-review');
    expect(text('live-sweep-unscanned')).toBe(NOT_ALL);
    removeOwing();
    expect(screen.queryByTestId('live-sweep-unscanned')).toBeNull();
    expect(screen.getByTestId('live-sweep-confirm')).toBeInTheDocument();
  });

  it('removed since the read: a whole run ends as the whole of it', async () => {
    open();
    await seen('live-sweep-confirm');
    press('live-sweep-confirm');
    await seen('live-sweep-done');
    removeOwing();
    expect(text('live-sweep-done')).toBe('Your SATORI is here14 SATORI came to this account. Your balance shows it in a moment.Done');
  });

  it('removed since the read: nothing on the addresses is "nothing left"', async () => {
    t.newChain();
    open();
    await seen('live-sweep-done');
    removeOwing();
    expect(text('live-sweep-done')).toBe(NOTHING_LEFT);
  });

  it('the review says its sum may be a part, and still brings it', async () => {
    open();
    await seen('live-sweep-review');
    expect(text('live-sweep-amount')).toContain('14 SATORI');
    expect(text('live-sweep-unscanned')).toBe(NOT_ALL);
    expect(screen.getByTestId('live-sweep-confirm')).toBeInTheDocument();
  });

  it('of two Evrmore wallets of one name, the one that owes is told apart by its address', async () => {
    const kept = (await t.storage.get<{ wallets: WalletEntry[] }>('liveWallets'))!;
    const owing = kept.wallets[0];
    // One of other words under the same name, which the old app allowed.
    const namesake = { ...owing, id: 'namesake', address: 'of other words' };
    await t.storage.set('liveWallets', { ...kept, wallets: [...kept.wallets, namesake] });
    await t.state().loadWallets();
    open();
    await seen('live-sweep-review');
    const said = text('live-sweep-unscanned');
    await t.storage.set('liveWallets', kept);
    await t.state().loadWallets();
    expect(said).toBe(NOT_ALL.replace('"Evrmore"', `"Evrmore" (${shortAccountAddress(owing.address!)})`));
  });

  it('a whole run does not end as if that were all', async () => {
    open();
    await seen('live-sweep-confirm');
    press('live-sweep-confirm');
    await seen('live-sweep-done');
    expect(text('live-sweep-done')).toBe(
      `SATORI has arrived14 SATORI came to this account. Your balance shows it in a moment.${NOT_ALL}Done`,
    );
    expect(endMark()).toBe('result-icon success');
  });

  it('nothing on the addresses known is not "nothing left"', async () => {
    t.newChain();
    open();
    await seen('live-sweep-done');
    expect(text('live-sweep-done')).toBe(`Nothing found so farThere is no SATORI on the addresses known so far.${NOT_ALL}Done`);
    expect(endMark()).toBe('result-icon info');
  });
});

// What is asked before money moves is what Send asks of this wallet (useSendAsks). Last in the file: the wallet is moved
// under an app password here, and stays there.
describe('a wallet that had no password, after "Open and protect it"', () => {
  beforeAll(async () => {
    await openAndProtect(t.store);
    t.state().stopAutoRefresh();
  });

  it('is asked the tick and no password, and the SATORI comes', async () => {
    t.store.setState({ requirePasswordToSend: true });
    open();
    await seen('live-sweep-review');
    expect(screen.queryByTestId('live-sweep-password')).toBeNull();
    expect(screen.getByTestId('live-sweep-confirm')).toBeDisabled();
    press('live-sweep-arm');
    press('live-sweep-confirm');
    await seen('live-sweep-done');
    expect(kinds()).toEqual(ALL);
  });

  it('set to ask when sending: a wrong password is refused and nothing goes; the app password brings it', async () => {
    expect((await t.state().setNoSendPassword(false, APP_PW)).ok).toBe(true);
    t.store.setState({ requirePasswordToSend: true });
    open();
    await seen('live-sweep-review');
    press('live-sweep-arm');
    fireEvent.change(screen.getByTestId('live-sweep-password'), { target: { value: 'not the password' } });
    press('live-sweep-confirm');
    for (let i = 0; i < 400 && !screen.queryByRole('alert'); i++) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
        await new Promise((resolve) => setImmediate(resolve));
      });
    }
    expect(screen.getByRole('alert')).toHaveTextContent('Incorrect password');
    expect(chain.mined).toEqual([]);
    fireEvent.change(screen.getByTestId('live-sweep-password'), { target: { value: APP_PW } });
    press('live-sweep-confirm');
    await seen('live-sweep-done');
    expect(kinds()).toEqual(ALL);
  }, 120_000);
});
