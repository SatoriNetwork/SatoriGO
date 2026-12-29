/**
 * @vitest-environment jsdom
 *
 * Network-fee choice on the Send screen (LiveSend + liveStore), against a
 * MOCKED LiveWalletService but the REAL store, so the chosen rate is verified
 * all the way through buildSend -> service.buildEvrSend(opts).
 *
 * What must hold (mirrors the engine's honesty contract):
 *  - a DIFFERENTIATED chain (real per-target curve) shows the speed selector,
 *    each option showing its own resulting amount, and the picked option's
 *    rate is the one the transaction is built with;
 *  - a NON-differentiated chain (one flat rate for every target — the common
 *    case) shows a single fee and NO speed buttons;
 *  - a custom rate below the chain floor or above the ceiling is refused with
 *    an inline message and is never submitted;
 *  - a failed estimate falls back to the chain's default rate without ever
 *    blocking the send.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

// Shared mutable config for the mocked service (vi.mock factories are hoisted
// above imports, so this must be created via vi.hoisted).
const h = vi.hoisted(() => ({
  /** LiveNetworkId the fake service reports as active. */
  network: 'mainnet' as string,
  /** What estimateFeeOptions resolves to (unknown to stay factory-local). */
  feeEstimate: undefined as unknown,
  /** When true, estimateFeeOptions rejects — exercising the store fallback. */
  feeReject: false,
  /** Every buildEvrSend call, so tests can assert the rate that reached it. */
  builds: [] as { to: string; amountSats: bigint; opts?: { feeRateSatPerByte?: bigint } }[],
  /** The asset name of every buildAssetSend call. */
  assetSends: [] as string[],
  /** What the old version left on the phone. */
  old: {} as Record<string, string>,
  /** The phone does not answer when asked for that. */
  oldReject: false,
  /** What estimateMaxEvr finds to be the most that can be sent. */
  maxSats: 0n,
  /** The code the scanner reads; with none it will not start. */
  scanned: '',
}));

vi.mock('#platform-native', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  nativeMagicRecords: {
    read: async () => {
      if (h.oldReject) throw new Error('Could not read what Magic kept');
      return { values: h.old, unreadable: [] };
    },
  },
  nativeHaptic: () => {},
  nativeScanQr: async () => {
    if (h.scanned) return h.scanned;
    throw new Error('The scanner could not start.');
  },
}));

vi.mock('../../services/chain/liveWallet', () => {
  class BroadcastGatedError extends Error {}
  class LiveWalletService {
    activeWalletFamily() {
      return 'utxo';
    }
    evmChainKey() {
      return null;
    }
    allowBroadcast = false;
    network() {
      return h.network;
    }
    async exists() {
      return true;
    }
    isUnlocked() {
      return true;
    }
    async listWallets() {
      return [];
    }
    getProvider() {
      return {};
    }
    async estimateFeeOptions() {
      if (h.feeReject) throw new Error('probe-failed');
      return h.feeEstimate;
    }
    async buildEvrSend(to: string, amountSats: bigint, opts?: { feeRateSatPerByte?: bigint }) {
      h.builds.push({ to, amountSats, opts });
      return {
        built: { rawHex: '00', txid: 'ab'.repeat(32), virtualSize: 226, feeSats: 226n },
        toAddress: to,
        amountSats,
        feeSats: 226n,
      };
    }
    async buildAssetSend(_to: string, name: string) {
      h.assetSends.push(name);
      throw new Error('not-built-in-these-tests');
    }
    async estimateMaxEvr() {
      return { maxSats: h.maxSats, feeSats: 0n, totalSats: h.maxSats };
    }
    // Asked by nobody here: the list of shared wallets is never opened from this screen.
    async channelAccess() {
      throw new Error('not-asked');
    }
    lock() {}
  }
  return { LiveWalletService, BroadcastGatedError };
});

// Bottom nav is irrelevant here.
vi.mock('./LiveNav', () => ({ LiveNav: () => null }));

import { LiveSend } from './LiveSend';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, concatBytes } from '@noble/hashes/utils';
import { base58check } from '@scure/base';
import * as secp256k1 from '@noble/secp256k1';
import { recordOfSixteen } from '../../test/fakeGroups';
import { phoneLanguage } from '../../test/phoneLanguage';
import { EVRMORE_MAINNET, RAVENCOIN_MAINNET } from '../../services/chain/chainParams';
import { groupRecord, makeGroup } from '../../services/chain/multisig';
import { useLiveStore } from '../../store/liveStore';
import { pressEveryBack, unanswered } from '../../test/pressBack';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';

/** A checksum-valid script address (a shared wallet's) of the chain with that version byte. */
const scriptAddress = (version: number) =>
  base58check(sha256).encode(concatBytes(Uint8Array.of(version), new Uint8Array(20).fill(0x11)));
const EVR_SHARED = scriptAddress(EVRMORE_MAINNET.scriptHash);
const RVN_SHARED = scriptAddress(RAVENCOIN_MAINNET.scriptHash);

// Real, checksum-valid P2PKH addresses of the two chains under test.
const EVR_RECIPIENT = 'Ef4EiYqL2C8LN6Y8AcV1shGFv6MV8hHCgF';
const BTC_RECIPIENT = '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa';

/** Typical preview size the screen uses for a native send (1 in, 2 out). */
const TYPICAL_BYTES = 226n;

function walletState(network: string, ticker: string) {
  return {
    phase: 'ready' as const,
    wallets: [
      {
        id: 'w1',
        name: 'Test Wallet',
        network,
        createdAt: 0,
        active: true,
        kind: 'seed' as const,
        address: '',
        passwordless: true,
        family: 'utxo' as const,
      },
    ],
    activeWalletId: 'w1',
    assets: [{ name: ticker, amountBase: 500000000n, scale: 8, decimals: 8, isNative: true }],
    pinnedAssets: [],
    hiddenAssets: [],
    addressBook: [],
    requirePasswordToSend: false,
    error: null,
    loadingSend: false,
    sendPlan: null,
  };
}

