/**
 * @vitest-environment jsdom
 *
 * One shared wallet's screen, over its real store and engine, with a stand-in for the node and for Safe's service
 * (test/fakeSafe.ts): what a person sees and taps.
 */
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { secp256k1 } from '@noble/curves/secp256k1';
import { keccak_256 } from '@noble/hashes/sha3';
import { concatBytes, hexToBytes, utf8ToBytes } from '@noble/hashes/utils';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const signer = vi.hoisted(() => ({ key: null as Uint8Array | null, signedTyped: 0, signedTx: 0 }));
/** The phone's side of the alerts; none but in their own tests. */
const phone = vi.hoisted(() => ({ alerts: null as unknown }));
/** The code the scanner reads; with none it will not start. */
const camera = vi.hoisted(() => ({ scanned: '' }));

vi.mock('#platform-native', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  get nativeAlerts() {
    return phone.alerts;
  },
  nativeHaptic: () => {},
  nativeScanQr: async () => {
    if (camera.scanned) return camera.scanned;
    throw new Error('The scanner could not start.');
  },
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
    evmChainKey() {
      return 'base';
    }
    signTypedDataEvm(data: Parameters<typeof evm.signTypedData>[0]) {
      signer.signedTyped++;
      return { address: evm.privateKeyToEvmKey(signer.key!).address, signature: evm.signTypedData(data, signer.key!) };
    }
    signEvmTransaction(request: Parameters<typeof evm.signTx>[0]) {
      signer.signedTx++;
      return evm.signTx(request, signer.key!);
    }
    lock() {}
  }
  return { LiveWalletService, BroadcastGatedError };
});

import { phoneLanguage } from '../../../test/phoneLanguage';
import { LiveSharedWallet } from './LiveSharedWallet';
import { runCheck, type CheckState } from '../../../services/alerts/run';
import type { Watch, WatchAccount } from '../../../services/alerts/watch';
import { NavProvider } from '../LiveNav';
import { useLiveStore } from '../../../store/liveStore';
import { resetSafeFloorsForTests, useSafePayments } from '../../../store/safePayments';
import { resetEvmProvidersForTests } from '../../../store/evmBalances';
import { resetUnansweredEvmSendsForTests } from '../../../store/evmSend';
import { MemoryStorageAdapter, getStorage, setStorageForTests } from '../../../services/storage';
import { privateKeyToEvmKey } from '../../../services/chain/evm';
import { toChecksumAddress } from '../../../services/chain/evm/keys';
import { safePayment, safeRejection, safeTokenPayment, safeTxHash, ZERO_ADDRESS, type SafeTx } from '../../../services/chain/evm/safe';
import { writeSafeShare, readSafeShare } from '../../../services/chain/evm/safeShare';
import { selector } from '../../../services/chain/evm/erc20';
import { fakeSafe, signSafeTx, K1, K2, K3, O1, O2, O3, PAYEE, SAFE, STRANGER_KEY, USDC, type FakeSafe } from '../../../test/fakeSafe';
import { pressEveryBack, pressEveryTab, pressPhoneBack, unanswered } from '../../../test/pressBack';

/** The bottom tabs, and how often they were followed. */
const NAV = { tab: 'assets' as const, section: 'other' as const, openTab: vi.fn(), openSettings: vi.fn() };
const tabsFollowed = () => NAV.openTab.mock.calls.length + NAV.openSettings.mock.calls.length;

const ETH = 10n ** 18n;
let fake: FakeSafe;
/** A key that is no owner and no stranger's: another wallet of this phone. */
const PHONE_ONLY = new Uint8Array(32).fill(0x07);
const verifyPassword = vi.fn(async (pw: string) => pw === 'right');

function as(key: Uint8Array, name = 'Account 1') {
  signer.key = key;
  const address = privateKeyToEvmKey(key).address;
  useLiveStore.setState({
    address,
    activeWalletId: 'w1',
    wallets: [{ id: 'w1', name, address, network: 'evm:base', family: 'evm' }] as never,
  });
}

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
  fake = fakeSafe();
  vi.stubGlobal('fetch', fake.fetch);
  resetEvmProvidersForTests();
  resetUnansweredEvmSendsForTests();
  resetSafeFloorsForTests();
  // A send() a failed test never let go must not hold the next one's number.
  useSafePayments.setState({ underWay: {} });
  signer.signedTyped = 0;
  signer.signedTx = 0;
  verifyPassword.mockClear();
  NAV.openTab.mockClear();
  NAV.openSettings.mockClear();
  useLiveStore.setState({ addressBook: [], txs: [], requirePasswordToSend: true, verifyPassword });
  as(K1);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const pay = (nonce = 0n, to = PAYEE, amount = ETH / 10n) => safePayment(to, amount, nonce);
const byId = (id: string) => screen.getByTestId(id);
const gone = (id: string) => expect(screen.queryByTestId(id)).not.toBeInTheDocument();
const tap = (id: string) => fireEvent.click(byId(id));
const type = (id: string, value: string) => fireEvent.change(byId(id), { target: { value } });

async function open(onBack = vi.fn(), listed = false) {
  render(
    <NavProvider value={NAV}>
      <LiveSharedWallet chainKey="base" address={SAFE} name="Family" listed={listed} onBack={onBack} />
    </NavProvider>,
  );
  await waitFor(() => expect(useSafePayments.getState().loading).toBe(false));
  return onBack;
}

/** A finger drags down the page from `from`, far enough to refresh, and lets go. */
function pullDown(from: Element) {
  for (const [name, y] of [['touchstart', 100], ['touchmove', 300], ['touchend', 300]] as const) {
    const touch = new Event(name, { bubbles: true, cancelable: true });
    Object.defineProperty(touch, 'touches', { value: name === 'touchend' ? [] : [{ clientX: 100, clientY: y }] });
    act(() => void from.dispatchEvent(touch));
  }
}

/** The heading over the waiting payments. */
const heading = () => screen.getByText(/^Waiting/, { selector: '.section-label' }).textContent;

/** Open the screen and tap the waiting payment at `at`. */
async function openPayment(at = 0) {
  await open();
  fireEvent.click(screen.getAllByTestId('live-safe-waiting')[at]);
}

/** The confirm step's tick and password, then its button. */
function confirm(password = 'right') {
  tap('live-safe-arm');
  type('live-safe-password', password);
  tap('live-safe-confirm');
}

describe('the shared wallet', () => {
  it('shows what it holds, who the owners are, how many must sign and which account signs', async () => {
    await open();
    expect(screen.getByRole('heading', { name: 'Family' })).toBeInTheDocument();
    expect(byId('live-safe-card')).toHaveTextContent(SAFE);
    expect(byId('live-safe-card')).toHaveTextContent('Base');
    expect(byId('live-safe-card')).toHaveTextContent('2 of 3 owners must sign');
    // Said where the address is given out: elsewhere it is not this wallet.
    expect(byId('live-safe-card')).toHaveTextContent('Only on Base: the same address on another network is not this shared wallet, and money sent there can be lost.');
    expect(byId('live-safe-holds')).toHaveTextContent('1 ETH');
    expect(byId('live-safe-holds')).toHaveTextContent('5 USDC');
    expect(screen.getAllByTestId('live-safe-owner')).toHaveLength(3);
    expect(screen.getAllByTestId('live-safe-owner')[0]).toHaveTextContent('Account 1');
    expect(byId('live-safe-account')).toHaveTextContent(/Signing as Account 1.*an owner/);
    expect(byId('live-safe-new')).toBeEnabled();
  });

  /** The wallets of this phone: the signer's first, then others, each a name and a key. */
  const onPhone = (...of: [string, Uint8Array][]) =>
    useLiveStore.setState({
      wallets: of.map(([name, key], i) => ({ id: `w${i + 1}`, name, address: privateKeyToEvmKey(key).address, network: 'evm:base', family: 'evm' })) as never,
    });
  const shortOf = (key: Uint8Array) => {
    const { address } = privateKeyToEvmKey(key);
    return `${address.slice(0, 6)}…${address.slice(-4)}`;
  };

  it('says which of two accounts of one name is the owner to switch to', async () => {
    as(STRANGER_KEY, 'Other');
    onPhone(['Other', STRANGER_KEY], ['Savings', K1], ['Savings', PHONE_ONLY]);
    await open();
    expect(byId('live-safe-account')).toHaveTextContent(`Your account Savings (${shortOf(K1)}) is an owner`);
    cleanup();
    onPhone(['Other', STRANGER_KEY], ['Savings', K1]);
    await open();
    expect(byId('live-safe-account')).toHaveTextContent('Your account Savings is an owner');
  });

  it('says which of two accounts of one name pays the fee', async () => {
    onPhone(['Savings', K1], ['Savings', PHONE_ONLY]);
    fake.wait(pay(), [K2]);
    await openPayment();
    tap('live-safe-send');
    await waitFor(() => expect(byId('live-safe-review')).toBeInTheDocument());
    expect(byId('live-safe-review')).toHaveTextContent(`You pay the network fee from Savings (${shortOf(K1)}), not the shared wallet`);
  });

  it('lets an account that is not an owner see everything and sign nothing, and says why', async () => {
    as(STRANGER_KEY, 'Other');
    fake.wait(pay(), [K2]);
    await open();
    expect(byId('live-safe-account')).toHaveTextContent(/Other.*not one of the owners.*cannot sign/);
    gone('live-safe-new');
    tap('live-safe-waiting');
    expect(byId('live-safe-payment')).toHaveTextContent(PAYEE);
    gone('live-safe-sign');
    // Nor to send it: with one signature of two, its own would count for nothing.
    gone('live-safe-send');
    gone('live-safe-reject');
    expect(byId('live-safe-why')).toHaveTextContent(/not an owner/);
  });

  it('says at the top that a module, a guard or a foreign helper is on it', async () => {
    fake.modules = [O3];
    fake.guard = PAYEE;
    fake.handler = O2;
    await open();
    const warnings = byId('live-safe-warnings');
    expect(warnings).toHaveTextContent(`without any signature`);
    expect(warnings).toHaveTextContent(O3);
    expect(warnings).toHaveTextContent(/block any payment/);
    expect(warnings).toHaveTextContent(/sign for this shared wallet on its own/);
  });

  it('asks Safe again only when tapped', async () => {
    await open();
    expect(fake.service).toHaveLength(1);
    tap('live-safe-refresh');
    await waitFor(() => expect(fake.service).toHaveLength(2));
  });

  // The page as it is first opened draws "Reading the shared wallet" before there is anything to show.
  it('is pulled down to ask again on a phone, on the page as it is first opened', async () => {
    vi.stubGlobal('__NATIVE__', true);
    await open();
    expect(fake.service).toHaveLength(1);
    pullDown(byId('live-safe-card'));
    await waitFor(() => expect(fake.service).toHaveLength(2));
  });

  it('opens each of its pages at the top, however far down the one before was, and is still pulled down to ask again', async () => {
    vi.stubGlobal('__NATIVE__', true);
    fake.wait(pay(), [K2]);
    await open();
    const scrolled = () => document.querySelector('.app-content')!;
    /** Scrolled down, `id` is tapped: the page it leads to, known by `there`. */
    const goOn = async (id: string, there: string) => {
      scrolled().scrollTop = 400;
      tap(id);
      await waitFor(() => byId(there));
      expect(scrolled().scrollTop).toBe(0);
    };
    await goOn('live-safe-waiting', 'live-safe-payment');
    await goOn('live-safe-sign', 'live-safe-review');
    tap('live-safe-back');
    await goOn('live-safe-send', 'live-safe-review');
    tap('live-safe-back');
    tap('live-safe-back');
    await goOn('live-safe-new', 'live-safe-to');
    tap('live-safe-back');
    await goOn('live-safe-take', 'live-safe-take-text');
    tap('live-safe-back');
    const asked = fake.service.length;
    pullDown(byId('live-safe-card'));
    await waitFor(() => expect(fake.service).toHaveLength(asked + 1));
  });

  it('says when the service does not answer and leaves the text way open', async () => {
    fake.down = 429;
    await open();
    expect(byId('live-safe-service')).toHaveTextContent(/no more requests.*may be missing here.*text or QR code/);
    expect(byId('live-safe-take')).toBeEnabled();
  });

  it('says with the service down that the others’ payments may be missing and how to get one, never that nothing waits', async () => {
    fake.down = 503;
    await open();
    expect(byId('live-safe-service').textContent).toBe(
      'Safe\'s service did not answer. Payments the other owners made may be missing here. To get one, ask them for its text or QR code, and add it with "Add a payment from text or QR".',
    );
    expect(screen.queryByText('Nothing is waiting to be signed.')).not.toBeInTheDocument();
    // Nor how many wait: the heading gives no number.
    expect(heading()).toBe('Waiting');
    // Once the service answers, with nothing on its list, that is known and said.
    fake.down = null;
    tap('live-safe-refresh');
    await waitFor(() => expect(screen.getByText('Nothing is waiting to be signed.')).toBeInTheDocument());
    expect(heading()).toBe('Waiting (0)');
    gone('live-safe-service');
  });

  it('says neither that nothing waits nor that none do when a row of the service could not be read', async () => {
    fake.rows.push({ nonce: 'x' });
    await open();
    expect(byId('live-safe-service')).toHaveTextContent(/1 waiting payment.*could not be read/);
    expect(screen.queryByText('Nothing is waiting to be signed.')).not.toBeInTheDocument();
    expect(heading()).toBe('Waiting');
  });

  it('says when rows were left out or could not be checked', async () => {
    fake.wait(pay(), [K2], { extra: [signSafeTx(8453, SAFE, pay(), STRANGER_KEY)], safeTxHash: `0x${'ab'.repeat(32)}` });
    fake.rows.push({ nonce: 'x' });
    await open();
    expect(byId('live-safe-service')).toHaveTextContent(/1 waiting payment.*could not be read/);
    // Those that are shown are still counted.
    expect(heading()).toBe('Waiting (1)');
    tap('live-safe-waiting');
    expect(byId('live-safe-payment')).toHaveTextContent('1 signature does not match any owner and is not counted.');
    expect(byId('live-safe-payment')).toHaveTextContent(/different fingerprint/);
  });

  /** A contract owner's signature as Safe's service writes it (v 0, then its own bytes): good, and not to be read here. */
  const byContract = (owner: string) =>
    `0x${owner.slice(2).toLowerCase().padStart(64, '0')}${'41'.padStart(64, '0')}00${'20'.padStart(64, '0')}${'ab'.repeat(32)}`;

  it('says of a contract owner’s signature that it could not be checked, never that it is no owner’s', async () => {
    fake.wait(pay(), [K2], { extra: [byContract(O3)] });
    await openPayment();
    expect(byId('live-safe-payment')).toHaveTextContent('1 signature could not be checked on this phone and is not counted.');
    expect(byId('live-safe-payment')).not.toHaveTextContent(/match any owner/);
  });

  it('says both, each with its own number, of some that cannot be checked and one that is no owner’s', async () => {
    fake.wait(pay(), [K2], { extra: [byContract(O3), byContract(O1), signSafeTx(8453, SAFE, pay(), STRANGER_KEY)] });
    await openPayment();
    expect(byId('live-safe-payment')).toHaveTextContent('2 signatures could not be checked on this phone and are not counted.');
    expect(byId('live-safe-payment')).toHaveTextContent('1 signature does not match any owner and is not counted.');
  });

  it('says so of two signatures that are no owner’s', async () => {
    fake.wait(pay(), [K2], { extra: [signSafeTx(8453, SAFE, pay(), STRANGER_KEY), signSafeTx(8453, SAFE, pay(1n), K3)] });
    await openPayment();
    expect(byId('live-safe-payment')).toHaveTextContent('2 signatures do not match any owner and are not counted.');
  });
});

