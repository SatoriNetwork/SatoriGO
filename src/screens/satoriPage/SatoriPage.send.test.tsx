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
import { evmProviderFor } from '../../store/evmBalances';
import { resetUnansweredEvmSendsForTests, settleUnansweredEvmSend } from '../../store/evmSend';
import { useLiveStore } from '../../store/liveStore';
import { LiveWalletService } from '../../services/chain/liveWallet';
import { createElectrumClient } from '../../services/chain/electrumClient';
import {
  decodeSignedTx,
  privateKeyToEvmKey,
  publicKeyToEvmAddress,
  recoverTxPublicKey,
  signTx,
  toHexData,
  type EvmTxRequest,
} from '../../services/chain/evm';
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
/** The wallet's question of turning Satori on, where one is to be asked. */
const turnOn = vi.hoisted(() => ({ ask: null as null | { kind: 'no-base' } }));
vi.mock('../../services/satoriKeys/turnOn', () => ({ useSatoriAsk: () => ({ covers: !!turnOn.ask, ask: turnOn.ask, no: () => undefined }) }));
vi.mock('../../services/chain/engine', async (orig) => ({
  ...(await orig<typeof import('../../services/chain/engine')>()),
  loadEvmModules: async () => import('../../services/chain/evm'),
}));
/** How long the Sign screen's loading takes. */
const slow = vi.hoisted(() => ({ ms: 0 }));
vi.mock('../../store/evmChains', () => ({
  loadEvmChainInfos: async () => {
    await new Promise<void>((r) => setTimeout(r, slow.ms));
    return [
      { key: 'base', chainId: 8453, displayName: 'Base', nativeTicker: 'ETH', nativeDecimals: 18, feeModel: 'eip1559', l1DataFee: true, defaultTokens: [] },
    ];
  },
}));
vi.mock('../../store/evmBalances', () => ({
  evmProviderFor: async () => {
    const evm = await import('../../services/chain/evm');
    return new evm.EvmWalletDataProvider(evm.createEvmRpcClient(evm.evmChainByKey('base')!, { fetchImpl: node.fetch }));
  },
}));