/** A flat (non-differentiated) estimate the way the engine reports one. */
function flatEstimate(chainId: string, rate: bigint, floor: bigint, ceiling: bigint) {
  return {
    chainId,
    differentiated: false,
    options: [2, 6, 25].map((targetBlocks) => ({ targetBlocks, satPerByte: rate, estimated: true })),
    defaultSatPerByte: rate,
    floorSatPerByte: floor,
    ceilingSatPerByte: ceiling,
  };
}

function fillAndSubmit(recipient: string, amount = '1') {
  fireEvent.change(screen.getByTestId('live-send-to'), { target: { value: recipient } });
  fireEvent.change(screen.getByTestId('live-send-amount'), { target: { value: amount } });
  fireEvent.click(screen.getByRole('button', { name: /Review transaction/i }));
}

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
  h.builds = [];
  h.feeReject = false;
  h.old = {};
  h.oldReject = false;
  h.maxSats = 0n;
  h.scanned = '';
});

afterEach(cleanup);

describe('LiveSend while the amount is unread', () => {
  const evr = (amountBase: bigint) => [{ name: 'EVR', amountBase, scale: 8, decimals: 8, isNative: true }];
  const scan = (owed?: object) => ({ scanning: false, scanned: 0, result: null, error: null, owed });
  const box = () => screen.getByTestId('live-send-amount') as HTMLInputElement;
  const chip = (which: number | 'max') => screen.getByTestId(`live-amt-${which}`);
  afterEach(() => useLiveStore.setState({ address: '', addressScan: scan() }));

  it('no chip fills from the part read so far, and each fills from the whole once the scan ends', async () => {
    h.network = 'mainnet';
    useLiveStore.setState({ ...walletState('mainnet', 'EVR'), address: EVR_RECIPIENT, assets: evr(101_000_000n), addressScan: scan({}) });
    render(<LiveSend onBack={() => {}} onDone={() => {}} />);
    fireEvent.change(box(), { target: { value: '0.5' } });
    for (const which of [25, 50, 75, 'max'] as const) {
      expect(chip(which)).toBeDisabled();
      await act(async () => void fireEvent.click(chip(which)));
      expect(box().value).toBe('0.5');
    }

    h.maxSats = 32_100_000_000n;
    act(() => useLiveStore.setState({ assets: evr(32_101_000_000n), addressScan: scan() }));
    for (const [which, filled] of [[25, '80.2525'], [50, '160.505'], [75, '240.7575']] as const) {
      fireEvent.click(chip(which));
      expect(box().value).toBe(filled);
    }
    fireEvent.click(chip('max'));
    await waitFor(() => expect(box().value).toBe('321'));
  });
});

describe("LiveSend, the To box", () => {
  it("shows the recipient's address whole, wrapped in two rows", () => {
    render(<LiveSend onBack={() => {}} onDone={() => {}} />);
    const box = screen.getByTestId('live-send-to') as HTMLTextAreaElement;
    expect(box.tagName).toBe('TEXTAREA');
    expect(box.rows).toBe(2);
    expect(box).toHaveClass('mono');
    expect(box).toHaveStyle({ wordBreak: 'break-all' });
  });
});

describe('LiveSend and a price that is old', () => {
  const priced = (age: number) => {
    useLiveStore.setState({
      ...walletState('mainnet', 'EVR'),
      prices: { EVR: 0.01 },
      priceTable: { EVR: { usd: 0.01, asOf: Date.now() - age } },
    });
    render(<LiveSend onBack={() => {}} onDone={() => {}} />);
  };
  const type = () => fireEvent.change(screen.getByTestId('live-send-amount'), { target: { value: '2' } });
  afterEach(() => useLiveStore.setState({ prices: {}, priceTable: {} }));

  it('says how old it is under the amount in dollars, and not before there is one', () => {
    priced(8 * 86_400_000);
    expect(screen.queryByTestId('live-old-price')).toBeNull();
    type();
    expect(screen.getByTestId('live-send-fiat')).toHaveTextContent('$0.02');
    expect(screen.getByTestId('live-old-price')).toHaveTextContent('This price is 8 days old.');
  });

  it('says nothing while it is fresh', () => {
    priced(60_000);
    type();
    expect(screen.getByTestId('live-send-fiat')).toHaveTextContent('$0.02');
    expect(screen.queryByTestId('live-old-price')).toBeNull();
  });
});

describe('LiveSend fee choice — differentiated chain (real per-target curve)', () => {
  beforeEach(() => {
    h.network = 'bitcoin-mainnet';
    h.feeEstimate = {
      chainId: 'bitcoin-mainnet',
      differentiated: true,
      options: [
        { targetBlocks: 2, satPerByte: 5n, estimated: true },
        { targetBlocks: 6, satPerByte: 3n, estimated: true },
        { targetBlocks: 25, satPerByte: 1n, estimated: true },
      ],
      defaultSatPerByte: 2n,
      floorSatPerByte: 1n,
      ceilingSatPerByte: 500n,
    };
    useLiveStore.setState(walletState('bitcoin-mainnet', 'BTC'));
  });

  it('shows the speed selector with each option carrying its own resulting amount', async () => {
    render(<LiveSend onBack={() => {}} />);
    const fast = await screen.findByTestId('live-fee-option-fast');
    const normal = screen.getByTestId('live-fee-option-normal');
    const slow = screen.getByTestId('live-fee-option-slow');
    // Each option shows the REAL resulting amount at its rate (rate × 226 B).
    expect(fast).toHaveTextContent('0.0000113'); // 5 sat/B
    expect(normal).toHaveTextContent('0.00000678'); // 3 sat/B
    expect(slow).toHaveTextContent('0.00000226'); // 1 sat/B
    // Normal (the 6-block target) is the pre-picked option; the headline is
    // the amount in the chain's own coin, with the rate as secondary detail.
    expect(normal).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('live-fee-amount')).toHaveTextContent('~0.00000678 BTC');
    expect(screen.getByTestId('live-fee-rate')).toHaveTextContent('3 sat/byte');
  });

  it('builds the transaction at the PICKED rate', async () => {
    render(<LiveSend onBack={() => {}} />);
    fireEvent.click(await screen.findByTestId('live-fee-option-slow'));
    expect(screen.getByTestId('live-fee-option-slow')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('live-fee-amount')).toHaveTextContent('~0.00000226 BTC');

    fillAndSubmit(BTC_RECIPIENT, '0.5');
    await waitFor(() => expect(h.builds).toHaveLength(1));
    expect(h.builds[0].to).toBe(BTC_RECIPIENT);
    expect(h.builds[0].amountSats).toBe(50_000_000n);
    expect(h.builds[0].opts?.feeRateSatPerByte).toBe(1n);
    // The chosen rate is what reaches the review step (the plan the service
    // built from it is the one shown).
    expect(await screen.findByTestId('live-send-review')).toBeInTheDocument();
  });
});