describe('a waiting payment', () => {
  it('says what it does, to whom, how much, who has signed and who has not', async () => {
    fake.wait(pay(), [K2]);
    await open();
    expect(byId('live-safe-waiting')).toHaveTextContent('Send 0.1 ETH');
    expect(byId('live-safe-waiting')).toHaveTextContent('Needs 2 signatures, has 1');
    tap('live-safe-waiting');
    expect(byId('live-safe-payment')).toHaveTextContent(PAYEE);
    expect(byId('live-safe-payment')).toHaveTextContent('0.1 ETH');
    const rows = screen.getAllByTestId('live-safe-signer').map((r) => r.textContent);
    expect(rows[0]).toMatch(/Account 1.*Not yet/);
    expect(rows[1]).toMatch(/Signed/);
    expect(rows[2]).toMatch(/Not yet/);
  });

  it('offers to sign and send at once when that is enough, and says who still has to sign', async () => {
    fake.wait(pay(), [K2]);
    await openPayment();
    expect(byId('live-safe-send')).toHaveTextContent('Sign and send');
    expect(byId('live-safe-sign')).toHaveTextContent('Sign only');
    cleanup();
    fake.rows.length = 0;
    fake.wait(pay(), [K1]);
    await openPayment();
    gone('live-safe-send');
    gone('live-safe-sign');
    expect(byId('live-safe-payment')).toHaveTextContent('You have signed. 1 more owner has to sign.');
  });

  it('keeps how one payment ended off the next one', async () => {
    fake.wait(pay(1n, O3), [K2]);
    // Last, as the stand-in's receipt names the payment last put on it.
    fake.wait(pay(), [K2]);
    fake.receipt = 'success';
    await openPayment();
    tap('live-safe-send');
    await waitFor(() => expect(byId('live-safe-review')).toBeInTheDocument());
    confirm();
    await waitFor(() => expect(byId('live-safe-sent')).toHaveTextContent('Paid'));
    tap('live-safe-back');
    tap('live-safe-waiting');
    expect(byId('live-safe-payment')).toBeInTheDocument();
    gone('live-safe-sent');
  });

  it('asks the password to sign, as a send does', async () => {
    fake.wait(pay(), [K2]);
    await openPayment();
    tap('live-safe-sign');
    expect(byId('live-safe-review')).toHaveTextContent(PAYEE);
    expect(byId('live-safe-review')).toHaveTextContent('0.1 ETH');
    expect(byId('live-safe-review')).toHaveTextContent(/Signing as.*Account 1/);
    expect(byId('live-safe-confirm')).toBeDisabled();
    confirm('wrong');
    await waitFor(() => expect(byId('live-safe-password-error')).toBeInTheDocument());
    expect(signer.signedTyped).toBe(0);
    type('live-safe-password', 'right');
    tap('live-safe-confirm');
    await waitFor(() => expect(byId('live-safe-notice')).toHaveTextContent(/Signed/));
    expect(signer.signedTyped).toBe(1);
    expect(screen.getAllByTestId('live-safe-signer')[0]).toHaveTextContent('Signed');
  });

  it('draws it again instead of signing when the shared wallet changed', async () => {
    fake.wait(pay(), [K2]);
    await openPayment();
    tap('live-safe-sign');
    fake.threshold = 3;
    confirm();
    await waitFor(() => expect(byId('live-safe-notice')).toHaveTextContent(/changed/));
    expect(signer.signedTyped).toBe(0);
    gone('live-safe-review');
    expect(byId('live-safe-payment')).toHaveTextContent('Needs 3 signatures, has 1');
  });

  it('shows one it cannot sign for what it is, with no Sign button and why', async () => {
    const addOwner: SafeTx = { ...pay(), to: SAFE, value: 0n, data: `0x0d582f13${'00'.repeat(12)}${PAYEE.slice(2)}${'0'.repeat(63)}1` };
    fake.wait(addOwner, [K2]);
    await openPayment();
    expect(byId('live-safe-payment')).toHaveTextContent('Add an owner');
    expect(byId('live-safe-why')).toHaveTextContent(/cannot be signed here/);
    gone('live-safe-sign');
    gone('live-safe-send');
    expect(byId('live-safe-reject')).toBeInTheDocument();
  });

  it('shows an unknown token by its address, never a name', async () => {
    fake.wait(safeTokenPayment(O3, PAYEE, 2_500_000n, 0n), [K2]);
    await openPayment();
    expect(byId('live-safe-payment')).toHaveTextContent(`Send 2.5 of token ${O3}`);
  });

  /** An ERC-20 approve of `amount` for the payee. */
  const approve = (amount: bigint) => `0x095ea7b3${PAYEE.slice(2).padStart(64, '0')}${amount.toString(16).padStart(64, '0')}`;

  it.each<[string, Partial<SafeTx>, string]>([
    ['runs another contract’s code', { to: O3, operation: 1 }, 'It could take everything the shared wallet holds, and this app cannot show what it does, so it cannot be signed here.'],
    ['pays a fee out of the shared wallet', { gasPrice: 1n }, 'It pays whoever sends it from the shared wallet, on top of what it shows, so it cannot be signed here.'],
    ['lets an address spend', { to: USDC, value: 0n, data: approve(5_000_000n) }, 'Allowances cannot be signed here.'],
    ['calls a contract', { data: '0x12345678' }, 'This app cannot show what this call does, so it cannot be signed here.'],
  ])('says why one that %s cannot be signed here', async (_what, differs, words) => {
    fake.wait({ ...pay(), ...differs }, [K2]);
    await openPayment();
    expect(byId('live-safe-why').textContent).toBe(words);
    gone('live-safe-sign');
    gone('live-safe-send');
  });

  it('offers neither a signature nor a sending for a shared wallet of a version it does not know', async () => {
    fake.singleton = O3;
    fake.wait(pay(), [K2]);
    await openPayment();
    expect(byId('live-safe-payment')).toHaveTextContent('Needs 2 signatures, has 1');
    gone('live-safe-sign');
    gone('live-safe-send');
  });

  it('says of a version it does not know that it may not show all that can spend from it', async () => {
    fake.singleton = O3;
    await open();
    expect(byId('live-safe-warnings')).toHaveTextContent(
      'This app cannot sign or send for this version of shared wallet (1.5.0). You can look, but it may not show everything that can spend from it.',
    );
  });

  it('offers no sending ahead of its number, though enough have signed', async () => {
    fake.wait(pay(1n), [K2, K3]);
    await openPayment();
    expect(byId('live-safe-payment')).toHaveTextContent('after the payments before it (next is number 0)');
    expect(byId('live-safe-sign')).toBeInTheDocument();
    gone('live-safe-send');
  });

  it.each([
    ['coin', pay(0n, PAYEE, 2n * ETH)],
    ['token', safeTokenPayment(USDC, PAYEE, 6_000_000n, 0n)],
  ])('says so when the shared wallet holds less of the %s than this now', async (_what, tx) => {
    fake.wait(tx, [K2]);
    await openPayment();
    expect(byId('live-safe-payment')).toHaveTextContent('The shared wallet holds less than this now.');
  });

  it('offers no rejection of a rejection', async () => {
    fake.wait(safeRejection(SAFE, 0n), [K2]);
    await openPayment();
    expect(screen.getByRole('heading', { name: 'Rejection of number 0' })).toBeInTheDocument();
    expect(byId('live-safe-sign')).toBeInTheDocument();
    gone('live-safe-reject');
  });

  it('does not offer to reject again what this account has rejected', async () => {
    fake.wait(pay(), [K2]);
    fake.wait(safeRejection(SAFE, 0n), [K1]);
    await openPayment();
    expect(screen.getByRole('heading', { name: 'Payment number 0' })).toBeInTheDocument();
    expect(byId('live-safe-sign')).toBeInTheDocument();
    gone('live-safe-reject');
  });

  it('offers no signature for a payment to the zero address', async () => {
    fake.wait(pay(0n, ZERO_ADDRESS), [K2]);
    await openPayment();
    expect(byId('live-safe-payment')).toHaveTextContent(/zero address/);
    gone('live-safe-sign');
    gone('live-safe-send');
  });

  it('warns about an address that only looks like one of yours', async () => {
    const lookalike = `${O1.slice(0, 6)}${'0'.repeat(32)}${O1.slice(-4)}`.toLowerCase();
    fake.wait(pay(0n, lookalike), [K2]);
    await openPayment();
    expect(byId('live-send-lookalike')).toBeInTheDocument();
  });

  it('warns about a look-alike of an address the person has paid, whatever a planted row says of it', async () => {
    const planted = `${PAYEE.slice(0, 6)}${'0'.repeat(32)}${PAYEE.slice(-4)}`.toLowerCase();
    const sent = { txid: '0x01', asset: 'USDC', contractAddress: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', direction: 'out', amount: 40, feeEvr: 0.00001, status: 'confirmed', timestamp: 1, counterparty: PAYEE } as const;
    useLiveStore.setState({ txs: [{ ...sent, txid: '0x02', amount: 0, feeEvr: 0, counterparty: planted }, sent] });
    fake.wait(pay(0n, planted), [K2]);
    await openPayment();
    expect(byId('live-send-lookalike')).toHaveTextContent(`(${PAYEE.slice(0, 6)}…${PAYEE.slice(-4)})`);
    expect(byId('live-send-first-time')).toBeInTheDocument();
  });

  it('says that two payments with one number cannot both happen, on both', async () => {
    fake.wait(pay(), [K2]);
    fake.wait(pay(0n, O3), [K2]);
    await openPayment(0);
    expect(byId('live-safe-payment')).toHaveTextContent(/Only one of them can happen/);
    tap('live-safe-back');
    fireEvent.click(screen.getAllByTestId('live-safe-waiting')[1]);
    expect(byId('live-safe-payment')).toHaveTextContent(/Only one of them can happen/);
  });

  it('rejects with as many signatures as a payment and a fee, using up its number, and says so first', async () => {
    fake.wait(pay(), [K2]);
    await openPayment();
    tap('live-safe-reject');
    expect(byId('live-safe-review')).toHaveTextContent(/2 signatures, like a payment/);
    expect(byId('live-safe-review')).toHaveTextContent(/network fee/);
    expect(byId('live-safe-review')).toHaveTextContent(/uses up number 0/);
    confirm();
    await waitFor(() => expect(byId('live-safe-notice')).toHaveTextContent(/Signed/));
    expect(screen.getByRole('heading', { name: 'Rejection of number 0' })).toBeInTheDocument();
  });

  it('passes a payment on as text and a QR code', async () => {
    fake.wait(pay(), [K2]);
    await openPayment();
    tap('live-safe-share');
    const text = byId('live-safe-share-text').textContent!;
    expect(readSafeShare(text, { chainKey: 'base', safe: SAFE })).toMatchObject({ ok: true, signatures: [signSafeTx(8453, SAFE, pay(), K2)] });
    await waitFor(() => expect(byId('qr-code')).toBeInTheDocument());
    // In the box every QR code of the wallet stands in: white round it, in the middle of its card.
    expect(byId('qr-code').parentElement).toHaveClass('qr-card');
    // The line over it stands off the box as the other lines of the card stand off each other.
    expect(screen.getByText(/^Another owner opens this shared wallet/)).toHaveStyle({ marginBottom: '10px' });
  });

  it('passes on no payment that no owner has signed, as its text would be refused at the other end', async () => {
    fake.wait(pay(), []);
    await openPayment();
    gone('live-safe-share');
    tap('live-safe-sign');
    confirm();
    await waitFor(() => expect(byId('live-safe-share')).toBeInTheDocument());
  });

  it('keeps one message, not two, when putting it on Safe’s list fails', async () => {
    fake.down = 503;
    await open();
    tap('live-safe-take');
    type('live-safe-take-text', writeSafeShare('base', SAFE, pay(), [signSafeTx(8453, SAFE, pay(), K2)]));
    tap('live-safe-take-add');
    await waitFor(() => expect(byId('live-safe-payment')).toHaveTextContent('Needs 2 signatures, has 1'));
    tap('live-safe-sign');
    confirm();
    await waitFor(() => expect(byId('live-safe-notice')).toHaveTextContent(/Signed, and kept on this phone\..*did not answer/));
    tap('live-safe-post');
    await waitFor(() => expect(byId('live-safe-error')).toHaveTextContent(/did not answer/));
    gone('live-safe-notice');
  });

  it('leaves a gap between the words at the top and the first field, and between that field and a refusal', async () => {
    await open();
    tap('live-safe-take');
    expect(screen.getByText(/^Paste the text another owner sent you/)).toHaveStyle({ marginBottom: '14px' });
    type('live-safe-take-text', 'nonsense');
    tap('live-safe-take-add');
    await waitFor(() => expect(byId('live-safe-take-error').parentElement).toHaveStyle({ marginTop: '12px' }));
  });

  it('takes one in from text', async () => {
    fake.down = 500;
    await open();
    tap('live-safe-take');
    type('live-safe-take-text', 'nonsense');
    tap('live-safe-take-add');
    await waitFor(() => expect(byId('live-safe-take-error')).toHaveTextContent(/not a shared wallet payment/));
    type('live-safe-take-text', writeSafeShare('base', SAFE, pay(), [signSafeTx(8453, SAFE, pay(), K2)]));
    tap('live-safe-take-add');
    await waitFor(() => expect(byId('live-safe-payment')).toHaveTextContent('Needs 2 signatures, has 1'));
  });
});

describe('a payment being taken in', () => {
  it.each<[string, () => void, object]>([
    ['is added', () => {}, { ok: true, note: null }],
    ['is added and cannot be read again', () => (fake.nodeDown = true), { ok: true, stale: true }],
  ])('shows it is busy, and once left moves nobody and says nothing when it %s', async (_, meanwhile, answer) => {
    const real = useSafePayments.getState().take;
    const taking = vi.fn(real);
    useSafePayments.setState({ take: taking });
    onTestFinished(() => useSafePayments.setState({ take: real }));
    await open();
    tap('live-safe-take');
    type('live-safe-take-text', writeSafeShare('base', SAFE, pay(), [signSafeTx(8453, SAFE, pay(), K2)]));
    // What it holds is read again once the payment is kept.
    const balance = fake.hold('eth_getBalance');
    onTestFinished(balance.letGo);
    tap('live-safe-take-add');
    await waitFor(() => expect(balance.asked()).toBe(true));
    expect(byId('live-safe-take-add')).toBeDisabled();
    expect(byId('live-safe-take-add').querySelector('.spinner')).not.toBeNull();
    pressPhoneBack();
    tap('live-safe-new');
    meanwhile();
    balance.letGo();
    await act(async () => expect(await taking.mock.results[0].value).toMatchObject(answer));
    expect(byId('live-safe-to')).toBeInTheDocument();
    gone('live-safe-notice');
  });
});

/** The last thing read before a signature or a sending: each rule here is looked for on that step itself. */
describe.each([
  { step: 'sign', button: 'live-safe-sign', heading: 'Check and sign' },
  { step: 'send', button: 'live-safe-send', heading: 'Check and send' },
])('the step before a $step', ({ button, heading }) => {
  /** Put `tx`, signed by one other owner, on the list and go on to the confirm step. */
  async function review(tx: SafeTx) {
    fake.wait(tx, [K2]);
    await openPayment();
    tap(button);
    await waitFor(() => expect(screen.getByRole('heading', { name: heading })).toBeInTheDocument());
  }
  /** What the step says in its row `label`; null when it has no such row. */
  const row = (label: string) =>
    within(byId('live-safe-review')).queryByText(label, { selector: '.sum-key' })?.nextElementSibling?.textContent ?? null;

  it('warns of an address that only looks like one of yours', async () => {
    await review(pay(0n, `${O1.slice(0, 6)}${'0'.repeat(32)}${O1.slice(-4)}`.toLowerCase()));
    expect(within(byId('live-safe-review')).getByTestId('live-send-lookalike')).toBeInTheDocument();
  });

  it('shows the whole address that is paid', async () => {
    await review(pay());
    expect(row('To')).toBe(PAYEE);
  });

  it('shows which token is paid, by its address', async () => {
    await review(safeTokenPayment(USDC, PAYEE, 2_500_000n, 0n));
    expect(row('What')).toBe('Send 2.5 USDC');
    expect(row('Token')).toBe(USDC);
  });

  it('counts a token whose decimals are not known in units, never as if it had 18', async () => {
    fake.bareToken = O3;
    await review(safeTokenPayment(O3, PAYEE, 2_500_000n, 0n));
    expect(row('What')).toBe(`Send 2500000 units of token ${O3}`);
  });
});

describe('paying out of it', () => {
  async function form() {
    await open();
    tap('live-safe-new');
  }

  it("shows the recipient's address whole in its box, wrapped in two rows", async () => {
    await form();
    const box = byId('live-safe-to') as HTMLTextAreaElement;
    expect(box.tagName).toBe('TEXTAREA');
    expect(box.rows).toBe(2);
    expect(box).toHaveClass('mono');
    expect(box).toHaveStyle({ wordBreak: 'break-all' });
  });

  it('refuses the zero address and the shared wallet itself', async () => {
    await form();
    type('live-safe-amount', '0.1');
    type('live-safe-to', ZERO_ADDRESS);
    tap('live-safe-review-button');
    expect(screen.getByText(/zero address/)).toBeInTheDocument();
    type('live-safe-to', SAFE);
    tap('live-safe-review-button');
    expect(screen.getByText(/this shared wallet itself/)).toBeInTheDocument();
    gone('live-safe-review');
  });

  it('refuses an address whose capital letters do not add up, for the coin as for a token', async () => {
    // One letter of a good address in the other case: a typo, as the wallet's own send reads it.
    const at = [...O2].findIndex((c, i) => i > 1 && /[a-f]/i.test(c));
    const typo = `${O2.slice(0, at)}${O2[at] === O2[at].toLowerCase() ? O2[at].toUpperCase() : O2[at].toLowerCase()}${O2.slice(at + 1)}`;
    await form();
    for (const asset of [0, 1]) {
      tap(`live-safe-asset-${asset}`);
      type('live-safe-to', typo);
      type('live-safe-amount', '0.1');
      tap('live-safe-review-button');
      expect(screen.getByText(/has a typo/)).toBeInTheDocument();
      gone('live-safe-review');
    }
  });

  it('takes nothing as no amount', async () => {
    await form();
    type('live-safe-to', PAYEE);
    type('live-safe-amount', '0.0');
    tap('live-safe-review-button');
    expect(screen.getByText('Enter an amount.')).toBeInTheDocument();
    gone('live-safe-review');
  });

  it('offers no payment in a token whose decimals are not known, as no amount of it can be typed', async () => {
    fake.bareToken = O3;
    fake.wait(safeTokenPayment(O3, PAYEE, 1n, 0n), [K2]);
    await open();
    // The wallet holds it, so it is listed.
    expect(byId('live-safe-holds')).toHaveTextContent(`units of token ${O3}`);
    tap('live-safe-new');
    expect(screen.getAllByTestId(/^live-safe-asset-/).map((chip) => chip.textContent)).toEqual(['ETH', 'USDC']);
  });

  it('refuses more than it holds', async () => {
    await form();
    type('live-safe-to', PAYEE);
    type('live-safe-amount', '2');
    tap('live-safe-review-button');
    expect(screen.getByText(/does not hold that much/)).toBeInTheDocument();
    gone('live-safe-review');
  });

  const under = (id: string) => byId(id).closest('.field')?.querySelector('.error')?.textContent ?? '';
  /** The form filled and Review pressed. */
  const press = (to: string, amount: string) => {
    type('live-safe-to', to);
    type('live-safe-amount', amount);
    tap('live-safe-review-button');
  };
  const NOT_AN_ADDRESS = 'Enter an address: 0x followed by 40 letters and numbers.';
  const TOO_MUCH = 'The shared wallet does not hold that much.';

  it('a change of the recipient takes its red words: typed or pasted, a picked account, a contact and a scan', async () => {
    useLiveStore.setState({ addressBook: [{ label: 'Exchange', address: PAYEE }] });
    camera.scanned = PAYEE;
    onTestFinished(() => void (camera.scanned = ''));
    vi.stubGlobal('__NATIVE__', true);
    await form();
    for (const change of [
      () => type('live-safe-to', '0x12'),
      () => tap('live-safe-wallet-0'),
      () => type('live-safe-contacts', PAYEE),
      () => tap('live-safe-scan'),
    ]) {
      press('abc', '0.1');
      expect(under('live-safe-to')).toBe(NOT_AN_ADDRESS);
      await act(async () => void change());
      expect(under('live-safe-to')).toBe('');
      expect(byId('live-safe-to')).toHaveAttribute('aria-invalid', 'false');
    }
  });

  it('a change of Amount takes its red words: typed, Max and another asset, which empties it', async () => {
    await form();
    for (const change of [
      () => type('live-safe-amount', '0.5'),
      () => tap('live-safe-max'),
      () => tap('live-safe-asset-1'),
    ]) {
      press(PAYEE, '9999');
      expect(under('live-safe-amount')).toBe(TOO_MUCH);
      change();
      expect(under('live-safe-amount')).toBe('');
      expect(byId('live-safe-amount')).toHaveAttribute('aria-invalid', 'false');
    }
  });

  it("a change of one box leaves the other box's words", async () => {
    vi.stubGlobal('__NATIVE__', true);
    await form();
    press(PAYEE, '9999');
    type('live-safe-to', 'abc');
    expect(under('live-safe-amount')).toBe(TOO_MUCH);
    await act(async () => void tap('live-safe-scan'));
    type('live-safe-amount', '0.1');
    expect(under('live-safe-to')).toBe('The scanner could not start.');
  });

  it('makes a token payment from what the form shows, and it then waits', async () => {
    await form();
    tap('live-safe-asset-1');
    type('live-safe-to', PAYEE);
    tap('live-safe-max');
    tap('live-safe-review-button');
    expect(byId('live-safe-review')).toHaveTextContent('Send 5 USDC');
    expect(byId('live-safe-review')).toHaveTextContent(PAYEE);
    confirm();
    await waitFor(() => expect(byId('live-safe-payment')).toHaveTextContent('Needs 2 signatures, has 1'));
    expect(fake.posted).toHaveLength(1);
    expect(byId('live-safe-payment')).toHaveTextContent('Send 5 USDC');
  });

  const chips = () => screen.getAllByTestId(/^live-safe-asset-/);
  const row = () => chips().map((chip) => chip.textContent);
  const value = (id: string) => (byId(id) as HTMLInputElement).value;
  /** The asset picked, the address and the amount, as the form shows them. */
  const typed = () => [
    chips().find((chip) => chip.getAttribute('aria-pressed') === 'true')?.textContent,
    value('live-safe-to'),
    value('live-safe-amount'),
  ];

  /** The form filled in with the asset at `at` in the row, and reviewed. */
  async function reviewed(at: number, amount: string) {
    await form();
    tap(`live-safe-asset-${at}`);
    type('live-safe-to', PAYEE);
    type('live-safe-amount', amount);
    tap('live-safe-review-button');
  }

  /** Signed after the owners changed what must sign: the review is sent back. */
  async function sentBack() {
    fake.threshold = 3;
    confirm();
    await waitFor(() => expect(byId('live-safe-notice')).toHaveTextContent('Something changed since this was drawn.'));
    expect(signer.signedTyped).toBe(0);
  }

  it('reads a comma as the decimal point on a phone that writes decimals with one', async () => {
    phoneLanguage('de-DE');
    await reviewed(1, '2,5');
    expect(byId('live-safe-review')).toHaveTextContent('Send 2.5 USDC');
  });

  it('refuses it under the amount on one that writes them with a point', async () => {
    phoneLanguage('en-US');
    await reviewed(1, '2,5');
    expect(byId('live-safe-amount').closest('.field')!.querySelector('.error')).toHaveTextContent(
      'Enter a valid amount, digits and one decimal point only.',
    );
  });

  // Filled in as it was, it asks to be signed again: the words must not read as "try again".
  it('says above the form that the number was used, when it was used between Review and Sign', async () => {
    fake.nonce = 7n;
    await reviewed(1, '2.5');
    fake.nonce = 8n;
    confirm();
    await waitFor(() =>
      expect(byId('live-safe-notice')).toHaveTextContent(
        'Number 7 was used in the meantime: the payment may already have been made. Check what the shared wallet holds before paying again.',
      ),
    );
    expect(typed()).toEqual(['USDC', PAYEE, '2.5']);
    expect(byId('live-safe-notice').compareDocumentPosition(byId('live-safe-to'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(signer.signedTyped).toBe(0);
  });

  it('keeps what was typed through Back from the review, and starts empty from the wallet page', async () => {
    await reviewed(1, '2.5');
    tap('live-safe-back');
    expect(typed()).toEqual(['USDC', PAYEE, '2.5']);
    tap('live-safe-back');
    tap('live-safe-new');
    expect(typed()).toEqual(['ETH', '', '']);
  });

  it('keeps what was typed when the review is sent back, the asset by its token though its place has changed', async () => {
    fake.heldOf['0xd0a5bff2789230b0fb1bd989fc7ce7084c947e17'] = 3n * ETH;
    await reviewed(2, '1.5');
    fake.heldOf[USDC.toLowerCase()] = 0n;
    await sentBack();
    expect(row()).toEqual(['ETH', 'SATORI']);
    expect(typed()).toEqual(['SATORI', PAYEE, '1.5']);
  });

  it('keeps the asset picked when none of it is held any more: its amount is never taken for another asset', async () => {
    await reviewed(1, '0.5');
    fake.tokenBalance = 0n;
    await sentBack();
    expect(typed()).toEqual(['USDC', PAYEE, '0.5']);
    expect(screen.getByText(/^In the shared wallet:/)).toHaveTextContent('In the shared wallet: 0 USDC');
    tap('live-safe-review-button');
    expect(screen.getByText(/does not hold that much/)).toBeInTheDocument();
    gone('live-safe-review');
  });

  /** What the one signed payment this phone keeps would do. */
  async function signedPayment() {
    const [row] = (await getStorage().get<Array<{ share: string }>>(`safePayments:base:${SAFE.toLowerCase()}`))!;
    const read = readSafeShare(row.share, { chainKey: 'base', safe: SAFE });
    if (!read.ok) throw new Error(read.message);
    return read.tx;
  }

  it('takes no amount from one asset to another after Back, and signs each in its own decimals', async () => {
    await reviewed(1, '2.5');
    tap('live-safe-back');
    tap('live-safe-asset-0');
    expect(typed()).toEqual(['ETH', PAYEE, '']);
    type('live-safe-amount', '0.001');
    tap('live-safe-review-button');
    expect(byId('live-safe-review')).toHaveTextContent('Send 0.001 ETH');
    tap('live-safe-back');
    tap('live-safe-asset-1');
    expect(typed()).toEqual(['USDC', PAYEE, '']);
    type('live-safe-amount', '2.5');
    tap('live-safe-review-button');
    confirm();
    await waitFor(() => expect(signer.signedTyped).toBe(1));
    await waitFor(() => expect(byId('live-safe-payment')).toBeInTheDocument());
    expect(await signedPayment()).toEqual(safeTokenPayment(USDC, PAYEE, 2_500_000n, 0n));
  });

  it('refuses an amount typed before the balance shrank under it', async () => {
    await reviewed(1, '4');
    fake.tokenBalance = 3_000_000n;
    await sentBack();
    expect(typed()).toEqual(['USDC', PAYEE, '4']);
    tap('live-safe-review-button');
    expect(screen.getByText(/does not hold that much/)).toBeInTheDocument();
    gone('live-safe-review');
  });

  it('keeps what was typed for a token that a later read writes in other capitals', async () => {
    // Not one the network lists: the wallet's own list says how it is written.
    const token = toChecksumAddress(`0x${'ab'.repeat(20)}`);
    const listed = (address: string) => getStorage().set('evmTokens:w1:base', [{ address, symbol: 'MINE', decimals: 6 }]);
    await listed(token);
    fake.heldOf[token.toLowerCase()] = 5_000_000n;
    await reviewed(2, '1.5');
    await listed(token.toLowerCase());
    await sentBack();
    expect(row()).toEqual(['ETH', 'USDC', 'MINE']);
    expect(typed()).toEqual(['MINE', PAYEE, '1.5']);
    tap('live-safe-review-button');
    expect(byId('live-safe-review')).toHaveTextContent('Send 1.5 MINE');
  });
});

describe('sending', () => {
  it('cannot be confirmed by an account that cannot pay the fee', async () => {
    fake.accountBalance = 0n;
    fake.wait(pay(), [K2]);
    await openPayment();
    tap('live-safe-send');
    await waitFor(() => expect(byId('live-safe-review')).toHaveTextContent(/Not enough ETH/));
    tap('live-safe-arm');
    type('live-safe-password', 'right');
    expect(byId('live-safe-confirm')).toBeDisabled();
  });

  it('says on Check and send what the number there means', async () => {
    fake.wait(pay(), [K2]);
    await openPayment();
    tap('live-safe-send');
    await waitFor(() => expect(byId('live-safe-review')).toBeInTheDocument());
    expect(byId('live-safe-review')).toHaveTextContent('Payments are sent in the order of their numbers, starting at 0.');
  });

  it('says who pays the fee and that sending signs, then says paid only once the wallet says so', async () => {
    fake.wait(pay(), [K2]);
    fake.receipt = 'success';
    await openPayment();
    expect(byId('live-safe-send')).toHaveTextContent('Sign and send');
    tap('live-safe-send');
    await waitFor(() => expect(byId('live-safe-review')).toBeInTheDocument());
    expect(byId('live-safe-review')).toHaveTextContent(/You pay the network fee from Account 1, not the shared wallet/);
    expect(byId('live-safe-review')).toHaveTextContent(/Sending is also your signature/);
    confirm();
    await waitFor(() => expect(byId('live-safe-sent')).toHaveTextContent(`Paid: 0.1 ETH to ${PAYEE.slice(0, 6)}`));
    expect(within(byId('live-safe-sent')).getByRole('link', { name: 'Open in explorer' })).toHaveAttribute('href', expect.stringContaining(useSafePayments.getState().sent[0].txid));
    expect(signer.signedTx).toBe(1);
    expect(screen.getByRole('heading', { name: 'Payment number 0' })).toBeInTheDocument();
    gone('live-safe-payment');
  });

  it('says so when the network never answered the sending, and does not offer it again', async () => {
    fake.wait(pay(), [K2]);
    await openPayment();
    tap('live-safe-send');
    await waitFor(() => expect(byId('live-safe-review')).toBeInTheDocument());
    fake.silent = 'lost';
    fake.diesOnceSent = true;
    confirm();
    await waitFor(() => expect(byId('live-safe-sent')).toHaveTextContent(/The network has not answered for this yet, so it may or may not have gone out\./));
    expect(byId('live-safe-payment')).toHaveTextContent(/cannot be sent again until the network says/);
    gone('live-safe-send');
    gone('live-safe-sign');
    tap('live-safe-back');
    expect(byId('live-safe-waiting')).toHaveTextContent('May have been sent');
  });

  /** The payment on screen is said to be followed, and nothing about it can be done a second time. */
  function followed() {
    expect(byId('live-safe-payment')).toHaveTextContent('Its sending is being followed.');
    gone('live-safe-send');
    gone('live-safe-sign');
    gone('live-safe-reject');
  }

  it('is not offered a second time though the phone could not keep that it was sent', async () => {
    const storage = getStorage();
    const set = storage.set.bind(storage);
    vi.spyOn(storage, 'set').mockImplementation(async (key, value) => {
      if (key.startsWith('safePayments:')) throw new Error('the storage is full');
      await set(key, value);
    });
    fake.wait(pay(), [K2]);
    await openPayment();
    tap('live-safe-send');
    await waitFor(() => expect(byId('live-safe-review')).toBeInTheDocument());
    confirm();
    await waitFor(() => expect(byId('live-safe-sent')).toHaveTextContent(/Waiting for the network/));
    tap('live-safe-back');
    tap('live-safe-refresh');
    await waitFor(() => expect(useSafePayments.getState().loading).toBe(false));
    // Read again, the payment itself no longer says it was sent: only the following does.
    expect(byId('live-safe-waiting')).toHaveTextContent('Needs 2 signatures, has 1');
    tap('live-safe-waiting');
    followed();
  });

  it('is not offered again when the screen is opened anew and the following has not started', async () => {
    const share = writeSafeShare('base', SAFE, pay(), [signSafeTx(8453, SAFE, pay(), K2)]);
    const sending = { txid: `0x${'5e'.repeat(32)}`, unsure: false, from: O1, at: Date.now() };
    await getStorage().set(`safePayments:base:${SAFE.toLowerCase()}`, [{ share, sending }]);
    // The balances do not answer at all, and the following starts only once they have.
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      if (String(init?.body).startsWith('[') && String(init?.body).includes('eth_getBalance')) throw new TypeError('fetch failed');
      return fake.fetch(input, init);
    });
    await openPayment();
    gone('live-safe-sent');
    followed();
  });

  const NUMBER_TAKEN = 'Another payment with number 0 is on its way. Wait until the network says how it ended.';

  it('offers no Send for a payment whose number a sending of another holds, and says so in its place', async () => {
    const share = writeSafeShare('base', SAFE, pay(), [signSafeTx(8453, SAFE, pay(), K2)]);
    const sending = { txid: `0x${'5e'.repeat(32)}`, unsure: false, from: O1, at: Date.now() };
    await getStorage().set(`safePayments:base:${SAFE.toLowerCase()}`, [{ share, sending }]);
    fake.wait(pay(0n, O3), [K2]);
    await open();
    fireEvent.click(screen.getAllByTestId('live-safe-waiting').find((row) => !row.textContent!.includes('not confirmed'))!);
    expect(byId('live-safe-payment')).toHaveTextContent(O3);
    expect(byId('live-safe-payment')).toHaveTextContent(NUMBER_TAKEN);
    gone('live-safe-send');
  });

  it('says the same, and offers no Send, from the tap on, before anything is signed', async () => {
    fake.wait(pay(), [K2]);
    fake.wait(pay(0n, O3), [K2]);
    let go = () => {};
    const gate = new Promise<void>((resolve) => (go = resolve));
    // However the test ends: a request never let go holds the account's next nonce for the tests after it.
    onTestFinished(() => go());
    let held = false;
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      if (String(init?.body).includes('"eth_getTransactionCount"')) {
        held = true;
        await gate;
      }
      return fake.fetch(input, init);
    });
    resetEvmProvidersForTests();
    // The other payment of that number is open. The step of a sending holds its Back till the answer, so this one is
    // sent through the store, as that step sends it.
    await openPayment(1);
    const { payments, quoteSend, send } = useSafePayments.getState();
    const quoted = await quoteSend(payments[0].hash);
    if (!quoted.ok) throw new Error(quoted.message);
    act(() => void send(quoted.quote));
    await waitFor(() => expect(held).toBe(true));
    expect(byId('live-safe-payment')).toHaveTextContent(O3);
    expect(byId('live-safe-payment')).toHaveTextContent(NUMBER_TAKEN);
    gone('live-safe-send');
    expect(signer.signedTx).toBe(0);
    go();
    await waitFor(() => expect(useSafePayments.getState().sent).toMatchObject([{ kind: 'pending' }]));
  });

  it('opens no review of one payment over another, when its price comes late', async () => {
    fake.wait(pay(), [K2]);
    fake.wait(pay(0n, O3), [K2]);
    const real = useSafePayments.getState().quoteSend;
    const quoting = vi.fn(real);
    useSafePayments.setState({ quoteSend: quoting });
    onTestFinished(() => useSafePayments.setState({ quoteSend: real }));
    await openPayment(0);
    const price = fake.hold('eth_estimateGas');
    onTestFinished(price.letGo);
    tap('live-safe-send');
    await waitFor(() => expect(price.asked()).toBe(true));
    // Nothing is signed for a price, so Back is free.
    pressPhoneBack();
    fireEvent.click(screen.getAllByTestId('live-safe-waiting')[1]);
    price.letGo();
    await act(async () => expect(await quoting.mock.results[0].value).toMatchObject({ ok: true }));
    expect(byId('live-safe-payment')).toHaveTextContent(O3);
    gone('live-safe-review');
  });

  const SAFE_AGAIN =
    /Nothing has been paid so far\. You can send this same payment again: the shared wallet pays it only once\. Do not make a new one: that could pay a second time\./;

  it('says only that the network did not take it and has no trace of it, with no link to an explorer, and offers it again', async () => {
    fake.wait(pay(), [K2]);
    await openPayment();
    tap('live-safe-send');
    await waitFor(() => expect(byId('live-safe-review')).toBeInTheDocument());
    fake.silent = 'never';
    fake.diesOnceSent = true;
    confirm();
    await waitFor(() => expect(byId('live-safe-sent')).toHaveTextContent(/may or may not have gone out/));
    fake.nodeDown = false;
    fake.refuse = 'nonce too low';
    await waitFor(() => expect(byId('live-safe-sent')).toHaveTextContent(/The network did not take this and has no trace of it\./), { timeout: 8_000 });
    expect(byId('live-safe-sent')).toHaveTextContent(SAFE_AGAIN);
    expect(byId('live-safe-sent')).not.toHaveTextContent(/may or may not|not sent|five minutes/);
    expect(within(byId('live-safe-sent')).queryByRole('link')).not.toBeInTheDocument();
    expect(byId('live-safe-send')).toBeInTheDocument();
  }, 12_000);

  it('says of a sending with no trace five minutes on only that, never that it was not sent, with no link to an explorer', async () => {
    const share = writeSafeShare('base', SAFE, pay(), [signSafeTx(8453, SAFE, pay(), K2)]);
    const sending = { txid: `0x${'5e'.repeat(32)}`, unsure: false, from: O1, at: Date.now() - 6 * 60_000 };
    await getStorage().set(`safePayments:base:${SAFE.toLowerCase()}`, [{ share, sending }]);
    await open();
    await waitFor(() => expect(byId('live-safe-sent')).toHaveTextContent(/More than five minutes after this was sent, the network has no trace of it\./));
    expect(byId('live-safe-sent')).toHaveTextContent(SAFE_AGAIN);
    expect(byId('live-safe-sent')).not.toHaveTextContent(/not sent|did not take/);
    expect(within(byId('live-safe-sent')).queryByRole('link')).not.toBeInTheDocument();
    fireEvent.click(byId('live-safe-waiting'));
    expect(byId('live-safe-send')).toBeInTheDocument();
  });

  it.each([
    ['failure', /payment failed inside the shared wallet.*Nobody was paid/],
    ['beaten', /This sending did not go through: number 0 was used by another one first\. The payment may already have been made\..*before paying again/],
    ['silent', /did not say what happened/],
    ['reverted', /The network refused it\. Nothing was paid by it\./],
  ] as const)('says its own words when the receipt says %s', async (receipt, words) => {
    fake.wait(pay(), [K2]);
    fake.receipt = receipt;
    await openPayment();
    tap('live-safe-send');
    await waitFor(() => expect(byId('live-safe-review')).toBeInTheDocument());
    confirm();
    await waitFor(() => expect(byId('live-safe-sent')).toHaveTextContent(words));
    expect(byId('live-safe-sent')).not.toHaveTextContent('Paid:');
  });
});

