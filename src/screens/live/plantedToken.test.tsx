/**
 * @vitest-environment jsdom
 *
 * A token that calls itself by another's name "sends" from the person's address
 * to a look-alike of an address they pay. The row reads like their own, so Send
 * must not take its address for one they have paid.
 *
 * Real store, history read and token check, over a fake Base node and a fake
 * Blockscout: what the wallet knows of the token is what that one row brought.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import { resetEvmProvidersForTests } from '../../store/evmBalances';
import { resetEvmIndexersForTests } from '../../store/evmHistory';
import { NavProvider } from './LiveNav';

vi.mock('../../services/chain/engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/chain/engine')>();
  return { ...actual, loadEvmModules: async () => await import('../../services/chain/evm') };
});
vi.mock('../../services/prices', () => ({ fetchPrices: async () => ({}) }));

class NoNetWebSocket {
  static readonly OPEN = 1;
  constructor() {
    throw new Error('no network in unit tests');
  }
}

const VECTOR_MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const PW = 'password123';
const ME = '0x9858effd232b4033e47d90003d41ec34ecaeda94';
const USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const COPY = '0x5555555555555555555555555555555555555555';
const PAID = '0x1234aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa5678';
const PLANTED = '0x1234bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb5678';
const H = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;

/** A transfer out of the person's address, as the explorer lists it. */
const transfer = (n: number, contract: string, symbol: string, to: string) => ({
  hash: H(n),
  blockNumber: String(50_000_000 + n),
  timeStamp: String(1_725_000_000 + n),
  from: ME,
  to,
  contractAddress: contract,
  value: '40000000',
  tokenSymbol: symbol,
  tokenName: symbol,
  tokenDecimal: '6',
  gasUsed: '50000',
  gasPrice: '6000000',
  confirmations: '10',
});
/** The transaction the person signed, which is what gives its row a fee. */
const signed = (n: number) => ({
  ...transfer(n, '', 'USDC', USDC),
  value: '0',
  input: '0xa9059cbb',
  isError: '0',
});

const copy = (symbol: string) => transfer(1, COPY, symbol, PLANTED);
const realSend = transfer(2, USDC, 'USDC', PAID);

interface Chain {
  transfers: object[];
  transactions?: object[];
  /** The host of the tokens' marks does not answer, so no token is judged. */
  marksDown?: boolean;
}

/** No token has a mark here, so the token check vouches for none. */
function fakeFetch({ transfers, transactions = [], marksDown = false }: Chain) {
  return async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const u = String(url);
    if (u.startsWith('https://raw.githubusercontent.com/')) return new Response('', { status: marksDown ? 500 : 404 });
    if (u.startsWith('https://base.blockscout.com/api')) {
      const action = new URL(u).searchParams.get('action');
      const result = action === 'tokentx' ? transfers : action === 'txlist' ? transactions : [];
      return new Response(JSON.stringify({ status: result.length ? '1' : '0', message: result.length ? 'OK' : 'No transactions found', result }));
    }
    type Req = { id: number; method: string };
    const body = JSON.parse(String(init?.body)) as Req | Req[];
    const results: Record<string, unknown> = {
      eth_chainId: '0x2105',
      eth_blockNumber: '0x2faf100',
      eth_getBlockByNumber: { timestamp: '0x66f00000' },
      eth_getBalance: '0x0',
      eth_call: `0x${'0'.repeat(64)}`,
    };
    const answer = (req: Req) => ({ jsonrpc: '2.0', id: req.id, result: results[req.method] ?? null });
    return new Response(JSON.stringify(Array.isArray(body) ? body.map(answer) : answer(body)));
  };
}

let storeMod: typeof import('../../store/liveStore');
let LiveSendEvm: typeof import('./LiveSendEvm')['LiveSendEvm'];
const state = () => storeMod.useLiveStore.getState();

beforeAll(async () => {
  (globalThis as { WebSocket?: unknown }).WebSocket = NoNetWebSocket;
  storeMod = await import('../../store/liveStore');
  LiveSendEvm = (await import('./LiveSendEvm')).LiveSendEvm;
});

beforeEach(async () => {
  setStorageForTests(new MemoryStorageAdapter());
  resetEvmProvidersForTests();
  resetEvmIndexersForTests();
  await state().resetLiveWallet();
  await state().init();
  await vi.waitFor(() => expect(state().evm.chains.length).toBeGreaterThan(0));
});

afterEach(() => {
  state().stopAutoRefresh();
  cleanup();
  vi.unstubAllGlobals();
});

const NAV = { tab: 'assets' as const, section: 'home' as const, openTab: () => {}, openSettings: () => {} };

/** Open the wallet over `chain`, wait for its history and what it brings, and type `to` into Send. */
async function send(chain: Chain, to: string, contacts: { label: string; address: string }[] = []) {
  vi.stubGlobal('fetch', fakeFetch(chain));
  await state().importWallet(VECTOR_MNEMONIC, PW, 'Mine', 'evm:base');
  await state().loadWallets();
  await vi.waitFor(
    () => {
      expect(state().txs).toHaveLength(chain.transfers.length);
      const found = state().evmTokens.discovered;
      expect(found).toHaveLength(chain.transfers.length);
      if (!chain.marksDown) expect(found.every((t) => t.trusted === false)).toBe(true);
    },
    { timeout: 10_000 },
  );
  storeMod.useLiveStore.setState({ addressBook: contacts });
  render(
    <NavProvider value={NAV}>
      <LiveSendEvm onBack={() => {}} onDone={() => {}} />
    </NavProvider>,
  );
  fireEvent.change(screen.getByTestId('live-send-to'), { target: { value: to } });
}

describe('Send, after a token that copies a name "sends" from the person', () => {
  const friend = [{ label: 'Friend', address: PAID }];

  it.each([
    ['calls itself USDC, its row alone in the history', { transfers: [copy('USDC')] }, friend],
    ['calls itself USDC, beside the real send', { transfers: [copy('USDC'), realSend], transactions: [signed(2)] }, []],
    ['calls itself ETH, as the coin', { transfers: [copy('ETH')] }, friend],
    ['calls itself USDC and is not judged yet', { transfers: [copy('USDC')], marksDown: true }, friend],
  ])('warns of the look-alike where the token %s', async (_, chain, contacts) => {
    await send(chain, PLANTED, contacts);
    expect(screen.getByTestId('live-send-lookalike')).toHaveTextContent('(0x1234…5678)');
    expect(screen.getByTestId('live-send-first-time')).toBeInTheDocument();
  }, 30_000);

  it.each([
    ['an older send that carries no fee, with no token of its name unvouched', { transfers: [realSend] }],
    ['a send that carries its fee, with the copy around', { transfers: [copy('USDC'), realSend], transactions: [signed(2)] }],
  ])('still knows the address of %s', async (_, chain) => {
    await send(chain, PAID);
    expect(screen.queryByTestId('live-send-lookalike')).toBeNull();
    expect(screen.queryByTestId('live-send-first-time')).toBeNull();
  }, 30_000);
});
