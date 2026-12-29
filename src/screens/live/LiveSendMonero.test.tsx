/**
 * @vitest-environment jsdom
 *
 * LiveSendMonero against a mocked store AND a mocked moneroSend.ts (that
 * file's own build/broadcast logic is covered by moneroSend.test.ts; this
 * file exercises the SCREEN: form validation and hand-off, the review step's
 * numbers and warnings, the arm + password gate, and the success step).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';
import { phoneLanguage } from '../../test/phoneLanguage';
import type { MoneroWalletHost } from '../../services/chain/monero/scanner';

const hoisted = vi.hoisted(() => ({
  state: {
    monero: {
      chain: { key: 'monero', displayName: 'Monero', explorerTxUrl: 'https://xmrchain.net/tx/{txid}' } as unknown,
      host: null as MoneroWalletHost | null,
      balance: { total: 2_000_000_000_000n, unlocked: 2_000_000_000_000n, height: 1, daemonHeight: 1 } as unknown,
      sync: null,
      error: null,
    },
    wallets: [
      { id: 'w1', name: 'Monero', network: 'xmr:mainnet', createdAt: 0, active: true, kind: 'seed', address: '4primary', passwordless: false, family: 'monero' },
    ] as Array<Record<string, unknown>>,
    activeWalletId: 'w1',
    addressBook: [] as Array<{ label: string; address: string }>,
    addContact: vi.fn((_label: string, _address: string) => ({ ok: true as const })),
    requirePasswordToSend: false,
    verifyPassword: vi.fn(async () => true),
    arm: vi.fn(),
    refresh: vi.fn(async () => {}),
  },
}));

vi.mock('../../store/liveStore', () => {
  const useLiveStore = (selector: (s: typeof hoisted.state) => unknown) => selector(hoisted.state);
  useLiveStore.getState = () => hoisted.state;
  // The real helper scopes by family; the Monero target is exactly the
  // 'monero' family (liveStore.monero.test.ts proves the real one).
  const walletsOnChain = (wallets: Array<{ family?: string }>, chainId: string) =>
    chainId === 'xmr:mainnet' ? wallets.filter((w) => w.family === 'monero') : [];
  return { useLiveStore, walletsOnChain };
});

const moneroSendMock = vi.hoisted(() => ({
  build: vi.fn(),
  broadcast: vi.fn(),
}));

vi.mock('../../store/moneroSend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../store/moneroSend')>();
  return {
    ...actual,
    buildMoneroSendPlan: (...args: unknown[]) => moneroSendMock.build(...args),
    broadcastMoneroPlan: (...args: unknown[]) => moneroSendMock.broadcast(...args),
  };
});

vi.mock('#platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#platform-native')>()),
  nativeScanQr: vi.fn(async () => {
    throw new Error('The scanner could not start.');
  }),
}));

import { LiveSendMonero, friendlyMoneroSendError } from './LiveSendMonero';
import { pressEveryBack, unanswered } from '../../test/pressBack';
import { MoneroSendError } from '../../store/moneroSend';
import { NavProvider, type NavContextValue } from './LiveNav';

const NAV: NavContextValue = { tab: 'assets', section: 'home', openTab: vi.fn(), openSettings: vi.fn() };
const ADDR = '4destinationAddress';

function renderScreen() {
  return render(
    <NavProvider value={NAV}>
      <LiveSendMonero onBack={vi.fn()} onDone={vi.fn()} />
    </NavProvider>,
  );
}

const draft = {
  metadata: 'meta',
  hash: 'preview',
  fee: 4_000_000n,
  amount: 1_000_000_000_000n,
  sizeBytes: 1500,
  destination: ADDR,
  sweep: false,
};

const plan = {
  draft,
  feeXmr: '0.000004',
  amountXmr: '1',
  totalXmr: '1.000004',
  warnings: [] as string[],
};

// Two real mainnet Monero addresses (the §2.3 vector wallet and the Monero
// project's donation address): the pickers filter the address book with the
// REAL validator, so the fixtures must decode.
const XMR_A = '43SMrTtLZsyZL81653f6b3BWpU5u6XZ2SRdAaM1MxLCGDcTq6mKi9D11ZgN2hbmCdS9j66xu8Wz3J9wgiwkYssLnEK44756';
const XMR_B = '44AFFq5kSiGBoZ4NMDwYtN18obc8AemS33DBLWs3H7otXft3XjrpDtQGv7SqSsaBYBb98uNbr2VBBEt7f2wfn3RVGQBEP3A';

describe('LiveSendMonero', () => {
  beforeEach(() => {
    hoisted.state.monero.host = { walletId: 'w1' } as unknown as MoneroWalletHost;
    hoisted.state.requirePasswordToSend = false;
    hoisted.state.monero.balance = { total: 2_000_000_000_000n, unlocked: 2_000_000_000_000n, height: 1, daemonHeight: 1 } as unknown;
    hoisted.state.wallets = [hoisted.state.wallets[0]];
    hoisted.state.addressBook = [];
    hoisted.state.addContact.mockClear();
    moneroSendMock.build.mockReset();
    moneroSendMock.broadcast.mockReset();
  });
  afterEach(cleanup);

  // A standard address is 95 characters and one with a payment ID 106: four rows of it on a narrow phone.
  it("shows the recipient's address whole in its box, wrapped in four rows", () => {
    renderScreen();
    const box = screen.getByTestId('live-xmr-send-to') as HTMLTextAreaElement;
    expect(box.tagName).toBe('TEXTAREA');
    expect(box.rows).toBe(4);
    expect(box).toHaveClass('mono');
    expect(box).toHaveStyle({ wordBreak: 'break-all' });
  });

  it('says "-", not 0, while no scan has answered', () => {
    hoisted.state.monero.balance = null;
    renderScreen();
    expect(screen.getByTestId('live-xmr-send-available').textContent).toBe('Available (unlocked): - XMR');
  });

  it('shows a closed banner when no Monero wallet is open', () => {
    hoisted.state.monero.host = null;
    renderScreen();
    expect(screen.getByTestId('live-xmr-send-closed')).toBeTruthy();
  });

  it('requires a recipient before building', async () => {
    renderScreen();
    fireEvent.click(screen.getByTestId('live-xmr-send-submit'));
    await waitFor(() => expect(screen.getByText('Recipient address is required.')).toBeTruthy());
    expect(moneroSendMock.build).not.toHaveBeenCalled();
  });

  it('Max sets sweep, builds a never-relayed sweep to this wallet and shows its amount in the field', async () => {
    const buildTx = vi.fn(async () => ({ amount: 1_999_970_000_000n, fee: 30_000_000n }));
    hoisted.state.monero.host = { walletId: 'w1', buildTx } as unknown as MoneroWalletHost;
    renderScreen();
    fireEvent.click(screen.getByTestId('live-xmr-send-sweep'));
    const input = screen.getByTestId('live-xmr-send-amount') as HTMLInputElement;
    expect(input).toBeDisabled();
    await waitFor(() => expect(input.value).toBe('1.99997'));
    expect(buildTx).toHaveBeenCalledWith(expect.objectContaining({ sweep: true, amountPico: 0n }));
  });

  it('submits to buildMoneroSendPlan with to/amount/priority/sweep and shows the review on success', async () => {
    moneroSendMock.build.mockResolvedValue(plan);
    renderScreen();
    fireEvent.change(screen.getByTestId('live-xmr-send-to'), { target: { value: ADDR } });
    fireEvent.change(screen.getByTestId('live-xmr-send-amount'), { target: { value: '1' } });
    fireEvent.click(screen.getByTestId('live-xmr-send-priority-elevated'));
    fireEvent.click(screen.getByTestId('live-xmr-send-submit'));
    await waitFor(() => expect(moneroSendMock.build).toHaveBeenCalledWith({ to: ADDR, amount: '1', priority: 'elevated', sweep: false }));
    await waitFor(() => expect(screen.getByTestId('live-xmr-send-review')).toBeTruthy());
    expect(screen.getByTestId('live-xmr-send-fee').textContent).toContain('0.000004');
    expect(screen.getByTestId('live-xmr-send-total').textContent).toContain('1.000004');
  });

  it.each([
    ['writes decimals with a comma', 'de-DE', '1.5'],
    ['writes them with a point, where the comma is left to be refused', 'en-US', '1,5'],
  ])('gives the store 1,5 as the phone that %s reads it', async (_, language, amount) => {
    phoneLanguage(language);
    moneroSendMock.build.mockResolvedValue(plan);
    renderScreen();
    fireEvent.change(screen.getByTestId('live-xmr-send-to'), { target: { value: ADDR } });
    fireEvent.change(screen.getByTestId('live-xmr-send-amount'), { target: { value: '1,5' } });
    fireEvent.click(screen.getByTestId('live-xmr-send-submit'));
    await waitFor(() => expect(moneroSendMock.build).toHaveBeenCalledWith(expect.objectContaining({ amount })));
  });

  it('shows an inline field error when the plan build fails with invalid-address', async () => {
    moneroSendMock.build.mockRejectedValue(new MoneroSendError('invalid-address', 'Enter a valid mainnet Monero address.'));
    renderScreen();
    fireEvent.change(screen.getByTestId('live-xmr-send-to'), { target: { value: 'bad' } });
    fireEvent.change(screen.getByTestId('live-xmr-send-amount'), { target: { value: '1' } });
    fireEvent.click(screen.getByTestId('live-xmr-send-submit'));
    await waitFor(() => expect(screen.getByText('Enter a valid mainnet Monero address.')).toBeTruthy());
  });

  it('renders every plan warning on the review step', async () => {
    moneroSendMock.build.mockResolvedValue({ ...plan, warnings: ['0.5 XMR is still locked.'] });
    renderScreen();
    fireEvent.change(screen.getByTestId('live-xmr-send-to'), { target: { value: ADDR } });
    fireEvent.change(screen.getByTestId('live-xmr-send-amount'), { target: { value: '1' } });
    fireEvent.click(screen.getByTestId('live-xmr-send-submit'));
    await waitFor(() => expect(screen.getByTestId('live-xmr-send-warning-0').textContent).toBe('0.5 XMR is still locked.'));
  });

  it('with Require password to send on, Confirm & Send is disabled until the arm checkbox is checked', async () => {
    hoisted.state.requirePasswordToSend = true;
    moneroSendMock.build.mockResolvedValue(plan);
    renderScreen();
    fireEvent.change(screen.getByTestId('live-xmr-send-to'), { target: { value: ADDR } });
    fireEvent.change(screen.getByTestId('live-xmr-send-amount'), { target: { value: '1' } });
    fireEvent.click(screen.getByTestId('live-xmr-send-submit'));
    await waitFor(() => expect(screen.getByTestId('live-xmr-broadcast')).toBeDisabled());
    fireEvent.click(screen.getByTestId('live-xmr-arm-checkbox'));
    expect(screen.getByTestId('live-xmr-broadcast')).not.toBeDisabled();
  });

  it('a double click while the password is being checked sends once', async () => {
    hoisted.state.requirePasswordToSend = true;
    let release: (ok: boolean) => void = () => {};
    const passwordChecked = new Promise<boolean>((resolve) => { release = resolve; });
    hoisted.state.verifyPassword = vi.fn(() => passwordChecked);
    moneroSendMock.build.mockResolvedValue(plan);
    moneroSendMock.broadcast.mockResolvedValue({ txid: 'the-real-txid' });
    renderScreen();
    fireEvent.change(screen.getByTestId('live-xmr-send-to'), { target: { value: ADDR } });
    fireEvent.change(screen.getByTestId('live-xmr-send-amount'), { target: { value: '1' } });
    fireEvent.click(screen.getByTestId('live-xmr-send-submit'));
    await waitFor(() => expect(screen.getByTestId('live-xmr-send-password')).toBeTruthy());
    fireEvent.click(screen.getByTestId('live-xmr-arm-checkbox'));
    fireEvent.change(screen.getByTestId('live-xmr-send-password'), { target: { value: 'right' } });
    fireEvent.click(screen.getByTestId('live-xmr-broadcast'));
    fireEvent.click(screen.getByTestId('live-xmr-broadcast'));
    release(true);
    await waitFor(() => expect(moneroSendMock.broadcast).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(moneroSendMock.broadcast).toHaveBeenCalledTimes(1);
    expect(hoisted.state.verifyPassword).toHaveBeenCalledTimes(1);
  });

  it('asks for the wallet password before broadcasting when requirePasswordToSend is on', async () => {
    hoisted.state.requirePasswordToSend = true;
    hoisted.state.verifyPassword = vi.fn(async () => false);
    moneroSendMock.build.mockResolvedValue(plan);
    renderScreen();
    fireEvent.change(screen.getByTestId('live-xmr-send-to'), { target: { value: ADDR } });
    fireEvent.change(screen.getByTestId('live-xmr-send-amount'), { target: { value: '1' } });
    fireEvent.click(screen.getByTestId('live-xmr-send-submit'));
    await waitFor(() => expect(screen.getByTestId('live-xmr-send-password')).toBeTruthy());
    fireEvent.click(screen.getByTestId('live-xmr-arm-checkbox'));
    fireEvent.change(screen.getByTestId('live-xmr-send-password'), { target: { value: 'wrong' } });
    fireEvent.click(screen.getByTestId('live-xmr-broadcast'));
    await waitFor(() => expect(screen.getByTestId('live-xmr-send-password-error')).toBeTruthy());
    expect(moneroSendMock.broadcast).not.toHaveBeenCalled();
  });

  it('broadcasts and shows the success step with the txid and an explorer link', async () => {
    moneroSendMock.build.mockResolvedValue(plan);
    moneroSendMock.broadcast.mockResolvedValue({ txid: 'the-real-txid' });
    renderScreen();
    fireEvent.change(screen.getByTestId('live-xmr-send-to'), { target: { value: ADDR } });
    fireEvent.change(screen.getByTestId('live-xmr-send-amount'), { target: { value: '1' } });
    fireEvent.click(screen.getByTestId('live-xmr-send-submit'));
    await waitFor(() => expect(screen.getByTestId('live-xmr-broadcast')).toBeTruthy());
    fireEvent.click(screen.getByTestId('live-xmr-broadcast'));
    await waitFor(() => expect(screen.getByTestId('live-xmr-send-txid').textContent).toContain('the-real-txid'));
    const link = screen.getByTestId('live-xmr-send-explorer-link') as HTMLAnchorElement;
    expect(link.href).toBe('https://xmrchain.net/tx/the-real-txid');
  });

  it('a broadcast failure shows an inline error and stays on the review step', async () => {
    moneroSendMock.build.mockResolvedValue(plan);
    moneroSendMock.broadcast.mockRejectedValue(new Error('not enough money'));
    renderScreen();
    fireEvent.change(screen.getByTestId('live-xmr-send-to'), { target: { value: ADDR } });
    fireEvent.change(screen.getByTestId('live-xmr-send-amount'), { target: { value: '1' } });
    fireEvent.click(screen.getByTestId('live-xmr-send-submit'));
    await waitFor(() => expect(screen.getByTestId('live-xmr-broadcast')).toBeTruthy());
    fireEvent.click(screen.getByTestId('live-xmr-broadcast'));
    await waitFor(() => expect(screen.getByTestId('live-xmr-send-error').textContent).toMatch(/Insufficient unlocked XMR/));
    expect(screen.getByTestId('live-xmr-send-review')).toBeTruthy();
    // .banner is a flex row: the line and its note are one block in it, not two columns.
    const banner = screen.getByTestId('live-xmr-send-error');
    expect(banner.childNodes).toHaveLength(1);
    expect(banner.firstElementChild?.textContent).toMatch(/Insufficient unlocked XMR.*may still have accepted it/);
  });

  it('Max is disabled while the unlocked balance is 0 (nothing to sweep)', () => {
    hoisted.state.monero.balance = { total: 0n, unlocked: 0n, height: 1, daemonHeight: 1 } as unknown;
    renderScreen();
    expect(screen.getByTestId('live-xmr-send-sweep')).toBeDisabled();
  });

  it('reads the unlocked balance from the open wallet: a stale 0 in the store no longer greys out Max', async () => {
    hoisted.state.monero.balance = { total: 1_000_000_000_000n, unlocked: 0n, height: 1, daemonHeight: 1 } as unknown;
    hoisted.state.monero.host = { balance: async () => ({ total: 1_000_000_000_000n, unlocked: 1_000_000_000_000n, height: 5, daemonHeight: 5 }) } as unknown as MoneroWalletHost;
    renderScreen();
    await waitFor(() => expect(screen.getByTestId('live-xmr-send-sweep')).not.toBeDisabled());
    expect(screen.getByTestId('live-xmr-send-available').textContent).toContain('1 XMR');
  });

  it('shows how much is still locked, and disables the percentages with nothing unlocked', () => {
    hoisted.state.monero.balance = { total: 500_000_000_000n, unlocked: 0n, height: 1, daemonHeight: 1 } as unknown;
    renderScreen();
    expect(screen.getByTestId('live-xmr-send-locked').textContent).toContain('0.5 XMR still locked');
    expect(screen.getByTestId('live-xmr-send-amt-75')).toBeDisabled();
  });

  it('with nothing unlocked no chip can be pressed, and the row gives each the one dead look', () => {
    hoisted.state.monero.balance = { total: 500_000_000_000n, unlocked: 0n, height: 1, daemonHeight: 1 } as unknown;
    renderScreen();
    for (const which of ['amt-25', 'amt-50', 'amt-75', 'sweep']) {
      const chip = screen.getByTestId(`live-xmr-send-${which}`);
      expect(chip).toBeDisabled();
      expect(chip.parentElement).toHaveClass('amt-chips');
      // A style of the chip's own would win over the row's rule.
      expect([chip.style.opacity, chip.style.cursor]).toEqual(['', '']);
    }
  });

  it('offers the address book scoped to Monero addresses, and fills the recipient', () => {
    hoisted.state.addressBook = [
      { label: 'XMR friend', address: XMR_B },
      { label: 'BTC friend', address: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4' },
      { label: 'EVR friend', address: 'Ef4EiYqL2C8LN6Y8AcV1shGFv6MV8hHCgF' },
    ];
    renderScreen();
    const select = screen.getByTestId('live-xmr-send-contacts') as HTMLSelectElement;
    const options = Array.from(select.options).map((o) => o.value).filter(Boolean);
    expect(options).toEqual([XMR_B]);
    fireEvent.change(select, { target: { value: XMR_B } });
    expect((screen.getByTestId('live-xmr-send-to') as HTMLInputElement).value).toBe(XMR_B);
  });

  it('offers the user\'s OTHER Monero wallets (never a UTXO or EVM one, never itself)', () => {
    hoisted.state.wallets = [
      hoisted.state.wallets[0],
      { id: 'w2', name: 'Imported XMR', network: 'xmr:mainnet', createdAt: 1, active: false, kind: 'seed', address: XMR_A, passwordless: false, family: 'monero' },
      { id: 'w3', name: 'Bitcoin', network: 'bitcoin-mainnet', createdAt: 1, active: false, kind: 'seed', address: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', passwordless: false, family: 'utxo' },
    ];
    renderScreen();
    expect(screen.getByTestId('live-xmr-send-wallet-0').textContent).toContain('Imported XMR');
    expect(screen.queryByTestId('live-xmr-send-wallet-1')).toBeNull();
    fireEvent.click(screen.getByTestId('live-xmr-send-wallet-0'));
    expect((screen.getByTestId('live-xmr-send-to') as HTMLInputElement).value).toBe(XMR_A);
  });

  it('can save a typed Monero recipient to the address book', () => {
    renderScreen();
    fireEvent.change(screen.getByTestId('live-xmr-send-to'), { target: { value: XMR_B } });
    fireEvent.click(screen.getByTestId('live-xmr-send-save-contact'));
    fireEvent.change(screen.getByTestId('live-xmr-send-contact-label'), { target: { value: 'XMR friend' } });
    fireEvent.click(screen.getByTestId('live-xmr-send-contact-save'));
    expect(hoisted.state.addContact).toHaveBeenCalledWith('XMR friend', XMR_B);
    expect(screen.getByText('Saved to address book.')).toBeTruthy();
  });

  it('does not offer to save an invalid address or one of the user\'s own wallets', () => {
    hoisted.state.wallets = [
      hoisted.state.wallets[0],
      { id: 'w2', name: 'Imported XMR', network: 'xmr:mainnet', createdAt: 1, active: false, kind: 'seed', address: XMR_A, passwordless: false, family: 'monero' },
    ];
    renderScreen();
    fireEvent.change(screen.getByTestId('live-xmr-send-to'), { target: { value: 'not an address' } });
    expect(screen.queryByTestId('live-xmr-send-save-contact')).toBeNull();
    fireEvent.change(screen.getByTestId('live-xmr-send-to'), { target: { value: XMR_A } });
    expect(screen.queryByTestId('live-xmr-send-save-contact')).toBeNull();
  });

  it('a send the network stopped says one plain line, not the engine words', () => {
    // The host's own error (Max calls it directly) and the send plan's (Review, Confirm).
    const fromHost = Object.assign(new Error('Failed to get earliest fork height'), { code: 'network' });
    expect(friendlyMoneroSendError(fromHost)).toMatch(/could not be reached/);
    expect(friendlyMoneroSendError(new MoneroSendError('network', 'Failed to commit tx'))).toMatch(/could not be reached/);
  });

  it('friendlyMoneroSendError words the raw wallet2 texts for the user', () => {
    expect(friendlyMoneroSendError(new Error('No unlocked balance in the specified account'))).toMatch(/Insufficient unlocked XMR/);
    expect(friendlyMoneroSendError(new Error('not enough unlocked money'))).toMatch(/Insufficient unlocked XMR/);
    expect(friendlyMoneroSendError(new Error('transaction would be too large'))).toMatch(/more than one Monero transaction/);
    expect(friendlyMoneroSendError(new Error('not enough outputs for specified ring size'))).toMatch(/decoys/);
    expect(friendlyMoneroSendError(new Error('daemon is busy'))).toMatch(/could not be reached/);
    // Unknown texts pass through unchanged rather than being swallowed.
    expect(friendlyMoneroSendError(new Error('something odd'))).toBe('something odd');
  });
  it('with Require password to send off, the review has no tick and no password field, and one click arms the gate and sends', async () => {
    moneroSendMock.build.mockResolvedValue(plan);
    renderScreen();
    fireEvent.change(screen.getByTestId('live-xmr-send-to'), { target: { value: ADDR } });
    fireEvent.change(screen.getByTestId('live-xmr-send-amount'), { target: { value: '1' } });
    fireEvent.click(screen.getByTestId('live-xmr-send-submit'));
    await waitFor(() => expect(screen.getByTestId('live-xmr-broadcast')).not.toBeDisabled());
    expect(screen.queryByTestId('live-xmr-arm-checkbox')).toBeNull();
    expect(screen.queryByTestId('live-xmr-send-password')).toBeNull();
    expect(screen.getByTestId('live-send-notice').textContent).toMatch(/^This sends real .+ and cannot be undone\.$/);
    fireEvent.click(screen.getByTestId('live-xmr-broadcast'));
    await waitFor(() => expect(hoisted.state.arm).toHaveBeenCalledWith(true));
  });

  it.each(['sent', 'refused'] as const)('Back while it is unanswered changes nothing, and the screen tells it was %s', async (end) => {
    const node = unanswered<{ txid: string }>();
    moneroSendMock.build.mockResolvedValue(plan);
    moneroSendMock.broadcast.mockReturnValue(node.answer);
    renderScreen();
    fireEvent.change(screen.getByTestId('live-xmr-send-to'), { target: { value: ADDR } });
    fireEvent.change(screen.getByTestId('live-xmr-send-amount'), { target: { value: '1' } });
    fireEvent.click(screen.getByTestId('live-xmr-send-submit'));
    fireEvent.click(await screen.findByTestId('live-xmr-broadcast'));

    pressEveryBack();
    expect(screen.getByTestId('live-xmr-send-review')).toBeTruthy();

    if (end === 'sent') {
      node.sent({ txid: 'the-real-txid' });
      expect((await screen.findByTestId('live-xmr-send-txid')).textContent).toContain('the-real-txid');
    } else {
      node.refused(new Error('not enough money'));
      expect((await screen.findByTestId('live-xmr-send-error')).textContent).not.toBe('');
      expect(screen.getByTestId('live-xmr-send-review')).toBeTruthy();
    }
  });

  describe('what is wrong is said at its box, for this press only', () => {
    const box = (testId: string) => screen.getByTestId(testId);
    const under = (testId: string) => box(testId).closest('.field')?.querySelector('.error')?.textContent ?? '';
    const red = () => ['live-xmr-send-to', 'live-xmr-send-amount'].map((id) => box(id).getAttribute('aria-invalid') === 'true');
    function press(to: string, amount: string) {
      fireEvent.change(box('live-xmr-send-to'), { target: { value: to } });
      fireEvent.change(box('live-xmr-send-amount'), { target: { value: amount } });
      fireEvent.click(box('live-xmr-send-submit'));
    }

    it('no address and an invalid one are told under the address, with that box red and not the amount', async () => {
      moneroSendMock.build.mockRejectedValue(new MoneroSendError('invalid-address', 'Enter a valid mainnet Monero address.'));
      renderScreen();
      press('', '1');
      await waitFor(() => expect(under('live-xmr-send-to')).toBe('Recipient address is required.'));
      expect(red()).toEqual([true, false]);
      press('bad', '1');
      await waitFor(() => expect(under('live-xmr-send-to')).toBe('Enter a valid mainnet Monero address.'));
      expect(red()).toEqual([true, false]);
    });

    it("each press shows its own errors: an amount's is under Amount and the address is clear, then the other way", async () => {
      renderScreen();
      press('', '1');
      await waitFor(() => expect(under('live-xmr-send-to')).not.toBe(''));
      press(ADDR, '');
      await waitFor(() => expect(under('live-xmr-send-amount')).toBe('Enter an amount, or use Max to sweep your whole spendable balance.'));
      expect(red()).toEqual([false, true]);
      moneroSendMock.build.mockRejectedValue(new MoneroSendError('invalid-amount', 'Enter an amount greater than 0.'));
      press(ADDR, '0');
      await waitFor(() => expect(under('live-xmr-send-amount')).toBe('Enter an amount greater than 0.'));
      expect(red()).toEqual([false, true]);
      press('', '1');
      await waitFor(() => expect(under('live-xmr-send-to')).toBe('Recipient address is required.'));
      expect(red()).toEqual([true, false]);
    });

    it("choosing a recipient takes the address box's error away", async () => {
      hoisted.state.addressBook = [{ label: 'XMR friend', address: XMR_B }];
      renderScreen();
      press('', '1');
      await waitFor(() => expect(under('live-xmr-send-to')).toBe('Recipient address is required.'));
      fireEvent.change(box('live-xmr-send-contacts'), { target: { value: XMR_B } });
      expect(under('live-xmr-send-to')).toBe('');
      expect(red()).toEqual([false, false]);
    });

    it('a scanner that will not start is told under the address, where its button is', async () => {
      vi.stubGlobal('__NATIVE__', true);
      try {
        renderScreen();
        fireEvent.click(box('live-xmr-send-scan'));
        await waitFor(() => expect(under('live-xmr-send-to')).toBe('The scanner could not start.'));
        expect(red()).toEqual([true, false]);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('a change of Amount takes its red words: typed and each share', async () => {
      moneroSendMock.build.mockRejectedValue(new MoneroSendError('invalid-amount', 'Enter an amount greater than 0.'));
      renderScreen();
      for (const change of [
        () => fireEvent.change(box('live-xmr-send-amount'), { target: { value: '1' } }),
        ...[25, 50, 75].map((pct) => () => fireEvent.click(box(`live-xmr-send-amt-${pct}`))),
      ]) {
        press(ADDR, '0');
        await waitFor(() => expect(under('live-xmr-send-amount')).toBe('Enter an amount greater than 0.'));
        change();
        expect(under('live-xmr-send-amount')).toBe('');
        expect(red()).toEqual([false, false]);
      }
    });

    it('a typed or pasted change of the address takes its red words', async () => {
      renderScreen();
      press('', '1');
      await waitFor(() => expect(under('live-xmr-send-to')).toBe('Recipient address is required.'));
      fireEvent.change(box('live-xmr-send-to'), { target: { value: ADDR } });
      expect(under('live-xmr-send-to')).toBe('');
      expect(red()).toEqual([false, false]);
    });
  });
});