/** From the press that signs or sends till its answer is on the screen, no Back and no tab leaves the step: what came of it
 *  would be told on a step that is gone. */
describe.each([
  {
    act: 'a signature',
    button: 'live-safe-sign',
    // What is not answered yet, and what the screen then says.
    goes: { at: '"signatures"', told: 'live-safe-notice', words: /^Signed\./ },
    fails: { at: 'eth_getStorageAt', how: () => (fake.nodeDown = true), words: /Base could not be reached/ },
  },
  {
    act: 'a rejection',
    button: 'live-safe-reject',
    goes: { at: '"signatures"', told: 'live-safe-notice', words: /^Signed\./ },
    fails: { at: 'eth_getStorageAt', how: () => (fake.nodeDown = true), words: /Base could not be reached/ },
  },
  {
    act: 'a sending',
    button: 'live-safe-send',
    goes: { at: 'eth_sendRawTransaction', told: 'live-safe-sent', words: /Waiting for the network/ },
    fails: { at: 'eth_sendRawTransaction', how: () => (fake.refuse = 'insufficient funds for gas'), words: /insufficient funds/ },
  },
])('$act that is out', ({ button, goes, fails }) => {
  /** Press it on its step, hold the answer back, and press every Back and tab there is. */
  async function pressAndLeave(at: string) {
    fake.wait(pay(), [K2]);
    await openPayment();
    tap(button);
    await waitFor(() => expect(byId('live-safe-review')).toBeInTheDocument());
    const answer = fake.hold(at);
    onTestFinished(answer.letGo);
    confirm();
    await waitFor(() => expect(answer.asked()).toBe(true));
    pressEveryBack();
    pressEveryTab();
    expect(byId('live-safe-review')).toBeInTheDocument();
    expect(tabsFollowed()).toBe(0);
    return answer;
  }

  it('keeps its step whatever Back or tab is pressed, and the screen then tells that it went', async () => {
    (await pressAndLeave(goes.at)).letGo();
    await waitFor(() => expect(byId(goes.told)).toHaveTextContent(goes.words));
  });

  it('keeps its step whatever Back or tab is pressed, tells a refusal there, and both work again', async () => {
    const answer = await pressAndLeave(fails.at);
    fails.how();
    answer.letGo();
    await waitFor(() => expect(byId('live-safe-error')).toHaveTextContent(fails.words));
    pressEveryTab();
    expect(tabsFollowed()).toBe(4);
    expect(screen.getByText('Back', { selector: 'button' })).toBeEnabled();
    pressPhoneBack();
    gone('live-safe-review');
    expect(byId('live-safe-payment')).toBeInTheDocument();
  });
});

