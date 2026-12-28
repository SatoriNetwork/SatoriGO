/**
 * @vitest-environment jsdom
 *
 * A transaction or typed data the Satori section asks for: the request in at the section's end, the wallet's own Sign
 * screen, the real planning, signing and sending against a fake Base node, and the answer back to the section.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { linkMessage } from '../../../satori-native/src/keys/link.js';
import { lossyNode, type LossyNode } from '../../test/lossyNode';
import { pressPhoneBack } from '../../test/pressBack';
import { MemoryStorageAdapter, getStorage, setStorageForTests } from '../../services/storage';
import { resetUnansweredEvmSendsForTests } from '../../store/evmSend';
import { useLiveStore } from '../../store/liveStore';
import { decodeSignedTx, signTx, toHexData, type EvmTxRequest } from '../../services/chain/evm';
import type { NativeSatoriKeys, NativeSatoriSection, SatoriSectionAnswer, SatoriSectionRequest } from '../../platform/types';
import type { DappHostSession } from '../dapp/DappApproval';
import SatoriPageHost from './SatoriPageHost';
import { useStandsInFront } from './tabFront';

// The first account of the published all-"abandon" test phrase.
const ME = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
const ME_KEY = hexToBytes('1ab42cc412b618bdea3a599e3c9bae199ebf030895b039e9db1e30dafb12b727');
/** A contract of Satori's: what is asked of it is no token call, so the screen cannot name it. */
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

const phone = vi.hoisted(() => ({ keys: null as NativeSatoriKeys | null }));
vi.mock('#platform-native', async (original) => ({
  ...(await original<typeof import('#platform-native')>()),
  get nativeSatoriKeys() {
    return phone.keys;
  },
}));
vi.mock('../../services/satoriKeys/turnOn', () => ({ useSatoriAsk: () => ({ covers: false, ask: null }) }));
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

let asks: (request: SatoriSectionRequest) => void;
let covered: boolean;
let heard: SatoriSectionAnswer[];
const section = {
  cover: vi.fn(async (on: boolean) => void (covered = on)),
  onRequest: (listener: typeof asks) => ((asks = listener), () => undefined),
  onRequestDropped: () => () => undefined,
  answer: vi.fn(async (a: SatoriSectionAnswer) => void heard.push(a)),
} as unknown as NativeSatoriSection;

let on: string[];
const link = linkMessage({ alias: `0x${'aa'.repeat(20)}`, wallet: ME, issued: 1_800_000_000 });
const hex = (text: string) => `0x${bytesToHex(new TextEncoder().encode(text))}`;
const PERMIT = {
  types: { Permit: [{ name: 'owner', type: 'address' }, { name: 'value', type: 'uint256' }] },
  primaryType: 'Permit',
  domain: { name: 'SATORI', chainId: 8453, verifyingContract: CONTRACT },
  message: { owner: ME, value: '1' },
};
const REQUESTS = {
  // As the section's wallet library hands it over: its own gas with it.
  eth_sendTransaction: [{ from: ME, to: CONTRACT, data: CLAIM, gas: '0x99999' }],
  eth_signTypedData_v4: [ME, JSON.stringify(PERMIT)],
  personal_sign: [hex(link), ME],
};
type Method = keyof typeof REQUESTS;

const sign = vi.fn((request: EvmTxRequest) => signTx(request, ME_KEY));
const signTyped = vi.fn(() => ({ address: ME, signature: '0xtyped' }));
const signText = vi.fn(() => ({ address: ME, signature: '0xsig' }));
const session = (over: Partial<DappHostSession> = {}) =>
  ({
    service: { signEvmTransaction: sign, signTypedDataEvm: signTyped, personalSignEvm: signText, getAddress: () => ME },
    unlocked: true,
    activeWalletId: 'w1',
    sendNeedsPassword: false,
    verifyPassword: async (password: string) => password === 'right',
    ...over,
  }) as unknown as DappHostSession;

/** The tab's own screen, which says it is in front for as long as it is drawn. */
function OnTheTab() {
  useStandsInFront();
  return null;
}
const host = (over: Partial<DappHostSession> = {}) => <SatoriPageHost section={section} session={session(over)} />;

const approval = () => screen.queryByTestId('dapp-approval');
const button = (id: string) => screen.getByTestId(id) as HTMLButtonElement;
/** As a person does: once the button takes a press (a yes, after its first second). */
const tap = async (id: string) => {
  await waitFor(() => expect(button(id).disabled).toBe(false), { timeout: 5000 });
  await act(async () => fireEvent.click(button(id)));
};
const type = (password: string) => fireEvent.change(screen.getByTestId('dapp-password'), { target: { value: password } });
const settle = () => act(async () => new Promise<void>((r) => setTimeout(r, 100)));
const says = (method: Method, id = 1) =>
  act(async () => asks({ id, account: ME, method, params: JSON.stringify(REQUESTS[method]) }));
const asked = async (method: Method = 'eth_sendTransaction', id = 1) => {
  await says(method, id);
  await waitFor(() => expect(approval()).toBeTruthy());
};
/** Reviewed, with Confirm now where Review was. */
const reviewed = async () => {
  await asked();
  await tap('dapp-approve');
  await screen.findByTestId('dapp-confirm', {}, { timeout: 5000 });
};
const signatures = () => sign.mock.calls.length + signTyped.mock.calls.length + signText.mock.calls.length;
const hashOfTaken = () => `0x${bytesToHex(keccak_256(hexToBytes(node.taken[0].slice(2))))}`;

