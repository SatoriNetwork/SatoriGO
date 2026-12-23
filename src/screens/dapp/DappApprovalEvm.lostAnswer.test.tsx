/**
 * @vitest-environment jsdom
 *
 * A website's transaction whose answer is lost on the way back: the approval screen through the real
 * planning and sending code, against a fake Base node. Confirm, pressed again, is still one transaction.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { lossyNode, type LossyNode } from '../../test/lossyNode';
import { pressPhoneBack, unanswered } from '../../test/pressBack';
import { backHeld } from '../../services/phoneGestures';

// The first account of the published all-"abandon" test phrase.
const ME = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
const ME_KEY = hexToBytes('1ab42cc412b618bdea3a599e3c9bae199ebf030895b039e9db1e30dafb12b727');
const TO = '0x3535353535353535353535353535353535353535';

const sent: Record<string, unknown>[] = [];
let pendingRequest: Record<string, unknown> = {};
let node: LossyNode;
/** The answer to the next transaction handed over, held till the test gives it. */
let out: ReturnType<typeof unanswered<void>> | null = null;
/** The node has that one. */
let handed = false;
let refusal = '';
const walletsRecord = { activeId: 'a1', wallets: [{ id: 'a1', name: 'Account 1', address: ME, family: 'evm', vault: { version: 1 } }] };

interface Req { id: number; method: string; params: unknown[] }
function answer(req: Req): Record<string, unknown> {
  const ok = (result: unknown) => ({ jsonrpc: '2.0', id: req.id, result });
  switch (req.method) {
    case 'eth_chainId':
      return ok('0x2105');
    case 'eth_getBalance':
      return ok('0xde0b6b3a7640000');
    case 'eth_estimateGas':
      return ok('0x5208');
    case 'eth_feeHistory':
      return ok({ baseFeePerGas: Array.from({ length: 6 }, () => '0x4c4b40'), reward: Array.from({ length: 5 }, () => ['0xf4240', '0x10c8e0', '0x2dc6c0']) });
    case 'eth_gasPrice':
      return ok('0x5b8d80');
    case 'eth_call':
      return ok(`0x${'2f0d'.padStart(64, '0')}`); // the L1 fee oracle
    case 'eth_getTransactionCount':
      return ok('0x7');
    case 'eth_getTransactionReceipt':
      return ok(null);
    case 'eth_sendRawTransaction':
      if (refusal) return { jsonrpc: '2.0', id: req.id, error: { code: -32000, message: refusal } };
      return ok(`0x${bytesToHex(keccak_256(hexToBytes((req.params[0] as string).slice(2))))}`);
    default:
      return { jsonrpc: '2.0', id: req.id, error: { code: -32601, message: 'method not found' } };
  }
}
const fakeFetch = async (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const body = JSON.parse(String(init?.body)) as Req | Req[];
  if (!Array.isArray(body) && body.method === 'eth_sendRawTransaction' && out) {
    handed = true;
    await out.answer.catch((err: Error) => {
      refusal = err.message;
    });
  }
  return new Response(JSON.stringify(Array.isArray(body) ? body.map(answer) : answer(body)), { status: 200 });
};

vi.mock('../../services/storage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/storage')>()),
  getStorage: () => ({
    get: async (key: string) => (key === 'liveWallets' ? walletsRecord : undefined),
    set: async () => {},
    remove: async () => {},
    keys: async () => [],
  }),
}));
vi.mock('../../services/chain/network', () => ({ applyAllStoredElectrumServers: async () => {}, isGatewayElectrumUrl: () => false }));
vi.mock('../../services/chain/electrumClient', () => ({
  createElectrumClient: () => ({ connect: async () => {}, close: () => {} }),
  ELECTRUM_CLOSED: 'electrum-closed',
  ELECTRUM_NOT_CONNECTED: 'electrum-not-connected',
}));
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
vi.mock('../../services/chain/liveWallet', async () => {
  const { signTx } = await import('../../services/chain/evm');
  class LiveWalletService {
    adoptWallet() {}
    async unlock() {
      return true;
    }
    lockApp() {}
    signEvmTransaction(request: Parameters<typeof signTx>[0]) {
      return signTx(request, ME_KEY);
    }
  }
  return { LiveWalletService };
});

import { DappApproval } from './DappApproval';
import { LiveWalletService } from '../../services/chain/liveWallet';
import { resetUnansweredEvmSendsForTests } from '../../store/evmSend';

beforeEach(() => {
  sent.length = 0;
  out = null;
  handed = false;
  refusal = '';
  node = lossyNode(fakeFetch);
  resetUnansweredEvmSendsForTests();
  vi.stubGlobal('chrome', {
    storage: { session: { get: async (key: string) => ({ [key]: pendingRequest }) } },
    runtime: {
      sendMessage: async (msg: Record<string, unknown>) => {
        sent.push(msg);
      },
      onMessage: { addListener: () => {}, removeListener: () => {} },
    },
  });
  window.close = () => {};
});

afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
});

