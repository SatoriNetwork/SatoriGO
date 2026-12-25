/**
 * @vitest-environment jsdom
 *
 * A shared wallet makes or changes an asset, by the wallet's own forms: the row on its page, what its menu lists, and
 * the way from a form to the shared wallet's review and signature, over the real store and engine
 * (test/fakeGroupPayments.ts). The keys are made for this test.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const wallet = vi.hoisted(() => ({
  access: null as null | (() => Promise<unknown>),
  client: null as null | { request(method: string, params: unknown[]): Promise<unknown> },
  held: null as string | null,
}));

vi.mock('../../../services/nostr/relays', async () => await import('../../../test/fakeRelays'));
vi.mock('#platform-native', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  nativeMagicRecords: { read: async () => ({ values: {}, unreadable: [] }) },
  nativeHaptic: () => undefined,
}));
vi.mock('../../../services/chain/liveWallet', async () => (await import('../../../test/fakeGroupPayments')).fakeLiveWallet(wallet));

import { LiveGroupPayments } from './LiveGroupPayments';
import { LiveMintAsset } from '../LiveMintAsset';
import { NavProvider } from '../LiveNav';
import { shortAccountAddress } from '../walletGroups';
import { assetOnChain } from '../../../services/chain/assetIssuePlan';
import { EVRMORE_MAINNET } from '../../../services/chain/chainParams';
import { makeGroup, type Group } from '../../../services/chain/multisig';
import { findBackButton } from '../../../services/phoneGestures';
import { MemoryStorageAdapter, setStorageForTests } from '../../../services/storage';
import { useGroupList } from '../../../store/groupList';
import { useGroupPayments } from '../../../store/groupPayments';
import { liveService, useLiveStore } from '../../../store/liveStore';
import { fakeKeys } from '../../../test/fakeGroups';
import { asMember, fakeProposalRelay, fakeSpendingChain, type FakeProposalRelay, type FakeSpendingChain } from '../../../test/fakeGroupPayments';

configure({ asyncUtilTimeout: 8000 });
vi.setConfig({ testTimeout: 30_000 });

const NET = EVRMORE_MAINNET;
const EVR = 100_000_000n;
const A = fakeKeys('asset screens alice', 1);
const B = fakeKeys('asset screens bob', 1);
const C = fakeKeys('asset screens carol', 1);
const X = fakeKeys('asset screens stranger', 1);
/** Holds ABC!, and enough EVR for any of it. */
const group = makeGroup(2, [A[0].hex, B[0].hex, C[0].hex], NET);
/** Another, which holds XYZ!. */
const second = makeGroup(2, [A[0].hex, B[0].hex, X[0].hex], NET);
/** Holds too little for a new asset. */
const poor = makeGroup(2, [A[0].hex, C[0].hex, X[0].hex], NET);
const PASSWORD = 'right password';

let chain: FakeSpendingChain;
let relay: FakeProposalRelay;
const real = { proposeAsset: useGroupPayments.getState().proposeAsset, sign: useGroupPayments.getState().sign };
/** The wallet's own ways to make one, which a shared wallet's must never take. */
const own = { build: vi.fn(), broadcast: vi.fn() };

const NAV = { tab: 'assets' as const, section: 'home' as const, openTab: () => {}, openSettings: () => {} };
const screenOf = (of: Group) => (
  <NavProvider value={NAV}>
    <div>
      <div className="app-frame">
        <button type="button" aria-label="Back" data-testid="page-back" />
        <LiveGroupPayments group={of} neverPayInto={[]} />
      </div>
    </div>
  </NavProvider>
);

const t = (id: string) => screen.getByTestId(id);
const q = (id: string) => screen.queryByTestId(id);
const type = (id: string, value: string) => fireEvent.change(t(id), { target: { value } });
const typed = (id: string) => (t(id) as HTMLInputElement).value;
const loaded = () => waitFor(() => expect(useGroupPayments.getState().loading).toBe(false));
/** Review can be pressed once the form is whole and, for a new one, its name is said to be free. */
const ready = () => waitFor(() => expect((t('live-mint-review-open') as HTMLButtonElement).disabled).toBe(false));
/** The arrow of what is over the page. */
const arrow = () => fireEvent.click(within(screen.getByRole('dialog')).getByLabelText('Back'));
/** The phone's Back: null while it is held, or has nothing to press. */
const phoneBack = () => findBackButton(document, () => true);
const pressBack = () => fireEvent.click(phoneBack()!);
const title = () => within(screen.getByRole('dialog')).getByRole('heading', { level: 2 }).textContent;