beforeEach(async () => {
  setStorageForTests(new MemoryStorageAdapter());
  const wallet = { id: 'w1', name: 'Mine', address: ME, family: 'evm', vault: { version: 1 } };
  await getStorage().set('liveWallets', { version: 1, activeId: 'w1', wallets: [wallet] });
  useLiveStore.setState({ wallets: [wallet] as never });
  on = [ME.toLowerCase()];
  phone.keys = { list: async () => on, link: async () => link, relink: async () => undefined } as unknown as NativeSatoriKeys;
  node = lossyNode(fakeFetch);
  resetUnansweredEvmSendsForTests();
  for (const fn of [sign, signTyped, signText]) fn.mockClear();
  heard = [];
  covered = false;
  render(<OnTheTab />);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('a transaction the section asks for', () => {
  it('shown, reviewed, confirmed: one transaction as asked, at the wallet\'s own fee, and the section gets its hash', async () => {
    render(host());
    await asked();
    expect(screen.getByTestId('dapp-origin').textContent).toBe('Satori');
    expect(screen.getByTestId('dapp-send-to').textContent).toBe(CONTRACT);
    await tap('dapp-approve');
    await screen.findByTestId('dapp-confirm', {}, { timeout: 5000 });
    expect(node.taken).toHaveLength(0);
    await tap('dapp-confirm');
    await waitFor(() => expect(heard).toHaveLength(1));
    expect(node.taken).toHaveLength(1);
    expect(heard).toEqual([{ id: 1, result: hashOfTaken() }]);
    const { tx } = decodeSignedTx(node.taken[0]);
    expect({ chainId: tx.chainId, to: tx.to.toLowerCase(), value: tx.value, data: toHexData(tx.data) }).toEqual({
      chainId: 8453,
      to: CONTRACT,
      value: 0n,
      data: CLAIM,
    });
    expect(tx.gasLimit).toBeLessThan(0x99999n);
    expect(approval()).toBeNull();
    expect(covered).toBe(false);
  });

  it('refused at the last step: the section is told no, and nothing is signed or sent', async () => {
    render(host());
    await reviewed();
    await tap('dapp-reject');
    await waitFor(() => expect(heard).toEqual([expect.objectContaining({ id: 1, code: 4001 })]));
    expect(sign).not.toHaveBeenCalled();
    expect(node.taken).toHaveLength(0);
  });

  it('the phone\'s Back says no', async () => {
    render(host());
    await reviewed();
    await act(async () => pressPhoneBack());
    await waitFor(() => expect(heard).toEqual([expect.objectContaining({ id: 1, code: 4001 })]));
    expect(sign).not.toHaveBeenCalled();
    expect(approval()).toBeNull();
  });

  it('a call it cannot name is said in what is known, in Satori\'s name', async () => {
    render(host());
    await asked();
    const words = approval()!.textContent!;
    expect(words).toContain('It calls the contract at 0x5a5a5a5a…5a5a5a5a. Satori cannot read what this call does.');
    expect(words).not.toContain('Satori GO');
    expect(words).not.toContain('trust');
  });
});

describe('a signature the section asks for', () => {
  it.each<[Method, string]>([
    ['eth_signTypedData_v4', '0xtyped'],
    ['personal_sign', '0xsig'],
  ])('%s: asked by Satori, not by a site, signed and answered', async (method, signature) => {
    render(host());
    await asked(method);
    const words = approval()!.textContent!;
    expect(words).toContain('Satori asks you to sign');
    expect(words.toLowerCase()).not.toContain('site');
    expect(screen.queryByTestId('dapp-password')).toBeNull();
    await tap('dapp-approve');
    await waitFor(() => expect(heard).toEqual([{ id: 1, result: signature }]));
    expect(signatures()).toBe(1);
    expect(approval()).toBeNull();
  });
});

describe('nothing is signed without what a Send asks of the wallet', () => {
  it.each<Method>(['eth_sendTransaction', 'eth_signTypedData_v4', 'personal_sign'])(
    '%s: where a send asks the password, so does this, and a wrong one signs nothing',
    async (method) => {
      render(host({ sendNeedsPassword: true }));
      await asked(method);
      const yes = method === 'eth_sendTransaction' ? 'dapp-confirm' : 'dapp-approve';
      if (method === 'eth_sendTransaction') await tap('dapp-approve');
      await screen.findByTestId('dapp-password', {}, { timeout: 5000 });
      type('wrong');
      await tap(yes);
      expect((await screen.findByTestId('dapp-error')).textContent).toBe('Incorrect password.');
      expect(signatures()).toBe(0);
      expect(heard).toEqual([]);
      type('right');
      await tap(yes);
      await waitFor(() => expect(heard).toHaveLength(1));
      expect(signatures()).toBe(1);
    },
  );
});

describe('the account is asked about again at the yes', () => {
  const gone: [string, () => void][] = [
    ['Satori has been turned off for it', () => (on = [])],
    ['it has been removed from the wallet', () => useLiveStore.setState({ wallets: [] as never })],
  ];
  const cases = (Object.keys(REQUESTS) as Method[]).flatMap((method) => gone.map(([why, turns]) => [method, why, turns] as const));

  it.each(cases)('%s, where %s: nothing is signed or sent, and the screen goes', async (method, _why, turns) => {
    render(host());
    await asked(method);
    if (method === 'eth_sendTransaction') {
      await tap('dapp-approve');
      await screen.findByTestId('dapp-confirm', {}, { timeout: 5000 });
    }
    turns();
    await tap(method === 'eth_sendTransaction' ? 'dapp-confirm' : 'dapp-approve');
    await waitFor(() => expect(heard).toEqual([expect.objectContaining({ id: 1, code: -32602 })]));
    await settle();
    expect(signatures()).toBe(0);
    expect(node.taken).toHaveLength(0);
    expect(approval()).toBeNull();
    expect(covered).toBe(false);
  });
});