describe("a website's transaction whose answer was lost", () => {
  it('Confirm pressed again is one transaction, and the site gets its hash', async () => {
    pendingRequest = {
      id: 'req-evm', tabId: 7, origin: 'https://dapp.example', method: 'eth_sendTransaction', family: 'evm', chainKey: 'base', walletId: 'a1',
      params: [{ from: ME, to: TO, value: '0x38d7ea4c68000' }],
    };
    render(<DappApproval requestId="req-evm" />);
    fireEvent.change(await screen.findByTestId('dapp-password'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByTestId('dapp-approve'));
    const confirm = await screen.findByTestId('dapp-confirm', {}, { timeout: 5000 });

    node.lost = true;
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(screen.getByTestId('dapp-error').textContent).toBe(
        'Base did not answer, so it is not known yet whether this was sent. Press again to check. It cannot be sent twice.',
      ),
    );
    expect(sent.find((m) => m.type === 'evr-dapp-approve-result')).toBeUndefined();

    node.lost = false;
    fireEvent.click(screen.getByTestId('dapp-confirm'));
    await waitFor(() => expect(sent.find((m) => m.type === 'evr-dapp-approve-result')).toBeDefined());
    expect(node.taken).toHaveLength(1);
    expect(JSON.stringify(sent.find((m) => m.type === 'evr-dapp-approve-result'))).toContain(
      `0x${bytesToHex(keccak_256(hexToBytes(node.taken[0].slice(2))))}`,
    );
  });
});

describe('the password asked at Confirm', () => {
  // Review has just been pressed and the password is all that is left to do: a prompt, so the app has
  // the keys in it too.
  it('has the keys in the app, after Review', async () => {
    vi.stubGlobal('__NATIVE__', true);
    pendingRequest = {
      id: 'req-evm', tabId: 7, origin: 'https://dapp.example', method: 'eth_sendTransaction', family: 'evm', chainKey: 'base', walletId: 'a1',
      params: [{ from: ME, to: TO, value: '0x38d7ea4c68000' }],
    };
    const session = {
      service: new LiveWalletService(),
      unlocked: true,
      activeWalletId: 'a1',
      sendNeedsPassword: true,
      verifyPassword: async () => true,
    };
    render(<DappApproval requestId="req-evm" hosted session={session} />);
    fireEvent.click(await screen.findByTestId('dapp-approve'));
    await screen.findByTestId('dapp-confirm', {}, { timeout: 5000 });
    expect(screen.getByTestId('dapp-password')).toBe(document.activeElement);
  });
});

describe("a website's transaction that is out", () => {
  it.each(['sent', 'refused'] as const)("the phone's Back does nothing, on the request or on what is under it, and it is told that it was %s", async (end) => {
    pendingRequest = {
      id: 'req-evm', tabId: 7, origin: 'https://dapp.example', method: 'eth_sendTransaction', family: 'evm', chainKey: 'base', walletId: 'a1',
      params: [{ from: ME, to: TO, value: '0x38d7ea4c68000' }],
    };
    const under = vi.fn();
    render(
      <>
        <button type="button" aria-label="Back" onClick={under}>‹</button>
        <DappApproval requestId="req-evm" />
      </>,
    );
    fireEvent.change(await screen.findByTestId('dapp-password'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByTestId('dapp-approve'));
    const confirm = await screen.findByTestId('dapp-confirm', {}, { timeout: 5000 });
    const node = (out = unanswered<void>());
    fireEvent.click(confirm);
    await waitFor(() => expect(handed).toBe(true));

    pressPhoneBack();
    expect(under).not.toHaveBeenCalled();
    expect(screen.getByTestId('dapp-approval')).toBeTruthy();
    expect(backHeld(document, () => true)).toBe(true); // a tapped notice goes by this, and the tabs

    const answered = () => sent.find((m) => m.type === 'evr-dapp-approve-result');
    expect(answered()).toBeUndefined();
    if (end === 'sent') {
      node.sent();
      await waitFor(() => expect(answered()).toMatchObject({ result: expect.stringMatching(/^0x/) }));
    } else {
      node.refused(new Error('insufficient funds'));
      expect((await screen.findByTestId('dapp-error')).textContent).toContain('insufficient funds');
    }
  });
});

describe("a website's transaction waiting for Confirm", () => {
  it("the phone's Back is its Reject: nothing is sent", async () => {
    pendingRequest = {
      id: 'req-evm', tabId: 7, origin: 'https://dapp.example', method: 'eth_sendTransaction', family: 'evm', chainKey: 'base', walletId: 'a1',
      params: [{ from: ME, to: TO, value: '0x38d7ea4c68000' }],
    };
    const under = vi.fn();
    render(
      <>
        <button type="button" aria-label="Back" onClick={under}>‹</button>
        <DappApproval requestId="req-evm" />
      </>,
    );
    fireEvent.change(await screen.findByTestId('dapp-password'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByTestId('dapp-approve'));
    await screen.findByTestId('dapp-confirm', {}, { timeout: 5000 });

    pressPhoneBack();
    await waitFor(() => expect(sent.find((m) => m.type === 'evr-dapp-approve-result')).toMatchObject({ error: 'user-rejected' }));
    expect(under).not.toHaveBeenCalled();
    expect(node.taken).toHaveLength(0);
  });
});