describe('a password that is being checked', () => {
  it('holds Back already, and a wrong one is told, after which Back works again', async () => {
    const check = unanswered<boolean>();
    useLiveStore.setState({ verifyPassword: () => check.answer });
    fake.wait(pay(), [K2]);
    await openPayment();
    tap('live-safe-sign');
    confirm();
    pressEveryBack();
    expect(byId('live-safe-review')).toBeInTheDocument();
    expect(byId('live-safe-confirm')).toBeDisabled();
    check.sent(false);
    await waitFor(() => expect(byId('live-safe-password-error')).toHaveTextContent('Incorrect password'));
    expect(screen.getByText('Back', { selector: 'button' })).toBeEnabled();
    pressPhoneBack();
    gone('live-safe-review');
    expect(byId('live-safe-payment')).toBeInTheDocument();
  });
});

/** Once it is signed, added or on Safe's list, it is done: a page that cannot be read again after is no failure of it. */
describe('the node going quiet once it is done', () => {
  const NOT_REREAD = 'This page could not be read again: refresh the shared wallet to see it.';
  const takeIn = (text: string) => {
    tap('live-safe-take');
    type('live-safe-take-text', text);
    tap('live-safe-take-add');
  };
  const signedByK2 = () => writeSafeShare('base', SAFE, pay(), [signSafeTx(8453, SAFE, pay(), K2)]);

  /** Do what posts to Safe's list, and have the node stop while the posting is out. */
  async function quietAtThePosting(press: () => void) {
    const posting = fake.hold('"signatures"');
    onTestFinished(posting.letGo);
    press();
    await waitFor(() => expect(posting.asked()).toBe(true));
    fake.nodeDown = true;
    posting.letGo();
  }

  /** The node back, and the wallet's page asked again. */
  async function refresh() {
    fake.nodeDown = false;
    tap('live-safe-refresh');
    await waitFor(() => expect(useSafePayments.getState().loading).toBe(false));
  }

  it.each([
    ['one that waits', async () => { fake.wait(pay(), [K2]); await openPayment(); tap('live-safe-sign'); }],
    ['one just made in the form', async () => { await open(); tap('live-safe-new'); type('live-safe-to', PAYEE); type('live-safe-amount', '0.1'); tap('live-safe-review-button'); }],
  ])('says %s was signed, on the page that has Refresh, and that shows it', async (_which, toTheStep) => {
    await toTheStep();
    await quietAtThePosting(() => confirm());
    await waitFor(() => expect(byId('live-safe-notice').textContent).toBe(`Signed, and kept on this phone. ${NOT_REREAD}`));
    gone('live-safe-error');
    gone('live-safe-payment');
    await refresh();
    fireEvent.click(byId('live-safe-waiting'));
    expect(screen.getAllByTestId('live-safe-signer')[0]).toHaveTextContent('Signed');
  });

  it('says a text was added, and a refresh shows its payment', async () => {
    await open();
    const storage = getStorage();
    const set = storage.set.bind(storage);
    // The node goes quiet once the text is kept.
    const keeping = vi.spyOn(storage, 'set').mockImplementation(async (key, value) => {
      await set(key, value);
      if (key.startsWith('safePayments:')) fake.nodeDown = true;
    });
    takeIn(signedByK2());
    await waitFor(() => expect(byId('live-safe-notice').textContent).toBe(`Added. ${NOT_REREAD}`));
    gone('live-safe-take-error');
    keeping.mockRestore();
    await refresh();
    expect(byId('live-safe-waiting')).toHaveTextContent('Needs 2 signatures, has 1');
  });

  it('says it is on Safe’s list, and a refresh shows it there', async () => {
    fake.down = 503;
    await open();
    takeIn(signedByK2());
    await waitFor(() => expect(byId('live-safe-post')).toBeInTheDocument());
    fake.down = null;
    await quietAtThePosting(() => tap('live-safe-post'));
    await waitFor(() => expect(byId('live-safe-notice').textContent).toBe(`It is on Safe's list now, where the other owners can see it. ${NOT_REREAD}`));
    gone('live-safe-error');
    tap('live-safe-back');
    await refresh();
    fireEvent.click(byId('live-safe-waiting'));
    gone('live-safe-post');
  });

  it('still tells a failure before it as one, with nothing kept', async () => {
    fake.wait(pay(), [K2]);
    await openPayment();
    tap('live-safe-sign');
    vi.spyOn(getStorage(), 'set').mockRejectedValue(new Error('the storage is full'));
    confirm();
    await waitFor(() => expect(byId('live-safe-error')).toHaveTextContent('the storage is full'));
    expect(byId('live-safe-review')).toBeInTheDocument();
    gone('live-safe-notice');
    expect(fake.posted).toEqual([]);
    expect(await getStorage().get(`safePayments:base:${SAFE.toLowerCase()}`)).toBeFalsy();
  });
});