describe('LiveSend fee choice — duplicate rates inside a real spread (live Ravencoin shape)', () => {
  /** The estimate observed live on Ravencoin 2026-08-14: a REAL fast-vs-rest
   *  spread (differentiated), but normal and slow answer the same rate — so
   *  rendering all three chips showed two with identical amounts. */
  function rvnEstimate(rates: [bigint, bigint, bigint]) {
    return {
      chainId: 'ravencoin-mainnet',
      differentiated: true,
      options: [2, 6, 25].map((targetBlocks, i) => ({
        targetBlocks,
        satPerByte: rates[i],
        estimated: true,
      })),
      defaultSatPerByte: 1042n,
      floorSatPerByte: 1000n,
      ceilingSatPerByte: 10_000n,
    };
  }

  beforeEach(() => {
    h.network = 'ravencoin-mainnet';
    useLiveStore.setState(walletState('ravencoin-mainnet', 'RVN'));
  });

  it('collapses normal == slow into two chips with distinct amounts, Normal pre-picked', async () => {
    h.feeEstimate = rvnEstimate([1860n, 1006n, 1006n]);
    render(<LiveSend onBack={() => {}} />);
    const fast = await screen.findByTestId('live-fee-option-fast');
    const normal = screen.getByTestId('live-fee-option-normal');
    // The 25-block chip is gone: it carried the same amount as Normal, which
    // is no choice at all.
    expect(screen.queryByTestId('live-fee-option-slow')).toBeNull();
    expect(fast).toHaveTextContent('0.0042036'); // 1860 sat/B × 226 B
    expect(normal).toHaveTextContent('0.00227356'); // 1006 sat/B × 226 B
    expect(normal).toHaveAttribute('aria-pressed', 'true');
    expect(fast).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('live-fee-amount')).toHaveTextContent('~0.00227356 RVN');
  });

  it('fast == normal keeps the FAST label, and the default 6-block pick highlights it (rate match)', async () => {
    h.feeEstimate = rvnEstimate([1860n, 1860n, 1006n]);
    render(<LiveSend onBack={() => {}} />);
    const fast = await screen.findByTestId('live-fee-option-fast');
    const slow = screen.getByTestId('live-fee-option-slow');
    expect(screen.queryByTestId('live-fee-option-normal')).toBeNull();
    // The default (unpicked) option is still the 6-block target; its rate now
    // lives on the surviving Fast chip, which must therefore show as picked —
    // the highlight follows the RATE, not the collapsed-away target number.
    expect(fast).toHaveAttribute('aria-pressed', 'true');
    expect(slow).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('live-fee-amount')).toHaveTextContent('~0.0042036 RVN');
  });
});

describe('LiveSend fee choice — non-differentiated chain (one flat rate)', () => {
  beforeEach(() => {
    h.network = 'mainnet'; // Evrmore
    h.feeEstimate = flatEstimate('evrmore-mainnet', 1650n, 1000n, 10_000n);
    useLiveStore.setState(walletState('mainnet', 'EVR'));
  });

  it('shows a single fee and NO speed buttons', async () => {
    render(<LiveSend onBack={() => {}} />);
    const amount = await screen.findByTestId('live-fee-amount');
    // 1650 sat/B × 226 B = 372,900 sats.
    expect(amount).toHaveTextContent('~0.003729 EVR');
    expect(screen.getByTestId('live-fee-rate')).toHaveTextContent('1650 sat/byte');
    expect(screen.getByTestId('live-fee-rate')).toHaveTextContent('current network rate');
    for (const key of ['fast', 'normal', 'slow']) {
      expect(screen.queryByTestId(`live-fee-option-${key}`)).toBeNull();
    }
    // The smoke-asserted fee note is still present, exactly once.
    expect(screen.getAllByTestId('live-send-fee-note')).toHaveLength(1);
  });

  it('builds at the flat network rate without any selector interaction', async () => {
    render(<LiveSend onBack={() => {}} />);
    await screen.findByTestId('live-fee-amount');
    fillAndSubmit(EVR_RECIPIENT);
    await waitFor(() => expect(h.builds).toHaveLength(1));
    expect(h.builds[0].opts?.feeRateSatPerByte).toBe(1650n);
  });

  it('refuses a custom rate below the chain floor, with a message, and never submits it', async () => {
    render(<LiveSend onBack={() => {}} />);
    await screen.findByTestId('live-fee-amount');
    fireEvent.click(screen.getByTestId('live-fee-custom-toggle'));
    fireEvent.change(screen.getByTestId('live-fee-custom'), { target: { value: '500' } });
    expect(screen.getByTestId('live-fee-custom-error')).toHaveTextContent(
      'Too low. This network does not relay transactions under 1000 sat/byte.',
    );
    fillAndSubmit(EVR_RECIPIENT);
    // Give any (wrong) async build a tick to surface, then assert none ran.
    await new Promise((r) => setTimeout(r, 50));
    expect(h.builds).toHaveLength(0);
  });

  it('refuses a custom rate above the chain ceiling, with a message, and never submits it', async () => {
    render(<LiveSend onBack={() => {}} />);
    await screen.findByTestId('live-fee-amount');
    fireEvent.click(screen.getByTestId('live-fee-custom-toggle'));
    fireEvent.change(screen.getByTestId('live-fee-custom'), { target: { value: '20000' } });
    expect(screen.getByTestId('live-fee-custom-error')).toHaveTextContent(
      'Too high. This wallet caps the rate at 10000 sat/byte on this network.',
    );
    fillAndSubmit(EVR_RECIPIENT);
    await new Promise((r) => setTimeout(r, 50));
    expect(h.builds).toHaveLength(0);
  });

  it('accepts an in-bounds custom rate, recomputes the amount live, and builds with it', async () => {
    render(<LiveSend onBack={() => {}} />);
    await screen.findByTestId('live-fee-amount');
    fireEvent.click(screen.getByTestId('live-fee-custom-toggle'));
    fireEvent.change(screen.getByTestId('live-fee-custom'), { target: { value: '2000' } });
    expect(screen.queryByTestId('live-fee-custom-error')).toBeNull();
    // 2000 sat/B × 226 B = 452,000 sats — recomputed live in the headline.
    expect(screen.getByTestId('live-fee-amount')).toHaveTextContent('~0.00452 EVR');
    expect(screen.getByTestId('live-fee-rate')).toHaveTextContent('custom rate');

    fillAndSubmit(EVR_RECIPIENT);
    await waitFor(() => expect(h.builds).toHaveLength(1));
    expect(h.builds[0].opts?.feeRateSatPerByte).toBe(2000n);
  });
});

