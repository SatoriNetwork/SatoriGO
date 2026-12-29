/**
 * @vitest-environment jsdom
 *
 * A new payment from a shared wallet: the form, the review and the signature, reached from the button on its
 * payments, over the real store and engine (test/fakeGroupPayments.ts). Where a store that answers something else is
 * needed, the store's own action is replaced. The keys are made for this test.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const wallet = vi.hoisted(() => ({
  access: null as null | (() => Promise<unknown>),
  client: null as null | { request(method: string, params: unknown[]): Promise<unknown> },
  held: null as string | null,
}));
const camera = vi.hoisted(() => ({ read: vi.fn<() => Promise<string | null>>() }));

// The camera button is in the phone apps only, which a test build is not: the field as a phone draws it, over a
// stand-in for the camera.
vi.mock('../ScanQrField', async (original) => {
  const actual = await original<typeof import('../ScanQrField')>();
  return { ...actual, ScanQrField: actual.FieldWithScan };
});
vi.mock('#platform-native', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  nativeMagicRecords: { read: async () => ({ values: {}, unreadable: [] }) },
  nativeScanQr: camera.read,
  nativeHaptic: () => undefined,
}));
vi.mock('../../../services/chain/liveWallet', async () => (await import('../../../test/fakeGroupPayments')).fakeLiveWallet(wallet));
vi.mock('../../../services/nostr/relays', async () => await import('../../../test/fakeRelays'));

import { LiveGroupPayments } from './LiveGroupPayments';
import { NavProvider } from '../LiveNav';
import { formatAmount } from '../../../services/chain/amounts';
import { EVRMORE_MAINNET, RAVENCOIN_MAINNET, feePolicyFor, type ChainNetwork } from '../../../services/chain/chainParams';
import { pubkeyToP2pkhAddress } from '../../../services/chain/keys';
import { makeGroup, proposeSpend, reviewProposal, signProposal, type Group } from '../../../services/chain/multisig';
import { readP2shUtxos } from '../../../services/chain/p2sh';
import { findBackButton } from '../../../services/phoneGestures';
import { MemoryStorageAdapter, setStorageForTests } from '../../../services/storage';
import { useGroupPayments, type GroupDraft, type GroupSpend } from '../../../store/groupPayments';
import { useLiveStore } from '../../../store/liveStore';
import { fakeKeys, type FakeKey } from '../../../test/fakeGroups';
import { asMember, fakeProposalRelay, fakeSpendingChain, type FakeProposalRelay, type FakeSpendingChain } from '../../../test/fakeGroupPayments';

const NET = EVRMORE_MAINNET;
const EVR = 100_000_000n;
const A = fakeKeys('new payment alice', 2);
const B = fakeKeys('new payment bob', 2);
const C = fakeKeys('new payment carol', 2);
const X = fakeKeys('new payment stranger', 3);
const group = makeGroup(2, [A[0].hex, B[0].hex, C[0].hex], NET);
const second = makeGroup(2, [A[0].hex, B[0].hex, X[0].hex], NET);
/** Assets only, and no EVR. */
const assetsOnly = makeGroup(2, [A[0].hex, C[0].hex, X[0].hex], NET);
const all3 = makeGroup(3, [A[0].hex, B[0].hex, C[0].hex], NET);
const one = makeGroup(1, [A[0].hex, B[0].hex], NET);
const payee = pubkeyToP2pkhAddress(X[1].publicKey, NET);
const another = pubkeyToP2pkhAddress(X[2].publicKey, NET);
const PASSWORD = 'right password';
const UNIQUE = 'ART#piece_number_one';

let chain: FakeSpendingChain;
let relay: FakeProposalRelay;
let net: ChainNetwork;
/** The store's own actions, put back after a test that replaced one. */
const real = { propose: useGroupPayments.getState().propose, sign: useGroupPayments.getState().sign };

const as = (keys: readonly FakeKey[]) => asMember(wallet, chain, keys, () => net);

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
const loaded = () => waitFor(() => expect(useGroupPayments.getState().loading).toBe(false));
const type = (id: string, value: string) => fireEvent.change(t(id), { target: { value } });
const row = (id: string) => t(`live-channel-review-${id}`).textContent ?? '';
const rowIds = () =>
  [...t('live-channel-review').querySelectorAll('.summary-table .sum-row')].map((e) => e.getAttribute('data-testid')!.replace('live-channel-review-', ''));

