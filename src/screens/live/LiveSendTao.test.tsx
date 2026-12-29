/**
 * @vitest-environment jsdom
 *
 * LiveSendTao against a mocked store AND a mocked taoSend.ts (that file's own
 * build/broadcast logic is covered by taoSend.test.ts; this file exercises
 * the SCREEN: form validation and hand-off, the review step's numbers and
 * warnings, the runtime-guard banner, the arm + password gate, and the
 * success step's "waiting for inclusion" state).
 *
 * The store fields `taoSend` / `loadingTaoSend` / `buildTaoSend` /
 * `confirmTaoSend` / `clearTaoSend` mirror `evmSend` / `loadingEvmSend` /
 * `quoteEvmSend` / `confirmEvmSend` / `clearEvmSend` exactly (the EVM
 * pattern, not Monero's direct-call one) — see taoSend.ts's file header for
 * why. This test stands in a minimal fake store with exactly the shape this
 * screen expects.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';

const hoisted = vi.hoisted(() => ({
  state: {
    tao: {
      chain: { key: 'bittensor', displayName: 'Bittensor' } as unknown,
      account: { exists: true, info: null, spendable: 2_000_000_000n, finalizedHash: '', finalizedNumber: 0 } as unknown,
      runtime: 'same' as 'same' | 'version-only' | 'layout-changed',
      pending: null as { state: 'pending' | 'included' | 'expired'; blockNumber?: number } | null,
      error: null as string | null,
      status: 'idle' as const,
    },
    taoSend: null as unknown,
    loadingTaoSend: false,
    buildTaoSend: vi.fn(),
    confirmTaoSend: vi.fn(),
    clearTaoSend: vi.fn(),
    wallets: [
      { id: 'w1', name: 'Bittensor', network: 'tao:mainnet', createdAt: 0, active: true, kind: 'seed', address: '5FromAddress', passwordless: false, family: 'substrate' },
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
  const walletsOnChain = (wallets: Array<{ family?: string }>, chainId: string) =>
    chainId === 'tao:mainnet' ? wallets.filter((w) => w.family === 'substrate') : [];
  return { useLiveStore, walletsOnChain };
});

vi.mock('../../store/taoSend', () => {
  class TaoSendError extends Error {
    code: string;
    constructor(code: string, message: string) {
      super(message);
      this.name = 'TaoSendError';
      this.code = code;
    }
  }
  return { TaoSendError };
});

vi.mock('#platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#platform-native')>()),
  nativeScanQr: vi.fn(async () => {
    throw new Error('The scanner could not start.');
  }),
}));

import { phoneLanguage } from '../../test/phoneLanguage';
import { LiveSendTao, friendlyTaoSendError, TAO_NO_FEE_ROOM_HINT, taoMaxFill, amountTouchesExistentialDeposit } from './LiveSendTao';
import { pressEveryBack, unanswered } from '../../test/pressBack';
import { TaoSendError } from '../../store/taoSend';
import { ss58Encode } from '../../services/chain/substrate/ss58';
import { NavProvider, type NavContextValue } from './LiveNav';

const NAV: NavContextValue = { tab: 'assets', section: 'home', openTab: vi.fn(), openSettings: vi.fn() };
const TO = '5ToRecipientAddressXXXXXXXXXXXXXXXXXXXXXXXXX1';

function renderScreen() {
  return render(
    <NavProvider value={NAV}>
      <LiveSendTao onBack={vi.fn()} onDone={vi.fn()} />
    </NavProvider>,
  );
}

const plan = {
  plan: { signed: { hex: '0x', hash: '0xhash', payload: new Uint8Array(), nonce: 7, eraPeriod: 64, checkpointNumber: 100 }, fee: 83_124n, builtAt: Date.now() },
  to: TO,
  sweep: false,
  amountRao: 1_000_000_000n,
  feeTao: '0.000083124',
  amountTao: '1',
  totalTao: '1.000083124',
  warnings: [] as string[],
};

describe('LiveSendTao', () => {
  beforeEach(() => {
    hoisted.state.tao.runtime = 'same';
    hoisted.state.tao.pending = null;
    hoisted.state.tao.account = { exists: true, info: null, spendable: 2_000_000_000n, finalizedHash: '', finalizedNumber: 0 } as unknown;
    hoisted.state.taoSend = null;
    hoisted.state.loadingTaoSend = false;
    hoisted.state.requirePasswordToSend = false;
    hoisted.state.wallets = [hoisted.state.wallets[0]];
    hoisted.state.addressBook = [];
    hoisted.state.addContact.mockClear();
    hoisted.state.buildTaoSend.mockReset();
    hoisted.state.confirmTaoSend.mockReset();
    hoisted.state.clearTaoSend.mockReset();
    hoisted.state.arm.mockClear();
  });
  afterEach(cleanup);

  it("shows the recipient's address whole in its box, wrapped in two rows", () => {
    renderScreen();
    const box = screen.getByTestId('live-tao-send-to') as HTMLTextAreaElement;
    expect(box.tagName).toBe('TEXTAREA');
    expect(box.rows).toBe(2);
    expect(box).toHaveClass('mono');
    expect(box).toHaveStyle({ wordBreak: 'break-all' });
  });

  it('requires a recipient before building', async () => {
    renderScreen();
    fireEvent.click(screen.getByTestId('live-tao-send-submit'));
    await waitFor(() => expect(screen.getByText('Recipient address is required.')).toBeTruthy());
    expect(hoisted.state.buildTaoSend).not.toHaveBeenCalled();
  });

  it('Max fills a concrete amount: spendable minus the fee allowance, and the field stays editable', () => {
    // spendable is 2 TAO; allowance 100,000 rao plus the 10% margin = 110,000 rao.
    renderScreen();
    fireEvent.click(screen.getByTestId('live-tao-send-max'));
    const input = screen.getByTestId('live-tao-send-amount') as HTMLInputElement;
    expect(input).not.toBeDisabled();
    expect(input.value).toBe('1.99989');
    expect(taoMaxFill(2_000_000_000n)).toBe(1_999_890_000n);
    expect(taoMaxFill(50_000n)).toBe(0n);
  });

  it.each([
    ['nothing is spendable', 'same', 0n],
    ['the runtime is blocked', 'layout-changed', 2_000_000_000n],
  ] as const)('while %s Max cannot be pressed, and its row gives it the one dead look', (_why, runtime, spendable) => {
    hoisted.state.tao.runtime = runtime;
    hoisted.state.tao.account = { exists: true, info: null, spendable, finalizedHash: '', finalizedNumber: 0 } as unknown;
    renderScreen();
    const chip = screen.getByTestId('live-tao-send-max');
    expect(chip).toBeDisabled();
    expect(chip.parentElement).toHaveClass('amt-chips');
    // A style of the chip's own would win over the row's rule.
    expect([chip.style.opacity, chip.style.cursor]).toEqual(['', '']);
  });

  it('Max sends that amount as an ordinary transfer (sweep: false)', async () => {
    hoisted.state.buildTaoSend.mockImplementation(async () => {
      hoisted.state.taoSend = plan;
    });
    renderScreen();
    fireEvent.click(screen.getByTestId('live-tao-send-max'));
    fireEvent.change(screen.getByTestId('live-tao-send-to'), { target: { value: TO } });
    fireEvent.click(screen.getByTestId('live-tao-send-submit'));
    await waitFor(() => expect(hoisted.state.buildTaoSend).toHaveBeenCalledWith({ to: TO, amount: '1.99989', sweep: false }));
  });

  it('a typed amount with no room for the fee shows the "tap Max" hint, and hides it otherwise', () => {
    renderScreen();
    const input = screen.getByTestId('live-tao-send-amount');
    fireEvent.change(input, { target: { value: '1' } });
    expect(screen.queryByTestId('live-tao-send-ed-hint')).toBeNull();
    fireEvent.change(input, { target: { value: '2' } });
    expect(screen.getByTestId('live-tao-send-ed-hint').textContent).toBe(TAO_NO_FEE_ROOM_HINT);
    expect(TAO_NO_FEE_ROOM_HINT).not.toMatch(/—/);
  });

  it('amountTouchesExistentialDeposit: at or above spendable is true, below, empty or malformed is false', () => {
    expect(amountTouchesExistentialDeposit('2', 2_000_000_000n)).toBe(true);
    expect(amountTouchesExistentialDeposit('2.5', 2_000_000_000n)).toBe(true);
    expect(amountTouchesExistentialDeposit('1.999999999', 2_000_000_000n)).toBe(false);
    expect(amountTouchesExistentialDeposit('', 2_000_000_000n)).toBe(false);
    expect(amountTouchesExistentialDeposit('abc', 2_000_000_000n)).toBe(false);
    expect(amountTouchesExistentialDeposit('0', 2_000_000_000n)).toBe(false);
  });

  it('submits to buildTaoSend with to/amount/sweep and shows the review on success', async () => {
    hoisted.state.buildTaoSend.mockImplementation(async () => {
      hoisted.state.taoSend = plan;
    });
    renderScreen();
    fireEvent.change(screen.getByTestId('live-tao-send-to'), { target: { value: TO } });
    fireEvent.change(screen.getByTestId('live-tao-send-amount'), { target: { value: '1' } });
    fireEvent.click(screen.getByTestId('live-tao-send-submit'));
    await waitFor(() => expect(hoisted.state.buildTaoSend).toHaveBeenCalledWith({ to: TO, amount: '1', sweep: false }));
    await waitFor(() => expect(screen.getByTestId('live-tao-send-review')).toBeTruthy());
    expect(screen.getByTestId('live-tao-send-fee').textContent).toContain('0.000083124');
    expect(screen.getByTestId('live-tao-send-total').textContent).toContain('1.000083124');
  });

  it.each([
    ['writes decimals with a comma', 'de-DE', '1.5'],
    ['writes them with a point, where the comma is left to be refused', 'en-US', '1,5'],
  ])('gives the store 1,5 as the phone that %s reads it', async (_, language, amount) => {
    phoneLanguage(language);
    renderScreen();
    fireEvent.change(screen.getByTestId('live-tao-send-to'), { target: { value: TO } });
    fireEvent.change(screen.getByTestId('live-tao-send-amount'), { target: { value: '1,5' } });
    fireEvent.click(screen.getByTestId('live-tao-send-submit'));
    await waitFor(() => expect(hoisted.state.buildTaoSend).toHaveBeenCalledWith({ to: TO, amount, sweep: false }));
  });

  it('says there is no room for the fee under an amount typed with a comma, only where the comma is the point', () => {
    phoneLanguage('de-DE');
    renderScreen();
    fireEvent.change(screen.getByTestId('live-tao-send-amount'), { target: { value: '2,0' } });
    expect(screen.getByTestId('live-tao-send-ed-hint').textContent).toBe(TAO_NO_FEE_ROOM_HINT);
    phoneLanguage('en-US');
    fireEvent.change(screen.getByTestId('live-tao-send-amount'), { target: { value: '2,5' } });
    expect(screen.queryByTestId('live-tao-send-ed-hint')).toBeNull();
  });

  it('shows an inline field error when buildTaoSend rejects (any TaoSendError code)', async () => {
    hoisted.state.buildTaoSend.mockRejectedValue(new TaoSendError('bad-call', 'Enter a valid Bittensor address.'));
    renderScreen();
    fireEvent.change(screen.getByTestId('live-tao-send-to'), { target: { value: 'bad' } });
    fireEvent.change(screen.getByTestId('live-tao-send-amount'), { target: { value: '1' } });
    fireEvent.click(screen.getByTestId('live-tao-send-submit'));
    await waitFor(() => expect(screen.getByText('Enter a valid Bittensor address.')).toBeTruthy());
  });

  it('renders every plan warning on the review step', async () => {
    hoisted.state.buildTaoSend.mockImplementation(async () => {
      hoisted.state.taoSend = { ...plan, warnings: ["Sends the rest of your balance."] };
    });
    renderScreen();
    fireEvent.change(screen.getByTestId('live-tao-send-to'), { target: { value: TO } });
    fireEvent.change(screen.getByTestId('live-tao-send-amount'), { target: { value: '1' } });
    fireEvent.click(screen.getByTestId('live-tao-send-submit'));
    await waitFor(() => expect(screen.getByTestId('live-tao-send-warning-0').textContent).toBe('Sends the rest of your balance.'));
  });

  it('with Require password to send on, Confirm & Send is disabled until the arm checkbox is checked', async () => {
    hoisted.state.requirePasswordToSend = true;
    hoisted.state.buildTaoSend.mockImplementation(async () => {
      hoisted.state.taoSend = plan;
    });
    renderScreen();
    fireEvent.change(screen.getByTestId('live-tao-send-to'), { target: { value: TO } });
    fireEvent.change(screen.getByTestId('live-tao-send-amount'), { target: { value: '1' } });
    fireEvent.click(screen.getByTestId('live-tao-send-submit'));
    await waitFor(() => expect(screen.getByTestId('live-tao-broadcast')).toBeDisabled());
    fireEvent.click(screen.getByTestId('live-tao-arm-checkbox'));
    expect(screen.getByTestId('live-tao-broadcast')).not.toBeDisabled();
  });

  it('a double click while the password is being checked sends once', async () => {
    hoisted.state.requirePasswordToSend = true;
    let release: (ok: boolean) => void = () => {};
    const passwordChecked = new Promise<boolean>((resolve) => { release = resolve; });
    hoisted.state.verifyPassword = vi.fn(() => passwordChecked);
    hoisted.state.buildTaoSend.mockImplementation(async () => {
      hoisted.state.taoSend = plan;
    });
    renderScreen();
    fireEvent.change(screen.getByTestId('live-tao-send-to'), { target: { value: TO } });
    fireEvent.change(screen.getByTestId('live-tao-send-amount'), { target: { value: '1' } });
    fireEvent.click(screen.getByTestId('live-tao-send-submit'));
    await waitFor(() => expect(screen.getByTestId('live-tao-send-password')).toBeTruthy());
    fireEvent.click(screen.getByTestId('live-tao-arm-checkbox'));
    fireEvent.change(screen.getByTestId('live-tao-send-password'), { target: { value: 'right' } });
    fireEvent.click(screen.getByTestId('live-tao-broadcast'));
    fireEvent.click(screen.getByTestId('live-tao-broadcast'));
    release(true);
    await waitFor(() => expect(hoisted.state.confirmTaoSend).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(hoisted.state.confirmTaoSend).toHaveBeenCalledTimes(1);
    expect(hoisted.state.verifyPassword).toHaveBeenCalledTimes(1);
  });

  it('asks for the wallet password before broadcasting when requirePasswordToSend is on', async () => {
    hoisted.state.requirePasswordToSend = true;
    hoisted.state.verifyPassword = vi.fn(async () => false);
    hoisted.state.buildTaoSend.mockImplementation(async () => {
      hoisted.state.taoSend = plan;
    });
    renderScreen();
    fireEvent.change(screen.getByTestId('live-tao-send-to'), { target: { value: TO } });
    fireEvent.change(screen.getByTestId('live-tao-send-amount'), { target: { value: '1' } });
    fireEvent.click(screen.getByTestId('live-tao-send-submit'));
    await waitFor(() => expect(screen.getByTestId('live-tao-send-password')).toBeTruthy());
    fireEvent.click(screen.getByTestId('live-tao-arm-checkbox'));
    fireEvent.change(screen.getByTestId('live-tao-send-password'), { target: { value: 'wrong' } });
    fireEvent.click(screen.getByTestId('live-tao-broadcast'));
    await waitFor(() => expect(screen.getByTestId('live-tao-send-password-error')).toBeTruthy());
    expect(hoisted.state.confirmTaoSend).not.toHaveBeenCalled();
  });

  it('broadcasts and shows the success step with the hash, an explorer link, and a waiting-for-inclusion state', async () => {
    hoisted.state.buildTaoSend.mockImplementation(async () => {
      hoisted.state.taoSend = plan;
    });
    hoisted.state.confirmTaoSend.mockResolvedValue({ hash: 'the-real-hash', explorerUrl: 'https://taostats.io/extrinsic/the-real-hash' });
    renderScreen();
    fireEvent.change(screen.getByTestId('live-tao-send-to'), { target: { value: TO } });
    fireEvent.change(screen.getByTestId('live-tao-send-amount'), { target: { value: '1' } });
    fireEvent.click(screen.getByTestId('live-tao-send-submit'));
    await waitFor(() => expect(screen.getByTestId('live-tao-broadcast')).toBeTruthy());
    fireEvent.click(screen.getByTestId('live-tao-broadcast'));
    await waitFor(() => expect(screen.getByTestId('live-tao-send-hash').textContent).toContain('the-real-hash'));
    const link = screen.getByTestId('live-tao-send-explorer-link') as HTMLAnchorElement;
    expect(link.href).toBe('https://taostats.io/extrinsic/the-real-hash');
    expect(screen.getByTestId('live-tao-send-inclusion').textContent).toMatch(/waiting for inclusion/i);
  });

  it('a broadcast failure shows an inline error and stays on the review step', async () => {
    hoisted.state.buildTaoSend.mockImplementation(async () => {
      hoisted.state.taoSend = plan;
    });
    hoisted.state.confirmTaoSend.mockRejectedValue(new Error('not enough TAO for the fee'));
    renderScreen();
    fireEvent.change(screen.getByTestId('live-tao-send-to'), { target: { value: TO } });
    fireEvent.change(screen.getByTestId('live-tao-send-amount'), { target: { value: '1' } });
    fireEvent.click(screen.getByTestId('live-tao-send-submit'));
    await waitFor(() => expect(screen.getByTestId('live-tao-broadcast')).toBeTruthy());
    fireEvent.click(screen.getByTestId('live-tao-broadcast'));
    await waitFor(() => expect(screen.getByTestId('live-tao-send-error').textContent).toContain('not enough TAO for the fee'));
    expect(screen.getByTestId('live-tao-send-review')).toBeTruthy();
  });

  it('the runtime-update banner blocks Send while the form stays visible (design §10)', () => {
    hoisted.state.tao.runtime = 'layout-changed';
    renderScreen();
    expect(screen.getByTestId('live-tao-runtime-banner')).toBeTruthy();
    expect(screen.getByTestId('live-tao-send-submit')).toBeDisabled();
    // the fields are still rendered (Receive/Balance keep working elsewhere;
    // this screen only disables Send itself)
    expect(screen.getByTestId('live-tao-send-to')).toBeTruthy();
  });

  it('does not call buildTaoSend when the runtime guard is blocking', async () => {
    hoisted.state.tao.runtime = 'layout-changed';
    renderScreen();
    fireEvent.change(screen.getByTestId('live-tao-send-to'), { target: { value: TO } });
    fireEvent.click(screen.getByTestId('live-tao-send-submit'));
    await waitFor(() => expect(screen.getByText('Bittensor updated its network; update Satori GO to send.')).toBeTruthy());
    expect(hoisted.state.buildTaoSend).not.toHaveBeenCalled();
  });

  it('on the phone the banner and the line under the amount say to update Satori, the app', async () => {
    document.documentElement.dataset.native = 'true';
    try {
      hoisted.state.tao.runtime = 'layout-changed';
      renderScreen();
      const said = 'Bittensor updated its network; update Satori to send.';
      expect(screen.getByTestId('live-tao-runtime-banner').textContent).toBe(said);
      // The button is off; the Enter key still sends the form.
      fireEvent.submit(screen.getByTestId('live-tao-send-submit').closest('form')!);
      await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(said));
    } finally {
      delete document.documentElement.dataset.native;
    }
  });

  it('says "-", not 0, while the account has not been read', () => {
    hoisted.state.tao.account = null;
    renderScreen();
    expect(screen.getByTestId('live-tao-send-available').textContent).toBe('Available: - TAO');
  });

  it('shows Available from tao.account.spendable, not the store balance row', () => {
    hoisted.state.tao.account = { exists: true, info: null, spendable: 1_500_000_000n, finalizedHash: '', finalizedNumber: 0 } as unknown;
    renderScreen();
    expect(screen.getByTestId('live-tao-send-available').textContent).toContain('1.5');
  });

  it.each(['sent', 'refused'] as const)('Back while it is unanswered changes nothing, and the screen tells it was %s', async (end) => {
    const node = unanswered<{ hash: string }>();
    hoisted.state.buildTaoSend.mockImplementation(async () => {
      hoisted.state.taoSend = plan;
    });
    hoisted.state.confirmTaoSend.mockReturnValue(node.answer);
    renderScreen();
    fireEvent.change(screen.getByTestId('live-tao-send-to'), { target: { value: TO } });
    fireEvent.change(screen.getByTestId('live-tao-send-amount'), { target: { value: '1' } });
    fireEvent.click(screen.getByTestId('live-tao-send-submit'));
    fireEvent.click(await screen.findByTestId('live-tao-broadcast'));

    pressEveryBack();
    expect(screen.getByTestId('live-tao-send-review')).toBeTruthy();

    if (end === 'sent') {
      node.sent({ hash: 'the-real-hash' });
      expect((await screen.findByTestId('live-tao-send-hash')).textContent).toContain('the-real-hash');
    } else {
      node.refused(new Error('not enough money'));
      expect((await screen.findByTestId('live-tao-send-error')).textContent).not.toBe('');
      expect(screen.getByTestId('live-tao-send-review')).toBeTruthy();
    }
  });

  describe('what is wrong is said at its box, for this press only', () => {
    const box = (testId: string) => screen.getByTestId(testId);
    const under = (testId: string) => box(testId).closest('.field')?.querySelector('.error')?.textContent ?? '';
    const REAL = ss58Encode(new Uint8Array(32).fill(7));
    const red = () => ['live-tao-send-to', 'live-tao-send-amount'].map((id) => box(id).getAttribute('aria-invalid') === 'true');
    function press(to: string, amount: string) {
      fireEvent.change(box('live-tao-send-to'), { target: { value: to } });
      fireEvent.change(box('live-tao-send-amount'), { target: { value: amount } });
      fireEvent.click(box('live-tao-send-submit'));
    }

    it('no address and an invalid one are told under the address, with that box red and not the amount', async () => {
      hoisted.state.buildTaoSend.mockRejectedValue(new TaoSendError('bad-call', 'Enter a valid Bittensor address (an SS58 address starting with 5).'));
      renderScreen();
      press('', '1');
      await waitFor(() => expect(under('live-tao-send-to')).toBe('Recipient address is required.'));
      expect(red()).toEqual([true, false]);
      press('bad', '1');
      await waitFor(() => expect(under('live-tao-send-to')).toBe('Enter a valid Bittensor address (an SS58 address starting with 5).'));
      expect(red()).toEqual([true, false]);
    });

    it("each press shows its own errors: an amount's is under Amount and the address is clear, then the other way", async () => {
      renderScreen();
      press('', '1');
      await waitFor(() => expect(under('live-tao-send-to')).not.toBe(''));
      press(REAL, '');
      await waitFor(() => expect(under('live-tao-send-amount')).toBe('Enter an amount, or use Max to send the rest of your balance.'));
      expect(red()).toEqual([false, true]);
      hoisted.state.buildTaoSend.mockRejectedValue(new TaoSendError('bad-call', 'Enter an amount greater than 0.'));
      press(REAL, '0');
      await waitFor(() => expect(under('live-tao-send-amount')).toBe('Enter an amount greater than 0.'));
      expect(red()).toEqual([false, true]);
      press('', '1');
      await waitFor(() => expect(under('live-tao-send-to')).toBe('Recipient address is required.'));
      expect(red()).toEqual([true, false]);
    });

    it("choosing a recipient takes the address box's error away", async () => {
      hoisted.state.addressBook = [{ label: 'TAO friend', address: REAL }];
      renderScreen();
      press('', '1');
      await waitFor(() => expect(under('live-tao-send-to')).toBe('Recipient address is required.'));
      fireEvent.change(box('live-tao-send-contacts'), { target: { value: REAL } });
      expect(under('live-tao-send-to')).toBe('');
      expect(red()).toEqual([false, false]);
    });

    it('a scanner that will not start is told under the address, where its button is', async () => {
      vi.stubGlobal('__NATIVE__', true);
      try {
        renderScreen();
        fireEvent.click(box('live-tao-send-scan'));
        await waitFor(() => expect(under('live-tao-send-to')).toBe('The scanner could not start.'));
        expect(red()).toEqual([true, false]);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('a typed change of Amount takes its red words', async () => {
      hoisted.state.buildTaoSend.mockRejectedValue(new TaoSendError('bad-call', 'Enter an amount greater than 0.'));
      renderScreen();
      press(REAL, '0');
      await waitFor(() => expect(under('live-tao-send-amount')).toBe('Enter an amount greater than 0.'));
      fireEvent.change(box('live-tao-send-amount'), { target: { value: '1' } });
      expect(under('live-tao-send-amount')).toBe('');
      expect(red()).toEqual([false, false]);
    });

    it('a typed or pasted change of the address takes its red words', async () => {
      renderScreen();
      press('', '1');
      await waitFor(() => expect(under('live-tao-send-to')).toBe('Recipient address is required.'));
      fireEvent.change(box('live-tao-send-to'), { target: { value: REAL } });
      expect(under('live-tao-send-to')).toBe('');
      expect(red()).toEqual([false, false]);
    });
  });
});

describe('friendlyTaoSendError', () => {
  it('passes a TaoSendError/TaoRuntimeChangedError message through unchanged', () => {
    const err = new TaoSendError('bad-call', 'Bittensor updated its network; update Satori GO to send.');
    expect(friendlyTaoSendError(err)).toBe('Bittensor updated its network; update Satori GO to send.');
  });

  it('does NOT misfire a reword on a message that merely contains the word "network"', () => {
    // The exact bug this file's header documents: a naive keyword reword once
    // turned the runtime-changed banner text into a generic gateway message.
    expect(friendlyTaoSendError(new Error('The Bittensor network is unreachable (state_getStorage): timeout'))).toBe(
      'The Bittensor network is unreachable (state_getStorage): timeout',
    );
  });

  it('passes an unrecognised error through unchanged', () => {
    expect(friendlyTaoSendError(new Error('some other node error'))).toBe('some other node error');
  });
  it('with Require password to send off, the review has no tick and no password field, and one click arms the gate and sends', async () => {
    hoisted.state.buildTaoSend.mockImplementation(async () => {
      hoisted.state.taoSend = plan;
    });
    renderScreen();
    fireEvent.change(screen.getByTestId('live-tao-send-to'), { target: { value: TO } });
    fireEvent.change(screen.getByTestId('live-tao-send-amount'), { target: { value: '1' } });
    fireEvent.click(screen.getByTestId('live-tao-send-submit'));
    await waitFor(() => expect(screen.getByTestId('live-tao-broadcast')).not.toBeDisabled());
    expect(screen.queryByTestId('live-tao-arm-checkbox')).toBeNull();
    expect(screen.queryByTestId('live-tao-send-password')).toBeNull();
    expect(screen.getByTestId('live-send-notice').textContent).toMatch(/^This sends real .+ and cannot be undone\.$/);
    fireEvent.click(screen.getByTestId('live-tao-broadcast'));
    await waitFor(() => expect(hoisted.state.arm).toHaveBeenCalledWith(true));
  });
});