describe('LiveSend fee choice — estimate failure', () => {
  beforeEach(() => {
    h.network = 'mainnet'; // Evrmore
    h.feeReject = true; // service estimate blows up entirely
    useLiveStore.setState(walletState('mainnet', 'EVR'));
  });

  it('falls back to the chain default rate, says so, and never blocks the send', async () => {
    render(<LiveSend onBack={() => {}} />);
    const rateLine = await screen.findByTestId('live-fee-rate');
    // The store degrades to the chain's static policy (EVR default 1650), and
    // the panel names it a default instead of passing it off as an estimate.
    expect(rateLine).toHaveTextContent('1650 sat/byte');
    expect(rateLine).toHaveTextContent('network default rate');
    for (const key of ['fast', 'normal', 'slow']) {
      expect(screen.queryByTestId(`live-fee-option-${key}`)).toBeNull();
    }

    fillAndSubmit(EVR_RECIPIENT);
    await waitFor(() => expect(h.builds).toHaveLength(1));
    expect(h.builds[0].opts?.feeRateSatPerByte).toBe(1650n);
    expect(await screen.findByTestId('live-send-review')).toBeInTheDocument();
  });
});

// Recipient risk warnings on the UTXO form (services/recipientRisk.ts). This is
// the only LiveSend test that renders the real form, so the first-time case
// lives here rather than in a file of its own. There is no contract warning on
// a UTXO chain: these chains have no contracts to send to.
describe('LiveSend recipient risk', () => {
  /** A poisoning counterparty as it would sit in history: the first four and
   *  last four characters of a real address, a different middle. History
   *  counterparties are never re-validated, which is exactly why an attacker
   *  can put a string like this in front of the user. */
  const POISON_IN_HISTORY = `${EVR_RECIPIENT.slice(0, 4)}${'z'.repeat(EVR_RECIPIENT.length - 8)}${EVR_RECIPIENT.slice(-4)}`;

  function historyTx(counterparty: string) {
    return {
      txid: 'cd'.repeat(32),
      asset: 'EVR',
      direction: 'out' as const,
      amount: 1,
      feeEvr: 0,
      status: 'confirmed' as const,
      timestamp: 1,
      counterparty,
    };
  }

  beforeEach(() => {
    h.network = 'mainnet'; // Evrmore
    h.feeEstimate = flatEstimate('evrmore-mainnet', 1650n, 1000n, 10_000n);
    useLiveStore.setState({ ...walletState('mainnet', 'EVR'), txs: [], addresses: [], address: '' });
  });

  it('warns on the first send to an address, and repeats it on the review', async () => {
    render(<LiveSend onBack={() => {}} />);
    await screen.findByTestId('live-fee-amount');
    expect(screen.queryByTestId('live-send-first-time')).toBeNull();

    fireEvent.change(screen.getByTestId('live-send-to'), { target: { value: EVR_RECIPIENT } });
    expect(screen.getByTestId('live-send-first-time')).toHaveTextContent(
      'First time sending to this address',
    );

    fireEvent.change(screen.getByTestId('live-send-amount'), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: /Review transaction/i }));
    const review = await screen.findByTestId('live-send-review');
    expect(review).toContainElement(screen.getByTestId('live-send-first-time'));
  });

  it('says nothing about an address already in the address book', async () => {
    useLiveStore.setState({ addressBook: [{ label: 'Cold storage', address: EVR_RECIPIENT }] });
    render(<LiveSend onBack={() => {}} />);
    await screen.findByTestId('live-fee-amount');
    fireEvent.change(screen.getByTestId('live-send-to'), { target: { value: EVR_RECIPIENT } });
    expect(screen.queryByTestId('live-send-first-time')).toBeNull();
    expect(screen.queryByTestId('live-send-lookalike')).toBeNull();
  });

  it('flags an address whose ends match a counterparty already in history', async () => {
    useLiveStore.setState({ txs: [historyTx(POISON_IN_HISTORY)] });
    render(<LiveSend onBack={() => {}} />);
    await screen.findByTestId('live-fee-amount');
    fireEvent.change(screen.getByTestId('live-send-to'), { target: { value: EVR_RECIPIENT } });
    const banner = screen.getByTestId('live-send-lookalike');
    expect(banner).toHaveTextContent('looks like one you have used before');
    expect(banner).toHaveTextContent('compare every character before you send');
  });

  it('knows the sender of a row that came in, as before: the EVM rule is not this chain\'s', async () => {
    useLiveStore.setState({ txs: [{ ...historyTx(EVR_RECIPIENT), direction: 'in' as const }] });
    render(<LiveSend onBack={() => {}} />);
    await screen.findByTestId('live-fee-amount');
    fireEvent.change(screen.getByTestId('live-send-to'), { target: { value: EVR_RECIPIENT } });
    expect(screen.queryByTestId('live-send-first-time')).toBeNull();
    expect(screen.queryByTestId('live-send-lookalike')).toBeNull();
  });
});

// Sanity: the preview arithmetic the assertions above rely on.
it('preview size constant matches a typical 1-input 2-output legacy transaction', async () => {
  const { estimateTxBytes } = await import('../../services/chain/txBuilder');
  expect(BigInt(estimateTxBytes(1, 2))).toBe(TYPICAL_BYTES);
});