async function show(of: Group = group) {
  const made = render(screenOf(of));
  await loaded();
  return made;
}
async function openForm(of: Group = group) {
  const made = await show(of);
  fireEvent.click(t('live-grouppay-new'));
  return made;
}
function fill(to = payee, amount = '1', words = '') {
  type('live-grouppay-to', to);
  type('live-channel-amount', amount);
  if (words) type('live-grouppay-words', words);
}
async function review() {
  fireEvent.click(t('live-grouppay-review-open'));
  await waitFor(() => expect(q('live-channel-review')).not.toBeNull());
}
function tickAndType(password = PASSWORD) {
  fireEvent.click(t('live-channel-tick'));
  type('live-channel-password', password);
}
async function sign() {
  tickAndType();
  fireEvent.click(t('live-channel-send'));
  await waitFor(() => expect(q('live-grouppay-signed')).not.toBeNull());
}
/** sign(), watched; it does what the store's does. */
function watchSign(does: typeof real.sign = real.sign) {
  const watched = vi.fn(does);
  useGroupPayments.setState({ sign: watched });
  return watched;
}
/** propose(), watched, with the drafts it gave. `as` changes what it is asked. */
function watchPropose(as_: (asked: GroupSpend) => GroupSpend = (asked) => asked) {
  const drafts: GroupDraft[] = [];
  const watched = vi.fn(async (asked: GroupSpend) => {
    const made = await real.propose(as_(asked));
    if (made.ok) drafts.push(made.draft);
    return made;
  });
  useGroupPayments.setState({ propose: watched });
  return { propose: watched, drafts };
}

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
  chain = fakeSpendingChain();
  relay = fakeProposalRelay();
  net = NET;
  vi.stubGlobal('fetch', relay.fetch);
  for (const g of [group, second, all3, one]) chain.pay(g.script, 5n * EVR);
  chain.pay(assetsOnly.script, 0n, { GOLD: 7n * EVR });
  chain.divisions.GOLD = 0;
  useGroupPayments.setState(real);
  camera.read.mockReset();
  useLiveStore.setState({
    activeWalletId: 'w1',
    address: 'mine',
    wallets: [
      { id: 'w1', name: 'Mine', address: 'mine', network: 'mainnet', family: 'utxo' },
      { id: 'w2', name: 'Other', address: 'other', network: 'mainnet', family: 'utxo' },
    ] as never,
    requirePasswordToSend: true,
    verifyPassword: async (password: string) => password === PASSWORD,
  });
  as(A);
});

afterEach(() => {
  cleanup();
  useGroupPayments.getState().close();
  useGroupPayments.setState(real);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the button to pay', () => {
  it("shows the payee's address whole in its box, wrapped in two rows", async () => {
    await openForm();
    const box = t('live-grouppay-to') as HTMLTextAreaElement;
    expect(box.tagName).toBe('TEXTAREA');
    expect(box.rows).toBe(2);
    expect(box).toHaveClass('mono');
    expect(box).toHaveStyle({ wordBreak: 'break-all' });
  });

  it('is offered once what the shared wallet holds is read, and opens the form', async () => {
    await openForm();
    expect(t('live-grouppay-to')).toBeTruthy();
    expect(q('live-grouppay-no-fee')).toBeNull();
  });

  it('is not offered while what it holds has not been read', async () => {
    chain.down = true;
    await show();
    expect(useGroupPayments.getState().holds).toBeNull();
    expect(q('live-grouppay-new')).toBeNull();
  });

  it('is not offered when it holds nothing', async () => {
    await show();
    act(() => useGroupPayments.setState({ holds: { coin: 0n, assets: {}, leftOut: [] } }));
    expect(q('live-grouppay-new')).toBeNull();
  });

  it("the phone's Back presses the arrow of what is open, not the page's", async () => {
    await openForm();
    const back = findBackButton(document, () => true)!;
    expect(back).not.toBe(t('page-back'));
    fireEvent.click(back);
    expect(q('live-grouppay-to')).toBeNull();
    expect(findBackButton(document, () => true)).toBe(t('page-back'));
  });
});

