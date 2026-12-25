/**
 * @vitest-environment jsdom
 *
 * A token send where two listed tokens have one name. A balance row carries only the name, so it
 * may be the other token's: the send goes by the contract. Real store, service and EVM modules, a
 * fake Base node that refuses an overdraft as the chain does, and the bytes it was handed.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';

vi.mock('../../services/chain/engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/chain/engine')>();
  return { ...actual, loadEvmModules: async () => await import('../../services/chain/evm') };
});

vi.mock('./LiveNav', () => ({ LiveNav: () => null }));

import { LiveSendEvm } from './LiveSendEvm';
import { decodeSignedTx } from '../../services/chain/evm';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import { resetEvmProvidersForTests } from '../../store/evmBalances';
import { resetEvmIndexersForTests } from '../../store/evmHistory';
import { resetUnansweredEvmSendsForTests } from '../../store/evmSend';

const VECTOR_MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const ME = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
const TO = '0x3535353535353535353535353535353535353535';
const ORACLE = '0x420000000000000000000000000000000000000f';

const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'; // a default, 6 decimals
const SATORI = '0xd0a5bFF2789230b0fb1Bd989fc7CE7084c947E17'; // a default, 18 decimals
const USDC_18 = '0x1111111111111111111111111111111111111111';
const USDC_6 = '0x2222222222222222222222222222222222222222';
const SATORI_6 = '0x3333333333333333333333333333333333333333';
const DAI_18 = '0x4444444444444444444444444444444444444444';
const DAI_6 = '0x5555555555555555555555555555555555555555';

/** contract -> [symbol, decimals, balance of ME] */
type Tokens = Record<string, [string, number, bigint]>;
const units = (n: number, decimals: number) => BigInt(n) * 10n ** BigInt(decimals);

const word = (hex: string) => hex.padStart(64, '0');
const abiString = (s: string) =>
  '0x' + word('20') + word(s.length.toString(16)) + Buffer.from(s, 'utf8').toString('hex').padEnd(64, '0');

interface Req { id: number; method: string; params: unknown[] }

function fakeBase(held: Tokens) {
  const tokens = new Map(Object.entries(held).map(([c, t]) => [c.toLowerCase(), t]));
  /** Contracts whose balanceOf goes unanswered. */
  const silent = new Set<string>();
  const estimates: Array<{ to: string; data: string }> = [];
  const sent: string[] = [];
  const answer = (req: Req): Record<string, unknown> => {
    const ok = (result: unknown) => ({ jsonrpc: '2.0', id: req.id, result });
    const err = (message: string) => ({ jsonrpc: '2.0', id: req.id, error: { code: 3, message } });
    const mine = (who: unknown) => String(who).toLowerCase() === ME.toLowerCase();
    switch (req.method) {
      case 'eth_chainId':
        return ok('0x2105');
      case 'eth_blockNumber':
        return ok('0x100');
      case 'eth_getBlockByNumber':
        return ok({ timestamp: '0x66f00000' });
      case 'eth_getBalance':
        return ok(mine(req.params[0]) ? '0xde0b6b3a7640000' : '0x0');
      case 'eth_getTransactionCount':
        return ok(mine(req.params[0]) ? '0x7' : '0x0');
      case 'eth_getTransactionReceipt':
        return ok(null);
      case 'eth_feeHistory':
        return ok({
          baseFeePerGas: Array.from({ length: 6 }, () => '0x4c4b40'),
          reward: Array.from({ length: 5 }, () => ['0xf4240', '0x10c8e0', '0x2dc6c0']),
        });
      case 'eth_gasPrice':
        return ok('0x5b8d80');
      case 'eth_estimateGas': {
        const tx = req.params[0] as { to: string; data: string };
        estimates.push(tx);
        const balance = tokens.get(tx.to.toLowerCase())?.[2] ?? 0n;
        return BigInt('0x' + tx.data.slice(-64)) > balance
          ? err('execution reverted: ERC20: transfer amount exceeds balance')
          : ok('0x5208');
      }
      case 'eth_call': {
        const call = req.params[0] as { to: string; data: string };
        if (call.to.toLowerCase() === ORACLE) return ok('0x' + word('2f0d'));
        if (call.data.startsWith('0x481d7b10')) return ok('0x' + word('0')); // SATORI: no lock
        const t = tokens.get(call.to.toLowerCase());
        if (!t) return err('execution reverted');
        if (call.data.startsWith('0x70a08231')) {
          return silent.has(call.to.toLowerCase()) ? err('header not found') : ok('0x' + word(t[2].toString(16)));
        }
        if (call.data.startsWith('0x313ce567')) return ok('0x' + word(t[1].toString(16)));
        if (call.data.startsWith('0x95d89b41')) return ok(abiString(t[0]));
        return err('execution reverted');
      }
      case 'eth_sendRawTransaction':
        sent.push(req.params[0] as string);
        return ok('0x' + bytesToHex(keccak_256(hexToBytes((req.params[0] as string).slice(2)))));
      default:
        return { jsonrpc: '2.0', id: req.id, error: { code: -32601, message: 'method not found' } };
    }
  };
  const fetchImpl = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    if (String(url).startsWith('https://raw.githubusercontent.com/')) return new Response('404', { status: 404 });
    if (String(url).startsWith('https://base.blockscout.com/api')) {
      return new Response(JSON.stringify({ status: '0', message: 'No transactions found', result: [] }), { status: 200 });
    }
    const body = JSON.parse(String(init?.body)) as Req | Req[];
    return new Response(JSON.stringify(Array.isArray(body) ? body.map(answer) : answer(body)), { status: 200 });
  };
  /** The token contract and the amount inside the one transaction handed to the node. */
  const bytesSent = () => {
    expect(sent).toHaveLength(1);
    const { tx } = decodeSignedTx(sent[0]);
    return { contract: tx.to!.toLowerCase(), amount: BigInt('0x' + bytesToHex(tx.data!).slice(-64)) };
  };
  return { fetchImpl, silent, estimates, bytesSent };
}

