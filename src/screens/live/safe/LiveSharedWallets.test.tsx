/**
 * @vitest-environment jsdom
 *
 * The list of shared wallets, adding one by its address and what a new one shows while it is made, over the real
 * store and engine, with a stand-in for the node and for Safe's service (test/fakeSafe.ts): what a person sees and taps.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const signer = vi.hoisted(() => ({ key: null as Uint8Array | null, family: 'evm' }));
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
      return signer.family;
    }
    signEvmTransaction(request: Parameters<typeof evm.signTx>[0]) {
      return evm.signTx(request, signer.key!);
    }
    lock() {}
  }
  return { LiveWalletService, BroadcastGatedError };
});

vi.mock('../LiveNav', () => ({ LiveNav: () => null }));

import { LiveSharedWallets } from './LiveSharedWallets';
import { useLiveStore } from '../../../store/liveStore';
import { useSafeList } from '../../../store/safeList';
import { useSafePayments } from '../../../store/safePayments';
import { resetEvmProvidersForTests } from '../../../store/evmBalances';
import { resetUnansweredEvmSendsForTests } from '../../../store/evmSend';
import { MemoryStorageAdapter, getStorage, setStorageForTests } from '../../../services/storage';
import { privateKeyToEvmKey } from '../../../services/chain/evm';
import { fakeSafe, K1, O1, O2, O3, PAYEE, SAFE, STRANGER_KEY, type FakeSafe } from '../../../test/fakeSafe';
import { pressPhoneBack } from '../../../test/pressBack';

const SECOND = '0x90F79bf6EB2c4f870365E785982E1f101E93b906';
const THIRD = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
let fake: FakeSafe;
const realCheck = useSafeList.getState().check;
const verifyPassword = vi.fn(async (pw: string) => pw === 'right');

function as(key: Uint8Array, chainKey: string | null = 'base') {
  signer.key = key;
  signer.family = 'evm';
  const address = privateKeyToEvmKey(key).address;
  useLiveStore.setState({
    address,
    activeWalletId: 'w1',
    wallets: [{ id: 'w1', name: 'Account 1', address, network: 'evm:base', family: 'evm' }] as never,
    evm: { chains: [], activeChainKey: chainKey },
  });
}

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
  fake = fakeSafe();
  vi.stubGlobal('fetch', fake.fetch);
  resetEvmProvidersForTests();
  resetUnansweredEvmSendsForTests();
  verifyPassword.mockClear();
  useLiveStore.setState({ addressBook: [], txs: [], requirePasswordToSend: true, verifyPassword });
  as(K1);
});

afterEach(() => {
  cleanup();
  useSafeList.setState({ check: realCheck });
  vi.unstubAllGlobals();
});

const byId = (id: string) => screen.getByTestId(id);
const all = (id: string) => screen.queryAllByTestId(id);
const gone = (id: string) => expect(screen.queryByTestId(id)).not.toBeInTheDocument();
const tap = (id: string) => fireEvent.click(byId(id));
const type = (id: string, value: string) => fireEvent.change(byId(id), { target: { value } });
const owners = () => fake.service.filter((r) => r.url.includes('/owners/'));

async function open(onBack = vi.fn()) {
  render(<LiveSharedWallets onBack={onBack} />);
  await waitFor(() => expect(useSafeList.getState().loading).toBe(false));
  return onBack;
}

/** Type an address on the add step and have it read. */
async function lookUp(text: string) {
  tap('live-safes-add');
  type('live-safes-address', text);
  tap('live-safes-check');
}

async function addByAddress(address: string, name = '') {
  await lookUp(address);
  await waitFor(() => byId('live-safes-found-card'));
  if (name) type('live-safes-add-name', name);
  tap('live-safes-add-save');
  await waitFor(() => gone('live-safes-add-save'));
}

/** Close the app and open it again: the screen goes and comes back over what the phone kept. */
async function again() {
  cleanup();
  await open();
}