/** A signature that did not reach a payment on Safe's list has to have a way onto it: with three signers or more the
 *  others never see it there otherwise. */
describe('a signature Safe’s list lacks', () => {
  const MISSING = "Add signatures to Safe's list";
  const onTheList = () => (fake.rows[0].confirmations as unknown[]).length;

  /** Tap it, and both signatures are on the list, with no button left. */
  async function add() {
    expect(byId('live-safe-post')).toHaveTextContent(MISSING);
    tap('live-safe-post');
    await waitFor(() => expect(byId('live-safe-notice')).toHaveTextContent("Safe's list has the signatures now, where the other owners can see them."));
    gone('live-safe-post');
    expect(onTheList()).toBe(2);
  }

  it('is offered to it after a signing the service did not take', async () => {
    fake.wait(pay(), [K2]);
    await openPayment();
    gone('live-safe-post');
    tap('live-safe-sign');
    // The service fails on the write only: it answered the reading.
    const posting = fake.hold('"signatures"');
    onTestFinished(posting.letGo);
    confirm();
    await waitFor(() => expect(posting.asked()).toBe(true));
    fake.down = 503;
    posting.letGo();
    await waitFor(() => expect(byId('live-safe-notice')).toHaveTextContent(/kept on this phone\..*did not answer/));
    fake.down = null;
    expect(onTheList()).toBe(1);
    await add();
  });

  it('is offered to it when it came in as text', async () => {
    fake.wait(pay(), [K2]);
    await open();
    tap('live-safe-take');
    type('live-safe-take-text', writeSafeShare('base', SAFE, pay(), [signSafeTx(8453, SAFE, pay(), K3)]));
    tap('live-safe-take-add');
    await waitFor(() => expect(byId('live-safe-payment')).toHaveTextContent('Needs 2 signatures, has 2'));
    await add();
  });

  /** K2's signature of `tx` as a wallet that signs it as a message gives it: as good, in other bytes. */
  function asMessage(tx: SafeTx) {
    const hash = hexToBytes(safeTxHash(8453, SAFE, tx).slice(2));
    const signed = secp256k1.sign(keccak_256(concatBytes(utf8ToBytes('\x19Ethereum Signed Message:\n32'), hash)), K2);
    return `0x${signed.toCompactHex()}${(signed.recovery + 31).toString(16)}`;
  }

  it.each([
    ['nothing of its own', () => null, null],
    ['another signature of an owner who is on it', () => asMessage(pay()), null],
    ['a signature of nobody who owns it', () => signSafeTx(8453, SAFE, pay(), STRANGER_KEY), '1 signature does not match any owner'],
  ])('is not offered where this phone has %s', async (_what, extra, said) => {
    const signature = extra();
    if (signature) await getStorage().set(`safePayments:base:${SAFE.toLowerCase()}`, [{ share: writeSafeShare('base', SAFE, pay(), [signature]) }]);
    fake.wait(pay(), [K2]);
    await openPayment();
    expect(byId('live-safe-payment')).toHaveTextContent('Needs 2 signatures, has 1');
    // Read here, or nothing is shown by the button's absence.
    if (said) expect(byId('live-safe-payment')).toHaveTextContent(said);
    gone('live-safe-post');
  });
});