let asks: (request: SatoriSectionRequest) => void;
let drops: (id: number) => void;
let covered: boolean;
let heard: SatoriSectionAnswer[];
const section = {
  cover: vi.fn(async (on: boolean) => void (covered = on)),
  onRequest: (listener: typeof asks) => ((asks = listener), () => undefined),
  onRequestDropped: (listener: typeof drops) => ((drops = listener), () => undefined),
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

/** Another account of the wallet, its key made for this test. */
const OTHER_KEY = new Uint8Array(32).fill(7);
/** The wallet has one service: it signs as whichever account is open in it. */
let openKey = ME_KEY;
const openAddress = () => (openKey === ME_KEY ? ME : privateKeyToEvmKey(OTHER_KEY.slice()).address);
const sign = vi.fn((request: EvmTxRequest) => signTx(request, openKey));
const signTyped = vi.fn(() => ({ address: ME, signature: '0xtyped' }));
const signText = vi.fn(() => ({ address: ME, signature: '0xsig' }));
const session = (over: Partial<DappHostSession> = {}) =>
  ({
    service: { signEvmTransaction: sign, signTypedDataEvm: signTyped, personalSignEvm: signText, getAddress: openAddress },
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
let tab: ReturnType<typeof render>;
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
  slow.ms = 0;
  turnOn.ask = null;
  openKey = ME_KEY;
  tab = render(<OnTheTab />);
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

  it('neither Review, nor Confirm where Review stood, takes a press in its first second', async () => {
    render(host());
    await asked();
    expect(button('dapp-approve').disabled).toBe(true);
    await tap('dapp-approve');
    await screen.findByTestId('dapp-confirm', {}, { timeout: 5000 });
    expect(button('dapp-confirm').disabled).toBe(true);
  });

  it('the first second is counted from when the request is seen, not while it still loads', async () => {
    slow.ms = 1500;
    render(host());
    await says('eth_sendTransaction');
    const review = (await screen.findByTestId('dapp-approve', {}, { timeout: 5000 })) as HTMLButtonElement;
    expect(review.disabled).toBe(true);
  });

  it('the phone\'s Back says no', async () => {
    render(host());
    await reviewed();
    await act(async () => pressPhoneBack());
    await waitFor(() => expect(heard).toEqual([expect.objectContaining({ id: 1, code: 4001 })]));
    expect(sign).not.toHaveBeenCalled();
    expect(approval()).toBeNull();
  });

  it('a call it cannot name is said in what is known, the wallet saying it cannot read it', async () => {
    render(host());
    await asked();
    const words = approval()!.textContent!;
    expect(words).toContain('It calls the contract at 0x5a5a5a5a…5a5a5a5a. Satori GO cannot read what this call does.');
    expect(words).not.toContain('trust');
    expect(words.toLowerCase()).not.toContain('site');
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

describe('while a signature is being made', () => {
  it.each<Method>(['eth_signTypedData_v4', 'personal_sign'])('%s: the phone\'s Back is held', async (method) => {
    let right: (ok: boolean) => void = () => undefined;
    render(host({ sendNeedsPassword: true, verifyPassword: () => new Promise<boolean>((r) => void (right = r)) }));
    await asked(method);
    await screen.findByTestId('dapp-password', {}, { timeout: 5000 });
    type('right');
    await tap('dapp-approve');
    await act(async () => pressPhoneBack());
    await settle();
    expect(heard).toEqual([]);
    expect(approval()).toBeTruthy();
    await act(async () => right(true));
    await waitFor(() => expect(heard).toHaveLength(1));
    expect(heard[0]).toHaveProperty('result');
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

/** The node keeps its answer back to the signed bytes: Confirm is pressed and the send is out. */
const sendOut = async (node_ = node) => {
  const held = node_.holdNext('eth_sendRawTransaction');
  await tap('dapp-confirm');
  await held.asked;
  return held;
};
const drop = (id = 1) => act(async () => drops(id));
/** Its screen is still there, off the screen: Reject is on Confirm's screen, and on the strip behind the lock. */
const unshown = () => screen.queryByTestId('dapp-reject')?.closest('[hidden]') != null;
const shown = () => screen.queryByTestId('dapp-host-overlay') !== null && !unshown();
type View = ReturnType<typeof render>;
/** The two ways the wallet puts something else before the person. */
const AWAY: [string, (view: View, away: boolean, asks?: Partial<DappHostSession>) => void][] = [
  ['the section\'s tab is left', (_view, away) => tab.rerender(away ? <></> : <OnTheTab />)],
  ['the wallet is locked', (view, away, asks) => view.rerender(host({ ...asks, unlocked: !away }))],
];
const turn = (turns: (typeof AWAY)[number][1], view: View, away: boolean, asks?: Partial<DappHostSession>) =>
  act(async () => turns(view, away, asks));

describe('before anything is sent', () => {
  it.each(AWAY)('when %s the screen goes, the request waits, and it is reviewed anew', async (_name, turns) => {
    const view = render(host());
    await reviewed();
    await turn(turns, view, true);
    expect(screen.queryByTestId('dapp-host-overlay')).toBeNull();
    expect(heard).toEqual([]);
    await turn(turns, view, false);
    await waitFor(() => expect(approval()).toBeTruthy());
    expect(screen.queryByTestId('dapp-confirm')).toBeNull();
    expect(sign).not.toHaveBeenCalled();
  });

  it('a request let go takes its screen with it', async () => {
    render(host());
    await reviewed();
    await drop();
    expect(approval()).toBeNull();
    expect(covered).toBe(false);
    expect(sign).not.toHaveBeenCalled();
  });

  it.each<Method>(['eth_sendTransaction', 'eth_signTypedData_v4'])(
    '%s let go while the password is still being checked: nothing is signed',
    async (method) => {
      let right: (ok: boolean) => void = () => undefined;
      render(host({ sendNeedsPassword: true, verifyPassword: () => new Promise((r) => void (right = r)) }));
      await asked(method);
      if (method === 'eth_sendTransaction') await tap('dapp-approve');
      await screen.findByTestId('dapp-password', {}, { timeout: 5000 });
      type('right');
      await tap(method === 'eth_sendTransaction' ? 'dapp-confirm' : 'dapp-approve');
      await drop();
      await act(async () => right(true));
      await settle();
      expect(signatures()).toBe(0);
      expect(node.taken).toHaveLength(0);
      expect(heard).toEqual([]);
    },
  );

  it('the app left for Home: the yes takes no press again for its first second', async () => {
    const seen = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    render(host());
    await reviewed();
    await waitFor(() => expect(button('dapp-confirm').disabled).toBe(false), { timeout: 5000 });
    for (const state of ['hidden', 'visible'] as const) {
      seen.mockReturnValue(state);
      await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
      expect(button('dapp-confirm').disabled).toBe(true);
    }
    seen.mockRestore();
    expect(sign).not.toHaveBeenCalled();
  });
});

describe('a send that is out stays on its screen until it ends', () => {
  it.each(AWAY)('when %s: kept off the screen, never asked anew, and answered once', async (_name, turns) => {
    const view = render(host());
    await reviewed();
    const out = await sendOut();
    await turn(turns, view, true);
    expect(unshown()).toBe(true);
    await turn(turns, view, false);
    expect(shown()).toBe(true);
    // As a person would who sees it asked again: whatever is offered is pressed.
    expect(screen.queryByTestId('dapp-approve')).toBeNull();
    await act(async () => fireEvent.click(button('dapp-confirm')));
    await act(async () => out.release());
    await waitFor(() => expect(heard).toEqual([{ id: 1, result: hashOfTaken() }]));
    expect(sign).toHaveBeenCalledTimes(1);
    expect(node.taken).toHaveLength(1);
    expect(approval()).toBeNull();
  });

  it.each(AWAY)('when %s and it fails meanwhile: what became of it is there on return', async (_name, turns) => {
    const asks = { sendNeedsPassword: true };
    const view = render(host(asks));
    await asked();
    await tap('dapp-approve');
    await screen.findByTestId('dapp-confirm', {}, { timeout: 5000 });
    type('right');
    node.refuseNext = 'insufficient funds for gas * price + value';
    const out = await sendOut();
    await turn(turns, view, true, asks);
    await act(async () => out.release());
    await settle();
    expect(unshown()).toBe(true);
    await turn(turns, view, false, asks);
    expect(screen.getByTestId('dapp-error').textContent).toContain('insufficient funds');
    // Off the screen it was: the yes waits its second anew, and the password is typed anew.
    expect(button('dapp-confirm').disabled).toBe(true);
    expect((screen.getByTestId('dapp-password') as HTMLInputElement).value).toBe('');
    // Seen: the next time it is left, it goes and is reviewed anew, as any request.
    await turn(turns, view, true, asks);
    expect(screen.queryByTestId('dapp-host-overlay')).toBeNull();
    expect(heard).toEqual([]);
  });

  it.each(AWAY)('when %s while the password is still being checked: the send is out already', async (_name, turns) => {
    let right: (ok: boolean) => void = () => undefined;
    const asks = { sendNeedsPassword: true, verifyPassword: () => new Promise<boolean>((r) => void (right = r)) };
    const view = render(host(asks));
    await asked();
    await tap('dapp-approve');
    await screen.findByTestId('dapp-confirm', {}, { timeout: 5000 });
    type('right');
    await tap('dapp-confirm');
    await turn(turns, view, true, asks);
    expect(unshown()).toBe(true);
    await turn(turns, view, false, asks);
    expect(screen.queryByTestId('dapp-approve')).toBeNull();
    await act(async () => right(true));
    await waitFor(() => expect(heard).toEqual([{ id: 1, result: hashOfTaken() }]));
    expect(node.taken).toHaveLength(1);
  });

  it('the question of turning Satori on does not take its screen: that comes after', async () => {
    const view = render(host());
    await reviewed();
    node.refuseNext = 'insufficient funds for gas * price + value';
    const out = await sendOut();
    turnOn.ask = { kind: 'no-base' };
    await act(async () => view.rerender(host()));
    await act(async () => out.release());
    await settle();
    expect(screen.getByTestId('dapp-error').textContent).toContain('insufficient funds');
    expect(screen.queryByTestId('satori-keys-sheet')).toBeNull();
    await tap('dapp-reject');
    expect(await screen.findByTestId('satori-keys-sheet')).toBeTruthy();
  });

  it('the phone\'s Back is held', async () => {
    render(host());
    await reviewed();
    const out = await sendOut();
    await act(async () => pressPhoneBack());
    await settle();
    expect(shown()).toBe(true);
    expect(heard).toEqual([]);
    await act(async () => out.release());
    await waitFor(() => expect(heard).toEqual([{ id: 1, result: hashOfTaken() }]));
  });

  it('let go meanwhile and then sent: the screen stays, and says it was sent', async () => {
    render(host());
    await reviewed();
    const out = await sendOut();
    await drop();
    expect(screen.getByTestId('dapp-confirm')).toBeTruthy();
    expect(covered).toBe(true);
    await act(async () => out.release());
    expect((await screen.findByTestId('satori-sent')).textContent).toContain('Sent');
    expect(approval()).toBeNull();
    expect(node.taken).toHaveLength(1);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Close' })));
    expect(screen.queryByTestId('dapp-host-overlay')).toBeNull();
    expect(covered).toBe(false);
    expect(heard).toEqual([]);
  });

  it('let go meanwhile and then refused: the reason is there, and nothing more is signed', async () => {
    render(host());
    await reviewed();
    node.refuseNext = 'insufficient funds for gas * price + value';
    const out = await sendOut();
    await drop();
    await act(async () => out.release());
    await waitFor(() => expect(screen.getByTestId('dapp-error').textContent).toContain('insufficient funds'));
    expect(screen.getByTestId('dapp-over').textContent).toBe('Satori is no longer waiting for this request.');
    await act(async () => new Promise<void>((r) => setTimeout(r, 1100)));
    expect(button('dapp-confirm').disabled).toBe(true);
    expect(button('dapp-reject').textContent).toBe('Close');
    await tap('dapp-reject');
    await waitFor(() => expect(screen.queryByTestId('dapp-host-overlay')).toBeNull());
    expect(sign).toHaveBeenCalledTimes(1);
    expect(covered).toBe(false);
  });

  it('let go meanwhile: a second request is refused while it is on the screen, and comes up after', async () => {
    render(host());
    await reviewed();
    const out = await sendOut();
    await drop();
    await says('eth_signTypedData_v4', 2);
    await settle();
    expect(heard).toEqual([expect.objectContaining({ id: 2, code: -32002 })]);
    expect(screen.getByTestId('dapp-send-to').textContent).toBe(CONTRACT);
    await act(async () => out.release());
    await screen.findByTestId('satori-sent');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Close' })));
    await asked('eth_signTypedData_v4', 3);
    expect(screen.queryByTestId('dapp-send-to')).toBeNull();
  });
});

describe('another account is opened in the wallet while the screen is kept', () => {
  const asks = { sendNeedsPassword: true };
  const opened = { ...asks, activeWalletId: 'w2' };
  const confirmed = async () => {
    await asked();
    await tap('dapp-approve');
    await screen.findByTestId('dapp-confirm', {}, { timeout: 5000 });
    type('right');
  };

  it('while the password is still being checked: nothing is sent from that account', async () => {
    let right: (ok: boolean) => void = () => undefined;
    const slow = { ...asks, verifyPassword: () => new Promise<boolean>((r) => void (right = r)) };
    const view = render(host(slow));
    await confirmed();
    await tap('dapp-confirm');
    await turn(AWAY[0][1], view, true, slow);
    openKey = OTHER_KEY;
    view.rerender(host({ ...slow, activeWalletId: 'w2' }));
    await act(async () => right(true));
    await settle();
    // Signed by that account it was, and stopped before the node.
    expect(sign).toHaveBeenCalledTimes(1);
    expect(node.taken).toHaveLength(0);
    expect(heard).toEqual([]);
  });

  // Its screen is kept with the send as it was reviewed, and with the wallet's service that is now another account's.
  it('after a send that failed meanwhile: confirmed again, nothing is sent from that account', async () => {
    const view = render(host(asks));
    await confirmed();
    node.refuseNext = 'insufficient funds for gas * price + value';
    const out = await sendOut();
    await turn(AWAY[0][1], view, true, asks);
    await act(async () => out.release());
    await settle();
    openKey = OTHER_KEY;
    view.rerender(host(opened));
    await turn(AWAY[0][1], view, false, opened);
    await tap('dapp-confirm');
    await settle();
    expect(node.taken).toHaveLength(0);
    expect(screen.getByTestId('dapp-error').textContent).toBe('The account changed since this was reviewed. Nothing was sent.');
    // Back on the account the screen was reviewed for, it can be confirmed.
    openKey = ME_KEY;
    await act(async () => view.rerender(host(asks)));
    type('right');
    await tap('dapp-confirm');
    await waitFor(() => expect(heard).toHaveLength(1));
    expect(publicKeyToEvmAddress(recoverTxPublicKey(hexToBytes(node.taken[0].slice(2))))).toBe(ME);
  });
});

// Another account than the open one signs by a key of its own, unlocked for it: the wallet's lock does not know of it.
describe('a send of another account than the open one, kept while the wallet locks', () => {
  /** The other account as the wallet holds it: its key under its own password, the first still the open one. */
  const otherAccount = async () => {
    const open = (await getStorage().get<{ wallets: unknown[]; activeId: string }>('liveWallets'))!;
    await new LiveWalletService(createElectrumClient()).importPrivateKey(bytesToHex(OTHER_KEY), 'other-password', 'mainnet', 'Other', {
      family: 'evm',
      evmChainKey: 'base',
    });
    const made = (await getStorage().get<{ wallets: { id: string; address: string }[] }>('liveWallets'))!;
    await getStorage().set('liveWallets', { ...made, activeId: open.activeId });
    const other = made.wallets[made.wallets.length - 1];
    useLiveStore.setState({ wallets: made.wallets as never });
    on = [ME.toLowerCase(), other.address.toLowerCase()];
    return other.address;
  };
  const signedBy = (raw: string) => publicKeyToEvmAddress(recoverTxPublicKey(hexToBytes(raw.slice(2))));

  const NOT_SENT = 'max fee per gas less than block base fee';
  /** Every service the screen unlocked, so that what still holds a key can be asked. */
  const unlocked: LiveWalletService[] = [];
  const keyed = () => unlocked.filter((service) => service.isUnlocked());
  beforeEach(() => {
    unlocked.length = 0;
    const unlock = LiveWalletService.prototype.unlock;
    vi.spyOn(LiveWalletService.prototype, 'unlock').mockImplementation(function (this: LiveWalletService, ...args) {
      unlocked.push(this);
      return unlock.apply(this, args);
    });
  });
  afterEach(() => vi.restoreAllMocks());

  /** Its send confirmed with its password, and the bytes lost before the node: not known yet whether it was sent. */
  const unansweredFor = async (other: string) => {
    const params = JSON.stringify([{ from: other, to: CONTRACT, data: CLAIM }]);
    await act(async () => asks({ id: 1, account: other, method: 'eth_sendTransaction', params }));
    await waitFor(() => expect(approval()).toBeTruthy());
    // The password wherever the screen asks it: before Review or before Confirm.
    if (screen.queryByTestId('dapp-password')) type('other-password');
    await tap('dapp-approve');
    await screen.findByTestId('dapp-confirm', {}, { timeout: 20_000 });
    if (screen.queryByTestId('dapp-password')) type('other-password');
    node.lost = 'before';
    await tap('dapp-confirm');
    await screen.findByTestId('dapp-error', {}, { timeout: 20_000 });
    node.lost = false;
  };

  it('no key of it is held past the lock, and bytes found not sent are signed anew only with its password', async () => {
    const other = await otherAccount();
    const signed = vi.spyOn(LiveWalletService.prototype, 'signEvmTransaction');
    const view = render(host());
    await unansweredFor(other);
    expect(signed).toHaveBeenCalledTimes(1);
    await turn(AWAY[1][1], view, true);
    expect(keyed()).toEqual([]);
    await turn(AWAY[1][1], view, false);
    // The node has them not, and refuses them now: they were not sent.
    node.refuseNext = NOT_SENT;
    await tap('dapp-confirm');
    expect((await screen.findByTestId('dapp-error', {}, { timeout: 20_000 })).textContent).toBe('Incorrect password.');
    expect(node.taken).toHaveLength(0);
    expect(signed).toHaveBeenCalledTimes(1);
    type('other-password');
    node.refuseNext = NOT_SENT;
    await tap('dapp-confirm');
    await waitFor(() => expect(heard).toHaveLength(1), { timeout: 20_000 });
    expect(node.taken).toHaveLength(1);
    expect(signedBy(node.taken[0])).toBe(other);
    expect(keyed()).toEqual([]);
  }, 90_000);

  it('it is the open one by then: signed anew by the wallet, with the password a Send asks', async () => {
    const other = await otherAccount();
    const view = render(host());
    await unansweredFor(other);
    await turn(AWAY[1][1], view, true);
    openKey = OTHER_KEY;
    const opened = { sendNeedsPassword: true, activeWalletId: useLiveStore.getState().wallets[1].id };
    await turn(AWAY[1][1], view, false, opened);
    node.refuseNext = NOT_SENT;
    await tap('dapp-confirm');
    await settle();
    expect(node.taken).toHaveLength(0);
    expect(sign).not.toHaveBeenCalled();
    type('right');
    node.refuseNext = NOT_SENT;
    await tap('dapp-confirm');
    await waitFor(() => expect(heard).toHaveLength(1), { timeout: 20_000 });
    expect(sign).toHaveBeenCalledTimes(1);
    expect(node.taken).toHaveLength(1);
  }, 90_000);
});

describe('a send the node took and never answered for', () => {
  // It may well be on the chain: "Declined" would be said of money that has moved, and the person would send it again.
  it.each([
    ['Reject', async () => tap('dapp-reject')],
    ['the phone\'s Back', async () => act(async () => pressPhoneBack())],
  ])('%s: the section is not told it was declined, but that it may have been sent', async (_name, leave) => {
    render(host());
    await reviewed();
    node.lost = true;
    await tap('dapp-confirm');
    await screen.findByTestId('dapp-error', {}, { timeout: 20_000 });
    expect(node.taken).toHaveLength(1);
    await leave();
    await waitFor(() => expect(heard).toHaveLength(1));
    expect(heard).toEqual([
      { id: 1, code: -32603, message: 'It may have been sent. Check your wallet\'s activity before you try again.' },
    ]);
    expect(approval()).toBeNull();
  }, 40_000);

  // Its screen says to press again to check, and that it cannot be sent twice. That holds wherever they went meanwhile.
  it.each(AWAY)('when %s after it: whatever yes is pressed on return, it is sent once and the section gets its hash', async (_name, turns) => {
    const view = render(host());
    await reviewed();
    node.lost = true;
    await tap('dapp-confirm');
    await screen.findByTestId('dapp-error', {}, { timeout: 20_000 });
    node.lost = false;
    await turn(turns, view, true);
    await turn(turns, view, false);
    for (let presses = 0; presses < 3 && heard.length === 0; presses++) {
      await waitFor(() => expect(approval()).toBeTruthy());
      await tap(screen.queryByTestId('dapp-confirm') ? 'dapp-confirm' : 'dapp-approve');
      await settle();
    }
    expect(node.taken).toHaveLength(1);
    expect(heard).toEqual([{ id: 1, result: hashOfTaken() }]);
  }, 40_000);

  it('let go meanwhile: with no yes to give, it does not say to press again', async () => {
    render(host());
    await reviewed();
    node.lost = true;
    await tap('dapp-confirm');
    await screen.findByTestId('dapp-error', {}, { timeout: 20_000 });
    await drop();
    await act(async () => new Promise<void>((r) => setTimeout(r, 1100)));
    expect(button('dapp-confirm').disabled).toBe(true);
    expect(screen.getByTestId('dapp-error').textContent).toBe(
      'Base did not answer, so it is not known whether this was sent. Check your wallet\'s activity before you try again.',
    );
  }, 40_000);

  // The yes asks about the account again, and a no of the wallet's own ends the request as the person's does.
  it.each<[string, () => void]>([
    ['Satori has been turned off for the account', () => (on = [])],
    ['the account has been removed from the wallet', () => useLiveStore.setState({ wallets: [] as never })],
    ['the phone cannot say which accounts have Satori on', () => void (phone.keys!.list = () => Promise.reject(new Error('Unread.')))],
  ])('pressed again where %s: the section is not refused, but told that it may have been sent', async (_name, turns) => {
    render(host());
    await reviewed();
    node.lost = true;
    await tap('dapp-confirm');
    await screen.findByTestId('dapp-error', {}, { timeout: 20_000 });
    node.lost = false;
    turns();
    await tap('dapp-confirm');
    await waitFor(() => expect(heard).toHaveLength(1));
    expect(heard).toEqual([
      { id: 1, code: -32603, message: 'It may have been sent. Check your wallet\'s activity before you try again.' },
    ]);
    expect(sign).toHaveBeenCalledTimes(1);
    expect(node.taken).toHaveLength(1);
    expect(approval()).toBeNull();
    expect(covered).toBe(false);
  }, 40_000);

  // The wallet's next send of the account asks what became of those bytes, and then holds them no longer.
  it('the wallet has since learned that it was sent: confirmed again, nothing more is sent', async () => {
    render(host());
    await reviewed();
    node.lost = true;
    await tap('dapp-confirm');
    await screen.findByTestId('dapp-error', {}, { timeout: 20_000 });
    node.lost = false;
    await turn(AWAY[0][1], tab, true);
    expect(await settleUnansweredEvmSend((await evmProviderFor('base'))!, ME)).toBe('sent');
    await turn(AWAY[0][1], tab, false);
    await tap('dapp-confirm');
    await waitFor(() => expect(heard).toHaveLength(1));
    expect(node.taken).toHaveLength(1);
    expect(heard).toEqual([{ id: 1, result: hashOfTaken() }]);
  }, 40_000);

  it('the tab left and come back to: the same screen, and a no is still not said to be one', async () => {
    render(host());
    await reviewed();
    node.lost = true;
    await tap('dapp-confirm');
    await screen.findByTestId('dapp-error', {}, { timeout: 20_000 });
    await turn(AWAY[0][1], tab, true);
    await turn(AWAY[0][1], tab, false);
    expect(screen.queryByTestId('dapp-approve')).toBeNull();
    await tap('dapp-reject');
    await waitFor(() => expect(heard).toHaveLength(1));
    expect(heard[0]).toMatchObject({ id: 1, code: -32603 });
  }, 40_000);
});

describe('the second of two, asked as soon as the first is answered', () => {
  // The shell is free for the next request before the page hears that its answer was taken.
  const next = (method: Method, id: number) =>
    vi.mocked(section.answer).mockImplementationOnce(async (a) => {
      heard.push(a);
      asks({ id, account: ME, method, params: JSON.stringify(REQUESTS[method]) });
      await new Promise<void>((r) => setTimeout(r, 50));
    });

  it('a permit, then its transaction: the second comes up, is reviewed and sent', async () => {
    next('eth_sendTransaction', 2);
    render(host());
    await asked('eth_signTypedData_v4');
    await tap('dapp-approve');
    await waitFor(() => expect(screen.queryByTestId('dapp-send-to')).toBeTruthy());
    await settle();
    await tap('dapp-approve');
    await tap('dapp-confirm');
    await waitFor(() => expect(heard).toHaveLength(2));
    expect(heard).toEqual([{ id: 1, result: '0xtyped' }, { id: 2, result: hashOfTaken() }]);
    expect(approval()).toBeNull();
  });

  it('a transaction sent, then another: the second comes up with no yes given, and a no answers it', async () => {
    next('eth_sendTransaction', 2);
    render(host());
    await reviewed();
    await tap('dapp-confirm');
    await settle();
    expect(screen.queryByTestId('dapp-confirm')).toBeNull();
    expect(button('dapp-approve')).toBeTruthy();
    await tap('dapp-reject');
    await waitFor(() => expect(heard).toHaveLength(2));
    expect(heard[1]).toMatchObject({ id: 2, code: 4001 });
    expect(node.taken).toHaveLength(1);
    expect(approval()).toBeNull();
    expect(covered).toBe(false);
  });
});

describe('what goes wrong on the screen is said in Satori\'s name, not a site\'s', () => {
  it('call data that does not fit the call it names', async () => {
    render(host());
    // transfer(address,uint256) whose address word has dirty padding.
    const data = `0xa9059cbb${'ff'.repeat(12)}${'22'.repeat(20)}${'0'.repeat(63)}1`;
    await act(async () => asks({ id: 1, account: ME, method: 'eth_sendTransaction', params: JSON.stringify([{ from: ME, to: CONTRACT, data }]) }));
    const words = (await screen.findByTestId('dapp-call-error')).textContent!;
    expect(words).toMatch(/^Satori's call data does not match/);
  });

  it('a signature that comes from another account', async () => {
    render(host());
    await asked('eth_signTypedData_v4');
    signTyped.mockReturnValueOnce({ address: CONTRACT, signature: '0xtyped' });
    await tap('dapp-approve');
    expect((await screen.findByTestId('dapp-error')).textContent).toBe(
      'The unlocked account is not the one Satori asked for. Nothing was signed.',
    );
    expect(heard).toEqual([]);
  });
});
