/**
 * @vitest-environment jsdom
 *
 * LiveRewards: the review step of a Satori claim. The screen never builds or
 * signs anything itself; the plan comes from the store and the store actions
 * are vi.fn set into the REAL store through useLiveStore.setState. These tests
 * pin what the confirm step asks for under "Require password to send".
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

// The store module constructs a real LiveWalletService at import time; stub it
// so that construction is inert (same reason as LiveStakeEvm.test.tsx).
vi.mock('../../services/chain/liveWallet', () => {
  class BroadcastGatedError extends Error {}
  class LiveWalletService {
    allowBroadcast = false;
    network() {
      return 'mainnet';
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
    lock() {}
  }
  return { LiveWalletService, BroadcastGatedError };
});

import { LiveRewards } from './LiveRewards';
import { useLiveStore } from '../../store/liveStore';
import type { SatoriAllotment } from '../../store/satoriAllotments';
import { pressEveryBack, pressEveryTab, unanswered } from '../../test/pressBack';
import { NavProvider } from './LiveNav';
import { EMPTY_SATORI_REWARDS } from '../../store/satoriRewards';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';

const ADDRESS = '0x9858EfFD8358a6e59aC649c53F6e26311b4Cda94';
const CONTRACT = '0x1111111111111111111111111111111111111111';

const NAV = { tab: 'assets' as const, section: 'other' as const, openTab: vi.fn(), openSettings: vi.fn() };
const renderRewards = () =>
  render(
    <NavProvider value={NAV}>
      <LiveRewards onBack={() => {}} />
    </NavProvider>,
  );

const BASE_INFO = {
  key: 'base',
  chainId: 8453,
  displayName: 'Base',
  nativeTicker: 'ETH',
  nativeDecimals: 18,
  explorerTxUrl: 'https://basescan.org/tx/{txid}',
  homepage: 'https://example.test',
  young: false,
  recentlyAdded: false,
  feeModel: 'eip1559' as const,
  l1DataFee: true,
  indexer: null,
  alchemy: false,
  trustWalletChain: null,
  tokenListSlug: null,
  defaultTokens: [],
};

function makePlan() {
  const quote = { estimatedTotal: 10_000_000_000_000n, maxTotal: 20_000_000_000_000n };
  return {
    chainKey: 'base',
    chainId: 8453,
    from: ADDRESS,
    to: CONTRACT,
    value: 0n,
    data: new Uint8Array(),
    description: 'Claim 5 SATORI in rewards.',
    level: 'normal',
    quotes: { slow: quote, normal: quote, fast: quote },
    quote,
    unsigned: {},
    shortfall: null,
    capRefusal: null,
    kind: 'rewards',
    amountBase: 5n * 10n ** 18n,
    amountIsLowerBound: false,
  };
}

function setUp(requirePasswordToSend: boolean) {
  const calls: string[] = [];
  const arm = vi.fn((on: boolean) => calls.push(`arm:${on}`));
  const confirmSatoriClaim = vi.fn(async () => {
    calls.push('confirm');
    return { txid: '0xabc', explorerUrl: 'https://basescan.org/tx/0xabc', chainKey: 'base' };
  });
  const verifyPassword = vi.fn(async (pw: string) => pw === 'right');
  useLiveStore.setState({
    evm: { ...useLiveStore.getState().evm, chains: [BASE_INFO], activeChainKey: 'base' },
    satoriRewards: { ...EMPTY_SATORI_REWARDS, plan: makePlan() },
    wallets: [
      { id: 'w1', name: 'Base', network: 'mainnet', createdAt: 0, active: true, kind: 'seed', address: ADDRESS, passwordless: false, family: 'evm', evmChainKey: 'base' },
    ],
    activeWalletId: 'w1',
    address: ADDRESS,
    assets: [{ name: 'ETH', amountBase: 10n ** 18n, scale: 18, decimals: 18, isNative: true }],
    requirePasswordToSend,
    arm,
    verifyPassword,
    confirmSatoriClaim,
    refreshSatoriRewards: vi.fn(async () => {}),
    clearSatoriClaim: vi.fn(),
    selectSatoriClaimFeeLevel: vi.fn(async () => {}),
  } as never);
  return { calls, confirmSatoriClaim, verifyPassword };
}

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
});

afterEach(cleanup);

describe('LiveRewards confirm step', () => {
  it('with Require password to send off: a notice, no tick, no password, and one click arms the gate and claims', async () => {
    const { calls, confirmSatoriClaim, verifyPassword } = setUp(false);
    renderRewards();
    expect(screen.getByTestId('live-rewards-review')).toBeInTheDocument();
    expect(screen.queryByTestId('live-rewards-arm')).toBeNull();
    expect(screen.queryByTestId('live-rewards-password')).toBeNull();
    expect(screen.getByTestId('live-send-notice')).toHaveTextContent('This sends a real transaction on Base and cannot be undone.');
    const confirm = screen.getByTestId('live-rewards-confirm');
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await waitFor(() => expect(confirmSatoriClaim).toHaveBeenCalledTimes(1));
    expect(calls.indexOf('arm:true')).toBeLessThan(calls.indexOf('confirm'));
    expect(verifyPassword).not.toHaveBeenCalled();
  });

  it('with Require password to send on: the tick and the password are both required', async () => {
    const { confirmSatoriClaim } = setUp(true);
    renderRewards();
    expect(screen.queryByTestId('live-send-notice')).toBeNull();
    const confirm = screen.getByTestId('live-rewards-confirm');
    expect(confirm).toBeDisabled();
    fireEvent.click(screen.getByTestId('live-rewards-arm'));
    expect(confirm).toBeEnabled();
    fireEvent.change(screen.getByTestId('live-rewards-password'), { target: { value: 'wrong' } });
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Incorrect password'));
    expect(confirmSatoriClaim).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId('live-rewards-password'), { target: { value: 'right' } });
    fireEvent.click(confirm);
    await waitFor(() => expect(confirmSatoriClaim).toHaveBeenCalledTimes(1));
  });

  it('a bottom tab changes nothing while it is unanswered, and leaves once the answer is on the screen', async () => {
    setUp(false);
    const node = unanswered<{ txid: string; explorerUrl: string; chainKey: string }>();
    useLiveStore.setState({ confirmSatoriClaim: () => node.answer, clearSatoriClaim: () => {} } as never);
    renderRewards();
    fireEvent.click(screen.getByTestId('live-rewards-confirm'));

    pressEveryTab();
    expect(NAV.openTab).not.toHaveBeenCalled();
    expect(NAV.openSettings).not.toHaveBeenCalled();

    node.refused(new Error('the chain said no'));
    await screen.findByText('the chain said no');
    pressEveryTab();
    expect(NAV.openTab.mock.calls).toEqual([['assets'], ['activity'], ['network']]);
    expect(NAV.openSettings).toHaveBeenCalledTimes(1);
  });

  it.each(['sent', 'refused'] as const)('Back while it is unanswered changes nothing, and the screen tells it was %s', async (end) => {
    setUp(false);
    const node = unanswered<{ txid: string; explorerUrl: string; chainKey: string }>();
    const clearSatoriClaim = vi.fn();
    useLiveStore.setState({ confirmSatoriClaim: () => node.answer, clearSatoriClaim } as never);
    renderRewards();
    fireEvent.click(screen.getByTestId('live-rewards-confirm'));

    pressEveryBack();
    expect(clearSatoriClaim).not.toHaveBeenCalled();

    if (end === 'sent') {
      node.sent({ txid: '0xabc', explorerUrl: 'https://basescan.org/tx/0xabc', chainKey: 'base' });
      expect(await screen.findByTestId('live-rewards-txid')).toHaveTextContent('0xabc');
    } else {
      node.refused(new Error('the chain said no'));
      expect(await screen.findByText('the chain said no')).toBeTruthy();
      expect(screen.getByTestId('live-rewards-review')).toBeTruthy();
    }
  });
});

describe('SATORI on the Evrmore addresses', () => {
  const place = { path: "m/44'/175'/0'/0/3", address: CONTRACT, claimableBase: 0n, heldBase: 9n * 10n ** 18n, outcome: 'something' as const };
  const withPlaces = (mainAddress: string) => {
    setUp(false);
    const planSatoriSweep = vi.fn(async () => null);
    useLiveStore.setState({
      satoriRewards: { ...EMPTY_SATORI_REWARDS, allotments: { mainAddress, places: [place], unread: 0, unscanned: [], readAt: 0 } },
      planSatoriSweep,
      clearSatoriSweep: vi.fn(),
    } as never);
    renderRewards();
    return planSatoriSweep;
  };

  it('is on Rewards with the way to it, which asks for a plan, and Back leads to Rewards again', () => {
    const planSatoriSweep = withPlaces(ADDRESS);
    expect(screen.getByTestId('live-sweep-found')).toHaveTextContent('9 SATORI');
    expect(planSatoriSweep).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('live-sweep-open'));
    expect(screen.getByTestId('live-sweep')).toBeInTheDocument();
    expect(planSatoriSweep).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByLabelText('Back'));
    expect(screen.getByTestId('live-rewards')).toBeInTheDocument();
  });

  describe('with the old Evrmore key below', () => {
    const IN_SUM = 'The airdrop and balance of the old Evrmore key below are in this sum.';
    /** `held` is what the old key's section reads on its address, `onKey` what was read of it for the sum. */
    const show = (held: bigint, onKey: Partial<SatoriAllotment>) => {
      setUp(false);
      const address = `0x${'33'.repeat(20)}`;
      useLiveStore.setState({
        satoriRewards: {
          ...EMPTY_SATORI_REWARDS,
          evrKey: {
            address,
            mainAddress: ADDRESS,
            ethBase: 0n,
            satoriBase: held,
            snapshot: {
              rewards: { claimableBase: 0n, lifetimeBase: 0n, claimedBase: 0n },
              airdrop: { claimableBase: 0n, allocationBase: 0n, claimedBase: 0n },
              prediction: { claimableBase: 0n, complete: true },
            },
          },
          allotments: { mainAddress: ADDRESS, places: [place, { ...place, address, ...onKey }], unread: 0, unscanned: [], readAt: 0 },
        },
      } as never);
      renderRewards();
    };
    const card = () => screen.getByTestId('live-sweep-card');

    it('says that its airdrop and balance are in the sum', () => {
      show(2n, {});
      expect(screen.getByTestId('live-rewards-evr-key')).toBeInTheDocument();
      expect(card()).toHaveTextContent(IN_SUM);
    });

    it.each([
      ['its address has nothing', { heldBase: 0n, outcome: 'nothing' }],
      ['a part of it was not read, and so is not in the sum', { claimableBase: null }],
      ['its balance was not read while its airdrop was', { heldBase: null }],
    ] as const)('says nothing of it when %s', (_, onKey) => {
      show(2n, onKey);
      expect(screen.getByTestId('live-rewards-evr-key')).toBeInTheDocument();
      expect(card()).not.toHaveTextContent('old Evrmore key');
    });

    it('says nothing of it when its section is not shown', () => {
      show(0n, {});
      expect(screen.queryByTestId('live-rewards-evr-key')).toBeNull();
      expect(card()).not.toHaveTextContent('old Evrmore key');
    });
  });

  it('is not shown for an account it was not read for, nor before it is read', () => {
    withPlaces(CONTRACT);
    expect(screen.queryByTestId('live-sweep-card')).toBeNull();
    cleanup();
    setUp(false);
    useLiveStore.setState({ satoriRewards: EMPTY_SATORI_REWARDS } as never);
    renderRewards();
    expect(screen.queryByTestId('live-sweep-card')).toBeNull();
  });
});