describe('the form', () => {
  it('takes a few words of 200 characters at most', async () => {
    await openForm();
    expect((t('live-grouppay-words') as HTMLInputElement).maxLength).toBe(200);
  });

  it('says who can read the words for the others', async () => {
    await openForm();
    const field = t('live-grouppay-words').closest('.field')!;
    expect(field.querySelector('.hint')!.textContent).toBe('The other members can read them.');
  });

  it('under the amount is what is held of the asset chosen', async () => {
    chain.pay(group.script, 0n, { GOLD: 7n * EVR });
    chain.divisions.GOLD = 0;
    await openForm();
    const holds = () => screen.getByText(/^In the shared wallet:/).textContent;
    expect(holds()).toBe('In the shared wallet: 5 EVR');
    fireEvent.click(t('live-channel-asset-GOLD'));
    expect(holds()).toBe('In the shared wallet: 7 GOLD');
  });

  it('one of many, picked in the drop-down, is the one held under the amount, and a refusal goes', async () => {
    chain.pay(group.script, 0n, Object.fromEntries(['ALDER', 'ASPEN', 'BIRCH', 'CEDAR', 'ELM', 'GOLD'].map((name) => [name, 7n * EVR])));
    chain.divisions.GOLD = 0;
    await openForm();
    fill('not an address');
    fireEvent.click(t('live-grouppay-review-open'));
    await waitFor(() => expect(q('live-grouppay-form-error')).not.toBeNull());
    type('live-channel-asset-select', 'GOLD');
    expect(q('live-grouppay-form-error')).toBeNull();
    expect(screen.getByText(/^In the shared wallet:/).textContent).toBe('In the shared wallet: 7 GOLD');
  });

  it('says under the amount what is wrong with it, in the words Send says it', async () => {
    await openForm();
    const wrong = () => t('live-channel-amount').closest('.field')!.querySelector('.error')?.textContent ?? '';
    for (const [typed, words] of [
      ['1,5', 'Enter a valid amount, digits and one decimal point only.'],
      ['0.123456789', 'Too many decimal places: this coin has at most 8.'],
      ['0', 'Enter a valid amount greater than 0.'],
      ['1.5', ''],
    ]) {
      fill(payee, typed);
      expect([typed, wrong()]).toEqual([typed, words]);
      expect((t('live-grouppay-review-open') as HTMLButtonElement).disabled).toBe(words !== '');
    }
  });

  it('keeps what was typed when the review is left', async () => {
    await openForm();
    fill(payee, '1.5', 'Rent');
    await review();
    fireEvent.click(screen.getByText('Back'));
    expect((t('live-grouppay-to') as HTMLInputElement).value).toBe(payee);
    expect((t('live-channel-amount') as HTMLInputElement).value).toBe('1.5');
    expect((t('live-grouppay-words') as HTMLInputElement).value).toBe('Rent');
  });

  it('only assets and no EVR: the words about the fee are there before anything is typed, and Review stays off', async () => {
    await openForm(assetsOnly);
    expect(t('live-grouppay-no-fee').textContent).toBe(
      'A payment needs a little EVR in the shared wallet for the network fee. Send some to it first.',
    );
    fireEvent.click(t('live-channel-asset-GOLD'));
    fill(payee, '1');
    expect((t('live-grouppay-review-open') as HTMLButtonElement).disabled).toBe(true);
  });

  it('a refusal of propose() is shown on the form, and goes when a field changes', async () => {
    await openForm();
    fill('not an address');
    fireEvent.click(t('live-grouppay-review-open'));
    await waitFor(() => expect(q('live-grouppay-form-error')).not.toBeNull());
    expect(t('live-grouppay-form-error').textContent).toBe('This is not an address on this network.');
    expect(q('live-channel-review')).toBeNull();
    type('live-grouppay-to', payee);
    expect(q('live-grouppay-form-error')).toBeNull();
  });
});