describe('the list of shared wallets', () => {
  it('says there are none, what one is and on which network, and offers to make or add one', async () => {
    const onBack = await open();
    expect(screen.getByRole('heading', { name: 'Shared wallets' })).toBeInTheDocument();
    expect(byId('live-safes-about')).toHaveTextContent(/several people must sign/);
    expect(byId('live-safes-about')).toHaveTextContent(/Base/);
    expect(byId('live-safes-empty')).toHaveTextContent(/No shared wallets yet/);
    expect(byId('live-safes-new')).toBeEnabled();
    expect(byId('live-safes-add')).toBeEnabled();
    gone('live-safes-found');
    tap('live-safe-back');
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('shows one the person added as theirs, with its name, address and how many must sign', async () => {
    await open();
    await addByAddress(SAFE, 'Family');
    const row = byId('live-safes-row');
    expect(row).toHaveTextContent('Family');
    expect(row).toHaveTextContent(SAFE);
    expect(row).toHaveTextContent('2 of 3 must sign');
    gone('live-safes-empty');
    gone('live-safes-found');
  });

  it('puts one that only the service names under a heading of its own, and says it may not be theirs', async () => {
    // A stranger made it, 1 of 2, and named this account.
    fake.others[SECOND.toLowerCase()] = { owners: [O1, PAYEE], threshold: 1 };
    fake.owned = [SECOND];
    await open();
    gone('live-safes-row');
    expect(byId('live-safes-empty')).toBeInTheDocument();
    const found = byId('live-safes-found');
    expect(found).toHaveTextContent(/Safe's service/);
    expect(found).toHaveTextContent(/anyone can make a shared wallet that names you/);
    expect(found).toHaveTextContent(/so that you pay into theirs/);
    const row = byId('live-safes-found-row');
    expect(row).toHaveTextContent(SECOND);
    expect(row).toHaveTextContent('1 of 2 must sign');
  });

  it('moves a found one up once it is kept, and keeps it there when the app is opened again', async () => {
    fake.owned = [SAFE];
    await open();
    expect(all('live-safes-found-row')).toHaveLength(1);
    tap('live-safes-keep');
    await waitFor(() => expect(byId('live-safes-row')).toHaveTextContent(SAFE));
    gone('live-safes-found');
    fake.down = 503;
    await again();
    expect(byId('live-safes-row')).toHaveTextContent(SAFE);
    gone('live-safes-found-row');
  });

  it('opens one, and coming back asks the service nothing more', async () => {
    await open();
    await addByAddress(SAFE, 'Family');
    const asked = owners().length;
    tap('live-safes-open');
    await waitFor(() => expect(byId('live-safe-card')).toHaveTextContent(SAFE));
    expect(screen.getByRole('heading', { name: 'Family' })).toBeInTheDocument();
    await waitFor(() => expect(useSafePayments.getState().loading).toBe(false));
    tap('live-safe-back');
    expect(byId('live-safes-row')).toHaveTextContent('Family');
    expect(owners()).toHaveLength(asked);
  });

  it('lets a found one be looked at before it is kept', async () => {
    fake.owned = [SAFE];
    await open();
    tap('live-safes-look');
    await waitFor(() => expect(byId('live-safe-card')).toHaveTextContent('2 of 3 owners must sign'));
    tap('live-safe-back');
    expect(all('live-safes-found-row')).toHaveLength(1);
  });

  it('invites money only to one on the list: not to one found and looked at, until it is kept', async () => {
    fake.owned = [SAFE];
    await open();
    tap('live-safes-look');
    await waitFor(() => expect(byId('live-safe-card')).toHaveTextContent(SAFE));
    await waitFor(() => expect(useSafePayments.getState().loading).toBe(false));
    expect(byId('live-safe-card')).not.toHaveTextContent(/put money in it/);
    tap('live-safes-keep');
    await waitFor(() => expect(byId('live-safe-card')).toHaveTextContent('Send ETH or tokens on Base here to put money in it.'));
  });

  it('says at the top of a found one that is looked at that it is not on the list and why, and keeps it from there', async () => {
    fake.owned = [SAFE];
    await open();
    tap('live-safes-look');
    await waitFor(() => expect(byId('live-safe-card')).toHaveTextContent(SAFE));
    const top = byId('live-safes-unlisted');
    expect(top).toHaveTextContent(/not on your list/);
    expect(top).toHaveTextContent(/[Aa]nyone can make one that names you/);
    expect(top).toHaveTextContent(/pay into theirs by mistake/);
    // Above the address and its Copy.
    expect(top.compareDocumentPosition(byId('live-safe-card')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(within(top).getByRole('button', { name: 'Keep on my list' }));
    await waitFor(() => gone('live-safes-unlisted'));
    expect(byId('live-safe-card')).toHaveTextContent(SAFE);
    tap('live-safe-back');
    expect(byId('live-safes-row')).toHaveTextContent(SAFE);
    gone('live-safes-found-row');
  });

  it('says nothing of the kind at the top of one that is on the list', async () => {
    await open();
    await addByAddress(SAFE, 'Family');
    tap('live-safes-open');
    await waitFor(() => expect(byId('live-safe-card')).toHaveTextContent(SAFE));
    gone('live-safes-unlisted');
  });

  it('asks before a found one stops being shown, in words that do not call it listed', async () => {
    fake.owned = [SAFE];
    await open();
    tap('live-safes-remove');
    const ask = byId('live-safes-remove-ask');
    expect(ask).toHaveTextContent(`Stop showing ${SAFE.slice(0, 6)}…${SAFE.slice(-4)}?`);
    expect(ask).toHaveTextContent(/It is not on your list/);
    expect(ask).toHaveTextContent(/only stops being shown/);
    expect(ask).not.toHaveTextContent(/off the list/);
    expect(byId('live-safes-remove-no')).toHaveTextContent('Go on showing it');
    expect(byId('live-safes-remove-yes')).toHaveTextContent('Stop showing');
    // The heading it stands under still says what it is.
    expect(byId('live-safes-found')).toHaveTextContent('Found, not on your list');
    tap('live-safes-remove-no');
    expect(all('live-safes-found-row')).toHaveLength(1);
    tap('live-safes-remove');
    tap('live-safes-remove-yes');
    await waitFor(() => gone('live-safes-found-row'));
    gone('live-safes-row');
    await again();
    gone('live-safes-found-row');
    gone('live-safes-row');
  });

  it('says why the list may be short when the service is down, and still shows what the phone knows', async () => {
    await open();
    await addByAddress(SAFE, 'Family');
    fake.down = 503;
    await again();
    expect(byId('live-safes-row')).toHaveTextContent('Family');
    expect(byId('live-safes-service')).toHaveTextContent(/Safe's service did not answer/);
    expect(byId('live-safes-service')).toHaveTextContent(/Safe's service did not answer\. You can still add a shared wallet by its address\./);
  });

  it('says only that the service did not answer when nothing was found, under no heading that says something was', async () => {
    fake.down = 503;
    await open();
    expect(byId('live-safes-found')).not.toHaveTextContent(/Found, not on your list/);
    expect(byId('live-safes-service')).toHaveTextContent(/Safe's service did not answer\. You can still add a shared wallet by its address\./);
    gone('live-safes-found-row');
    gone('live-safes-row');
  });

  it('keeps the heading over what was found when the service is down just now', async () => {
    fake.owned = [SAFE];
    await open();
    expect(all('live-safes-found-row')).toHaveLength(1);
    fake.down = 503;
    await again();
    expect(all('live-safes-found-row')).toHaveLength(1);
    expect(byId('live-safes-found')).toHaveTextContent('Found, not on your list');
    expect(byId('live-safes-service')).toHaveTextContent(/Safe's service did not answer/);
  });

  it('says how many the service named that could not be read, and when one was not checked just now', async () => {
    await open();
    await addByAddress(SAFE);
    fake.owned = [SECOND, THIRD];
    fake.nodeDown = true;
    await again();
    expect(byId('live-safes-service')).toHaveTextContent(/2 that Safe's service named could not be read/);
    expect(byId('live-safes-row')).toHaveTextContent(/could not be checked just now/);
  });

  it('asks the service again on Refresh, and never by itself', async () => {
    await open();
    expect(owners()).toHaveLength(1);
    fake.owned = [SAFE];
    tap('live-safes-refresh');
    await waitFor(() => expect(all('live-safes-found-row')).toHaveLength(1));
    expect(owners()).toHaveLength(2);
  });

  it('says on a row what can spend without the owners, what can block them, and that this account only looks', async () => {
    fake.modules = [PAYEE];
    fake.guard = PAYEE;
    fake.handler = PAYEE;
    fake.owners = [O2, O3];
    await open();
    await addByAddress(SAFE);
    const row = byId('live-safes-row');
    expect(row).toHaveTextContent(/module can spend from it without any signature/);
    expect(row).toHaveTextContent(/guard contract can block/);
    expect(row).toHaveTextContent(/helper contract that is not Safe's own/);
    expect(row).toHaveTextContent(/not one of its owners/);
  });

  it('says of a row it could not check that what else can spend from it is not known, not only that it is as before', async () => {
    fake.modules = [PAYEE];
    await open();
    await addByAddress(SAFE);
    expect(byId('live-safes-row')).toHaveTextContent(/module can spend from it without any signature/);
    fake.nodeDown = true;
    await again();
    // The warning is of a read, and there was none: the row must not pass for a wallet with nothing to warn of.
    expect(byId('live-safes-row')).toHaveTextContent(
      'It could not be checked just now. Its owners and how many must sign are as they were last time, and whether anything else can spend from it is not known.',
    );
  });

  it('renames one, on this phone', async () => {
    await open();
    await addByAddress(SAFE, 'Family');
    tap('live-safes-rename');
    type('live-safes-name-input', 'Home');
    tap('live-safes-name-save');
    await waitFor(() => expect(byId('live-safes-row')).toHaveTextContent('Home'));
    await again();
    expect(byId('live-safes-row')).toHaveTextContent('Home');
  });

  it('breaks a name that is one long word, so it stays under the buttons and inside the row', async () => {
    const long = 'W'.repeat(40);
    await open();
    await addByAddress(SAFE, long);
    const name = within(byId('live-safes-row')).getByText(long);
    expect(name).toHaveStyle({ overflowWrap: 'anywhere' });
  });

  it('breaks a name that is one long word in the question before it is taken off, inside its card', async () => {
    const long = 'W'.repeat(40);
    await open();
    await addByAddress(SAFE, long);
    tap('live-safes-remove');
    const ask = byId('live-safes-remove-ask');
    expect(ask).toHaveTextContent(`Take ${long} off the list?`);
    expect(ask).toHaveStyle({ overflowWrap: 'anywhere' });
  });

  it('takes one off the list only after asking, and says it only stops being shown', async () => {
    fake.owned = [SAFE];
    await open();
    await addByAddress(SAFE, 'Family');
    tap('live-safes-remove');
    expect(byId('live-safes-remove-ask')).toHaveTextContent(/only stops being shown/);
    expect(byId('live-safes-remove-ask')).toHaveTextContent(/what it holds/);
    tap('live-safes-remove-no');
    expect(byId('live-safes-row')).toHaveTextContent('Family');
    tap('live-safes-remove');
    tap('live-safes-remove-yes');
    await waitFor(() => gone('live-safes-row'));
    // The service still names it: it stays off.
    await again();
    gone('live-safes-row');
    gone('live-safes-found-row');
  });

  it('says so on a network without shared wallets, and offers nothing to make', async () => {
    as(K1, 'epix');
    await open();
    expect(byId('live-safes-problem')).toHaveTextContent(/not on this network/);
    gone('live-safes-new');
    gone('live-safes-add');
    expect(fake.service).toEqual([]);
  });

  it('asks for an Ethereum-type account when the open one is of another kind', async () => {
    as(K1, null);
    signer.family = 'utxo';
    await open();
    expect(byId('live-safes-problem')).toHaveTextContent(/Ethereum-type account/);
    gone('live-safes-new');
    expect(fake.service).toEqual([]);
  });
});

describe('what the list says of money and of who can sign', () => {
  it.each([
    ['network', () => as(K1, 'ethereum'), 'Ethereum'],
    ['account', () => as(STRANGER_KEY), 'Base'],
  ])('is back on the list when the %s changes while one shared wallet is open', async (_what, change, network) => {
    await open();
    await addByAddress(SAFE, 'Family');
    tap('live-safes-open');
    await waitFor(() => byId('live-safe-card'));
    await act(async () => change());
    gone('live-safe-card');
    expect(screen.getByRole('heading', { name: 'Shared wallets' })).toBeInTheDocument();
    await waitFor(() => expect(byId('live-safes-about')).toHaveTextContent(`These are on ${network}.`));
  });

  it('says the service has more than it gave, also when nothing was found', async () => {
    const node = fake.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes('/owners/')
        ? new Response(JSON.stringify({ count: 1, next: null, results: [{ address: 'unreadable' }] }))
        : node(input, init),
    );
    await open();
    expect(byId('live-safes-service')).toHaveTextContent(/Safe's service has more than it gave/);
    gone('live-safes-found-row');
  });

  it('says on a row that this app cannot sign for its version, and may not show all that can spend from it', async () => {
    fake.singleton = '0x34CfAC646f301356fAa8B21e94227e3583Fe3F5F';
    await open();
    await addByAddress(SAFE);
    // Modules that cannot be read count as none: no warning of one is no word that there is none.
    expect(byId('live-safes-row')).toHaveTextContent('This app cannot sign or send for its version. You can look, but it may not show everything that can spend from it.');
  });

  it('draws a module and a foreign helper on a row as danger, and a guard as a warning', async () => {
    fake.handler = PAYEE;
    fake.modules = [O3];
    fake.guard = O2;
    await open();
    await addByAddress(SAFE);
    const drawn = (words: RegExp) => within(byId('live-safes-row')).getByText(words).getAttribute('style');
    expect(drawn(/module can spend/)).toContain('var(--danger)');
    expect(drawn(/helper contract/)).toContain('var(--danger)');
    expect(drawn(/guard contract/)).toContain('var(--warning)');
  });

  it('draws them the same way over one that is not added yet', async () => {
    fake.handler = PAYEE;
    fake.modules = [O3];
    fake.guard = O2;
    await open();
    await lookUp(SAFE);
    const warnings = within(await waitFor(() => byId('live-safes-found-warnings')));
    const banner = (words: RegExp) => warnings.getByText(words).closest('.banner');
    expect(banner(/module can spend/)).toHaveClass('danger');
    expect(banner(/helper contract/)).toHaveClass('danger');
    expect(banner(/guard contract/)).toHaveClass('warning');
  });
});

describe('the list while it looks, its names, and what can be tapped', () => {
  /** The service's answer held back, so that the screen is seen while it still looks. Returns what lets it go. */
  function holdService() {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const node = fake.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/owners/')) await held;
      return node(input, init);
    });
    return release;
  }

  it('says it is looking, not that there are none, until the first look is done', async () => {
    const answer = holdService();
    render(<LiveSharedWallets onBack={vi.fn()} />);
    await waitFor(() => expect(byId('live-safes-empty')).toHaveTextContent('Looking…'));
    expect(byId('live-safes-empty')).not.toHaveTextContent('No shared wallets yet');
    answer();
    await waitFor(() => expect(byId('live-safes-empty')).toHaveTextContent('No shared wallets yet'));
  });

  it('does not call a row unchecked while it is still being checked', async () => {
    await open();
    await addByAddress(SAFE, 'Family');
    cleanup();
    const answer = holdService();
    render(<LiveSharedWallets onBack={vi.fn()} />);
    await waitFor(() => byId('live-safes-row'));
    expect(useSafeList.getState().loading).toBe(true);
    expect(byId('live-safes-row')).not.toHaveTextContent(/could not be checked/);
    answer();
    await waitFor(() => expect(useSafeList.getState().loading).toBe(false));
    expect(byId('live-safes-row')).not.toHaveTextContent(/could not be checked/);
  });

  it('starts the name box with the name it has, and saves on Enter', async () => {
    await open();
    await addByAddress(SAFE, 'Family');
    tap('live-safes-rename');
    expect(byId('live-safes-name-input')).toHaveValue('Family');
    type('live-safes-name-input', 'Home');
    fireEvent.keyDown(byId('live-safes-name-input'), { key: 'Enter' });
    await waitFor(() => expect(byId('live-safes-row')).toHaveTextContent('Home'));
  });

  it.each([
    ['Escape', () => fireEvent.keyDown(byId('live-safes-name-input'), { key: 'Escape' })],
    ['the cross', () => tap('live-safes-name-cancel')],
  ])('changes no name on %s', async (_what, leave) => {
    await open();
    await addByAddress(SAFE, 'Family');
    tap('live-safes-rename');
    type('live-safes-name-input', 'Other');
    leave();
    expect(byId('live-safes-row')).toHaveTextContent('Family');
    tap('live-safes-rename');
    expect(byId('live-safes-name-input')).toHaveValue('Family');
    await again();
    expect(byId('live-safes-row')).toHaveTextContent('Family');
  });

  it('takes only the name box away on the phone’s Back, and leaves the page on the next', async () => {
    const onBack = await open();
    await addByAddress(SAFE, 'Family');
    tap('live-safes-rename');
    pressPhoneBack();
    gone('live-safes-name-input');
    expect(byId('live-safes-row')).toHaveTextContent('Family');
    expect(onBack).not.toHaveBeenCalled();
    pressPhoneBack();
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('looks up at once an address the camera read', async () => {
    camera.read.mockResolvedValue(SAFE);
    await open();
    tap('live-safes-add');
    fireEvent.click(screen.getByRole('button', { name: 'Scan a QR code' }));
    await waitFor(() => expect(byId('live-safes-found-card')).toHaveTextContent(SAFE));
    expect(byId('live-safes-address')).toHaveValue(SAFE);
  });

  it('cannot look up with nothing typed', async () => {
    await open();
    tap('live-safes-add');
    expect(byId('live-safes-check')).toBeDisabled();
    type('live-safes-address', '   ');
    expect(byId('live-safes-check')).toBeDisabled();
    type('live-safes-address', SAFE);
    expect(byId('live-safes-check')).toBeEnabled();
  });

  it('takes away a refusal once the text is changed', async () => {
    await open();
    await lookUp('0x12');
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/not an address/));
    type('live-safes-address', '0x123');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('cannot be refreshed on a network without shared wallets', async () => {
    as(K1, 'epix');
    await open();
    expect(byId('live-safes-refresh')).toBeDisabled();
  });
});

describe('adding one by its address', () => {
  it('shows its address whole in the box, wrapped in two rows', async () => {
    await open();
    tap('live-safes-add');
    const box = byId('live-safes-address') as HTMLTextAreaElement;
    expect(box.tagName).toBe('TEXTAREA');
    expect(box.rows).toBe(2);
    expect(box).toHaveClass('mono');
    expect(box).toHaveStyle({ wordBreak: 'break-all' });
  });

  it.each([
    ['what is not an address', '0x12', /not an address/],
    ['an address with a typo in its capitals', SAFE.replace('e', 'E'), /typo: its capital letters do not add up/],
    ['an address with nothing at it', THIRD, /^There is no shared wallet at this address on Base\. If it is on another network, switch to that network first\.$/],
    ['an address written for another network', `eth:${SAFE}`, /written for another network, not Base/],
  ])('refuses %s, and says why', async (_what, text, words) => {
    await open();
    await lookUp(text);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(words));
    gone('live-safes-found-card');
    gone('live-safes-add-save');
  });

  it('refuses a contract that is not a shared wallet', async () => {
    fake.others[SECOND.toLowerCase()] = { code: '0x6001600101' };
    await open();
    await lookUp(SECOND);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/not a shared wallet/));
    gone('live-safes-add-save');
  });

  it('takes the address as Safe’s own app copies it, and shows what is there before it is added', async () => {
    await open();
    await lookUp(`base:${SAFE}`);
    const card = await waitFor(() => byId('live-safes-found-card'));
    expect(card).toHaveTextContent(SAFE);
    expect(card).toHaveTextContent('2 of 3 owners must sign');
    expect(card).toHaveTextContent(/Account 1.*is one of the owners/);
    expect(within(card).getAllByTestId('live-safes-found-owner')).toHaveLength(3);
    expect(within(card).getAllByTestId('live-safes-found-owner')[1]).toHaveTextContent(O2);
    // Nothing is on the list until the person says so.
    expect(useSafeList.getState().rows).toEqual([]);
  });

  it('warns before adding one whose helper contract is not Safe’s, one with a module, and one with a guard', async () => {
    fake.handler = PAYEE;
    fake.modules = [O3];
    fake.guard = O2;
    await open();
    await lookUp(SAFE);
    const warnings = await waitFor(() => byId('live-safes-found-warnings'));
    expect(warnings).toHaveTextContent(/helper contract that is not Safe's own can sign for it/);
    expect(warnings).toHaveTextContent(/module can spend from it without any signature/);
    expect(warnings).toHaveTextContent(/guard contract can block/);
  });

  it('says when this account is not an owner of it, and adds it to look at all the same', async () => {
    as(STRANGER_KEY);
    await open();
    await lookUp(SAFE);
    await waitFor(() => expect(byId('live-safes-found-card')).toHaveTextContent(/not one of the owners.*can look.*cannot sign/));
    tap('live-safes-add-save');
    await waitFor(() => expect(byId('live-safes-row')).toHaveTextContent(SAFE));
  });

  it('forgets what was read once the address is typed over', async () => {
    await open();
    await lookUp(SAFE);
    await waitFor(() => byId('live-safes-found-card'));
    type('live-safes-address', SECOND);
    gone('live-safes-found-card');
    gone('live-safes-add-save');
  });

  it('can look up another address when the first was typed over before its answer came', async () => {
    await open();
    await lookUp(SAFE);
    type('live-safes-address', THIRD);
    // Time for the answer about the first address to arrive.
    await new Promise((r) => setTimeout(r, 200));
    gone('live-safes-found-card');
    expect(byId('live-safes-check')).toBeEnabled();
    tap('live-safes-check');
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/^There is no shared wallet at this address on Base\. If it is on another network, switch to that network first\.$/));
  });

  it.each([
    ['what was found', SAFE, THIRD],
    ['why it was refused', THIRD, SAFE],
  ])('does not show %s for an address typed over before the answer came', async (_what, first, then) => {
    // An answer that is not shown leaves nothing on the screen to wait for: it is waited for where it is given.
    const check = vi.fn(realCheck);
    useSafeList.setState({ check });
    await open();
    await lookUp(first);
    type('live-safes-address', then);
    await act(async () => void (await check.mock.results[0].value));
    gone('live-safes-found-card');
    gone('live-safes-add-save');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('says to switch to an Ethereum-type account when none is open, not that this one is no owner', async () => {
    signer.family = 'utxo';
    await open();
    await lookUp(SAFE);
    const card = await waitFor(() => byId('live-safes-found-card'));
    expect(card).toHaveTextContent('Switch to an Ethereum-type account of yours to sign for it.');
    expect(card).not.toHaveTextContent(/not one of the owners/);
  });

  it('stands an owner I know by its name on the card', async () => {
    useLiveStore.setState({ addressBook: [{ label: 'Ana', address: O2 }] });
    await open();
    await lookUp(SAFE);
    const card = await waitFor(() => byId('live-safes-found-card'));
    const [first, second, third] = within(card).getAllByTestId('live-safes-found-owner');
    expect(first).toHaveTextContent(`Account 1${O1}`);
    expect(second).toHaveTextContent(`Ana${O2}`);
    expect(third).toHaveTextContent(`Owner${O3}`);
  });

  it('says one is on the list already, and opens it', async () => {
    await open();
    await addByAddress(SAFE, 'Family');
    await lookUp(SAFE);
    // Named, so that it is not read as the account the words before it speak of.
    await waitFor(() => expect(byId('live-safes-found-card')).toHaveTextContent(/This shared wallet is on your list already\./));
    gone('live-safes-add-save');
    tap('live-safes-add-open');
    await waitFor(() => expect(byId('live-safe-card')).toHaveTextContent(SAFE));
  });

  it('leaves a gap between the words at the top and the first field', async () => {
    await open();
    tap('live-safes-add');
    expect(screen.getByText(/^Paste the address of a shared wallet/)).toHaveStyle({ marginBottom: '14px' });
  });

  it('goes back to the list without adding', async () => {
    await open();
    await lookUp(SAFE);
    await waitFor(() => byId('live-safes-found-card'));
    tap('live-safe-back');
    expect(byId('live-safes-empty')).toBeInTheDocument();
  });
});

describe('a new shared wallet, on the list', () => {
  /** The form with a second owner and a name, reviewed, ticked and sent. */
  async function make(name = 'Family') {
    tap('live-safes-new');
    type('live-newsafe-name', name);
    type('live-newsafe-owner-address', O2);
    tap('live-newsafe-owner-add');
    tap('live-newsafe-review-button');
    await waitFor(() => byId('live-newsafe-review'));
    tap('live-safe-arm');
    type('live-safe-password', 'right');
    tap('live-safe-confirm');
    await waitFor(() => byId('live-safes-making'));
  }
  /** Where the factory said it would be: kept on the phone, and never to be on the screen before it is there. */
  const predicted = async () => (await getStorage().get<Array<{ address: string }>>('safeNew'))![0].address;

  it('says it is being made, shows no address to pay into yet, and does not list it', async () => {
    await open();
    await make();
    const banner = byId('live-safes-making');
    expect(banner).toHaveTextContent(/Family is being made on Base/);
    expect(banner).toHaveTextContent(/Do not pay into it yet/);
    expect(banner).not.toHaveTextContent(await predicted());
    expect(within(banner).getByRole('link', { name: 'Open in explorer' })).toHaveAttribute('href', expect.stringContaining(useSafeList.getState().making[0].txid));
    gone('live-safes-row');
    expect(fake.broadcast).toHaveLength(1);
  });

  it('finds it again after the app was closed, and shows its address only once it is made, for this network alone', async () => {
    await open();
    await make();
    const address = await predicted();
    await again();
    await waitFor(() => expect(byId('live-safes-making')).toHaveTextContent(/Family is being made on Base/));
    expect(document.body).not.toHaveTextContent(address);
    fake.receipt = 'success';
    await waitFor(() => expect(byId('live-safes-making')).toHaveTextContent(/Family is made/), { timeout: 8_000 });
    const banner = byId('live-safes-making');
    expect(banner).toHaveTextContent(address);
    expect(banner).toHaveTextContent(/You can pay into it/);
    expect(banner).toHaveTextContent(/same address on another network is not this shared wallet/);
    expect(banner).toHaveTextContent(/money sent there can be lost/);
    await waitFor(() => expect(byId('live-safes-row')).toHaveTextContent('Family'));
    expect(byId('live-safes-row')).toHaveTextContent('2 of 2 must sign');
    tap('live-safes-making-dismiss');
    await waitFor(() => gone('live-safes-making'));
    expect(byId('live-safes-row')).toHaveTextContent(address);
  });

  it('says a different one was made, not to pay into it, and does not list it', async () => {
    fake.receipt = 'success';
    fake.madeAs = { threshold: 1 };
    await open();
    await make();
    await waitFor(() => expect(byId('live-safes-making')).toHaveTextContent(/not the one you asked for/));
    expect(byId('live-safes-making')).toHaveTextContent(/Do not pay into it/);
    expect(byId('live-safes-making')).not.toHaveTextContent(await predicted());
    gone('live-safes-row');
    tap('live-safes-making-dismiss');
    await waitFor(() => gone('live-safes-making'));
  });

  it('copies the address of one that is made, exactly', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    fake.receipt = 'success';
    await open();
    await make();
    await waitFor(() => expect(byId('live-safes-making')).toHaveTextContent(/Family is made/), { timeout: 8_000 });
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: "Copy the shared wallet's address" })));
    expect(writeText).toHaveBeenCalledWith(await predicted());
  });

  it('says it was not made when the network refused it', async () => {
    fake.receipt = 'reverted';
    await open();
    await make();
    await waitFor(() => expect(byId('live-safes-making')).toHaveTextContent(/was not made/));
    expect(byId('live-safes-making')).not.toHaveTextContent(await predicted());
    gone('live-safes-row');
  });

  it('says after five minutes that it may never arrive and that nothing was paid into it, and lets the person stop waiting', async () => {
    await open();
    await make();
    // The store's own clock for this is its test's; here it is what the screen says of one that is late.
    useSafeList.setState((s) => ({ making: s.making.map((m) => ({ ...m, late: true })) }));
    await waitFor(() => expect(byId('live-safes-making')).toHaveTextContent(/may never arrive/));
    const banner = byId('live-safes-making');
    expect(banner).toHaveTextContent(/[Nn]othing was paid into it/);
    expect(within(banner).getByRole('link', { name: 'Open in explorer' })).toBeInTheDocument();
    expect(byId('live-safes-making-dismiss')).toHaveTextContent('Stop waiting');
    tap('live-safes-making-dismiss');
    await waitFor(() => gone('live-safes-making'));
    await again();
    gone('live-safes-making');
  });

  it.each([
    ['another screen is opened', async () => (tap('live-safes-add'), tap('live-safe-back'))],
    ['the network changes', () => act(async () => as(K1, 'ethereum'))],
  ])('takes away what was said after making one once %s', async (_what, change) => {
    fake.silent = 'lost';
    await open();
    await make();
    expect(byId('live-safes-notice')).toHaveTextContent(/not known yet whether it went/);
    await change();
    gone('live-safes-notice');
  });

  it('asks the node again on Look again for a late one, which does not look by itself', async () => {
    await open();
    await make();
    // Sent six minutes ago, by what the phone keeps: late as soon as the list is opened again.
    const sent = await getStorage().get<Array<Record<string, unknown>>>('safeNew');
    await getStorage().set('safeNew', sent!.map((p) => ({ ...p, at: Date.now() - 6 * 60_000 })));
    await again();
    await waitFor(() => expect(byId('live-safes-making')).toHaveTextContent(/may never arrive/));
    // Time for its one look at the node to be over.
    await new Promise((r) => setTimeout(r, 200));
    fake.receipt = 'success';
    tap('live-safes-making-again');
    await waitFor(() => expect(byId('live-safes-making')).toHaveTextContent(/Family is made/), { timeout: 8_000 });
  });

  it('calls one made without a name "Your new shared wallet"', async () => {
    await open();
    await make('');
    expect(byId('live-safes-making')).toHaveTextContent('Your new shared wallet is being made on Base');
  });

  it('says it may be on its way when the node gave no answer to the sending', async () => {
    fake.silent = 'lost';
    await open();
    await make();
    expect(byId('live-safes-notice')).toHaveTextContent(/not known yet whether it went/);
    expect(byId('live-safes-making')).toHaveTextContent(/is being made/);
  });
});