async function show(of: Group = group) {
  const made = render(screenOf(of));
  await loaded();
  return made;
}
async function openMenu(of: Group = group) {
  const made = await show(of);
  fireEvent.click(t('live-grouppay-mint'));
  return made;
}
async function openAsset() {
  const made = await openMenu();
  fireEvent.click(t('live-mint-yours-ABC'));
  await waitFor(() => expect(q('live-owned-facts')).not.toBeNull());
  return made;
}
async function fillNew(of: Group = group) {
  const made = await openMenu(of);
  fireEvent.click(t('live-mint-new'));
  type('live-mint-name', 'NEWONE');
  type('live-mint-amount', '1000');
  await ready();
  return made;
}
async function fillChange() {
  await openAsset();
  fireEvent.click(t('live-owned-change'));
  type('live-mint-amount', '5');
  await ready();
}
async function fillUnder(row: 'live-owned-under' | 'live-owned-unique', name: string) {
  await openAsset();
  fireEvent.click(t(row));
  type('live-mint-name', name);
  if (row === 'live-owned-under') type('live-mint-amount', '10');
  await ready();
}
async function review() {
  fireEvent.click(t('live-mint-review-open'));
  await waitFor(() => expect(q('live-channel-review')).not.toBeNull());
}
function tickAndType() {
  fireEvent.click(t('live-channel-tick'));
  type('live-channel-password', PASSWORD);
}
function watchPropose() {
  const watched = vi.fn(real.proposeAsset);
  useGroupPayments.setState({ proposeAsset: watched });
  return watched;
}

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
  chain = fakeSpendingChain();
  relay = fakeProposalRelay();
  vi.stubGlobal('fetch', relay.fetch);
  chain.pay(group.script, 600n * EVR, { 'ABC!': EVR });
  chain.pay(second.script, 600n * EVR, { 'XYZ!': EVR });
  chain.pay(poor.script, 5n * EVR);
  chain.assets.ABC = { divisions: 0, sats_in_circulation: 1000e8, reissuable: 1, has_ipfs: 0 };
  asMember(wallet, chain, A);
  own.build.mockReset();
  own.broadcast.mockReset();
  Object.assign(liveService(), {
    activeWalletId: () => 'w1',
    activeWalletFamily: () => 'utxo',
    evmChainKey: () => undefined,
    assetOnChain: (name: string) => assetOnChain(chain.client, name),
    buildIssue: own.build,
    broadcast: own.broadcast,
    allowBroadcast: false,
  });
  useGroupPayments.setState(real);
  useLiveStore.setState({
    activeWalletId: 'w1',
    address: 'mine',
    assets: [],
    wallets: [{ id: 'w1', name: 'Mine', address: 'mine', network: 'mainnet', family: 'utxo' }] as never,
    requirePasswordToSend: true,
    verifyPassword: async (password: string) => password === PASSWORD,
  });
});