describe('LiveSend confirm step and Require password to send', () => {
  beforeEach(() => {
    h.network = 'mainnet'; // Evrmore
    h.feeEstimate = flatEstimate('evrmore-mainnet', 1650n, 1000n, 10_000n);
  });

  /** A wallet that has a password, so only the setting decides what is asked. */
  function setUp(requirePasswordToSend: boolean) {
    const calls: string[] = [];
    const arm = vi.fn((on: boolean) => calls.push(`arm:${on}`));
    const broadcast = vi.fn(async () => {
      calls.push('broadcast');
      return 'ef'.repeat(32);
    });
    const verifyPassword = vi.fn(async (pw: string) => pw === 'right');
    const base = walletState('mainnet', 'EVR');
    useLiveStore.setState({
      ...base,
      wallets: [{ ...base.wallets[0], passwordless: false }],
      txs: [],
      addresses: [],
      address: '',
      requirePasswordToSend,
      arm,
      broadcast,
      verifyPassword,
      refresh: vi.fn(async () => {}),
    } as never);
    return { calls, arm, broadcast, verifyPassword };
  }

  async function toReview() {
    render(<LiveSend onBack={() => {}} />);
    await screen.findByTestId('live-fee-amount');
    fillAndSubmit(EVR_RECIPIENT);
    await screen.findByTestId('live-send-review');
  }

  it('a refusal by the network is told with its reason, and none of the bytes the server sends after it', async () => {
    const { broadcast } = setUp(false);
    const raw = '0200000001'.repeat(40);
    broadcast.mockRejectedValue(
      new Error(`Electrum error: the transaction was rejected by network rules.\n\nmin relay fee not met\n[${raw}] (code 1)`),
    );
    await toReview();
    fireEvent.click(screen.getByTestId('live-broadcast'));
    const told = await screen.findByTestId('live-send-error');
    expect(told.textContent).toBe('The network did not take it, so nothing was sent. The reason it gave: min relay fee not met');
  });

  it('off: a plain notice instead of the tick, no password field, and one click arms the gate and sends', async () => {
    const { calls, broadcast, verifyPassword } = setUp(false);
    await toReview();
    expect(screen.queryByTestId('live-arm-checkbox')).toBeNull();
    expect(screen.queryByTestId('live-send-password')).toBeNull();
    expect(screen.getByTestId('live-send-notice')).toHaveTextContent('This sends real EVR and cannot be undone.');
    const send = screen.getByTestId('live-broadcast');
    expect(send).toBeEnabled();
    fireEvent.click(send);
    fireEvent.click(send);
    await waitFor(() => expect(broadcast).toHaveBeenCalledTimes(1));
    expect(calls.indexOf('arm:true')).toBeLessThan(calls.indexOf('broadcast'));
    expect(calls[calls.length - 1]).toBe('arm:false');
    expect(verifyPassword).not.toHaveBeenCalled();
  });

  it('on: the tick and the password are both required, and a wrong password sends nothing', async () => {
    const { broadcast, verifyPassword } = setUp(true);
    await toReview();
    expect(screen.queryByTestId('live-send-notice')).toBeNull();
    const send = screen.getByTestId('live-broadcast');
    expect(send).toBeDisabled();
    fireEvent.click(screen.getByTestId('live-arm-checkbox'));
    expect(send).toBeEnabled();
    fireEvent.change(screen.getByTestId('live-send-password'), { target: { value: 'wrong' } });
    fireEvent.click(send);
    await waitFor(() => expect(screen.getByTestId('live-send-password-error')).toBeInTheDocument());
    expect(broadcast).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId('live-send-password'), { target: { value: 'right' } });
    fireEvent.click(send);
    await waitFor(() => expect(broadcast).toHaveBeenCalledTimes(1));
    expect(verifyPassword).toHaveBeenLastCalledWith('right');
  });
});

describe('a send that is out', () => {
  const real = useLiveStore.getState();
  afterEach(() => useLiveStore.setState({ broadcast: real.broadcast, verifyPassword: real.verifyPassword }));

  it.each(['sent', 'refused'] as const)('Back while it is unanswered changes nothing, and the screen tells it was %s', async (end) => {
    const node = unanswered<string>();
    useLiveStore.setState({ ...walletState('mainnet', 'EVR'), broadcast: () => node.answer });
    const onBack = vi.fn();
    render(<LiveSend onBack={onBack} onDone={() => {}} />);
    fillAndSubmit(EVR_RECIPIENT);
    fireEvent.click(await screen.findByTestId('live-broadcast'));

    pressEveryBack();
    expect(screen.getByTestId('live-send-review')).toBeTruthy();
    expect(onBack).not.toHaveBeenCalled();

    if (end === 'sent') {
      node.sent('ab'.repeat(32));
      expect(await screen.findByText('Broadcast successful')).toBeTruthy();
    } else {
      node.refused(new Error('the network said no'));
      expect((await screen.findByTestId('live-send-error')).textContent).toContain('the network said no');
      pressEveryBack();
      expect(screen.queryByTestId('live-send-review')).toBeNull();
    }
  });

  it('is held from the press, while its password is still being checked', async () => {
    const check = unanswered<boolean>();
    const broadcast = vi.fn(async () => 'ab'.repeat(32));
    const state = walletState('mainnet', 'EVR');
    useLiveStore.setState({
      ...state,
      wallets: [{ ...state.wallets[0], passwordless: false }],
      requirePasswordToSend: true,
      verifyPassword: () => check.answer,
      broadcast,
    });
    render(<LiveSend onBack={() => {}} onDone={() => {}} />);
    fillAndSubmit(EVR_RECIPIENT);
    fireEvent.click(await screen.findByTestId('live-arm-checkbox'));
    fireEvent.click(screen.getByTestId('live-broadcast'));

    pressEveryBack();
    expect(screen.getByTestId('live-send-review')).toBeTruthy();

    check.sent(true);
    expect(await screen.findByText('Broadcast successful')).toBeTruthy();
    expect(broadcast).toHaveBeenCalledTimes(1);
  });
});