let mod: typeof import('../../store/liveStore');
const state = () => mod.useLiveStore.getState();
const settle = (ms = 120) => new Promise((r) => setTimeout(r, ms));

class NoNetWebSocket {
  static readonly OPEN = 1;
  constructor() {
    throw new Error('no network in unit tests');
  }
}

/** The store's refreshes not yet waited for. */
const refreshing: Array<Promise<void>> = [];

beforeAll(async () => {
  (globalThis as { WebSocket?: unknown }).WebSocket = NoNetWebSocket;
  mod = await import('../../store/liveStore');
  const { refresh } = state();
  mod.useLiveStore.setState({
    refresh: (opts) => {
      const run = refresh(opts);
      refreshing.push(run);
      return run;
    },
  });
});

beforeEach(async () => {
  // Time passes as usual, and what is still on a timer when the test ends can be dropped.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
  setStorageForTests(new MemoryStorageAdapter());
  resetEvmProvidersForTests();
  resetEvmIndexersForTests();
  resetUnansweredEvmSendsForTests();
  await state().resetLiveWallet();
  await state().init();
  state().clearEvmSend();
  for (let i = 0; i < 50 && state().evm.chains.length === 0; i++) await settle(5);
});

// A broadcast leaves work behind: a refresh now, two more on timers and a receipt watcher of a minute.
// The refresh is waited for and the timers are dropped, so none of it runs into the next test.
afterEach(async () => {
  await Promise.all(refreshing.splice(0));
  vi.clearAllTimers();
  vi.useRealTimers();
  cleanup();
  state().stopAutoRefresh();
  vi.unstubAllGlobals();
});

/** A Base account holding `held`; the tokens in `add` are added by hand, in that order. */
async function wallet(held: Tokens, add: string[]) {
  const node = fakeBase(held);
  vi.stubGlobal('fetch', node.fetchImpl);
  resetEvmProvidersForTests(); // so that none built before this stub is used
  await state().importWallet(VECTOR_MNEMONIC, 'password123', 'EVM', 'evm:base');
  await state().loadWallets();
  await settle();
  for (const contract of add) expect(await state().addEvmToken(contract)).toMatchObject({ ok: true });
  await settle();
  mod.useLiveStore.setState({ requirePasswordToSend: false });
  return node;
}

/** One read in which `contract` does not answer: its row is not there afterwards, its namesake's is. */
async function readWithout(node: ReturnType<typeof fakeBase>, contract: string) {
  node.silent.add(contract.toLowerCase());
  await state().refresh();
  await settle();
}

