/**
 * @vitest-environment jsdom
 *
 * A website's transaction for an account that is not the open one: the approval screen with the real wallet
 * service, which the send path holds to the account that was reviewed (store/evmSend.ts). It must still go.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';

const TO = '0x3535353535353535353535353535353535353535';
// BIP39's own test phrase.
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const PW = 'password123';

const sent: Record<string, unknown>[] = [];
const handed: string[] = [];
let pendingRequest: Record<string, unknown> = {};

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
      handed.push(req.params[0] as string);
      return ok(`0x${bytesToHex(keccak_256(hexToBytes((req.params[0] as string).slice(2))))}`);
    default:
      return { jsonrpc: '2.0', id: req.id, error: { code: -32601, message: 'method not found' } };
  }
}
const fakeFetch = async (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const body = JSON.parse(String(init?.body)) as Req | Req[];
  return new Response(JSON.stringify(Array.isArray(body) ? body.map(answer) : answer(body)), { status: 200 });
};

vi.mock('../../services/chain/network', async (orig) => ({
  ...(await orig<typeof import('../../services/chain/network')>()),
  applyAllStoredElectrumServers: async () => {},
}));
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
    return new evm.EvmWalletDataProvider(evm.createEvmRpcClient(evm.evmChainByKey('base')!, { fetchImpl: fakeFetch }));
  },
}));

import { DappApproval } from './DappApproval';
import { createElectrumClient } from '../../services/chain/electrumClient';
import { LiveWalletService } from '../../services/chain/liveWallet';
import { recoverTxPublicKey } from '../../services/chain/evm/tx';
import { toChecksumAddress } from '../../services/chain/evm/keys';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
  sent.length = 0;
  handed.length = 0;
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

describe("a website's transaction for another account than the open one", () => {
  it('is signed by the account it was reviewed for, and sent', async () => {
    const wallet = new LiveWalletService(createElectrumClient());
    await wallet.import(PHRASE, PW, 'mainnet', 'Main', '', { family: 'evm', evmChainKey: 'base' });
    const second = await wallet.addEvmAccount('Second');
    const [main] = await wallet.listWallets();
    await wallet.switchWallet(main.id);
    pendingRequest = {
      id: 'req-evm', tabId: 7, origin: 'https://dapp.example', method: 'eth_sendTransaction', family: 'evm', chainKey: 'base', walletId: second.id,
      params: [{ from: second.address, to: TO, value: '0x38d7ea4c68000' }],
    };

    render(<DappApproval requestId="req-evm" />);
    fireEvent.change(await screen.findByTestId('dapp-password', {}, { timeout: 10_000 }), { target: { value: PW } });
    fireEvent.click(screen.getByTestId('dapp-approve'));
    fireEvent.click(await screen.findByTestId('dapp-confirm', {}, { timeout: 10_000 }));
    await waitFor(() => expect(sent.find((m) => m.type === 'evr-dapp-approve-result')).toBeDefined(), { timeout: 10_000 });

    expect(handed).toHaveLength(1);
    const by = toChecksumAddress(`0x${bytesToHex(keccak_256(recoverTxPublicKey(handed[0]).slice(1))).slice(-40)}`);
    expect(by).toBe(second.address);
    expect(by).not.toBe(main.address);
  }, 60_000);
});