describe('LiveSend of a unique asset', () => {
  it('shows it and sends it by its own name, the small letters of its tag kept', async () => {
    h.assetSends = [];
    const held = { name: 'ABC#Tag7a', amountBase: 100_000_000n, scale: 8, decimals: 0, isNative: false };
    const at = walletState('mainnet', 'EVR');
    useLiveStore.setState({ ...at, assets: [...at.assets, held] });
    render(<LiveSend asset="ABC#Tag7a" onBack={() => {}} />);
    expect(document.body.textContent).toContain('ABC#Tag7a');
    fillAndSubmit(EVR_RECIPIENT, '1');
    await waitFor(() => expect(h.assetSends).toEqual(['ABC#Tag7a']));
  });
});

describe("LiveSend and a shared wallet's address", () => {
  /** The Send screen of a wallet on `network`, the shared wallet's address saved in the address book. */
  function open(network: string, ticker: string, saved: string) {
    h.network = network;
    h.feeEstimate = flatEstimate(network === 'mainnet' ? 'evrmore-mainnet' : network, 1100n, 1000n, 100_000n);
    useLiveStore.setState({ ...walletState(network, ticker), addressBook: [{ label: 'Rent', address: saved }] });
    render(<LiveSend onBack={() => {}} />);
  }
  const offered = () => screen.queryByTestId('live-send-contacts');

  it('is offered from the address book on Evrmore, taken, and shown whole at the review', async () => {
    open('mainnet', 'EVR', EVR_SHARED);
    fireEvent.change(offered()!, { target: { value: EVR_SHARED } });
    fillAndSubmit((screen.getByTestId('live-send-to') as HTMLInputElement).value);
    const review = await screen.findByTestId('live-send-review');
    expect(review.textContent).toContain(EVR_SHARED);
    expect(h.builds.map((b) => b.to)).toEqual([EVR_SHARED]);
  });

  it('is neither offered nor taken on Ravencoin', () => {
    open('ravencoin-mainnet', 'RVN', RVN_SHARED);
    expect(offered()).toBeNull();
    fillAndSubmit(RVN_SHARED);
    expect(
      screen.getByText('Enter a standard Ravencoin address. Other kinds of address, and addresses of other networks, are rejected.'),
    ).toBeTruthy();
    expect(h.builds).toEqual([]);
  });

  it("says on Evrmore that another network's address is refused, and nothing of kinds of address", () => {
    open('mainnet', 'EVR', EVR_SHARED);
    fillAndSubmit(BTC_RECIPIENT);
    expect(screen.getByText('Enter an Evrmore address. Addresses of other networks are rejected.')).toBeTruthy();
    expect(h.builds).toEqual([]);
  });

  describe('one that can never pay out (16 keys), which only this phone can tell by its address', () => {
    const keys = Array.from({ length: 16 }, (_, i) => bytesToHex(secp256k1.getPublicKey(new Uint8Array(32).fill(i + 1), true)));
    const sixteen = recordOfSixteen(keys);
    const twoOfThree = groupRecord(makeGroup(2, keys.slice(0, 3), EVRMORE_MAINNET), keys[0], new Date(0), EVRMORE_MAINNET);
    const never = 'This is a shared wallet of yours that can never pay out. Nothing sent to it could be spent again.';

    /** `records` in the list of shared wallets the phone keeps, the list not open. */
    async function listed(row: object, ...records: (typeof sixteen)[]) {
      const storage = new MemoryStorageAdapter();
      setStorageForTests(storage);
      await storage.set(`groupList:evrmore-mainnet:${keys[0]}`, records.map((record) => ({ record, ...row })));
    }

    /** `records` as the old version kept them. */
    function oldVersionHas(...records: (typeof sixteen)[]) {
      const rows = records.map(({ p2shAddress, participantPubkeys, threshold, createdAt }) => [
        p2shAddress,
        { blockchain: 'evrmore_mainnet', participantPubkeys, threshold, label: 'Old', utxos: [], createdAt },
      ]);
      h.old = { 'multisigs:evrmore_mainnet': JSON.stringify(Object.fromEntries(rows)) };
    }

    async function refused() {
      expect(await screen.findByText(never)).toBeTruthy();
      expect(screen.queryByTestId('live-send-review')).toBeNull();
      expect(h.builds).toEqual([]);
    }

    it.each([
      ['mine', { from: 'here' }],
      ['hidden', { from: 'here', hidden: true }],
      ['one somebody else added', { from: 'relay' }],
    ])('is refused when the list has it as %s', async (_, row) => {
      await listed(row, sixteen);
      open('mainnet', 'EVR', EVR_SHARED);
      fillAndSubmit(sixteen.p2shAddress);
      await refused();
    });

    it('meets the same refusal when it is chosen from the address book', async () => {
      await listed({ from: 'here' }, sixteen);
      open('mainnet', 'EVR', sixteen.p2shAddress);
      fireEvent.change(screen.getByTestId('live-send-contacts'), { target: { value: sixteen.p2shAddress } });
      fillAndSubmit((screen.getByTestId('live-send-to') as HTMLInputElement).value);
      await refused();
    });

    it('is refused when only the old version of the app has it, the list never opened', async () => {
      oldVersionHas(sixteen);
      open('mainnet', 'EVR', EVR_SHARED);
      fillAndSubmit(sixteen.p2shAddress);
      await refused();
    });

    it.each([
      ['the list', () => listed({ from: 'here' }, sixteen, twoOfThree)],
      ["the old version's records", async () => oldVersionHas(sixteen, twoOfThree)],
    ])('pays a 2 of 3 of mine that is beside it in %s', async (_, kept) => {
      await kept();
      open('mainnet', 'EVR', EVR_SHARED);
      fillAndSubmit(twoOfThree.p2shAddress);
      expect((await screen.findByTestId('live-send-review')).textContent).toContain(twoOfThree.p2shAddress);
      expect(h.builds.map((b) => b.to)).toEqual([twoOfThree.p2shAddress]);
    });

    describe('while what the phone keeps is not read', () => {
      const notChecked = 'This address could not be checked on this phone, so nothing was sent. Try again.';
      const review = () => screen.getByRole('button', { name: /Review transaction/i }) as HTMLButtonElement;

      /** The phone's storage, its list of keys given by `keys`. */
      const storageWhose = (keys: () => Promise<string[]>) => setStorageForTests(Object.assign(new MemoryStorageAdapter(), { keys }));

      it.each([
        ['the lists cannot be read', () => storageWhose(() => Promise.reject(new Error('no storage'))), () => setStorageForTests(new MemoryStorageAdapter())],
        ['the phone cannot be asked what the old version kept', () => void (h.oldReject = true), () => void (h.oldReject = false)],
      ])('pays no shared wallet and says so when %s, and goes on when pressed again once it can be', async (_, fail, mend) => {
        open('mainnet', 'EVR', EVR_SHARED);
        fail();
        fillAndSubmit(EVR_SHARED);
        expect(await screen.findByText(notChecked)).toBeTruthy();
        expect(h.builds).toEqual([]);

        mend();
        fireEvent.click(review());
        expect(await screen.findByTestId('live-send-review')).toBeTruthy();
        expect(h.builds.map((b) => b.to)).toEqual([EVR_SHARED]);
      });

      it('pays an ordinary address all the same: nothing is read for it', async () => {
        open('mainnet', 'EVR', EVR_SHARED);
        storageWhose(() => Promise.reject(new Error('no storage')));
        h.oldReject = true;
        fillAndSubmit(EVR_RECIPIENT);
        expect(await screen.findByTestId('live-send-review')).toBeTruthy();
        expect(h.builds.map((b) => b.to)).toEqual([EVR_RECIPIENT]);
      });

      it('is busy from the tap, builds once for a double tap, and reviews the address that was tapped, whatever is typed meanwhile', async () => {
        const read = unanswered<string[]>();
        open('mainnet', 'EVR', EVR_SHARED);
        storageWhose(() => read.answer);
        fireEvent.change(screen.getByTestId('live-send-to'), { target: { value: EVR_SHARED } });
        fireEvent.change(screen.getByTestId('live-send-amount'), { target: { value: '1' } });
        act(() => {
          // Both before the screen is drawn again: a double tap.
          const button = review();
          button.click();
          button.click();
        });
        expect(review().disabled).toBe(true);
        expect(h.builds).toEqual([]);

        fireEvent.change(screen.getByTestId('live-send-to'), { target: { value: EVR_RECIPIENT } });
        await act(async () => read.sent([]));
        const shown = await screen.findByTestId('live-send-review');
        expect(shown.textContent).toContain(EVR_SHARED);
        expect(shown.textContent).not.toContain(EVR_RECIPIENT);
        expect(h.builds.map((b) => b.to)).toEqual([EVR_SHARED]);
      });
    });
  });
});