/** The send screen, opened from the row named `asset`, through Review. */
async function review(asset: string, amount: string) {
  render(<LiveSendEvm asset={asset} onBack={() => {}} onDone={() => {}} />);
  fireEvent.change(screen.getByTestId('live-send-to'), { target: { value: TO } });
  fireEvent.change(screen.getByTestId('live-send-amount'), { target: { value: amount } });
  fireEvent.click(screen.getByRole('button', { name: 'Review transaction' }));
  await vi.waitFor(() => expect(state().loadingEvmSend).toBe(false));
}

async function confirmOnScreen() {
  fireEvent.click(screen.getByTestId('live-broadcast'));
  await screen.findByTestId('live-review-txid');
}

/** The store's own path, for a contract by its address. */
async function send(contract: string, amountText: string) {
  const plan = await state().quoteEvmSend({ to: TO, amountText, assetId: contract });
  if (!plan) return;
  state().arm(true);
  await state().confirmEvmSend();
}

describe('a token send where two listed tokens share a name', () => {
  it.each([
    { real: 'USDC (6)', token: USDC, decimals: 6, copy: USDC_18, copyDecimals: 18, name: 'USDC' },
    { real: 'SATORI (18)', token: SATORI, decimals: 18, copy: SATORI_6, copyDecimals: 6, name: 'SATORI' },
  ])('1. from the screen, $real goes at its own decimals when only the namesake row answered', async ({ token, decimals, copy, copyDecimals, name }) => {
    const node = await wallet(
      { [USDC]: ['USDC', 6, units(5, 6)], [SATORI]: ['SATORI', 18, units(5, 18)], [copy]: [name, copyDecimals, units(9, copyDecimals)] },
      [copy],
    );
    mod.useLiveStore.setState({ assets: state().assets.filter((a) => a.name !== name) });
    await readWithout(node, token);
    // The premise: one row of the name, and it is the copy's.
    expect(state().assets.filter((a) => a.name === name).map((a) => a.decimals)).toEqual([copyDecimals]);

    await review(name, '1.5');
    expect(node.estimates.at(-1)!.to.toLowerCase()).toBe(token.toLowerCase());
    expect(BigInt('0x' + node.estimates.at(-1)!.data.slice(-64))).toBe(15n * 10n ** BigInt(decimals - 1));
    await confirmOnScreen();
    expect(node.bytesSent()).toEqual({ contract: token.toLowerCase(), amount: 15n * 10n ** BigInt(decimals - 1) });
  }, 30_000);

  it.each([
    { order: '18 after 6', first: DAI_6, firstDecimals: 6, second: DAI_18, decimals: 18 },
    { order: '6 after 18', first: DAI_18, firstDecimals: 18, second: DAI_6, decimals: 6 },
  ])('1. by contract, the second added of a name ($order) goes at its own decimals', async ({ first, firstDecimals, second, decimals }) => {
    const node = await wallet(
      { [first]: ['DAI', firstDecimals, units(9, firstDecimals)], [second]: ['DAI', decimals, units(9, decimals)] },
      [first, second],
    );
    await send(second, '1.5');
    expect(state().error).toBe(null);
    expect(node.bytesSent()).toEqual({ contract: second.toLowerCase(), amount: 15n * 10n ** BigInt(decimals - 1) });
  }, 30_000);

  it('2. "Not enough" is not judged on the row of the other token of the name', async () => {
    const node = await wallet({ [DAI_18]: ['DAI', 18, units(1, 18)], [DAI_6]: ['DAI', 18, units(10, 18)] }, [DAI_18, DAI_6]);
    const plan = await state().quoteEvmSend({ to: TO, amountText: '5', assetId: DAI_6 });
    expect(plan!.shortfall).toBe(null);
    // More than it holds: the chain refuses, and no other token's balance is quoted for it.
    expect(await state().quoteEvmSend({ to: TO, amountText: '50', assetId: DAI_6 })).toBe(null);
    expect(state().error).toMatch(/transfer amount exceeds balance/);
    expect(node.estimates).toHaveLength(2);
  }, 30_000);

  it('3. Review names the contract that leaves', async () => {
    await wallet({ [USDC]: ['USDC', 6, units(5, 6)], [USDC_18]: ['USDC', 18, units(9, 18)] }, [USDC_18]);
    await review('USDC', '1');
    expect(screen.getByTestId('live-review-contract')).toHaveTextContent(`Token contract${USDC}`);
  }, 30_000);

  it('4. a found token nothing vouches for is no namesake: no contract line, and the row still judges', async () => {
    await wallet({ [USDC]: ['USDC', 6, units(5, 6)] }, []);
    mod.useLiveStore.setState({
      evmTokens: { tracked: [], discovered: [{ address: USDC_6, symbol: 'USDC', decimals: 6, trusted: false }] },
    });
    await review('USDC', '1');
    expect(screen.queryByTestId('live-review-contract')).toBe(null);
    cleanup();
    // Over the balance on screen but not over the chain's: the row's words stand.
    mod.useLiveStore.setState({ assets: state().assets.map((a) => (a.name === 'USDC' ? { ...a, amountBase: units(1, 6) } : a)) });
    const plan = await state().quoteEvmSend({ to: TO, amountText: '2', assetId: USDC });
    expect(plan!.shortfall).toBe('Not enough USDC: 2 exceeds the balance 1 USDC.');
  }, 30_000);

  // Send offers only listed tokens, so no screen asks this of the store.
  it('5. a found token nothing vouches for is not one the store sends', async () => {
    const node = await wallet({ [USDC]: ['USDC', 6, units(5, 6)], [DAI_18]: ['JUNK', 18, units(5, 18)] }, []);
    for (const trusted of [false, undefined]) {
      mod.useLiveStore.setState({
        evmTokens: { tracked: [], discovered: [{ address: DAI_18, symbol: 'JUNK', decimals: 18, trusted }] },
      });
      expect(await state().quoteEvmSend({ to: TO, amountText: '1', assetId: DAI_18 })).toBe(null);
      expect(state().error).toBe(`Unknown asset on Base: ${DAI_18}`);
      expect(state().evmSend).toBe(null);
    }
    expect(node.estimates).toHaveLength(0);
  }, 30_000);

  it('6. a found token the wallet vouches for is one the store sends, and a namesake of an added one', async () => {
    const node = await wallet({ [DAI_6]: ['DAI', 6, units(9, 6)], [DAI_18]: ['DAI', 18, units(9, 18)] }, [DAI_18]);
    mod.useLiveStore.setState({
      evmTokens: { ...state().evmTokens, discovered: [{ address: DAI_6, symbol: 'DAI', decimals: 6, trusted: true }] },
      assets: state().assets.filter((a) => a.name !== 'DAI'),
    });
    await readWithout(node, DAI_18);
    // The premise: one row of the name, and it is the found token's.
    expect(state().assets.filter((a) => a.name === 'DAI').map((a) => a.decimals)).toEqual([6]);
    expect((await state().quoteEvmSend({ to: TO, amountText: '1.5', assetId: DAI_18 }))?.amountBase).toBe(units(15, 17));
    expect((await state().quoteEvmSend({ to: TO, amountText: '1.5', assetId: DAI_6 }))?.amountBase).toBe(units(15, 5));
  }, 30_000);

  it.each([
    { real: 'USDC (6)', decimals: 6, copy: USDC_18, copyDecimals: 18, name: 'USDC' },
    { real: 'SATORI (18)', decimals: 18, copy: SATORI_6, copyDecimals: 6, name: 'SATORI' },
  ])("7. an added token under the name of the chain's $real goes at its own decimals", async ({ decimals, copy, copyDecimals, name }) => {
    const node = await wallet(
      { [USDC]: ['USDC', 6, units(5, 6)], [SATORI]: ['SATORI', 18, units(5, 18)], [copy]: [name, copyDecimals, units(9, copyDecimals)] },
      [copy],
    );
    // The premise: the first row of the name is the chain's own.
    expect(state().assets.find((a) => a.name === name)!.decimals).toBe(decimals);
    await state().quoteEvmSend({ to: TO, amountText: '1.5', assetId: copy });
    expect(state().error).toBe(null);
    expect(node.estimates.at(-1)!.to.toLowerCase()).toBe(copy);
    expect(BigInt('0x' + node.estimates.at(-1)!.data.slice(-64))).toBe(units(15, copyDecimals - 1));
  }, 30_000);

  it.each([
    { differ: 'in capitals', name: 'usdc' },
    { differ: 'in spaces at their ends', name: ' USDC ' },
  ])('8. names that differ only $differ are one name: Review names the contract that leaves', async ({ name }) => {
    await wallet({ [USDC]: ['USDC', 6, units(5, 6)], [USDC_18]: [name, 18, units(9, 18)] }, [USDC_18]);
    await review('USDC', '1');
    expect(screen.getByTestId('live-review-contract')).toHaveTextContent(`Token contract${USDC}`);
  }, 30_000);
});