describe('the camera on "To"', () => {
  const field = (id: string) => (t(id) as HTMLInputElement).value;
  const press = () =>
    act(async () => {
      fireEvent.click(t('live-grouppay-scan'));
    });
  /** The camera button, and the code it is pointed at. */
  const scan = async (code: string) => {
    camera.read.mockResolvedValueOnce(code);
    await press();
  };

  it('fills "To" with the address it reads, and the review pays that very address', async () => {
    await openForm();
    type('live-channel-amount', '1');
    await scan(payee);
    expect(field('live-grouppay-to')).toBe(payee);
    await review();
    expect(row('to-0')).toBe(`To${payee}`);
  });

  it('takes the address of a payment link and nothing else: the amount and "All of it" stay as they were', async () => {
    await openForm();
    type('live-channel-amount', '1.5');
    await scan(`evrmore:${payee}?amount=3`);
    expect(field('live-grouppay-to')).toBe(payee);
    expect(field('live-channel-amount')).toBe('1.5');
    fireEvent.click(t('live-grouppay-all'));
    await scan(`evrmore:${another}?amount=3`);
    expect(field('live-grouppay-to')).toBe(another);
    expect(t('live-grouppay-all').getAttribute('aria-pressed')).toBe('true');
    expect(field('live-channel-amount')).toBe('5');
  });

  it('an address of another chain is refused in the words a typed one gets, and the next scan takes them away', async () => {
    const raven = pubkeyToP2pkhAddress(X[1].publicKey, RAVENCOIN_MAINNET);
    await openForm();
    type('live-channel-amount', '1');
    await scan(`raven:${raven}`);
    expect(field('live-grouppay-to')).toBe(raven);
    fireEvent.click(t('live-grouppay-review-open'));
    await waitFor(() => expect(q('live-grouppay-form-error')).not.toBeNull());
    expect(t('live-grouppay-form-error').textContent).toBe('This is not an address on this network.');
    expect(q('live-channel-review')).toBeNull();
    await scan(payee);
    expect(q('live-grouppay-form-error')).toBeNull();
  });

  it('a refused camera is told under the field, and a scanner that could not start on the form', async () => {
    const failed = 'The scanner could not read a code. Try again, or paste the address.';
    await openForm();
    camera.read.mockRejectedValueOnce(Object.assign(new Error('Camera access is off.'), { camera: 'ask' }));
    await press();
    expect(t('live-camera-refused').previousElementSibling!.contains(t('live-grouppay-to'))).toBe(true);
    expect(q('live-grouppay-form-error')).toBeNull();
    camera.read.mockRejectedValueOnce(new Error(failed));
    await press();
    expect(t('live-grouppay-form-error').textContent).toBe(failed);
    expect(q('live-camera-refused')).toBeNull();
    await scan(payee);
    expect(q('live-grouppay-form-error')).toBeNull();
  });
});

