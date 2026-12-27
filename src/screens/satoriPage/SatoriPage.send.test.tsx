/**
 * @vitest-environment jsdom
 *
 * A transaction the Satori site asks for in its tab: the site's eth_sendTransaction in at the page's
 * end, the wallet's approval screen, the real planning, signing and sending against a fake Base node,
 * and the answer back to the page.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { lossyNode, type LossyNode } from '../../test/lossyNode';
import { MemoryStorageAdapter, getStorage, setStorageForTests } from '../../services/storage';
import { resetUnansweredEvmSendsForTests } from '../../store/evmSend';
import { decodeSignedTx, signTx, toHexData, type EvmTxRequest } from '../../services/chain/evm';
import type { NativeSatoriPage, SatoriPageLoad } from '../../platform/types';
import type { DappHostSession } from '../dapp/DappApproval';
import SatoriPageHost from './SatoriPageHost';
import { useStandsInFront } from './tabFront';

const ORIGIN = 'https://app.satorinet.io';
// The first account of the published all-"abandon" test phrase.
const ME = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
const ME_KEY = hexToBytes('1ab42cc412b618bdea3a599e3c9bae199ebf030895b039e9db1e30dafb12b727');
/** A contract of the site's: what it asks of it is no token call, so the screen cannot name it. */
const CONTRACT = '0x5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a';
const CLAIM = '0x4e71d92d'; // claim()

let node: LossyNode;
function answer(req: { id: number; method: string; params: unknown[] }): Record<string, unknown> {
  const ok = (result: unknown) => ({ jsonrpc: '2.0', id: req.id, result });
  switch (req.method) {
    case 'eth_chainId':
      return ok('0x2105');
    case 'eth_getBalance':
      return ok('0xde0b6b3a7640000');
    case 'eth_estimateGas':
      return ok('0x186a0');
    case 'eth_feeHistory':
      return ok({ baseFeePerGas: Array.from({ length: 6 }, () => '0x4c4b40'), reward: Array.from({ length: 5 }, () => ['0xf4240', '0x10c8e0', '0x2dc6c0']) });
    case 'eth_gasPrice':
      return ok('0x5b8d80');
    case 'eth_call':
      return ok(`0x${'2f0d'.padStart(64, '0')}`); // the L1 fee oracle
    case 'eth_getTransactionCount':
      return ok(`0x${(7 + node.taken.length).toString(16)}`); // as a real node's pending count
    case 'eth_getTransactionReceipt':
      return ok(null);
    case 'eth_sendRawTransaction':
      return ok(`0x${bytesToHex(keccak_256(hexToBytes((req.params[0] as string).slice(2))))}`);
    default:
      return { jsonrpc: '2.0', id: req.id, error: { code: -32601, message: 'method not found' } };
  }
}
const fakeFetch = async (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const body = JSON.parse(String(init?.body));
  return new Response(JSON.stringify(Array.isArray(body) ? body.map(answer) : answer(body)), { status: 200 });
};

vi.mock('#worker-evm', async () => {
  const real = await import('../../services/chain/evm');
  return { loadWorkerEvm: async () => ({ ...real, createEvmProvider: () => ({ rpc: { call: vi.fn() } }) }) };
});
vi.mock('../../services/chain/engine', async (orig) => ({
  ...(await orig<typeof import('../../services/chain/engine')>()),
  loadEvmModules: async () => import('../../services/chain/evm'),
}));
vi.mock('../../store/evmChains', () => ({
  loadEvmChainInfos: async () => [
    { key: 'base', chainId: 8453, displayName: 'Base', nativeTicker: 'ETH', nativeDecimals: 18, feeModel: 'eip1559', l1DataFee: true, defaultTokens: [] },
  ],
}));
vi.mock('../../store/evmBalances', () => ({
  evmProviderFor: async () => {
    const evm = await import('../../services/chain/evm');
    return new evm.EvmWalletDataProvider(evm.createEvmRpcClient(evm.evmChainByKey('base')!, { fetchImpl: node.fetch }));
  },
}));

function fakePage() {
  let listener: ((text: string, origin: string) => void) | null = null;
  let stands: ((load: SatoriPageLoad) => void) | null = null;
  const heard: { id?: string; result?: unknown; error?: { code: number; message: string } }[] = [];
  const seam: NativeSatoriPage = {
    onMessage(fn) {
      listener = fn;
      return () => {
        listener = null;
      };
    },
    send: (text) => void heard.push(JSON.parse(text)),
    cover: async () => undefined,
    show: () => undefined,
    hide: () => undefined,
    reload: () => undefined,
    onLoad: (fn) => {
      stands = fn;
      return () => {
        stands = null;
      };
    },
    onWallet: () => () => undefined,
  };
  return {
    seam,
    heard,
    closes: () => act(async () => stands?.('closed')),
    says: (id: string, method: string, params?: unknown) =>
      act(async () => listener?.(JSON.stringify({ id, method, params }), ORIGIN)),
  };
}

