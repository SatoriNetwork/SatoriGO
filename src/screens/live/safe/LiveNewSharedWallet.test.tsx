/**
 * @vitest-environment jsdom
 *
 * Making a new shared wallet: who owns it, how many must sign, what it costs, and the tick and password before it is
 * sent. Over the real store and engine, with a stand-in for the node and for Safe's service (test/fakeSafe.ts).
 */
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const signer = vi.hoisted(() => ({ key: null as Uint8Array | null, signedTx: 0 }));
const camera = vi.hoisted(() => ({ read: vi.fn<() => Promise<string | null>>() }));

// The camera button is in the phone apps only, which a test build is not: the field as a phone draws it, over a
// stand-in for the camera.
vi.mock('../ScanQrField', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../ScanQrField')>();
  return { ...actual, ScanQrField: actual.FieldWithScan };
});
vi.mock('#platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#platform-native')>()),
  nativeScanQr: camera.read,
  nativeHaptic: () => undefined,
}));

vi.mock('../../../services/chain/engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/chain/engine')>();
  return { ...actual, loadEvmModules: async () => await import('../../../services/chain/evm') };
});

vi.mock('../../../services/chain/liveWallet', async () => {
  const evm = await import('../../../services/chain/evm');
  class BroadcastGatedError extends Error {}
  class LiveWalletService {
    allowBroadcast = false;
    network() {
      return 'mainnet';
    }
    isUnlocked() {
      return true;
    }
    activeWalletFamily() {
      return 'evm';
    }
    signEvmTransaction(request: Parameters<typeof evm.signTx>[0]) {
      signer.signedTx++;
      return evm.signTx(request, signer.key!);
    }
    lock() {}
  }
  return { LiveWalletService, BroadcastGatedError };
});

import { LiveNewSharedWallet } from './LiveNewSharedWallet';
import { NavProvider } from '../LiveNav';
import { useLiveStore } from '../../../store/liveStore';
import { useSafeList } from '../../../store/safeList';
import { resetEvmProvidersForTests } from '../../../store/evmBalances';
import { resetUnansweredEvmSendsForTests } from '../../../store/evmSend';
import { MemoryStorageAdapter, getStorage, setStorageForTests } from '../../../services/storage';
import { privateKeyToEvmKey } from '../../../services/chain/evm';
import { fakeSafe, K1, K2, O1, O2, O3, PAYEE, type FakeSafe } from '../../../test/fakeSafe';
import { pressEveryBack, pressEveryTab, pressPhoneBack, unanswered } from '../../../test/pressBack';

/** The bottom tabs, and how often they were followed. */
const NAV = { tab: 'assets' as const, section: 'other' as const, openTab: vi.fn(), openSettings: vi.fn() };
const tabsFollowed = () => NAV.openTab.mock.calls.length + NAV.openSettings.mock.calls.length;

let fake: FakeSafe;
const verifyPassword = vi.fn(async (pw: string) => pw === 'right');
const onBack = vi.fn();
const onMade = vi.fn();
const realQuote = useSafeList.getState().quote;
/** O2 with the capital of one letter changed. */
const TYPO = O2.replace(/[a-fA-F]/, (c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()));

beforeEach(async () => {
  setStorageForTests(new MemoryStorageAdapter());
  fake = fakeSafe();
  vi.stubGlobal('fetch', fake.fetch);
  resetEvmProvidersForTests();
  resetUnansweredEvmSendsForTests();
  signer.key = K1;
  signer.signedTx = 0;
  verifyPassword.mockClear();
  onBack.mockClear();
  onMade.mockClear();
  NAV.openTab.mockClear();
  NAV.openSettings.mockClear();
  useLiveStore.setState({
    address: O1,
    activeWalletId: 'w1',
    wallets: [
      { id: 'w1', name: 'Account 1', address: O1, network: 'evm:base', family: 'evm' },
      { id: 'w2', name: 'Savings', address: privateKeyToEvmKey(K2).address, network: 'evm:base', family: 'evm' },
    ] as never,
    addressBook: [{ label: 'Ana', address: O3 }],
    txs: [],
    requirePasswordToSend: true,
    verifyPassword,
    evm: { chains: [], activeChainKey: 'base' },
  });
  await useSafeList.getState().open('base');
});