describe('LiveSend: what is wrong is said at its box, for this press only', () => {
  const realBuildSend = useLiveStore.getState().buildSend;
  const box = (testId: string) => screen.getByTestId(testId);
  const under = (testId: string) => box(testId).closest('.field')?.querySelector('.error')?.textContent ?? '';

  beforeEach(() => {
    h.network = 'mainnet';
    h.feeEstimate = flatEstimate('evrmore-mainnet', 1650n, 1000n, 10_000n);
    useLiveStore.setState({ ...walletState('mainnet', 'EVR'), txs: [], addresses: [], address: '' });
  });
  afterEach(() => useLiveStore.setState({ buildSend: realBuildSend }));

  async function open() {
    render(<LiveSend onBack={() => {}} />);
    await screen.findByTestId('live-fee-amount');
  }

  it('an address error is under the address, with that box red and not the amount', async () => {
    await open();
    for (const [to, said] of [['', 'Recipient address is required.'], ['abc', 'Invalid Evrmore address.']]) {
      fillAndSubmit(to);
      expect(under('live-send-to')).toBe(said);
      expect(box('live-send-to')).toHaveAttribute('aria-invalid', 'true');
      expect(box('live-send-amount')).toHaveAttribute('aria-invalid', 'false');
    }
  });

  it('an address this chain cannot pay is under the address too', async () => {
    await open();
    fillAndSubmit(BTC_RECIPIENT);
    expect(under('live-send-to')).toBe('Enter an Evrmore address. Addresses of other networks are rejected.');
    expect(box('live-send-amount')).toHaveAttribute('aria-invalid', 'false');
  });

  it('the last press\'s address error is gone at the next one', async () => {
    await open();
    fillAndSubmit('');
    expect(under('live-send-to')).toBe('Recipient address is required.');
    fillAndSubmit(EVR_RECIPIENT, '0');
    expect(under('live-send-amount')).toBe('Enter a valid amount greater than 0.');
    expect(under('live-send-to')).toBe('');
  });

  it('a scanner that will not start is told under the address, where its button is', async () => {
    vi.stubGlobal('__NATIVE__', true);
    try {
      await open();
      fireEvent.click(box('live-send-scan'));
      await waitFor(() => expect(under('live-send-to')).toBe('The scanner could not start.'));
      expect(box('live-send-amount')).toHaveAttribute('aria-invalid', 'false');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('an amount only the build can refuse is under Amount, not said twice', async () => {
    useLiveStore.setState({ buildSend: vi.fn(async () => { useLiveStore.setState({ error: 'invalid-amount-precision' }); return null; }) });
    await open();
    fillAndSubmit(EVR_RECIPIENT);
    await vi.waitFor(() => expect(under('live-send-amount')).toBe('That amount is finer than EVR allows. Reduce the number of decimals.'));
    expect(box('live-send-to')).toHaveAttribute('aria-invalid', 'false');
    expect(screen.queryByTestId('live-send-error')).toBeNull();
  });

  it('the last press\'s red box does not stay beside a new error', async () => {
    useLiveStore.setState({ error: 'insufficient-funds' });
    await open();
    expect(screen.getByTestId('live-send-error')).toBeInTheDocument();
    fillAndSubmit('');
    expect(screen.queryByTestId('live-send-error')).toBeNull();
    expect(under('live-send-to')).toBe('Recipient address is required.');
  });

  const type = (testId: string, value: string) => fireEvent.change(box(testId), { target: { value } });
  const tap = (testId: string) => act(async () => void fireEvent.click(box(testId)));
  /** Every way the amount box is changed. */
  const AMOUNT_CHANGES = [
    () => type('live-send-amount', '1.5'),
    ...['25', '50', '75', 'max'].map((which) => () => tap(`live-amt-${which}`)),
  ];
  const COMMA = 'Enter a valid amount, digits and one decimal point only.';

  it('a change of Amount takes its own red words: typed, each share and Max', async () => {
    h.maxSats = 100_000_000n;
    await open();
    for (const change of AMOUNT_CHANGES) {
      fillAndSubmit(EVR_RECIPIENT, '1,5');
      expect(under('live-send-amount')).toBe(COMMA);
      await change();
      expect(under('live-send-amount')).toBe('');
      expect(box('live-send-amount')).toHaveAttribute('aria-invalid', 'false');
    }
  });

  it("a change of Amount takes the build's refusal of it too, with no banner in its place", async () => {
    h.maxSats = 100_000_000n;
    useLiveStore.setState({ buildSend: vi.fn(async () => { useLiveStore.setState({ error: 'invalid-amount-precision' }); return null; }) });
    await open();
    const finer = 'That amount is finer than EVR allows. Reduce the number of decimals.';
    for (const change of AMOUNT_CHANGES) {
      fillAndSubmit(EVR_RECIPIENT, '2');
      await waitFor(() => expect(under('live-send-amount')).toBe(finer));
      type('live-send-to', 'another');
      expect(under('live-send-amount')).toBe(finer);
      await change();
      expect(under('live-send-amount')).toBe('');
      expect(screen.queryByTestId('live-send-error')).toBeNull();
    }
  });

  it('with an asset picked, Max takes the amount\'s red words', async () => {
    const held = { name: 'ABC', amountBase: 100_000_000n, scale: 8, decimals: 0, isNative: false };
    useLiveStore.setState({ assets: [...useLiveStore.getState().assets, held] });
    render(<LiveSend asset="ABC" onBack={() => {}} />);
    await screen.findByTestId('live-fee-amount');
    fillAndSubmit(EVR_RECIPIENT, '1,5');
    expect(under('live-send-amount')).toBe(COMMA);
    await tap('live-amt-max');
    expect(box('live-send-amount')).toHaveValue('1');
    expect(under('live-send-amount')).toBe('');
    expect(box('live-send-amount')).toHaveAttribute('aria-invalid', 'false');
  });

  it('a change of the recipient takes its red words: typed or pasted, a picked wallet, a contact and a scan', async () => {
    const [first] = useLiveStore.getState().wallets;
    useLiveStore.setState({
      wallets: [first, { ...first, id: 'w2', name: 'Spare', active: false, address: EVR_RECIPIENT }],
      addressBook: [{ label: 'EVR friend', address: EVR_RECIPIENT }],
    });
    h.scanned = EVR_RECIPIENT;
    vi.stubGlobal('__NATIVE__', true);
    try {
      await open();
      for (const change of [
        () => type('live-send-to', 'Ef4'),
        () => tap('live-send-wallet-0'),
        () => type('live-send-contacts', EVR_RECIPIENT),
        () => tap('live-send-scan'),
      ]) {
        fillAndSubmit('abc');
        expect(under('live-send-to')).toBe('Invalid Evrmore address.');
        await change();
        expect(under('live-send-to')).toBe('');
        expect(box('live-send-to')).toHaveAttribute('aria-invalid', 'false');
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("a change of one box leaves the other box's words and the banner's", async () => {
    vi.stubGlobal('__NATIVE__', true);
    try {
      await open();
      fillAndSubmit(EVR_RECIPIENT, '1,5');
      type('live-send-to', 'abc');
      expect(under('live-send-amount')).toBe(COMMA);
      await tap('live-send-scan');
      act(() => useLiveStore.setState({ error: 'insufficient-funds' }));
      type('live-send-amount', '2');
      expect(under('live-send-to')).toBe('The scanner could not start.');
      expect(screen.getByTestId('live-send-error')).toBeInTheDocument();
      type('live-send-to', EVR_RECIPIENT);
      expect(screen.getByTestId('live-send-error')).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('LiveSend: the amount stays in its box as typed, and is read as the other Send forms read it', () => {
  const box = () => screen.getByTestId('live-send-amount') as HTMLInputElement;
  const under = () => box().closest('.field')?.querySelector('.error')?.textContent ?? '';

  beforeEach(() => {
    h.network = 'mainnet';
    h.feeEstimate = flatEstimate('evrmore-mainnet', 1650n, 1000n, 10_000n);
    useLiveStore.setState({ ...walletState('mainnet', 'EVR'), txs: [], addresses: [], address: '' });
  });

  async function open() {
    render(<LiveSend onBack={() => {}} />);
    await screen.findByTestId('live-fee-amount');
  }

  it('is a text box with the decimal keypad', async () => {
    await open();
    expect(box()).toHaveAttribute('type', 'text');
    expect(box()).toHaveAttribute('inputmode', 'decimal');
  });

  it('keeps a comma that was typed and refuses it under the field, building nothing', async () => {
    await open();
    fillAndSubmit(EVR_RECIPIENT, '1,5');
    expect(box().value).toBe('1,5');
    expect(under()).toBe('Enter a valid amount, digits and one decimal point only.');
    expect(screen.queryByTestId('live-send-review')).toBeNull();
    expect(h.builds).toEqual([]);
  });

  it('reads a comma as the decimal point on a phone that writes decimals with one', async () => {
    phoneLanguage('de-DE');
    await open();
    fillAndSubmit(EVR_RECIPIENT, '1,5');
    expect(await screen.findByTestId('live-send-review')).toBeInTheDocument();
    expect(h.builds.map((b) => b.amountSats)).toEqual([150_000_000n]);
  });

  it.each([
    ['1.5', 150_000_000n],
    ['.5', 50_000_000n],
    ['1.', 100_000_000n],
  ])('reads %s and reviews it', async (typed, sats) => {
    await open();
    fillAndSubmit(EVR_RECIPIENT, typed);
    expect(await screen.findByTestId('live-send-review')).toBeInTheDocument();
    expect(h.builds.map((b) => b.amountSats)).toEqual([sats]);
  });
});
