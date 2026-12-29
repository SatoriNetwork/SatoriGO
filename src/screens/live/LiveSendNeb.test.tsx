/**
 * @vitest-environment jsdom
 *
 * LiveSendNeb against a mocked store and a mocked engine barrel (the send
 * logic itself is covered by nebSend.test.ts). Exercises the screen: form
 * validation and hand-off, the full-width notices, Max, the review, the arm
 * and password gate and the success step.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';

const hoisted = vi.hoisted(() => ({
  state: {
    neb: {
      snapshot: { spendableTotal: 200_000_000n, maturingTotal: 0n, lock: { state: 'open' } } as unknown,
      pendingSend: null as unknown,
    },
    nebSend: null as unknown,
    loadingNebSend: false,
    buildNebSend: vi.fn(),
    confirmNebSend: vi.fn(),
    clearNebSend: vi.fn(),
    wallets: [
      { id: 'w1', name: 'NEB', network: 'neb:mainnet', createdAt: 0, active: true, kind: 'seed', address: 'neb1own', passwordless: false, family: 'neb' },
    ] as Array<Record<string, unknown>>,
    activeWalletId: 'w1',
    addressBook: [] as Array<{ label: string; address: string }>,
    addContact: vi.fn(() => ({ ok: true as const })),
    requirePasswordToSend: false,
    verifyPassword: vi.fn(async () => true),
    arm: vi.fn(),
    refresh: vi.fn(async () => {}),
  },
}));

vi.mock('../../store/liveStore', () => {
  const useLiveStore = (selector: (s: typeof hoisted.state) => unknown) => selector(hoisted.state);
  useLiveStore.getState = () => hoisted.state;
  const walletsOnChain = (wallets: Array<{ family?: string }>, chainId: string) =>
    chainId === 'neb:mainnet' ? wallets.filter((w) => w.family === 'neb') : [];
  return { useLiveStore, walletsOnChain };
});

vi.mock('../../services/chain/neb', () => ({
  isValidNebAddress: (a: string) => /^neb1[a-z0-9]{20,}$/.test(a),
  parseNeb: (t: string) => {
    if (!/^\d+(\.\d{1,8})?$/.test(t)) throw new Error('Enter a valid amount (up to 8 decimals).');
    const [w, f = ''] = t.split('.');
    return BigInt(w) * 100_000_000n + BigInt(f.padEnd(8, '0'));
  },
  formatNeb: (b: bigint) => {
    const s = b.toString().padStart(9, '0');
    const frac = s.slice(-8).replace(/0+$/, '');
    return frac ? `${s.slice(0, -8)}.${frac}` : s.slice(0, -8);
  },
}));

import { phoneLanguage } from '../../test/phoneLanguage';
import { LiveSendNeb, NEB_PENDING_NOTICE, NEB_BAD_ADDRESS, NEB_SWEEP_HINT } from './LiveSendNeb';
import { pressEveryBack, unanswered } from '../../test/pressBack';
import { NavProvider, type NavContextValue } from './LiveNav';

const NAV: NavContextValue = { tab: 'assets', section: 'home', openTab: vi.fn(), openSettings: vi.fn() };
const TO = 'neb1recipientaddressxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx';

function renderScreen() {
  return render(
    <NavProvider value={NAV}>
      <LiveSendNeb onBack={vi.fn()} onDone={vi.fn()} />
    </NavProvider>,
  );
}

const plan = {
  signed: { fee: 10_000n, txid: 'txid1' },
  to: TO,
  amountNeb: '1',
  feeNeb: '0.0001',
  totalNeb: '1.0001',
  warnings: [] as string[],
};

function fill(to = TO, amount = '1') {
  fireEvent.change(screen.getByTestId('live-neb-send-to'), { target: { value: to } });
  fireEvent.change(screen.getByTestId('live-neb-send-amount'), { target: { value: amount } });
}

async function toReview() {
  hoisted.state.buildNebSend.mockImplementation(async () => {
    hoisted.state.nebSend = plan;
  });
  renderScreen();
  fill();
  fireEvent.click(screen.getByTestId('live-neb-send-submit'));
  await waitFor(() => expect(screen.getByTestId('live-neb-send-review')).toBeTruthy());
}

describe('LiveSendNeb', () => {
  beforeEach(() => {
    hoisted.state.neb = { snapshot: { spendableTotal: 200_000_000n, maturingTotal: 0n, lock: { state: 'open' } }, pendingSend: null };
    hoisted.state.nebSend = null;
    hoisted.state.loadingNebSend = false;
    hoisted.state.requirePasswordToSend = false;
    hoisted.state.verifyPassword = vi.fn(async () => true);
    hoisted.state.wallets = [hoisted.state.wallets[0]];
    hoisted.state.addressBook = [];
    hoisted.state.buildNebSend.mockReset();
    hoisted.state.confirmNebSend.mockReset();
    hoisted.state.clearNebSend.mockReset();
    hoisted.state.arm.mockClear();
    hoisted.state.refresh.mockClear();
  });
  afterEach(cleanup);

  it("shows the recipient's address whole in its box, wrapped in two rows", () => {
    renderScreen();
    const box = screen.getByTestId('live-neb-send-to') as HTMLTextAreaElement;
    expect(box.tagName).toBe('TEXTAREA');
    expect(box.rows).toBe(2);
    expect(box).toHaveClass('mono');
    expect(box).toHaveStyle({ wordBreak: 'break-all' });
  });

  it('renders the form with Available', () => {
    renderScreen();
    expect(screen.getByTestId('live-neb-send-to')).toBeTruthy();
    expect(screen.getByTestId('live-neb-send-available').textContent).toContain('2 NEB');
    expect(screen.queryByTestId('live-neb-send-maturing')).toBeNull();
  });

  it('shows "Loading…" for Available, with no ticker, before a snapshot has loaded', () => {
    hoisted.state.neb = { snapshot: null, pendingSend: null };
    renderScreen();
    expect(screen.getByTestId('live-neb-send-available').textContent).toBe('Available: Loading…');
  });

  it('shows the maturing line only when above zero', () => {
    hoisted.state.neb = { snapshot: { spendableTotal: 200_000_000n, maturingTotal: 150_000_000n, lock: { state: 'open' } }, pendingSend: null };
    renderScreen();
    expect(screen.getByTestId('live-neb-send-maturing').textContent).toBe('1.5 NEB maturing (mining rewards)');
  });

  it('requires a recipient', async () => {
    renderScreen();
    fireEvent.click(screen.getByTestId('live-neb-send-submit'));
    await waitFor(() => expect(screen.getByText('Recipient address is required.')).toBeTruthy());
    expect(hoisted.state.buildNebSend).not.toHaveBeenCalled();
  });

  it('refuses a bad address before building', async () => {
    renderScreen();
    fill('0xnotneb', '1');
    fireEvent.click(screen.getByTestId('live-neb-send-submit'));
    await waitFor(() => expect(screen.getByText(NEB_BAD_ADDRESS)).toBeTruthy());
    expect(hoisted.state.buildNebSend).not.toHaveBeenCalled();
  });

  it('reads 1,5 as 1.5 on a phone that writes decimals with a comma', async () => {
    phoneLanguage('de-DE');
    renderScreen();
    fill(TO, '1,5');
    fireEvent.click(screen.getByTestId('live-neb-send-submit'));
    await waitFor(() => expect(hoisted.state.buildNebSend).toHaveBeenCalledWith({ to: TO, amount: '1.5', sweep: false }));
  });

  it('refuses 1,5 in words on one that writes them with a point', async () => {
    phoneLanguage('en-US');
    renderScreen();
    fill(TO, '1,5');
    fireEvent.click(screen.getByTestId('live-neb-send-submit'));
    await waitFor(() => expect(screen.getByText('Enter a valid amount (up to 8 decimals).')).toBeTruthy());
    expect(hoisted.state.buildNebSend).not.toHaveBeenCalled();
  });

  it('refuses a bad amount, an empty amount and one above spendable', async () => {
    renderScreen();
    fill(TO, 'abc');
    fireEvent.click(screen.getByTestId('live-neb-send-submit'));
    await waitFor(() => expect(screen.getByText('Enter a valid amount (up to 8 decimals).')).toBeTruthy());
    fireEvent.change(screen.getByTestId('live-neb-send-amount'), { target: { value: '' } });
    fireEvent.click(screen.getByTestId('live-neb-send-submit'));
    await waitFor(() => expect(screen.getByText(/Enter an amount/)).toBeTruthy());
    fireEvent.change(screen.getByTestId('live-neb-send-amount'), { target: { value: '3' } });
    fireEvent.click(screen.getByTestId('live-neb-send-submit'));
    await waitFor(() => expect(screen.getByText('That is more than your spendable balance.')).toBeTruthy());
    expect(hoisted.state.buildNebSend).not.toHaveBeenCalled();
  });

  it('shows an inline error when the store refuses (recipient errors under the address)', async () => {
    hoisted.state.buildNebSend.mockRejectedValue(Object.assign(new Error('The network does not accept this address type yet.'), { code: 'pq-not-yet' }));
    renderScreen();
    fill();
    fireEvent.click(screen.getByTestId('live-neb-send-submit'));
    await waitFor(() => expect(screen.getByText('The network does not accept this address type yet.')).toBeTruthy());
  });

  it('25, 50 and 75 % fill an exact share of the spendable balance, and leave Max off', async () => {
    hoisted.state.buildNebSend.mockImplementation(async () => {
      hoisted.state.nebSend = plan;
    });
    renderScreen();
    const amount = () => (screen.getByTestId('live-neb-send-amount') as HTMLInputElement).value;
    fireEvent.click(screen.getByTestId('live-neb-send-amt-25'));
    expect(Number(amount())).toBe(0.5);
    fireEvent.click(screen.getByTestId('live-neb-send-amt-75'));
    expect(Number(amount())).toBe(1.5);
    // After Max, a share switches the sweep off again.
    fireEvent.click(screen.getByTestId('live-neb-send-max'));
    fireEvent.click(screen.getByTestId('live-neb-send-amt-50'));
    expect(Number(amount())).toBe(1);
    expect(screen.queryByTestId('live-neb-send-sweep-hint')).toBeNull();
    fireEvent.change(screen.getByTestId('live-neb-send-to'), { target: { value: TO } });
    fireEvent.click(screen.getByTestId('live-neb-send-submit'));
    await waitFor(() => expect(hoisted.state.buildNebSend).toHaveBeenCalledWith({ to: TO, amount: amount(), sweep: false }));
  });

  it('Max is a sweep: the amount field is off and the hint shows', async () => {
    hoisted.state.buildNebSend.mockImplementation(async () => {
      hoisted.state.nebSend = plan;
    });
    renderScreen();
    fireEvent.click(screen.getByTestId('live-neb-send-max'));
    expect(screen.getByTestId('live-neb-send-sweep-hint').textContent).toBe(NEB_SWEEP_HINT);
    expect(screen.getByTestId('live-neb-send-amount')).toBeDisabled();
    fireEvent.change(screen.getByTestId('live-neb-send-to'), { target: { value: TO } });
    fireEvent.click(screen.getByTestId('live-neb-send-submit'));
    await waitFor(() => expect(hoisted.state.buildNebSend).toHaveBeenCalledWith({ to: TO, amount: '', sweep: true }));
  });

  it('Max turned off, which changes Amount, takes its red words', async () => {
    hoisted.state.buildNebSend.mockRejectedValue(new Error('refused'));
    renderScreen();
    fireEvent.click(screen.getByTestId('live-neb-send-max'));
    fireEvent.change(screen.getByTestId('live-neb-send-to'), { target: { value: TO } });
    fireEvent.click(screen.getByTestId('live-neb-send-submit'));
    const amount = screen.getByTestId('live-neb-send-amount');
    await waitFor(() => expect(amount).toHaveAttribute('aria-invalid', 'true'));
    fireEvent.click(screen.getByTestId('live-neb-send-max'));
    expect(amount).toHaveAttribute('aria-invalid', 'false');
    expect(amount.closest('.field')?.querySelector('.error')).toBeNull();
  });

  it('Max is disabled with nothing spendable', () => {
    hoisted.state.neb = { snapshot: { spendableTotal: 0n, maturingTotal: 100n, lock: { state: 'open' } }, pendingSend: null };
    renderScreen();
    expect(screen.getByTestId('live-neb-send-max')).toBeDisabled();
  });

  it('with nothing spendable no chip can be pressed, and the row gives each the one dead look', () => {
    hoisted.state.neb = { snapshot: { spendableTotal: 0n, maturingTotal: 100n, lock: { state: 'open' } }, pendingSend: null };
    renderScreen();
    for (const which of ['amt-25', 'amt-50', 'amt-75', 'max']) {
      const chip = screen.getByTestId(`live-neb-send-${which}`);
      expect(chip).toBeDisabled();
      expect(chip.parentElement).toHaveClass('amt-chips');
      // A style of the chip's own would win over the row's rule.
      expect([chip.style.opacity, chip.style.cursor]).toEqual(['', '']);
    }
  });

  it('a pending earlier send is a full-width notice and blocks Send', () => {
    hoisted.state.neb = { snapshot: { spendableTotal: 200_000_000n, maturingTotal: 0n, lock: { state: 'open' } }, pendingSend: { txid: 'old' } };
    renderScreen();
    expect(screen.getByTestId('live-neb-pending-banner').textContent).toContain(NEB_PENDING_NOTICE);
    expect(screen.getByTestId('live-neb-send-submit')).toBeDisabled();
    expect(screen.getByTestId('live-neb-send-to')).toBeTruthy();
  });

  it('a lock state other than open is a notice and blocks Send', () => {
    hoisted.state.neb = { snapshot: { spendableTotal: 200_000_000n, maturingTotal: 0n, lock: { state: 'closed', height: 3 } }, pendingSend: null };
    renderScreen();
    expect(screen.getByTestId('live-neb-lock-banner')).toBeTruthy();
    expect(screen.queryByTestId('live-neb-pending-banner')).toBeNull();
    expect(screen.getByTestId('live-neb-send-submit')).toBeDisabled();
  });

  it('builds and shows the review with the exact fee and total', async () => {
    await toReview();
    expect(hoisted.state.buildNebSend).toHaveBeenCalledWith({ to: TO, amount: '1', sweep: false });
    expect(screen.getByTestId('live-neb-send-fee').textContent).toContain('0.0001');
    expect(screen.getByTestId('live-neb-send-fee').getAttribute('data-fee-base')).toBe('10000');
    expect(screen.getByTestId('live-neb-send-total').textContent).toContain('1.0001');
    expect(screen.getByTestId('live-neb-send-amount-row').textContent).toContain('1 NEB');
  });

  it('renders plan warnings on the review', async () => {
    hoisted.state.buildNebSend.mockImplementation(async () => {
      hoisted.state.nebSend = { ...plan, warnings: ['x NEB is still maturing.'] };
    });
    renderScreen();
    fill();
    fireEvent.click(screen.getByTestId('live-neb-send-submit'));
    await waitFor(() => expect(screen.getByTestId('live-neb-send-warning-0').textContent).toBe('x NEB is still maturing.'));
  });

  it('with Require password to send on, Confirm & Send is disabled until armed', async () => {
    hoisted.state.requirePasswordToSend = true;
    await toReview();
    expect(screen.getByTestId('live-neb-broadcast')).toBeDisabled();
    fireEvent.click(screen.getByTestId('live-neb-arm-checkbox'));
    expect(screen.getByTestId('live-neb-broadcast')).not.toBeDisabled();
  });

  it('asks for the password and refuses a wrong one', async () => {
    hoisted.state.requirePasswordToSend = true;
    hoisted.state.verifyPassword = vi.fn(async () => false);
    await toReview();
    fireEvent.click(screen.getByTestId('live-neb-arm-checkbox'));
    fireEvent.change(screen.getByTestId('live-neb-send-password'), { target: { value: 'wrong' } });
    fireEvent.click(screen.getByTestId('live-neb-broadcast'));
    await waitFor(() => expect(screen.getByTestId('live-neb-send-password-error')).toBeTruthy());
    expect(hoisted.state.confirmNebSend).not.toHaveBeenCalled();
  });

  it('broadcasts and shows the copyable txid with no explorer link', async () => {
    hoisted.state.confirmNebSend.mockResolvedValue({ txid: 'the-real-txid' });
    await toReview();
    fireEvent.click(screen.getByTestId('live-neb-broadcast'));
    await waitFor(() => expect(screen.getByTestId('live-neb-send-txid').textContent).toContain('the-real-txid'));
    expect(screen.getByTestId('live-neb-send-txid-copy')).toBeTruthy();
    expect(screen.queryByTestId('live-neb-send-explorer-link')).toBeNull();
  });

  it('a broadcast failure shows the error, stays on review and refreshes the balance', async () => {
    hoisted.state.confirmNebSend.mockRejectedValue(new Error('The connection dropped while sending. Your payment may have gone out.'));
    await toReview();
    fireEvent.click(screen.getByTestId('live-neb-broadcast'));
    await waitFor(() => expect(screen.getByTestId('live-neb-send-error').textContent).toContain('may have gone out'));
    expect(screen.getByTestId('live-neb-send-review')).toBeTruthy();
    expect(hoisted.state.refresh).toHaveBeenCalled();
  });
  it('with Require password to send off, the review has no tick and no password field, and one click arms the gate and sends', async () => {
    await toReview();
    expect(screen.getByTestId('live-neb-broadcast')).not.toBeDisabled();
    expect(screen.queryByTestId('live-neb-arm-checkbox')).toBeNull();
    expect(screen.queryByTestId('live-neb-send-password')).toBeNull();
    expect(screen.getByTestId('live-send-notice').textContent).toMatch(/^This sends real .+ and cannot be undone\.$/);
    fireEvent.click(screen.getByTestId('live-neb-broadcast'));
    await waitFor(() => expect(hoisted.state.arm).toHaveBeenCalledWith(true));
  });

  it('left before the review is answered, gives it up', async () => {
    hoisted.state.buildNebSend.mockReturnValue(new Promise(() => {}));
    const { unmount } = renderScreen();
    fill();
    fireEvent.click(screen.getByTestId('live-neb-send-submit'));
    await waitFor(() => expect(hoisted.state.buildNebSend).toHaveBeenCalled());
    expect(hoisted.state.clearNebSend).not.toHaveBeenCalled();
    unmount();
    expect(hoisted.state.clearNebSend).toHaveBeenCalledTimes(1);
  });

  it.each(['sent', 'refused'] as const)('Back while it is unanswered changes nothing, and the screen tells it was %s', async (end) => {
    const node = unanswered<{ txid: string }>();
    // As the store does: the plan is let go as it leaves, so it cannot be sent twice.
    hoisted.state.confirmNebSend.mockImplementation(() => {
      hoisted.state.nebSend = null;
      return node.answer;
    });
    await toReview();
    fireEvent.click(screen.getByTestId('live-neb-broadcast'));

    pressEveryBack();
    expect(screen.getByTestId('live-neb-send-review')).toBeTruthy();

    if (end === 'sent') {
      node.sent({ txid: 'the-real-txid' });
      expect((await screen.findByTestId('live-neb-send-txid')).textContent).toContain('the-real-txid');
    } else {
      node.refused(new Error('refused'));
      expect((await screen.findByTestId('live-neb-send-error')).textContent).not.toBe('');
      expect(screen.getByTestId('live-neb-broadcast')).toBeDisabled();
      pressEveryBack();
      expect(screen.getByTestId('live-neb-send-to')).toBeTruthy();
    }
  });
});