const sign = vi.fn((request: EvmTxRequest) => signTx(request, ME_KEY));
const session = (unlocked: boolean) =>
  ({
    service: { signEvmTransaction: sign, getAddress: () => ME },
    unlocked,
    activeWalletId: 'w1',
    sendNeedsPassword: false,
    verifyPassword: async () => true,
  }) as unknown as DappHostSession;

let page: ReturnType<typeof fakePage>;
const approval = () => screen.queryByTestId('dapp-approval');
/** As a person does: once the button takes a press (a yes, after its first second). */
const tap = async (id: string) => {
  await waitFor(() => expect((screen.getByTestId(id) as HTMLButtonElement).disabled).toBe(false), { timeout: 5000 });
  await act(async () => fireEvent.click(screen.getByTestId(id)));
};
const overItsSecond = () => act(async () => new Promise<void>((r) => setTimeout(r, 1100)));
const takesNoPress = (id: string) => (screen.getByTestId(id) as HTMLButtonElement).disabled;
/** The tab's own screen, which says it is in front for as long as it is drawn. */
function OnTheTab() {
  useStandsInFront();
  return null;
}
let tab: ReturnType<typeof render>;
/** The site's claim, as its wallet library hands it over: its own gas with it. */
const claims = async () => {
  await page.says('t', 'eth_sendTransaction', [{ from: ME, to: CONTRACT, data: CLAIM, gas: '0x99999' }]);
  await waitFor(() => expect(approval()).toBeTruthy());
};
const hashOfTaken = () => `0x${bytesToHex(keccak_256(hexToBytes(node.taken[0].slice(2))))}`;