describe('the review', () => {
  it("shows what the draft pays, not what was typed", async () => {
    watchPropose((asked) => ({ ...asked, to: another, amount: 3n * EVR, description: 'what the draft says' }));
    await openForm();
    fill(payee, '1', 'what was typed');
    await review();
    expect(row('pays-0')).toBe('Pays3 EVR');
    expect(row('to-0')).toBe(`To${another}`);
    expect(row('words')).toContain('what the draft says');
    expect(t('live-channel-review').textContent).not.toContain(payee);
    expect(t('live-channel-review').textContent).not.toContain('what was typed');
  });

  it('shows the whole address, what comes back, the fee, how many must sign and the note as not signed', async () => {
    const { drafts } = watchPropose();
    await openForm();
    fill(payee, '1', 'Rent for May');
    await review();
    const { review: of } = drafts[0];
    expect(rowIds()).toEqual(['pays-0', 'to-0', 'back-0', 'fee', 'must-sign', 'words']);
    expect(row('pays-0')).toBe('Pays1 EVR');
    expect(row('to-0')).toBe(`To${payee}`);
    expect(row('back-0')).toBe(`Back to the shared wallet${formatAmount(4n * EVR - of.feeSats, 8)} EVR`);
    expect(row('fee')).toBe(`Network fee${formatAmount(of.feeSats, 8)} EVR`);
    expect(row('must-sign')).toBe('Must sign2 of 3 members');
    expect(row('words')).toBe('Note (not signed)"Rent for May"');
    expect(t('live-channel-send').textContent).toBe('Sign');
  });

  /** The next draft pays two, and keeps two of change: more than the form itself can make. */
  function twoPaid(second = another) {
    useGroupPayments.setState({
      propose: async (asked) => {
        const made = await real.propose(asked);
        if (!made.ok) return made;
        const outputs = [
          { address: payee, valueSats: EVR, change: false },
          { address: group.address, valueSats: 11n * EVR, change: true },
          { address: second, valueSats: 1_234n * EVR, assetName: 'GOLD', change: false },
          { address: group.address, valueSats: 22n * EVR, assetName: 'GOLD', change: true },
        ];
        return { ok: true, draft: { ...made.draft, review: { ...made.draft.review, outputs } } };
      },
    });
  }

  it('the tick says how many payments it makes when it makes more than one', async () => {
    await openForm();
    fill();
    await review();
    expect(t('live-channel-tick').textContent).toBe('I have checked what is paid and to whom. Once you sign, your signature cannot be taken back.');
    fireEvent.click(screen.getByText('Back'));
    twoPaid();
    await review();
    expect(t('live-channel-tick').textContent).toBe(
      'This makes 2 payments. I have checked each one and its amount. Once you sign, your signature cannot be taken back.',
    );
  });

  it('one address paid twice is two payments, as two lines are shown', async () => {
    twoPaid(payee);
    await openForm();
    fill();
    await review();
    expect([row('to-0'), row('to-1')]).toEqual([`To${payee}`, `To${payee}`]);
    expect(t('live-channel-tick').textContent).toBe(
      'This makes 2 payments. I have checked each one and its amount. Once you sign, your signature cannot be taken back.',
    );
  });

  it('where no tick is asked, the same is still said', async () => {
    useLiveStore.setState({ requirePasswordToSend: false });
    twoPaid();
    await openForm();
    fill();
    await review();
    expect(q('live-channel-tick')).toBeNull();
    expect(t('live-channel-review').textContent).toContain('This makes 2 payments. Once you sign, your signature cannot be taken back.');
  });

  it('every output that is not change is on it, and change is named as coming back, never as paid', async () => {
    twoPaid();
    await openForm();
    fill();
    await review();
    expect(rowIds()).toEqual(['pays-0', 'to-0', 'pays-1', 'to-1', 'back-0', 'back-1', 'fee', 'must-sign']);
    expect(row('pays-0')).toBe('Pays1 EVR');
    expect(row('to-0')).toBe(`To${payee}`);
    expect(row('pays-1')).toBe('Pays1,234 GOLD');
    expect(row('to-1')).toBe(`To${another}`);
    expect(row('back-0')).toBe('Back to the shared wallet11 EVR');
    expect(row('back-1')).toBe('Back to the shared wallet22 GOLD');
    expect(t('live-channel-review').textContent).not.toContain(group.address);
  });

  it('one with nothing leaving it says so', async () => {
    await openForm();
    fill(group.address, '1');
    await review();
    expect(row('pays-0')).toBe('PaysNo one. Only the network fee leaves it.');
  });

  it("an asset's name is shown whole, so that two assets never read the same", async () => {
    chain.pay(group.script, EVR, { [UNIQUE]: EVR });
    await openForm();
    fireEvent.click(t(`live-channel-asset-${UNIQUE}`));
    type('live-grouppay-to', payee);
    fireEvent.click(t('live-grouppay-all'));
    await review();
    expect(row('pays-0')).toBe(`Pays1 ${UNIQUE}`);
  });

  it('all of it: "all" reaches propose(), and the amount shown is the one the engine worked out', async () => {
    const { propose, drafts } = watchPropose();
    await openForm();
    type('live-grouppay-to', payee);
    fireEvent.click(t('live-grouppay-all'));
    fireEvent.click(t('live-grouppay-review-open'));
    expect(propose.mock.calls[0][0].amount).toBe('all');
    await waitFor(() => expect(q('live-channel-review')).not.toBeNull());
    const { review: of } = drafts[0];
    expect(of.feeSats).toBeGreaterThan(0n);
    expect(row('pays-0')).toBe(`Pays${formatAmount(5n * EVR - of.feeSats, 8)} EVR`);
    expect(rowIds()).not.toContain('back-0');
  });

  it('typing an amount ends "all of it"', async () => {
    const { propose } = watchPropose();
    await openForm();
    type('live-grouppay-to', payee);
    fireEvent.click(t('live-grouppay-all'));
    type('live-channel-amount', '2');
    expect(t('live-grouppay-all').getAttribute('aria-pressed')).toBe('false');
    await review();
    expect(propose.mock.calls[0][0].amount).toBe(2n * EVR);
  });
});