afterEach(() => {
  cleanup();
  useSafeList.setState({ quote: realQuote });
  useSafeList.getState().close();
  vi.unstubAllGlobals();
});

const byId = (id: string) => screen.getByTestId(id);
const all = (id: string) => screen.queryAllByTestId(id);
const gone = (id: string) => expect(screen.queryByTestId(id)).not.toBeInTheDocument();
const tap = (id: string) => fireEvent.click(byId(id));
const type = (id: string, value: string) => fireEvent.change(byId(id), { target: { value } });
const open = () =>
  render(
    <NavProvider value={NAV}>
      <LiveNewSharedWallet onBack={onBack} onMade={onMade} />
    </NavProvider>,
  );

function addOwner(address: string) {
  type('live-newsafe-owner-address', address);
  tap('live-newsafe-owner-add');
}

async function review() {
  tap('live-newsafe-review-button');
  await waitFor(() => byId('live-newsafe-review'));
}

function confirm(password = 'right') {
  tap('live-safe-arm');
  type('live-safe-password', password);
  tap('live-safe-confirm');
}

describe('who owns it and how many must sign', () => {
  it("shows another owner's address whole in its box, wrapped in two rows", () => {
    open();
    const box = byId('live-newsafe-owner-address') as HTMLTextAreaElement;
    expect(box.tagName).toBe('TEXTAREA');
    expect(box.rows).toBe(2);
    expect(box).toHaveClass('mono');
    expect(box).toHaveStyle({ wordBreak: 'break-all' });
  });

  it('starts with the open account as its one owner', () => {
    open();
    expect(all('live-newsafe-owner')).toHaveLength(1);
    expect(byId('live-newsafe-owner')).toHaveTextContent('Account 1');
    expect(byId('live-newsafe-owner')).toHaveTextContent(O1);
    expect(byId('live-newsafe-threshold')).toHaveTextContent('1 of 1 must sign');
  });

  it('asks two to sign once there are two owners or more, until the person chooses', () => {
    open();
    addOwner(O2);
    expect(byId('live-newsafe-threshold')).toHaveTextContent('2 of 2 must sign');
    addOwner(O3);
    expect(byId('live-newsafe-threshold')).toHaveTextContent('2 of 3 must sign');
    expect(byId('live-newsafe-sign-2')).toHaveAttribute('aria-pressed', 'true');
    tap('live-newsafe-sign-3');
    expect(byId('live-newsafe-threshold')).toHaveTextContent('3 of 3 must sign');
    // One owner fewer: it cannot ask for more signatures than there are owners.
    fireEvent.click(all('live-newsafe-owner-remove')[2]);
    expect(byId('live-newsafe-threshold')).toHaveTextContent('2 of 2 must sign');
    gone('live-newsafe-sign-3');
  });

  it('takes an owner from my other accounts and from the address book', () => {
    open();
    tap('live-newsafe-wallet-0');
    expect(all('live-newsafe-owner')[1]).toHaveTextContent('Savings');
    expect(all('live-newsafe-owner')[1]).toHaveTextContent(O2);
    fireEvent.change(byId('live-newsafe-contacts'), { target: { value: O3 } });
    expect(all('live-newsafe-owner')[2]).toHaveTextContent('Ana');
    expect(all('live-newsafe-owner')[2]).toHaveTextContent(O3);
    // An account that is an owner already is not offered again.
    gone('live-newsafe-wallet-0');
  });

  it('takes a pasted address with spaces around it', () => {
    open();
    addOwner(`  ${O2}  `);
    expect(all('live-newsafe-owner')).toHaveLength(2);
    expect(all('live-newsafe-owner')[1]).toHaveTextContent(O2);
  });

  it('empties the box once its owner is added', () => {
    open();
    addOwner(O2);
    expect(byId('live-newsafe-owner-address')).toHaveValue('');
  });

  it('goes on to Review over an owner left in the box: nobody is left out', async () => {
    open();
    addOwner(O2);
    // Part of an owner's address is not that owner.
    type('live-newsafe-owner-address', O2.slice(0, -1));
    tap('live-newsafe-review-button');
    expect(screen.getByRole('alert')).toHaveTextContent('Add this address as an owner, or clear the box.');
    gone('live-newsafe-review');
    // However it is written: in small letters, with spaces round it.
    type('live-newsafe-owner-address', ` ${O2.toLowerCase()} `);
    await review();
    expect(byId('live-newsafe-review')).toHaveTextContent('2 of 2 owners');
  });

  it('does not go on to Review while an address is left in the box, and asks no price', async () => {
    const quote = vi.fn(realQuote);
    useSafeList.setState({ quote });
    open();
    addOwner(O2);
    type('live-newsafe-owner-address', O3);
    tap('live-newsafe-review-button');
    expect(screen.getByRole('alert')).toHaveTextContent('Add this address as an owner, or clear the box.');
    gone('live-newsafe-review');
    expect(quote).not.toHaveBeenCalled();
    // Only spaces left is an empty box.
    type('live-newsafe-owner-address', '   ');
    await review();
    expect(quote).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['my accounts', () => tap('live-newsafe-wallet-0')],
    ['the address book', () => fireEvent.change(byId('live-newsafe-contacts'), { target: { value: O3 } })],
    ['the camera', () => fireEvent.click(screen.getByRole('button', { name: 'Scan a QR code' }))],
  ])('leaves what is typed in the box when an owner is added from %s', async (_what, add) => {
    camera.read.mockResolvedValue(PAYEE);
    open();
    type('live-newsafe-owner-address', '0x1234');
    add();
    await waitFor(() => expect(all('live-newsafe-owner')).toHaveLength(2));
    expect(byId('live-newsafe-owner-address')).toHaveValue('0x1234');
  });

  it('puts in the box a code the camera read and the form refused', async () => {
    camera.read.mockResolvedValue('1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2');
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Scan a QR code' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/0x followed by 40/));
    expect(byId('live-newsafe-owner-address')).toHaveValue('1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2');
    expect(all('live-newsafe-owner')).toHaveLength(1);
  });

  it.each([
    ['the text is changed', () => type('live-newsafe-owner-address', '0x1')],
    ['an account of mine is added by a tap', () => tap('live-newsafe-wallet-0')],
  ])('takes away the refusal under the box once %s', (_what, change) => {
    open();
    addOwner('0x12');
    expect(screen.getByRole('alert')).toHaveTextContent(/0x followed by 40/);
    change();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('adds as an owner the address the camera reads', async () => {
    camera.read.mockResolvedValue(PAYEE);
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Scan a QR code' }));
    await waitFor(() => expect(all('live-newsafe-owner')).toHaveLength(2));
    expect(all('live-newsafe-owner')[1]).toHaveTextContent(PAYEE);
  });

  it('marks the open account as this account, and no other', () => {
    open();
    addOwner(O2);
    addOwner(O3);
    expect(all('live-newsafe-owner')[0]).toHaveTextContent('Account 1 (this account)');
    expect(screen.getAllByText(/\(this account\)/)).toHaveLength(1);
  });

  it('cannot be reviewed with no owner left', () => {
    open();
    expect(byId('live-newsafe-review-button')).toBeEnabled();
    tap('live-newsafe-owner-remove');
    expect(byId('live-newsafe-review-button')).toBeDisabled();
  });

  it('offers from the address book only who can be an owner here and is not one yet', () => {
    useLiveStore.setState({
      addressBook: [
        { label: 'Ana', address: O3 },
        { label: 'Bo', address: PAYEE },
        { label: 'Bitcoin friend', address: '1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2' },
      ],
    });
    open();
    const offered = () => within(byId('live-newsafe-contacts')).getAllByRole('option').map((o) => o.textContent);
    expect(offered()).toEqual(['From address book…', expect.stringMatching(/^Ana/), expect.stringMatching(/^Bo/)]);
    fireEvent.change(byId('live-newsafe-contacts'), { target: { value: O3 } });
    expect(offered()).toEqual(['From address book…', expect.stringMatching(/^Bo/)]);
  });

  it.each([
    ['what is not an address', '0x12', /0x followed by 40 letters and numbers/],
    ['an owner a second time', O1.toLowerCase(), /already an owner/],
    ['the zero address', '0x0000000000000000000000000000000000000000', /zero address/],
    ['an owner with a typo in its capitals', TYPO, /typo: its capital letters do not add up/],
  ])('refuses %s where it is typed, and says why', (_what, text, words) => {
    open();
    addOwner(text);
    expect(screen.getByRole('alert')).toHaveTextContent(words);
    expect(all('live-newsafe-owner')).toHaveLength(1);
    // What was typed stays, to be put right.
    expect(byId('live-newsafe-owner-address')).toHaveValue(text);
  });

  it.each([
    ['the owner it spoke of is taken off', () => fireEvent.click(all('live-newsafe-owner-remove')[1])],
    ['another number must sign', () => tap('live-newsafe-sign-1')],
    ['an owner is added', () => addOwner(O2)],
  ])('takes away what Review said once %s', async (_what, change) => {
    open();
    // The form takes it, and no shared wallet can have it as an owner.
    addOwner('0x0000000000000000000000000000000000000001');
    tap('live-newsafe-review-button');
    await waitFor(() => expect(byId('live-newsafe-error')).toHaveTextContent(/not an address that can own it/));
    change();
    gone('live-newsafe-error');
  });

  it('says that with one owner it is not shared with anyone, until there are two', () => {
    open();
    expect(byId('live-newsafe-advice')).toHaveTextContent(/With one owner it is not shared with anyone/);
    addOwner(O2);
    expect(screen.queryByText(/With one owner it is not shared with anyone/)).not.toBeInTheDocument();
  });

  it('says that with one signature any one owner can take it all', () => {
    open();
    addOwner(O2);
    tap('live-newsafe-sign-1');
    expect(byId('live-newsafe-advice')).toHaveTextContent(/[Aa]ny one of them can take it all/);
  });

  it('says that when all must sign, one lost key and the money is stuck', () => {
    open();
    addOwner(O2);
    expect(byId('live-newsafe-advice')).toHaveTextContent(/one lost key and the money is stuck/);
    addOwner(O3);
    gone('live-newsafe-advice');
  });

  it('says that the open account will not be able to sign when it is not among the owners', () => {
    open();
    addOwner(O2);
    addOwner(O3);
    fireEvent.click(all('live-newsafe-owner-remove')[0]);
    expect(byId('live-newsafe-advice')).toHaveTextContent(/Account 1.*not one of the owners.*will not be able to sign/);
  });

  it('leaves a gap between the words at the top and the first field', () => {
    open();
    expect(screen.getByText(/^Choose who owns it/)).toHaveStyle({ marginBottom: '14px' });
  });

  it('goes back to the list from the form', () => {
    open();
    tap('live-safe-back');
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});

describe('the cost and the confirm step', () => {
  it('shows who owns it, how many sign, the network, who pays and what it costs before anything is sent', async () => {
    open();
    type('live-newsafe-name', 'Family');
    addOwner(O2);
    addOwner(O3);
    await review();
    const shown = byId('live-newsafe-review');
    expect(shown).toHaveTextContent('Family');
    expect(shown).toHaveTextContent('2 of 3');
    expect(shown).toHaveTextContent('Base');
    for (const owner of [O1, O2, O3]) expect(shown).toHaveTextContent(owner);
    expect(shown).toHaveTextContent(/Estimated fee.*ETH/);
    expect(shown).toHaveTextContent(/Maximum fee.*ETH/);
    expect(shown).toHaveTextContent(/You pay the network fee from Account 1/);
    // Where it will be is not shown before it is there.
    expect(shown).toHaveTextContent(/address is shown once it is made/);
    expect(fake.broadcast).toEqual([]);
    expect(signer.signedTx).toBe(0);
  });

  it('puts the name I know beside the address of each owner in the review', async () => {
    open();
    addOwner(O2);
    addOwner(O3);
    await review();
    const beside = (label: string) => screen.getByText(label).parentElement;
    expect(beside('Owner 1')).toHaveTextContent(`Account 1 ${O1}`);
    expect(beside('Owner 2')).toHaveTextContent(`Savings ${O2}`);
    expect(beside('Owner 3')).toHaveTextContent(`Ana ${O3}`);
  });

  it.each([
    ['nothing', ''],
    ['only spaces', '   '],
  ])('has no name row in the review when %s was typed as its name', async (_what, name) => {
    open();
    type('live-newsafe-name', name);
    addOwner(O2);
    await review();
    expect(screen.queryByText('Name')).not.toBeInTheDocument();
  });

  it('shows as the maximum fee the most it can cost, not the estimate', async () => {
    useSafeList.setState({
      quote: async (owners, threshold) => {
        const got = await realQuote(owners, threshold);
        if (!got.ok) return got;
        const { plan } = got.quote;
        const fees = { ...plan.quote, estimatedTotal: 10n ** 15n, maxTotal: 3n * 10n ** 15n };
        return { ok: true, quote: { ...got.quote, plan: { ...plan, quote: fees } } };
      },
    });
    open();
    addOwner(O2);
    await review();
    expect(screen.getByText('Estimated fee').parentElement).toHaveTextContent('0.001 ETH');
    expect(screen.getByText('Maximum fee').parentElement).toHaveTextContent('0.003 ETH');
  });

  it('sends nothing without the tick, and nothing with a wrong password', async () => {
    open();
    addOwner(O2);
    await review();
    expect(byId('live-safe-confirm')).toBeDisabled();
    confirm('wrong');
    await waitFor(() => expect(byId('live-safe-password-error')).toHaveTextContent('Incorrect password'));
    expect(fake.broadcast).toEqual([]);
    expect(signer.signedTx).toBe(0);
    expect(onMade).not.toHaveBeenCalled();
  });

  it('sends what was reviewed, once, and goes back to the list', async () => {
    open();
    type('live-newsafe-name', 'Family');
    addOwner(O2);
    await review();
    confirm();
    tap('live-safe-confirm');
    await waitFor(() => expect(onMade).toHaveBeenCalledWith(null));
    expect(fake.broadcast).toHaveLength(1);
    expect(await getStorage().get('safeNew')).toMatchObject([{ owners: [O1, O2], threshold: 2, name: 'Family' }]);
  });

  it('blocks the button and says why when the account cannot pay the fee', async () => {
    useSafeList.setState({
      quote: async (owners, threshold) => {
        const got = await realQuote(owners, threshold);
        return got.ok ? { ok: true, quote: { ...got.quote, plan: { ...got.quote.plan, shortfall: 'Not enough ETH to pay the network fee.' } } } : got;
      },
    });
    open();
    addOwner(O2);
    await review();
    expect(byId('live-newsafe-review')).toHaveTextContent('Not enough ETH to pay the network fee.');
    tap('live-safe-arm');
    type('live-safe-password', 'right');
    expect(byId('live-safe-confirm')).toBeDisabled();
  });

  it('blocks the button and says why when the fee is more than the app will pay', async () => {
    useSafeList.setState({
      quote: async (owners, threshold) => {
        const got = await realQuote(owners, threshold);
        return got.ok ? { ok: true, quote: { ...got.quote, plan: { ...got.quote.plan, capRefusal: 'The network fee is higher than this app allows.' } } } : got;
      },
    });
    open();
    addOwner(O2);
    await review();
    expect(byId('live-newsafe-review')).toHaveTextContent('The network fee is higher than this app allows.');
    tap('live-safe-arm');
    type('live-safe-password', 'right');
    expect(byId('live-safe-confirm')).toBeDisabled();
  });

  it('says why when the node refuses it, and stays on the review', async () => {
    fake.refuse = 'insufficient funds for gas';
    open();
    addOwner(O2);
    await review();
    confirm();
    await waitFor(() => expect(byId('live-newsafe-error')).toHaveTextContent(/insufficient funds/));
    expect(onMade).not.toHaveBeenCalled();
    expect(byId('live-newsafe-review')).toBeInTheDocument();
  });

  it('shows the form without the node’s refusal after Back from the review', async () => {
    fake.refuse = 'insufficient funds for gas';
    open();
    addOwner(O2);
    await review();
    confirm();
    await waitFor(() => expect(byId('live-newsafe-error')).toHaveTextContent(/insufficient funds/));
    tap('live-safe-back');
    expect(byId('live-newsafe-review-button')).toBeInTheDocument();
    gone('live-newsafe-error');
  });

  it('takes away the wrong-password words once the password is typed again', async () => {
    open();
    addOwner(O2);
    await review();
    confirm('wrong');
    await waitFor(() => expect(byId('live-safe-password-error')).toHaveTextContent('Incorrect password'));
    type('live-safe-password', 'r');
    gone('live-safe-password-error');
  });

  it('tells the list it may be on its way when the node gave no answer to the sending', async () => {
    fake.silent = 'lost';
    open();
    addOwner(O2);
    await review();
    confirm();
    await waitFor(() => expect(onMade).toHaveBeenCalled());
    expect(onMade).toHaveBeenCalledWith(expect.stringMatching(/not known yet whether it went/));
  });

  it.each(['passwordless', 'noSendPassword'])('asks no password of a wallet marked %s: the tick alone confirms', async (mark) => {
    useLiveStore.setState({ wallets: useLiveStore.getState().wallets.map((w) => (w.id === 'w1' ? { ...w, [mark]: true } : w)) });
    open();
    addOwner(O2);
    await review();
    gone('live-safe-password');
    expect(byId('live-safe-confirm')).toBeDisabled();
    tap('live-safe-arm');
    tap('live-safe-confirm');
    await waitFor(() => expect(onMade).toHaveBeenCalledWith(null));
    expect(fake.broadcast).toHaveLength(1);
  });

  it('has no tick when "ask to send" is off, and still says it cannot be undone', async () => {
    useLiveStore.setState({ requirePasswordToSend: false });
    open();
    addOwner(O2);
    await review();
    gone('live-safe-arm');
    gone('live-safe-password');
    expect(byId('live-newsafe-review')).toHaveTextContent('Making a shared wallet costs the network fee and cannot be undone.');
    tap('live-safe-confirm');
    await waitFor(() => expect(onMade).toHaveBeenCalledWith(null));
    expect(fake.broadcast).toHaveLength(1);
  });

  it('asks the tick for what making one is, not for a payment', async () => {
    open();
    addOwner(O2);
    await review();
    expect(byId('live-newsafe-review')).toHaveTextContent(/cannot be undone/);
    expect(byId('live-newsafe-review')).not.toHaveTextContent(/moves real money/);
  });

  it('goes back from the review to the form with the owners as they were', async () => {
    open();
    addOwner(PAYEE);
    await review();
    tap('live-safe-back');
    expect(all('live-newsafe-owner')).toHaveLength(2);
    expect(all('live-newsafe-owner')[1]).toHaveTextContent(PAYEE);
  });
});

describe('the review', () => {
  // The button that opens it is at the foot of the form: the review is another page, read from its top.
  it('stands at its top however far down the form was, and Back shows the form with everything as typed', async () => {
    open();
    type('live-newsafe-name', 'Family');
    addOwner(O2);
    addOwner(O3);
    tap('live-newsafe-sign-3');
    // An owner's address left in the box leaves nobody out, so it goes on to Review.
    type('live-newsafe-owner-address', O2.toLowerCase());
    const scrolled = () => document.querySelector('.app-content')!;
    scrolled().scrollTop = 400;
    await review();
    expect(scrolled().scrollTop).toBe(0);
    fireEvent.click(screen.getByText('Back', { selector: 'button' }));
    expect(byId('live-newsafe-name')).toHaveValue('Family');
    expect(all('live-newsafe-owner')).toHaveLength(3);
    expect(byId('live-newsafe-threshold')).toHaveTextContent('3 of 3 must sign');
    expect(byId('live-newsafe-owner-address')).toHaveValue(O2.toLowerCase());
  });

  it('says on Review that the network could not be reached, keeps the form as typed, and goes on once it is back', async () => {
    open();
    type('live-newsafe-name', 'Family');
    addOwner(O2);
    addOwner(O3);
    tap('live-newsafe-sign-3');
    fake.nodeDown = true;
    tap('live-newsafe-review-button');
    await waitFor(() => expect(byId('live-newsafe-error')).toBeInTheDocument());
    expect(byId('live-newsafe-error')).toHaveTextContent('Base could not be reached. Check your connection and try again.');
    expect(document.body.textContent).not.toContain('http');
    gone('live-newsafe-review');
    expect(byId('live-newsafe-name')).toHaveValue('Family');
    expect(all('live-newsafe-owner')).toHaveLength(3);
    expect(byId('live-newsafe-threshold')).toHaveTextContent('3 of 3 must sign');
    fake.nodeDown = false;
    await review();
    expect(byId('live-newsafe-review')).toHaveTextContent('3 of 3');
    gone('live-newsafe-error');
  });
});

/** From the press till its answer is on the screen, no Back and no tab leaves the review: what came of it would be told on a
 *  review that is gone. */
describe('a making that is out', () => {
  async function reviewed() {
    open();
    addOwner(O2);
    await review();
  }
  const stillThere = () => {
    expect(byId('live-newsafe-review')).toBeInTheDocument();
    expect(onBack).not.toHaveBeenCalled();
  };
  const backWorks = () => {
    expect(screen.getByText('Back', { selector: 'button' })).toBeEnabled();
    pressPhoneBack();
    gone('live-newsafe-review');
    expect(byId('live-newsafe-review-button')).toBeInTheDocument();
  };
  /** Press it, hold the node's answer back, and press every Back and tab there is. */
  async function pressAndLeave() {
    await reviewed();
    const answer = fake.hold('eth_sendRawTransaction');
    onTestFinished(answer.letGo);
    confirm();
    await waitFor(() => expect(answer.asked()).toBe(true));
    pressEveryBack();
    pressEveryTab();
    stillThere();
    expect(tabsFollowed()).toBe(0);
    return answer;
  }

  it('keeps its review whatever Back or tab is pressed, and then goes on to the list', async () => {
    (await pressAndLeave()).letGo();
    await waitFor(() => expect(onMade).toHaveBeenCalledWith(null));
  });

  it('keeps its review whatever Back or tab is pressed, tells a refusal there, and both work again', async () => {
    const answer = await pressAndLeave();
    fake.refuse = 'insufficient funds for gas';
    answer.letGo();
    await waitFor(() => expect(byId('live-newsafe-error')).toHaveTextContent(/insufficient funds/));
    pressEveryTab();
    expect(tabsFollowed()).toBe(4);
    backWorks();
  });

  it('is held already while the password is checked, and a wrong one is told, after which Back works again', async () => {
    const check = unanswered<boolean>();
    useLiveStore.setState({ verifyPassword: () => check.answer });
    await reviewed();
    confirm();
    pressEveryBack();
    stillThere();
    expect(byId('live-safe-confirm')).toBeDisabled();
    check.sent(false);
    await waitFor(() => expect(byId('live-safe-password-error')).toHaveTextContent('Incorrect password'));
    backWorks();
  });
});
