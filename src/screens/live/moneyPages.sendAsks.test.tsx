/**
 * @vitest-environment jsdom
 *
 * What a claim, a swap and a stake ask before money moves is what Send asks of the wallet in use (useSendAsks): the
 * tick, and the password only where Send asks it, and then really checked. A real wallet in the real store over the
 * real service; only what would be read or sent is a spy. No network.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';

vi.mock('../../services/chain/engine', async (original) => ({
  ...(await original<typeof import('../../services/chain/engine')>()),
  loadEvmModules: async () => await import('../../services/chain/evm'),
}));
vi.mock('../../services/prices', () => ({ fetchPrices: async () => ({}) }));

import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import { useLiveStore } from '../../store/liveStore';
import { EMPTY_SATORI_REWARDS } from '../../store/satoriRewards';
import { APP_PW, openAndProtect } from '../../test/protectedWallet';
import { NavProvider } from './LiveNav';
import { LiveRewards } from './LiveRewards';
import { LiveStakeEvm } from './LiveStakeEvm';
import { LiveSwap } from './LiveSwap';

const state = () => useLiveStore.getState();
const NAV = { tab: 'assets' as const, section: 'other' as const, openTab: () => {}, openSettings: () => {} };
const ME = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
const OTHER = '0x1111111111111111111111111111111111111111';

const CHAIN = {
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
  swap: true,
  staking: { valoperPrefix: 'basevaloper', accountPrefix: 'base' },
};
const FEE = { type: 'eip1559' as const, maxFeePerGas: 10n, maxPriorityFeePerGas: 1n };
const QUOTE = { level: 'normal' as const, fee: FEE, gasEstimate: 1n, gasLimit: 2n, baseFeePerGas: 5n, l1DataFee: 0n, estimatedTotal: 1_000n, maxTotal: 2_000n };
/** What every plan holds. */
const CALL = {
  chainKey: 'base',
  chainId: 8453,
  from: ME,
  to: OTHER,
  value: 0n,
  data: new Uint8Array([1]),
  description: 'A plan.',
  level: 'normal' as const,
  quotes: { slow: QUOTE, normal: QUOTE, fast: QUOTE },
  quote: QUOTE,
  unsigned: {},
  shortfall: null,
  capRefusal: null,
};
const USDC = { address: OTHER, symbol: 'USDC', decimals: 6 };
const SATORI = { address: '0x2222222222222222222222222222222222222222', symbol: 'SATORI', decimals: 18 };
const SENT = { txid: '0xabc', explorerUrl: 'https://basescan.org/tx/0xabc', chainKey: 'base' };
const quiet = async () => {};
const sends = vi.fn(async () => SENT);

/** Each page on its review, `sends` standing for what would broadcast. */
const PAGES = [
  {
    page: 'a claim',
    arm: 'live-rewards-arm',
    password: 'live-rewards-password',
    confirm: 'live-rewards-confirm',
    show: () => {
      useLiveStore.setState({
        satoriRewards: { ...EMPTY_SATORI_REWARDS, plan: { ...CALL, kind: 'rewards', amountBase: 5n, amountIsLowerBound: false } },
        refreshSatoriRewards: quiet,
        clearSatoriClaim: () => {},
        confirmSatoriClaim: sends,
      } as never);
      return <LiveRewards onBack={() => {}} />;
    },
  },
  {
    page: 'a swap',
    arm: 'live-swap-arm',
    password: 'live-swap-password',
    confirm: 'live-swap-confirm',
    show: () => {
      const plan = {
        ...CALL, kind: 'swap', tokenIn: USDC, tokenOut: SATORI, amountIn: 2n, amountOut: 3n, minimumOut: 2n, feeBps: 0,
        feeAmount: 0n, plannedAt: Date.now(), viaPermit: false, slippageBps: 50, impactBps: 0, hops: [],
      };
      const quote = { chainKey: 'base', from: ME, tokenIn: USDC, tokenOut: SATORI, amountIn: 2n, amountOut: 3n, feeBps: 0, hops: [], impactBps: 0, needsApproval: false, quotedAt: 0 };
      useLiveStore.setState({
        swap: { quote, quoting: false, plan, planning: false, permitAsk: false, error: null },
        swapAllowanceReady: async () => false,
        clearSwap: () => {},
        clearSwapPlan: () => {},
        confirmSwap: sends,
      } as never);
      return <LiveSwap onBack={() => {}} onDone={() => {}} />;
    },
  },
  {
    page: 'a stake',
    arm: 'live-stake-arm-checkbox',
    password: 'live-stake-password',
    confirm: 'live-stake-broadcast',
    show: () => {
      useLiveStore.setState({
        evmStaking: { snapshot: null, loading: false, plan: { ...CALL, action: 'delegate', valoper: 'basevaloper1x' }, planning: false },
        refreshEvmStaking: quiet,
        clearEvmStake: () => {},
        confirmEvmStake: sends,
      } as never);
      return <LiveStakeEvm onBack={() => {}} />;
    },
  },
];

beforeAll(async () => {
  vi.stubGlobal('WebSocket', class {
    static readonly OPEN = 1;
    constructor() {
      throw new Error('no network in unit tests');
    }
  });
  vi.stubGlobal('fetch', async () => new Response('{}', { status: 503 }));
  setStorageForTests(new MemoryStorageAdapter());
  await state().init();
  await vi.waitFor(() => expect(state().evm.chains.length).toBeGreaterThan(0));
  await state().importWallet(generateMnemonic(wordlist), '', 'Base', 'evm:base');
  await openAndProtect(useLiveStore);
  state().stopAutoRefresh();
}, 60_000);

beforeEach(async () => {
  expect((await state().setNoSendPassword(true, APP_PW)).ok).toBe(true);
  useLiveStore.setState({
    requirePasswordToSend: true,
    evm: { ...state().evm, chains: [CHAIN] as never, activeChainKey: 'base' },
    assets: [{ name: 'ETH', amountBase: 10n ** 18n, scale: 18, decimals: 18, isNative: true }],
  });
  state().stopAutoRefresh();
  sends.mockClear();
}, 30_000);
afterEach(cleanup);

describe.each(PAGES)('$page', ({ show, arm, password, confirm }) => {
  const open = () => render(<NavProvider value={NAV}>{show()}</NavProvider>);
  const press = (id: string) => fireEvent.click(screen.getByTestId(id));
  const type = (word: string) => fireEvent.change(screen.getByTestId(password), { target: { value: word } });

  it('of a wallet set to send without its password: the tick, no password field, and it goes', async () => {
    open();
    expect(screen.queryByTestId(password)).toBeNull();
    expect(screen.getByTestId(confirm)).toBeDisabled();
    press(arm);
    press(confirm);
    await waitFor(() => expect(sends).toHaveBeenCalledTimes(1));
  });

  it('of a wallet that asks when sending: a wrong password is refused and nothing goes; the app password passes', async () => {
    expect((await state().setNoSendPassword(false, APP_PW)).ok).toBe(true);
    open();
    press(arm);
    type('not the password');
    press(confirm);
    expect(await screen.findByText('Incorrect password', undefined, { timeout: 25_000 })).toBeInTheDocument();
    expect(sends).not.toHaveBeenCalled();
    type(APP_PW);
    press(confirm);
    await waitFor(() => expect(sends).toHaveBeenCalledTimes(1), { timeout: 25_000 });
  }, 90_000);
});