describe('a payment that an owner approved on the chain alone', () => {
  it('is passed on without a signature, and the other phone takes it with the approval counted', async () => {
    fake.down = 503;
    fake.approved.push(O2);
    await open();
    tap('live-safe-take');
    type('live-safe-take-text', writeSafeShare('base', SAFE, pay(), []));
    tap('live-safe-take-add');
    await waitFor(() => expect(byId('live-safe-payment')).toHaveTextContent('Needs 2 signatures, has 1'));
    tap('live-safe-share');
    const text = byId('live-safe-share-text').textContent!;
    expect(readSafeShare(text)).toMatchObject({ ok: true, signatures: [] });
    // The other phone: nothing kept of it.
    cleanup();
    setStorageForTests(new MemoryStorageAdapter());
    await open();
    tap('live-safe-take');
    type('live-safe-take-text', text);
    tap('live-safe-take-add');
    await waitFor(() => expect(byId('live-safe-payment')).toHaveTextContent('Needs 2 signatures, has 1'));
  });
});

describe('a signature that Safe’s list refuses, with the node gone quiet as well', () => {
  const onTheList = () => (fake.rows[0]?.confirmations as unknown[] | undefined)?.length ?? 0;

  it.each<[string, () => Promise<void>, string, number]>([
    [
      'a new payment',
      async () => {
        await open();
        tap('live-safe-new');
        type('live-safe-to', PAYEE);
        type('live-safe-amount', '0.1');
        tap('live-safe-review-button');
      },
      "Put it on Safe's list",
      1,
    ],
    [
      'one that waits there',
      async () => {
        fake.wait(pay(), [K2]);
        await openPayment();
        tap('live-safe-sign');
      },
      "Add signatures to Safe's list",
      2,
    ],
  ])('says both of %s, and after a refresh offers it to the list', async (_which, toTheStep, button, then) => {
    await toTheStep();
    const posting = fake.hold('"signatures"');
    onTestFinished(posting.letGo);
    confirm();
    await waitFor(() => expect(posting.asked()).toBe(true));
    fake.down = 503;
    fake.nodeDown = true;
    posting.letGo();
    await waitFor(() =>
      expect(byId('live-safe-notice').textContent).toMatch(
        /^Signed, and kept on this phone\. Safe's service did not answer.* This page could not be read again: refresh the shared wallet to see it\.$/,
      ),
    );
    fake.down = null;
    fake.nodeDown = false;
    tap('live-safe-refresh');
    await waitFor(() => expect(useSafePayments.getState().loading).toBe(false));
    fireEvent.click(byId('live-safe-waiting'));
    expect(byId('live-safe-post')).toHaveTextContent(button);
    tap('live-safe-post');
    await waitFor(() => expect(onTheList()).toBe(then));
    await waitFor(() => gone('live-safe-post'));
  });
});