beforeEach(async () => {
  setStorageForTests(new MemoryStorageAdapter());
  await getStorage().set('liveWallets', {
    version: 1,
    activeId: 'w1',
    wallets: [{ id: 'w1', name: 'Mine', address: ME, family: 'evm', vault: { version: 1 } }],
  });
  await getStorage().set('dappEvmApprovedOrigins', [{ origin: ORIGIN, walletId: 'w1', chainKey: 'base' }]);
  node = lossyNode(fakeFetch);
  resetUnansweredEvmSendsForTests();
  sign.mockClear();
  page = fakePage();
  tab = render(<OnTheTab />);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('a transaction from the Satori tab', () => {
  it('shown, reviewed, confirmed: one transaction as the site asked it, and the page gets its hash', async () => {
    render(<SatoriPageHost page={page.seam} session={session(true)} />);
    await claims();
    expect(screen.getByTestId('dapp-send-to').textContent).toBe(CONTRACT);
    await tap('dapp-approve');
    await screen.findByTestId('dapp-confirm', {}, { timeout: 5000 });
    expect(node.taken).toHaveLength(0);
    await tap('dapp-confirm');
    await waitFor(() => expect(page.heard).toHaveLength(1));
    expect(node.taken).toHaveLength(1);
    expect(page.heard).toEqual([{ id: 't', result: hashOfTaken() }]);
    const { tx } = decodeSignedTx(node.taken[0]);
    expect({ chainId: tx.chainId, to: tx.to.toLowerCase(), value: tx.value, data: toHexData(tx.data) }).toEqual({
      chainId: 8453,
      to: CONTRACT,
      value: 0n,
      data: CLAIM,
    });
    expect(tx.gasLimit).toBeLessThan(0x99999n); // the wallet's own price, not the site's
    expect(approval()).toBeNull();
  });

  it('refused at the last step: the page is told no, and nothing is signed or sent', async () => {
    render(<SatoriPageHost page={page.seam} session={session(true)} />);
    await claims();
    await tap('dapp-approve');
    await screen.findByTestId('dapp-confirm', {}, { timeout: 5000 });
    await tap('dapp-reject');
    await waitFor(() => expect(page.heard).toHaveLength(1));
    expect(page.heard).toEqual([{ id: 't', error: expect.objectContaining({ code: 4001 }) }]);
    expect(sign).not.toHaveBeenCalled();
    expect(node.taken).toHaveLength(0);
  });

  it('the wallet locks while it waits: off the screen and unanswered, and after unlock it is reviewed anew', async () => {
    const view = render(<SatoriPageHost page={page.seam} session={session(true)} />);
    await claims();
    await tap('dapp-approve');
    await screen.findByTestId('dapp-confirm', {}, { timeout: 5000 });

    view.rerender(<SatoriPageHost page={page.seam} session={session(false)} />);
    expect(screen.queryByTestId('dapp-host-overlay')).toBeNull();
    expect(page.heard).toEqual([]);
    expect(node.taken).toHaveLength(0);

    view.rerender(<SatoriPageHost page={page.seam} session={session(true)} />);
    await waitFor(() => expect(approval()).toBeTruthy());
    expect(screen.queryByTestId('dapp-confirm')).toBeNull();
    await tap('dapp-approve');
    await tap('dapp-confirm');
    await waitFor(() => expect(page.heard).toEqual([{ id: 't', result: hashOfTaken() }]));
    expect(node.taken).toHaveLength(1);
  });

  it('the page closed while the send is out: it goes on, on its own screen, which stays until it is done', async () => {
    render(<SatoriPageHost page={page.seam} session={session(true)} />);
    await claims();
    await tap('dapp-approve');
    await screen.findByTestId('dapp-confirm', {}, { timeout: 5000 });
    const out = node.holdNext('eth_sendRawTransaction');
    await tap('dapp-confirm');
    await out.asked;

    await page.closes();
    expect(screen.queryByTestId('dapp-host-overlay')).not.toBeNull();
    out.release();
    await waitFor(() => expect(approval()).toBeNull());
    expect(node.taken).toHaveLength(1);
  });

  it('a call it cannot name is said in what is known, in the app’s own name', async () => {
    render(<SatoriPageHost page={page.seam} session={session(true)} />);
    await claims();
    const said = approval()!.textContent!;
    expect(said).toContain('It calls the contract at 0x5a5a5a5a…5a5a5a5a. Satori cannot read what this call does.');
    expect(said).not.toContain('Satori GO');
    expect(said).not.toContain('trust');
  });

  it('a lock while the send is out: after unlock it cannot be confirmed a second time', async () => {
    const view = render(<SatoriPageHost page={page.seam} session={session(true)} />);
    await claims();
    await tap('dapp-approve');
    await screen.findByTestId('dapp-confirm', {}, { timeout: 5000 });
    const out = node.holdNext('eth_sendRawTransaction');
    await tap('dapp-confirm');
    await out.asked;

    view.rerender(<SatoriPageHost page={page.seam} session={session(false)} />);
    expect(screen.queryByTestId('dapp-unlock-wait')?.closest('[hidden]') !== null).toBe(true); // nothing shown
    view.rerender(<SatoriPageHost page={page.seam} session={session(true)} />);
    await waitFor(() => expect(approval()).toBeTruthy());
    // As a person would who sees it asked again: whatever is offered is pressed.
    if (screen.queryByTestId('dapp-approve')) await tap('dapp-approve');
    await overItsSecond();
    await act(async () => fireEvent.click(screen.getByTestId('dapp-confirm')));
    await act(async () => new Promise((r) => setTimeout(r, 100)));
    expect(node.taken).toHaveLength(1);

    out.release();
    await waitFor(() => expect(page.heard).toEqual([{ id: 't', result: hashOfTaken() }]));
    expect(sign).toHaveBeenCalledTimes(1);
    expect(approval()).toBeNull();
  });

  it('Review, and then Confirm in its place, each take no press in their first second', async () => {
    render(<SatoriPageHost page={page.seam} session={session(true)} />);
    await claims();
    await screen.findByTestId('dapp-approve', {}, { timeout: 5000 });
    expect(takesNoPress('dapp-approve')).toBe(true);
    await tap('dapp-approve');
    await screen.findByTestId('dapp-confirm', {}, { timeout: 5000 });
    // The second tap of two lands here, where Review was.
    expect(takesNoPress('dapp-confirm')).toBe(true);
    await act(async () => fireEvent.click(screen.getByTestId('dapp-confirm')));
    await act(async () => new Promise((r) => setTimeout(r, 100)));
    expect(sign).not.toHaveBeenCalled();
    expect(node.taken).toHaveLength(0);
    await tap('dapp-confirm');
    await waitFor(() => expect(node.taken).toHaveLength(1));
  });

  type View = ReturnType<typeof render>;
  const host = (unlocked: boolean) => <SatoriPageHost page={page.seam} session={session(unlocked)} />;
  it.each<[string, (view: View, away: boolean) => void]>([
    ['the screen leaves the tab', (_view, away) => tab.rerender(away ? <></> : <OnTheTab />)],
    ['the wallet is locked', (view, away) => view.rerender(host(!away))],
  ])('a send out while %s: kept unshown, not asked anew, and back Confirm waits again', async (_name, turns) => {
    const view = render(host(true));
    await claims();
    await tap('dapp-approve');
    await screen.findByTestId('dapp-confirm', {}, { timeout: 5000 });
    node.refuseNext = 'insufficient funds for gas * price + value';
    const out = node.holdNext('eth_sendRawTransaction');
    await tap('dapp-confirm');
    await out.asked;

    await act(async () => turns(view, true));
    // Reject is on Confirm's screen, and on the strip that waits for the unlock behind the lock.
    expect(screen.getByTestId('dapp-reject').closest('[hidden]')).not.toBeNull();

    // The second's clock is the test's own from here: the send ends the moment they are back.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await act(async () => turns(view, false));
    expect(screen.getByTestId('dapp-confirm').closest('[hidden]')).toBeNull();
    out.release();
    const until = Date.now() + 5000;
    while (!screen.queryByTestId('dapp-error') && Date.now() < until) await act(async () => new Promise<void>((r) => void setImmediate(r)));
    expect(screen.getByTestId('dapp-error')).toBeTruthy();
    expect(takesNoPress('dapp-confirm')).toBe(true);
    await act(async () => void vi.advanceTimersByTime(1000));
    expect(takesNoPress('dapp-confirm')).toBe(false);
    vi.useRealTimers();

    await tap('dapp-confirm');
    await waitFor(() => expect(page.heard).toEqual([{ id: 't', result: hashOfTaken() }]));
    expect(node.taken).toHaveLength(1);
  });
});