afterEach(() => {
  cleanup();
  useGroupPayments.getState().close();
  useGroupPayments.setState(real);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the row "Create an asset" on a shared wallet\'s page', () => {
  it('stands under the button to pay, once what it holds is read', async () => {
    await show();
    const row = t('live-grouppay-mint');
    expect(row.textContent).toBe('Create an asset');
    expect(t('live-grouppay-new').compareDocumentPosition(row)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('is not there where the button to pay is not: nothing held, or not read', async () => {
    await show();
    act(() => useGroupPayments.setState({ holds: { coin: 0n, assets: {}, leftOut: [] } }));
    expect(q('live-grouppay-new')).toBeNull();
    expect(q('live-grouppay-mint')).toBeNull();
    act(() => useGroupPayments.setState({ holds: null }));
    expect(q('live-grouppay-mint')).toBeNull();
  });

  it("opens the tool's menu over the page, and its arrow closes it", async () => {
    await openMenu();
    expect(within(screen.getByRole('dialog', { name: 'Create an asset' })).getByTestId('live-mint-menu')).toBeTruthy();
    expect(findBackButton(document, () => true)).not.toBe(t('page-back'));
    arrow();
    expect(q('live-mint-menu')).toBeNull();
  });
});

describe('the first page and the form of a shared wallet say which one makes the asset, and that its EVR pays', () => {
  afterEach(() => {
    useGroupList.setState({ rows: [] });
  });

  it.each([
    ['one with a name', 'Family', 'The shared wallet Family'],
    ['one without', null, `Shared wallet ${shortAccountAddress(group.address)}`],
  ])('%s', async (_what, name, called) => {
    useGroupList.setState({ rows: [{ address: group.address, name }] as never });
    await openMenu();
    expect(t('live-mint-menu').textContent).toContain(`${called} makes it and pays: making one destroys its EVR for good.`);
    expect(t('live-mint-menu').textContent).not.toContain('token of your own');
    fireEvent.click(t('live-mint-new'));
    expect(screen.getByRole('dialog').textContent).toContain(`${called} pays: making it destroys 500 EVR for good, plus a small network fee.`);
  });
});

describe('what is listed as yours to change', () => {
  it("is what the shared wallet holds the token of, and never the wallet's own", async () => {
    useLiveStore.setState({ assets: [{ name: 'MINE!', amountBase: EVR }] as never });
    await openMenu();
    expect(t('live-mint-yours-ABC')).toBeTruthy();
    expect(q('live-mint-yours-MINE')).toBeNull();
  });

  it('has none for a holding of zero', async () => {
    await openMenu();
    act(() => useGroupPayments.setState({ holds: { coin: EVR, assets: { 'ABC!': EVR, 'NONE!': 0n }, leftOut: [] } }));
    expect(t('live-mint-yours-ABC')).toBeTruthy();
    expect(q('live-mint-yours-NONE')).toBeNull();
  });

  it("on the wallet's own way is the wallet's, whatever a shared wallet holds", () => {
    useLiveStore.setState({ assets: [{ name: 'MINE!', amountBase: EVR }] as never });
    useGroupPayments.setState({ holds: { coin: EVR, assets: { 'ABC!': EVR }, leftOut: [] } });
    render(
      <NavProvider value={NAV}>
        <LiveMintAsset onBack={() => {}} />
      </NavProvider>,
    );
    expect(t('live-mint-yours-MINE')).toBeTruthy();
    expect(q('live-mint-yours-ABC')).toBeNull();
  });
});

describe('Review on a form', () => {
  const whole = { units: 0, reissuable: true, ipfsText: '' };
  it.each([
    ['a new asset', () => fillNew(), { ...whole, type: 'new', name: 'NEWONE', amountSats: 1000n * EVR }],
    ['more of one', fillChange, { ...whole, type: 'reissue', name: 'ABC', amountSats: 5n * EVR }],
    ['one under it', () => fillUnder('live-owned-under', 'SUB'), { ...whole, type: 'new', name: 'ABC/SUB', amountSats: 10n * EVR }],
    ['a unique one', () => fillUnder('live-owned-unique', 'Card1'), { ...whole, type: 'new', name: 'ABC#Card1', amountSats: EVR, reissuable: false }],
  ])("for %s asks the shared wallet's store for a draft, and the wallet builds, arms and sends nothing", async (_what, fill, asked) => {
    const propose = watchPropose();
    await fill();
    await review();
    expect(propose.mock.calls).toEqual([[asked]]);
    expect(own.build).not.toHaveBeenCalled();
    expect(own.broadcast).not.toHaveBeenCalled();
    expect(liveService().allowBroadcast).toBe(false);
    expect(chain.calls.some((c) => c.method === 'blockchain.transaction.broadcast')).toBe(false);
    // Nothing is told to anyone before the signature.
    expect(relay.posts()).toEqual([]);
    // The shared wallet's review, not the wallet's.
    expect(q('live-mint-review')).toBeNull();
    expect(t('live-channel-send').textContent).toBe('Sign');
    expect(screen.getByRole('dialog').textContent).not.toMatch(/This wallet|your wallet/);
  });

  it("says the store's words where the form's own stand, and what was typed is still there", async () => {
    const lookUp = watchLookUp();
    await fillNew(poor);
    type('live-mint-ipfs', 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG');
    await ready();
    fireEvent.click(t('live-mint-review-open'));
    await waitFor(() => expect(q('live-mint-form-error')).not.toBeNull());
    expect(t('live-mint-form-error').textContent).toBe(
      'The shared wallet does not hold enough EVR. This destroys 500 EVR for good and pays a network fee on top.',
    );
    expect(q('live-channel-review')).toBeNull();
    expect([typed('live-mint-name'), typed('live-mint-amount'), typed('live-mint-ipfs')]).toEqual([
      'NEWONE', '1000', 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG',
    ]);
    // A refusal that is not about the name leaves it as the form found it.
    expect(lookUp).toHaveBeenCalledTimes(1);
    expect(screen.getByText('This name is free.')).toBeTruthy();
  });

  /** The form's own lookup of a name, counted. */
  function watchLookUp() {
    const lookUp = vi.fn(liveService().assetOnChain);
    Object.assign(liveService(), { assetOnChain: lookUp });
    return lookUp;
  }
  const under = () => screen.getByTestId('live-mint-name').closest('.app-frame')!.textContent;

  it('asks the name once more where the refusal is that it was taken, so it is not said to be free beside it', async () => {
    const lookUp = watchLookUp();
    await fillNew();
    expect(under()).toContain('This name is free.');
    chain.assets.NEWONE = { divisions: 0, sats_in_circulation: 1e8, reissuable: 0, has_ipfs: 0 };
    fireEvent.click(t('live-mint-review-open'));
    await screen.findByText('This name is already taken.');
    expect(t('live-mint-form-error').textContent).toBe('The name NEWONE is already taken.');
    expect(under()).not.toContain('This name is free.');
    expect(lookUp.mock.calls).toEqual([['NEWONE'], ['NEWONE']]);
    expect([typed('live-mint-name'), typed('live-mint-amount')]).toEqual(['NEWONE', '1000']);
  });

  it('asks it once more where it could not be looked up, and offers to check again', async () => {
    await fillNew();
    let down = true;
    chain.before = (method) => {
      if (down && method === 'blockchain.asset.get_meta') throw new Error('no answer');
    };
    fireEvent.click(t('live-mint-review-open'));
    await screen.findByText('The name could not be checked. Check your connection.');
    expect(t('live-mint-form-error').textContent).toBe('NEWONE could not be looked up. Check your connection and try again.');
    expect(under()).not.toContain('This name is free.');
    expect([typed('live-mint-name'), typed('live-mint-amount')]).toEqual(['NEWONE', '1000']);
    down = false;
    fireEvent.click(t('live-mint-name-again'));
    await ready();
    await review();
  });

  it('gives a new asset back as it was typed, at Back from the review', async () => {
    await fillNew();
    fireEvent.click(t('live-mint-units-more'));
    fireEvent.click(t('live-mint-reissuable'));
    type('live-mint-ipfs', 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG');
    await ready();
    await review();
    arrow();
    expect([typed('live-mint-name'), typed('live-mint-amount'), typed('live-mint-ipfs'), t('live-mint-units').textContent]).toEqual([
      'NEWONE', '1000', 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG', '1',
    ]);
    expect(t('live-mint-reissuable').getAttribute('aria-checked')).toBe('false');
  });

  it('gives a change back as it was typed, at Back from the review', async () => {
    await fillChange();
    fireEvent.click(t('live-mint-units-more'));
    await ready();
    await review();
    fireEvent.click(screen.getByText('Back', { selector: 'button' }));
    expect([typed('live-mint-amount'), t('live-mint-units').textContent]).toEqual(['5', '1']);
  });
});

describe('the signature', () => {
  it.each([
    ['a new asset', () => fillNew(), 'Makes NEWONE'],
    ['a change', fillChange, 'Changes ABC'],
  ])("of %s is given once at two taps; its last screen has the asset's title and leads back to the page where it waits", async (_what, fill, named) => {
    const sign = vi.fn(real.sign);
    useGroupPayments.setState({ sign });
    await fill();
    await review();
    tickAndType();
    fireEvent.click(t('live-channel-send'));
    fireEvent.click(t('live-channel-send'));
    await waitFor(() => expect(q('live-grouppay-signed')).not.toBeNull());
    expect(sign).toHaveBeenCalledTimes(1);
    expect(title()).toBe(named);
    expect(t('live-grouppay-signed-next').textContent).toBe('1 more member must sign before it can be sent.');
    expect(own.broadcast).not.toHaveBeenCalled();
    fireEvent.click(t('live-channel-done'));
    expect(screen.queryByRole('dialog')).toBeNull();
    const rows = within(t('live-grouppay-waiting')).getAllByTestId('live-grouppay-row');
    expect(rows.map((row) => row.textContent)).toEqual([`${named}Needs 2 signatures, has 1`]);
  });

  const lines = () => [...t('live-channel-review').querySelectorAll('.summary-table .sum-row')].map((e) => e.textContent);

  it('says of a new asset that its owner token comes with it, before it is signed', async () => {
    await fillNew();
    await review();
    expect(t('live-channel-review-owner').textContent).toBe(
      'Owner tokenNEWONE! comes with it. Keep it: whoever holds it can change NEWONE and make assets under it.',
    );
    expect(lines().indexOf('Owner tokenNEWONE! comes with it. Keep it: whoever holds it can change NEWONE and make assets under it.'))
      .toBeLessThan(lines().indexOf('Destroyed for good500 EVR'));
  });

  it('is asked under what there is today and what there is after, for a change', async () => {
    await fillChange();
    await review();
    expect(lines().slice(0, 4)).toEqual(['ChangesABC', 'There are now1,000', 'How many more5', 'After this1,005']);
    expect(q('live-channel-review-warning')).toBeNull();
  });

  it('MONEY: is asked under the warning that it locks, for a change that does', async () => {
    await openAsset();
    fireEvent.click(t('live-owned-change'));
    fireEvent.click(t('live-mint-reissuable'));
    await ready();
    await review();
    expect(t('live-channel-review-warning').textContent).toBe('After this nobody can ever make more of ABC, or change it.');
  });

  it('that finds what was reviewed changed goes back to the form, with the words and what was typed', async () => {
    useGroupPayments.setState({ sign: async () => ({ ok: false, message: 'It is not so any more.', changed: true }) });
    await fillChange();
    await review();
    tickAndType();
    fireEvent.click(t('live-channel-send'));
    await waitFor(() => expect(q('live-mint-form-error')).not.toBeNull());
    expect(t('live-mint-form-error').textContent).toBe('It is not so any more.');
    expect(typed('live-mint-amount')).toBe('5');
  });
});

describe("the phone's Back", () => {
  /** Back at the page: nothing over it, and its own arrow is the one. */
  const atPage = () => {
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(phoneBack()).toBe(t('page-back'));
  };

  it('goes one step at a time: review, form, asset page, menu, page', async () => {
    await fillChange();
    await review();
    pressBack();
    expect(q('live-channel-review')).toBeNull();
    expect(title()).toBe('Change ABC');
    pressBack();
    await waitFor(() => expect(q('live-owned-facts')).not.toBeNull());
    expect(title()).toBe('ABC');
    pressBack();
    expect(q('live-mint-menu')).not.toBeNull();
    pressBack();
    atPage();
  });

  it.each([
    ['one under it', () => fillUnder('live-owned-under', 'SUB')],
    ['a unique one', () => fillUnder('live-owned-unique', 'Card1')],
  ])("from the form of %s goes to the asset's page", async (_what, fill) => {
    await fill();
    pressBack();
    await waitFor(() => expect(q('live-owned-facts')).not.toBeNull());
  });

  it('from the form of a new asset goes to the menu', async () => {
    await fillNew();
    await review();
    pressBack();
    expect(typed('live-mint-name')).toBe('NEWONE');
    pressBack();
    expect(q('live-mint-menu')).not.toBeNull();
    pressBack();
    atPage();
  });

  it('is held from the press of Sign until the answer is there, and then leads from the last screen to the page', async () => {
    let answer = () => {};
    useGroupPayments.setState({
      sign: async (draft) => {
        await new Promise<void>((done) => (answer = done));
        return real.sign(draft);
      },
    });
    await fillNew();
    await review();
    tickAndType();
    fireEvent.click(t('live-channel-send'));
    expect(phoneBack()).toBeNull();
    await waitFor(() => expect(q('live-channel-sending')).not.toBeNull());
    screen.getAllByRole('button').filter((b) => b.textContent === 'Back' || b.getAttribute('aria-label') === 'Back').forEach((b) => fireEvent.click(b));
    expect(phoneBack()).toBeNull();
    expect(q('live-channel-review')).not.toBeNull();
    await act(async () => answer());
    await waitFor(() => expect(q('live-grouppay-signed')).not.toBeNull());
    pressBack();
    atPage();
  });
});

describe('a refresh of what is underneath', () => {
  /** By the page's own button, so that the screens are drawn while it is out, as on a phone. */
  const refresh = async () => {
    fireEvent.click(t('live-grouppay-refresh'));
    expect(useGroupPayments.getState().loading).toBe(true);
    await loaded();
  };

  it('loses nothing typed on the form of a new asset, nor the review of it', async () => {
    await fillNew();
    fireEvent.click(t('live-mint-units-more'));
    fireEvent.click(t('live-mint-reissuable'));
    type('live-mint-ipfs', 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG');
    const whole = () => [
      typed('live-mint-name'), typed('live-mint-amount'), typed('live-mint-ipfs'),
      t('live-mint-units').textContent, t('live-mint-reissuable').getAttribute('aria-checked'),
    ];
    const was = ['NEWONE', '1000', 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG', '1', 'false'];
    chain.pay(group.script, EVR);
    await refresh();
    expect(whole()).toEqual(was);
    await ready();
    await review();
    chain.pay(group.script, EVR);
    await refresh();
    expect(q('live-channel-review')).not.toBeNull();
    pressBack();
    expect(whole()).toEqual(was);
  });

  it('loses nothing typed on the form of a change', async () => {
    await fillChange();
    chain.pay(group.script, EVR);
    await refresh();
    expect(typed('live-mint-amount')).toBe('5');
    expect(title()).toBe('Change ABC');
  });
});

describe('a review that is left, with the form and the draft behind it', () => {
  type Rerender = (ui: React.ReactElement) => void;
  // LiveApp draws the lock screen, or another screen, in the place of the whole app: the page is gone.
  const nothing = (
    <NavProvider value={NAV}>
      <div />
    </NavProvider>
  );
  it.each<[string, (rerender: Rerender) => Group]>([
    ['another shared wallet', (rerender) => {
      rerender(screenOf(second));
      return second;
    }],
    ['another wallet', (rerender) => {
      act(() => useLiveStore.setState({ activeWalletId: 'w2', wallets: [{ id: 'w2', network: 'mainnet', family: 'utxo' }] as never }));
      rerender(screenOf(group));
      return group;
    }],
    ['the page left', (rerender) => {
      rerender(nothing);
      rerender(screenOf(group));
      return group;
    }],
  ])('does not show after %s', async (_what, leave) => {
    const { rerender } = await fillNew();
    await review();
    const shown = leave(rerender);
    await loaded();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(q('live-mint-name')).toBeNull();
    expect(q('live-channel-review')).toBeNull();
    expect(useGroupPayments.getState().ref?.group.address).toBe(shown.address);
    fireEvent.click(t('live-grouppay-mint'));
    fireEvent.click(t('live-mint-new'));
    expect([typed('live-mint-name'), typed('live-mint-amount')]).toEqual(['', '']);
  });
});

describe('another shared wallet', () => {
  it("has nothing of the first one's asset page over it", async () => {
    const { rerender } = await openAsset();
    rerender(screenOf(second));
    await loaded();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(q('live-owned-facts')).toBeNull();
  });
});