describe('the screen closed while a signing is out, and opened again', () => {
  it.each(['before', 'after'])('holds no Back, the old one answering %s the person presses it', async (when) => {
    fake.wait(pay(), [K2]);
    fake.wait(pay(1n), [K2]);
    await openPayment();
    tap('live-safe-sign');
    const posting = fake.hold('"signatures"');
    onTestFinished(posting.letGo);
    confirm();
    await waitFor(() => expect(posting.asked()).toBe(true));
    expect(screen.getByLabelText('Back')).toBeDisabled();
    // As the app lock does: the screen goes while the answer is out.
    cleanup();
    // The first is signed and kept by now: the step of the second.
    await openPayment(1);
    tap('live-safe-sign');
    if (when === 'before') await act(async () => posting.letGo());
    expect(screen.getByLabelText('Back')).toBeEnabled();
    pressPhoneBack();
    gone('live-safe-review');
    expect(byId('live-safe-payment')).toBeInTheDocument();
  });
});

const APPROVALS = selector('approvedHashes(address,bytes32)').slice(2);
const NOT_ALL_READ = 'Not all waiting payments are read. Refresh before making a new one.';

describe('a page whose waiting payments were not all read', () => {
  const read = () => waitFor(() => expect(useSafePayments.getState().loading).toBe(false));

  it('makes no new payment, says why, and never that nothing waits, till a refresh reads them', async () => {
    fake.wait(pay(), [K2]);
    const late = fake.hold(APPROVALS);
    onTestFinished(late.letGo);
    render(
      <NavProvider value={NAV}>
        <LiveSharedWallet chainKey="base" address={SAFE} name="Family" onBack={vi.fn()} />
      </NavProvider>,
    );
    await waitFor(() => expect(late.asked()).toBe(true));
    // While they are read there is nothing to explain.
    expect(byId('live-safe-new')).toBeDisabled();
    gone('live-safe-unread');
    fake.nodeDown = true;
    late.letGo();
    await read();
    expect(byId('live-safe-new')).toBeDisabled();
    expect(byId('live-safe-unread')).toHaveTextContent(NOT_ALL_READ);
    expect(screen.queryByText('Nothing is waiting to be signed.')).not.toBeInTheDocument();
    expect(heading()).toBe('Waiting');
    fake.nodeDown = false;
    tap('live-safe-refresh');
    await read();
    expect(byId('live-safe-new')).toBeEnabled();
    gone('live-safe-unread');
    expect(heading()).toBe('Waiting (1)');
  });

  it('keeps Review off in the form, and never calls the address a typo, when a refresh brings what it cannot read', async () => {
    await open();
    const listing = fake.hold(`safes=${SAFE}`);
    onTestFinished(listing.letGo);
    tap('live-safe-refresh');
    tap('live-safe-new');
    type('live-safe-to', PAYEE);
    type('live-safe-amount', '0.1');
    await waitFor(() => expect(listing.asked()).toBe(true));
    fake.wait(pay(), [K2]);
    fake.nodeDown = true;
    listing.letGo();
    await read();
    tap('live-safe-review-button');
    expect(screen.queryByText(/typo/)).not.toBeInTheDocument();
    gone('live-safe-review');
    expect(byId('live-safe-review-button')).toBeDisabled();
    expect(byId('live-safe-unread')).toHaveTextContent(NOT_ALL_READ);
  });

  it('does not say of one just added that its number is used, while a later read is still out', async () => {
    await open();
    const listing = fake.hold(`safes=${SAFE}`);
    onTestFinished(listing.letGo);
    tap('live-safe-refresh');
    // Each asking of who approved waits to be let go, one by one.
    const asks: Array<() => void> = [];
    vi.stubGlobal('fetch', (async (input: string, init?: RequestInit) => {
      if (String(init?.body).includes(APPROVALS)) await new Promise<void>((resolve) => asks.push(resolve));
      return fake.fetch(input, init);
    }) as typeof fetch);
    resetEvmProvidersForTests();
    const answer = async (at: number) => {
      await waitFor(() => expect(asks.length).toBeGreaterThan(at));
      await act(async () => asks[at]());
    };
    tap('live-safe-take');
    type('live-safe-take-text', writeSafeShare('base', SAFE, pay(), [signSafeTx(8453, SAFE, pay(), K2)]));
    tap('live-safe-take-add');
    // The text's own check, then the read that follows it: held while the refresh goes on to read too.
    await answer(0);
    await waitFor(() => expect(asks.length).toBe(2));
    listing.letGo();
    await waitFor(() => expect(asks.length).toBe(3));
    await answer(1);
    await waitFor(() => expect(byId('live-safe-payment')).toBeInTheDocument());
    expect(byId('live-safe-payment')).not.toHaveTextContent('number is used');
    await answer(2);
    await waitFor(() => expect(byId('live-safe-payment')).toHaveTextContent('Needs 2 signatures, has 1'));
  });
});

describe('a payment whose number another owner has taken since the page was read', () => {
  const THEIRS = () => pay(0n, PAYEE, ETH / 5n);
  const numberShown = () => within(byId('live-safe-review')).getByText('Number', { selector: '.sum-key' }).parentElement;

  /** The wallet opened, a payment typed and reviewed: what the other owners do next, this page has not read. */
  async function toReview() {
    await open();
    tap('live-safe-new');
    type('live-safe-to', PAYEE);
    type('live-safe-amount', '0.1');
    tap('live-safe-review-button');
  }

  it('is shown again with the next number, and signed at the next press with nothing typed again', async () => {
    await toReview();
    fake.wait(THEIRS(), [K2]);
    confirm();
    await waitFor(() =>
      expect(byId('live-safe-notice')).toHaveTextContent(
        'Another owner made payment number 0 in the meantime. This one is number 1 now: check it and sign.',
      ),
    );
    expect(numberShown()).toHaveTextContent('Number1');
    expect(signer.signedTyped).toBe(0);
    expect(await getStorage().get(`safePayments:base:${SAFE.toLowerCase()}`)).toBeFalsy();
    expect(fake.posted).toEqual([]);
    // The tick and the password stand: one press more.
    tap('live-safe-confirm');
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Payment number 1' })).toBeInTheDocument());
    expect(signer.signedTyped).toBe(1);
    tap('live-safe-back');
    const waiting = screen.getAllByTestId('live-safe-waiting');
    expect(waiting).toHaveLength(2);
    expect(waiting[0]).toHaveTextContent(/0\.2 ETH.*Number 0\. Needs 2 signatures, has 1/);
    expect(waiting[1]).toHaveTextContent(/0\.1 ETH.*Number 1\. Needs 2 signatures, has 1/);
  });

  it('says on the review that the network could not be reached, and signs nothing, when the list answers and the node then does not', async () => {
    await toReview();
    fake.wait(THEIRS(), [K2]);
    const listing = fake.hold(`safes=${SAFE}`);
    onTestFinished(listing.letGo);
    confirm();
    await waitFor(() => expect(listing.asked()).toBe(true));
    fake.nodeDown = true;
    listing.letGo();
    await waitFor(() => expect(byId('live-safe-error')).toHaveTextContent('Base could not be reached. Check your connection and try again.'));
    expect(byId('live-safe-review')).toBeInTheDocument();
    expect(signer.signedTyped).toBe(0);
  });
});

describe('what a payment only approved on the chain offers', () => {
  it('does not offer to put it on Safe’s list', async () => {
    fake.down = 503;
    fake.approved.push(O2);
    await open();
    tap('live-safe-take');
    type('live-safe-take-text', writeSafeShare('base', SAFE, pay(), []));
    tap('live-safe-take-add');
    await waitFor(() => expect(byId('live-safe-payment')).toHaveTextContent('Needs 2 signatures, has 1'));
    gone('live-safe-post');
  });
});

describe('signatures being added to Safe’s list while the person goes on to another payment', () => {
  it('says nothing of the first on the second one’s page', async () => {
    fake.wait(pay(0n), [K2]);
    fake.wait(pay(1n, PAYEE, ETH / 5n), [K2]);
    await open();
    tap('live-safe-take');
    type('live-safe-take-text', writeSafeShare('base', SAFE, pay(), [signSafeTx(8453, SAFE, pay(), K3)]));
    tap('live-safe-take-add');
    await waitFor(() => expect(byId('live-safe-post')).toBeInTheDocument());
    const posting = fake.hold('/signatures');
    onTestFinished(posting.letGo);
    tap('live-safe-post');
    await waitFor(() => expect(posting.asked()).toBe(true));
    tap('live-safe-back');
    fireEvent.click(screen.getAllByTestId('live-safe-waiting')[1]);
    posting.letGo();
    await waitFor(() => expect(useSafePayments.getState().payments[0].unlisted).toBe(false));
    await act(async () => {});
    gone('live-safe-notice');
  });
});