describe('the signature', () => {
  it('is of the very draft that was shown', async () => {
    const { drafts } = watchPropose();
    const signing = watchSign();
    await openForm();
    fill();
    await review();
    await sign();
    expect(signing).toHaveBeenCalledTimes(1);
    expect(signing.mock.calls[0][0]).toBe(drafts[0]);
  });

  it('nothing reaches sign() without the tick and the right password', async () => {
    const signing = watchSign();
    await openForm();
    fill();
    await review();
    expect(signing).not.toHaveBeenCalled();
    // The right password and no tick: neither the button nor Return.
    type('live-channel-password', PASSWORD);
    await act(async () => {
      fireEvent.click(t('live-channel-send'));
      fireEvent.keyDown(t('live-channel-password'), { key: 'Enter' });
    });
    expect(signing).not.toHaveBeenCalled();
    // The tick and a wrong password.
    fireEvent.click(t('live-channel-tick'));
    type('live-channel-password', 'wrong');
    await act(async () => {
      fireEvent.click(t('live-channel-send'));
    });
    expect(signing).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('Incorrect password');
    expect(relay.posts()).toHaveLength(0);
  });

  it('says it is signing while it is out, not that anything is sent, and no Back leaves it', async () => {
    const signing = watchSign(() => new Promise(() => undefined));
    await openForm();
    fill();
    await review();
    tickAndType();
    fireEvent.click(t('live-channel-send'));
    await waitFor(() => expect(signing).toHaveBeenCalled());
    // Neither Back of the review. (The arrow of the page under it is this test's own, and does nothing.)
    fireEvent.click(screen.getByText('Back', { selector: 'button' }));
    screen.getAllByLabelText('Back').forEach((back) => fireEvent.click(back));
    expect(t('live-channel-sending').textContent).toBe('Signing, and telling the other members. Keep this open.');
  });

  it('two taps on Sign sign once', async () => {
    const signing = watchSign();
    await openForm();
    fill();
    await review();
    tickAndType();
    await act(async () => {
      fireEvent.click(t('live-channel-send'));
      fireEvent.click(t('live-channel-send'));
    });
    await waitFor(() => expect(q('live-grouppay-signed')).not.toBeNull());
    expect(signing).toHaveBeenCalledTimes(1);
  });

  it('one that changed goes back to the form with the store\'s words', async () => {
    await openForm();
    fill();
    await review();
    // The store is asked of another wallet's keys than it reviewed with.
    as(B);
    tickAndType();
    fireEvent.click(t('live-channel-send'));
    await waitFor(() => expect(q('live-grouppay-form-error')).not.toBeNull());
    expect(t('live-grouppay-form-error').textContent).toBe('Something changed since this was drawn. Check it again.');
    expect(q('live-channel-review')).toBeNull();
    expect(relay.posts()).toHaveLength(0);
  });

  it('another refusal stays on the review, to try again', async () => {
    await openForm();
    fill();
    await review();
    wallet.access = async () => {
      throw new Error('locked');
    };
    tickAndType();
    fireEvent.click(t('live-channel-send'));
    await waitFor(() => expect(q('live-channel-send-error')).not.toBeNull());
    expect(t('live-channel-send-error').textContent).toBe('Switch to an Evrmore wallet of yours first.');
    as(A);
    fireEvent.click(t('live-channel-send'));
    await waitFor(() => expect(q('live-grouppay-signed')).not.toBeNull());
  });

  it('the wallet changed while the review is open: the review is gone and sign() cannot be reached', async () => {
    const signing = watchSign();
    await openForm();
    fill();
    await review();
    tickAndType();
    await act(async () => {
      useLiveStore.setState({ activeWalletId: 'w2', address: 'other' });
    });
    expect(q('live-channel-review')).toBeNull();
    expect(q('live-channel-send')).toBeNull();
    expect(q('live-grouppay-to')).toBeNull();
    await loaded();
    // Opened again, it starts from nothing.
    fireEvent.click(t('live-grouppay-new'));
    expect((t('live-grouppay-to') as HTMLInputElement).value).toBe('');
    expect(q('live-channel-review')).toBeNull();
    expect(signing).not.toHaveBeenCalled();
  });

  it('another shared wallet: the review begun before is gone', async () => {
    const made = await openForm();
    fill();
    await review();
    made.rerender(screenOf(second));
    expect(q('live-channel-review')).toBeNull();
    expect(q('live-grouppay-to')).toBeNull();
  });
});