describe('what was read here is not told again (the alerts)', () => {
  const NEEDS = 'Payment needs your signature';
  const account = (walletId: string, chain = 'base'): WatchAccount => ({
    key: `safe:${walletId}:${chain}:${SAFE.toLowerCase()}`,
    walletId,
    walletName: 'Mine',
    kind: 'safe',
    chain,
    addresses: [SAFE],
    safe: { owner: privateKeyToEvmKey(K1).address },
  });
  let watch: Watch;
  let shown: Record<string, string>;
  let checked: CheckState;
  let visibility = 'visible';

  beforeEach(() => {
    watch = { v: 1, hideBalances: false, accounts: [account('w1')] };
    shown = {};
    checked = {};
    visibility = 'visible';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
    phone.alerts = { watching: async () => JSON.stringify(watch), shown: async (key: string, json: string) => void (shown[key] = json) };
    useLiveStore.setState({ phase: 'ready', syncing: 'idle' });
  });
  afterEach(() => {
    phone.alerts = null;
    delete (document as { visibilityState?: unknown }).visibilityState;
  });

  /** A run of the check, three hours after the one before: Safe's service is asked again. */
  async function check(): Promise<string[]> {
    const told: string[] = [];
    for (const kept of Object.values(checked)) delete kept.asked;
    await runCheck(
      watch,
      checked,
      async (key, alerts, next) => {
        told.push(...alerts.map(() => `${key.split(':')[1]} ${NEEDS}`));
        checked[key] = next;
      },
      { shown: Object.fromEntries(Object.entries(shown).map(([k, v]) => [k, JSON.parse(v)])) },
    );
    return told;
  }
  const arrived = () => act(async () => void (await new Promise((done) => setTimeout(done, 0))));
  const told = [`w1 ${NEEDS}`];

  it('told while the shared wallet is not opened', async () => {
    expect(await check()).toEqual([]);
    fake.wait(pay(), [K2]);
    expect(await check()).toEqual(told);
  });

  it('a waiting payment drawn in the list is not told, and the next one is', async () => {
    expect(await check()).toEqual([]);
    fake.wait(pay(), [K2]);
    await open();
    await arrived();
    expect(await check()).toEqual([]);
    fake.wait(pay(1n), [K2]);
    expect(await check()).toEqual(told);
  });

  it('with one payment opened, one that comes meanwhile is not read', async () => {
    expect(await check()).toEqual([]);
    fake.wait(pay(), []);
    await openPayment();
    fake.wait(pay(1n), [K2]);
    await act(() => useSafePayments.getState().refresh());
    await arrived();
    expect(await check()).toEqual(told);
  });

  it('one drawn before anybody signed it is still told when another owner does', async () => {
    expect(await check()).toEqual([]);
    fake.wait(pay(), []);
    await open();
    await arrived();
    fake.rows.length = 0;
    fake.wait(pay(), [K2]);
    expect(await check()).toEqual(told);
  });

  it('drawn with the app behind another', async () => {
    expect(await check()).toEqual([]);
    fake.wait(pay(), [K2]);
    visibility = 'hidden';
    await open();
    await arrived();
    expect(await check()).toEqual(told);
  });

  it('drawn while the wallet is locked or switching', async () => {
    expect(await check()).toEqual([]);
    fake.wait(pay(), [K2]);
    useLiveStore.setState({ syncing: 'switching' });
    await open();
    await arrived();
    expect(await check()).toEqual(told);
  });

  it("only this wallet's account of this shared wallet on this network: another owner here is still told", async () => {
    watch.accounts = [account('w1'), account('w2'), account('w1', 'ethereum')];
    expect(await check()).toEqual([]);
    fake.wait(pay(), [K2]);
    await open();
    await arrived();
    expect(Object.keys(shown)).toEqual([account('w1').key]);
  });

  it('noted for the shared wallet whose page is open alone, not another one on this network', async () => {
    const second = '0x90F79bf6EB2c4f870365E785982E1f101E93b906';
    fake.others[second.toLowerCase()] = {};
    watch.accounts = [account('w1'), { ...account('w1'), key: `safe:w1:base:${second.toLowerCase()}`, addresses: [second] }];
    expect(await check()).toEqual([]);
    fake.wait(pay(), [K2]);
    await open();
    await arrived();
    expect(Object.keys(shown)).toEqual([account('w1').key]);
  });
});

describe('how many signatures a payment needs and has', () => {
  // A count out of a total ("1 of 1 signed", over two owners) reads as the number of owners.
  it.each<[string, string[], number, Uint8Array[], string]>([
    ['1 of 2 owners must sign and one has', [O1, O2], 1, [K2], 'Needs 1 signature, has 1'],
    ['2 of 3 must sign and one has', [O1, O2, O3], 2, [K2], 'Needs 2 signatures, has 1'],
    ['2 of 3 must sign and all three have', [O1, O2, O3], 2, [K1, K2, K3], 'Needs 2 signatures, has 3'],
  ])('says it in the list and on the payment when %s', async (_what, owners, threshold, keys, words) => {
    fake.owners = owners;
    fake.threshold = threshold;
    fake.wait(pay(), keys);
    await open();
    expect(byId('live-safe-waiting')).toHaveTextContent(`Number 0. ${words}`);
    expect(byId('live-safe-waiting')).not.toHaveTextContent(/ of \d+ signed/);
    tap('live-safe-waiting');
    expect(screen.getByText(/^Needs|signed$/, { selector: '.section-label' }).textContent).toBe(words);
  });
});

describe('checking a payment before signing it', () => {
  const MONEY = 'This moves real money and cannot be undone.';
  const REJECTION = 'A rejection that is sent cannot be undone.';
  const notYet = (once: string) => `Signing moves no money yet, but it cannot be taken back. Once ${once} signed, the payment can be sent, for a network fee.`;
  const mustSign = () => screen.getByText('Must sign').closest('.sum-row')!.textContent;

  it.each<[string[], number, string, string]>([
    [[O1], 1, '1 owner has', '1 of 1 owner'],
    [[O1, O2, O3], 1, '1 owner has', '1 of 3 owners'],
    [[O1, O2, O3], 2, '2 owners have', '2 of 3 owners'],
  ])('says of %j with %i to sign that Sign moves no money yet, and who must sign', async (owners, threshold, once, must) => {
    fake.owners = owners;
    fake.threshold = threshold;
    fake.wait(pay(), []);
    await openPayment();
    tap('live-safe-sign');
    expect(mustSign()).toBe(`Must sign${must}`);
    expect(byId('live-safe-arm')).toHaveTextContent(`I understand. ${notYet(once)}`);
    expect(byId('live-safe-review')).not.toHaveTextContent(MONEY);
  });

  it('says it too where no tick is asked', async () => {
    useLiveStore.setState({ requirePasswordToSend: false });
    fake.wait(pay(), [K2]);
    await openPayment();
    tap('live-safe-sign');
    expect(byId('live-safe-review')).toHaveTextContent(notYet('2 owners have'));
    expect(byId('live-safe-review')).not.toHaveTextContent(MONEY);
  });

  it.each<[string, Uint8Array[], string]>([
    ['the press signs too', [K2], 'Sign and send'],
    ['enough have signed already', [K1, K2], 'Send'],
  ])('keeps the words about moving money on Check and send, where %s', async (_what, keys, label) => {
    fake.wait(pay(), keys);
    await openPayment();
    tap('live-safe-send');
    await waitFor(() => expect(byId('live-safe-review')).toBeInTheDocument());
    expect(byId('live-safe-confirm')).toHaveTextContent(label);
    expect(byId('live-safe-arm')).toHaveTextContent(`I understand. ${MONEY}`);
    expect(byId('live-safe-review')).not.toHaveTextContent(/moves no money/);
  });

  it.each<[string, SafeTx, string]>([
    ['starts one', pay(), 'live-safe-reject'],
    ['signs one another owner started', safeRejection(SAFE, 0n), 'live-safe-sign'],
  ])('keeps a rejection’s own words for who %s', async (_what, waits, button) => {
    fake.wait(waits, [K2]);
    await openPayment();
    tap(button);
    expect(byId('live-safe-arm')).toHaveTextContent(`I understand. ${REJECTION}`);
    expect(byId('live-safe-review')).not.toHaveTextContent(/moves no money|moves real money/);
    expect(screen.queryByText('Must sign')).not.toBeInTheDocument();
  });
});

describe('what a payment’s number is', () => {
  it('is said under the rows, on the payment’s page and on Check and sign', async () => {
    fake.wait(pay(), [K2]);
    await openPayment();
    const underTheRows = () => {
      const rows = screen.getByText('Payments are sent in the order of their numbers, starting at 0.').previousElementSibling;
      expect(rows).toHaveClass('summary-table');
      expect(rows).toHaveTextContent('Number0');
    };
    underTheRows();
    tap('live-safe-sign');
    underTheRows();
  });
});

describe('where money goes into a shared wallet', () => {
  const INVITE = 'Send ETH or tokens on Base here to put money in it.';
  const card = () => byId('live-safe-card');
  const title = () => card().previousElementSibling!.textContent;
  const copy = () => within(card()).getByRole('button', { name: "Copy the shared wallet's address" });

  it('gives the address a title and a copy button, and says to send money there', async () => {
    await open(vi.fn(), true);
    expect(title()).toBe('Receive at');
    expect(card()).toHaveTextContent(SAFE);
    expect(copy()).toHaveTextContent('Copy address');
    expect(card()).toHaveTextContent(INVITE);
    // The two lines it had stay.
    expect(card()).toHaveTextContent('2 of 3 owners must sign');
    expect(card()).toHaveTextContent('Only on Base: the same address on another network is not this shared wallet');
  });

  it('says it too where the owner is another account of this phone, not the one open', async () => {
    as(STRANGER_KEY, 'Other');
    useLiveStore.setState({
      wallets: [STRANGER_KEY, K1].map((key, i) => ({ id: `w${i + 1}`, name: `Account ${i + 1}`, address: privateKeyToEvmKey(key).address, network: 'evm:base', family: 'evm' })) as never,
    });
    await open(vi.fn(), true);
    expect(card()).toHaveTextContent(INVITE);
  });

  // Anyone can make one that names this account, at an address made to look like one of theirs.
  it.each<[string, boolean, () => void]>([
    ['it is not on the person’s list', false, () => {}],
    ['no account of theirs is an owner', true, () => as(STRANGER_KEY, 'Other')],
    ['this app cannot sign for its version', true, () => void (fake.singleton = O3)],
    ['a module on it can spend with no signature', true, () => void (fake.modules = [O3])],
    ['a helper that is not Safe’s can sign for it', true, () => void (fake.handler = O2)],
    ['a guard on it can block its payments', true, () => void (fake.guard = PAYEE)],
  ])('never invites money when %s', async (_what, listed, arrange) => {
    arrange();
    await open(vi.fn(), listed);
    expect(card()).not.toHaveTextContent(/put money in it/);
    expect(screen.queryByText('Receive at')).not.toBeInTheDocument();
    expect(title()).toBe('Address');
    expect(card()).toHaveTextContent(SAFE);
    expect(copy()).toHaveTextContent('Copy address');
  });
});