describe('after it is signed', () => {
  const signedSaid = () => t('live-grouppay-signed').textContent ?? '';
  const heading = () => within(t('live-grouppay-signed')).getByRole('heading').textContent;

  const icon = () => t('live-grouppay-signed').querySelector('.result-icon')!.className;

  it('says how many more must sign, and never that anything left', async () => {
    await openForm();
    fill();
    await review();
    await sign();
    expect(heading()).toBe('Signed');
    expect(t('live-grouppay-signed-next').textContent).toBe('1 more member must sign before it can be sent.');
    expect(q('live-grouppay-signed-note')).toBeNull();
    expect(icon()).toContain('success');
    expect(signedSaid()).not.toMatch(/was sent|paid|on its way/i);
    fireEvent.click(t('live-channel-done'));
    expect(q('live-grouppay-signed')).toBeNull();
    expect(t('live-grouppay-waiting').textContent).toContain('Needs 2 signatures, has 1');
  });

  it('two more, where three must sign', async () => {
    await openForm(all3);
    fill();
    await review();
    await sign();
    expect(t('live-grouppay-signed-next').textContent).toBe('2 more members must sign before it can be sent.');
  });

  it('where one signature is enough, it can now be sent, on the shared wallet\'s page', async () => {
    await openForm(one);
    fill();
    await review();
    await sign();
    expect(t('live-grouppay-signed-next').textContent).toBe('It can now be sent, on this shared wallet\'s page.');
  });

  it("counts the signatures of the payment as the store lists it, another member's too", async () => {
    const { drafts } = watchPropose();
    await openForm();
    fill();
    await review();
    // Another member had made this very payment and signed it: the same bytes.
    const coins = await readP2shUtxos(chain.client, group.script, NET);
    const same = proposeSpend({
      group,
      coins,
      to: payee,
      amount: EVR,
      satPerByte: feePolicyFor(NET).defaultSatPerByte,
      proposerPubkey: B[0].hex,
      createdAt: new Date('2026-05-06T07:08:09Z'),
      net: NET,
    });
    expect(same.id).toBe(drafts[0].review.record.id);
    const theirs = reviewProposal(group, same, new Map(coins.map((c) => [c.txid, chain.raws.get(c.txid)!])), NET);
    relay.post(signProposal(theirs, same, B[0].privateKey).record);
    await act(async () => {
      await useGroupPayments.getState().refresh();
    });
    await sign();
    expect(t('live-grouppay-signed-next').textContent).toBe('It can now be sent, on this shared wallet\'s page.');
  });

  it("a note that comes with it is on the last screen, and the heading says it waits", async () => {
    await openForm();
    fill();
    await review();
    relay.fault = 'down';
    await sign();
    expect(heading()).toBe('Signed, waiting to reach the others');
    // The waiting icon, not the tick.
    expect(icon()).not.toContain('success');
    expect(t('live-grouppay-signed-note').textContent).toBe(
      'It could not be sent to the others, so they do not see it yet. It is safe on this phone and is sent again the next time you open this shared wallet.',
    );
    expect(t('live-grouppay-signed-next').textContent).toBe('1 more member must sign before it can be sent.');
  });
});
