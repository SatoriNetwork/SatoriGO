// A node that knows one 2 of 3 Safe on Base, and a stand-in for Safe's service, both behind one fetch. The keys are
// made here; the proxy's code and the event topics are those read on a local fork (evm/safeChain.test.ts).

import { sha256 } from '@noble/hashes/sha256';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils';
import { privateKeyToEvmKey } from '../services/chain/evm/keys';
import { selector } from '../services/chain/evm/erc20';
import { SAFE_NEW, ZERO_ADDRESS, safeTxHash, signSafeTx, type SafeTx } from '../services/chain/evm/safe';

const key = (name: string) => sha256(utf8ToBytes(`shared wallet test ${name}`));
export const K1 = key('owner 1');
export const K2 = key('owner 2');
export const K3 = key('owner 3');
export const STRANGER_KEY = key('stranger');
export const O1 = privateKeyToEvmKey(K1).address;
export const O2 = privateKeyToEvmKey(K2).address;
export const O3 = privateKeyToEvmKey(K3).address;
export const SAFE = '0xeA02c23C9633a477553005b80d8E5EAC37095308';
export const PAYEE = '0x1234567890123456789012345678901234567890';
export const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';

const CHAIN = 8453;
const PROXY_CODE =
  '0x608060405260005463a619486e60003560e01c14156024578060601b606c5260206060f35b3660008037600080366000845af43d6000803e806040573d6000fd5b3d6000f3fea2646970667358221220e61834ebd2d8cd909d362bf67c47ef58fd665df38e6dd036ce65611101d072e964736f6c63430007060033';
const GUARD_SLOT = '0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8';
const HANDLER_SLOT = '0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5';
const SUCCESS = '0x442e715f626346e8c54381002da614f62bee8d27386535b2521ec8540898556e';
const FAILURE = '0x23428b18acfb3ea64b08dc0c1d296ea9c09702c09083ca5272e64d115b687d23';

const word = (n: bigint | number) => BigInt(n).toString(16).padStart(64, '0');
const addr = (a: string) => word(BigInt(a));
const list = (a: readonly string[]) => word(a.length) + a.map(addr).join('');
const text = (s: string) => `0x${word(32)}${word(s.length)}${bytesToHex(utf8ToBytes(s)).padEnd(64, '0')}`;
const quantity = (n: bigint | number) => `0x${BigInt(n).toString(16)}`;

export type FakeReceipt = 'success' | 'failure' | 'beaten' | 'reverted' | 'silent';

export interface FakeSafe {
  fetch: typeof fetch;
  code: string;
  owners: string[];
  threshold: number;
  nonce: bigint;
  modules: string[];
  guard: string;
  handler: string;
  approved: string[];
  balance: bigint;
  tokenBalance: bigint;
  /** What execTransaction gives back when tried. */
  exec: boolean;
  /** What a sent transaction's receipt will say; null is none yet. */
  receipt: FakeReceipt | null;
  /** The status the service fails with, or null when it answers. */
  down: number | null;
  rows: Array<Record<string, unknown>>;
  /** Every request to the service. */
  service: Array<{ method: string; url: string }>;
  posted: Array<{ path: string; body: string }>;
  /** Raw transactions the node was given. */
  broadcast: string[];
  /** Put a payment on the service's list, signed by these keys. */
  wait(tx: SafeTx, keys: Uint8Array[], extra?: { extra?: string[]; safeTxHash?: string }): void;
}

function rowOf(tx: SafeTx, hash: string, signatures: string[]) {
  return {
    safe: SAFE,
    to: tx.to,
    value: tx.value.toString(),
    data: tx.data === '0x' ? null : tx.data,
    operation: tx.operation,
    safeTxGas: tx.safeTxGas.toString(),
    baseGas: tx.baseGas.toString(),
    gasPrice: tx.gasPrice.toString(),
    gasToken: tx.gasToken === ZERO_ADDRESS ? null : tx.gasToken,
    refundReceiver: tx.refundReceiver === ZERO_ADDRESS ? null : tx.refundReceiver,
    nonce: tx.nonce.toString(),
    safeTxHash: hash,
    confirmations: signatures.map((signature) => ({ signature, signatureType: 'EOA' })),
  };
}

export function fakeSafe(): FakeSafe {
  let lastHash = '';
  let sent: { txid: string; hash: string; how: FakeReceipt } | null = null;

  const call = (data: string, to: string): string => {
    const is = (signature: string) => data.startsWith(selector(signature));
    if (is('VERSION()')) return text('1.5.0');
    if (is('getOwners()')) return `0x${word(32)}${list(fake.owners)}`;
    if (is('getThreshold()')) return `0x${word(fake.threshold)}`;
    if (is('nonce()')) return `0x${word(fake.nonce)}`;
    if (is('getModulesPaginated(address,uint256)')) return `0x${word(64)}${word(1)}${list(fake.modules)}`;
    if (is('approvedHashes(address,bytes32)')) {
      const owner = `0x${data.slice(34, 74)}`;
      return `0x${word(fake.approved.some((a) => a.toLowerCase() === owner) ? 1 : 0)}`;
    }
    if (is('balanceOf(address)')) return `0x${word(to.toLowerCase() === USDC.toLowerCase() ? fake.tokenBalance : 0n)}`;
    if (is('decimals()')) return `0x${word(6)}`;
    if (is('execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes)')) {
      return `0x${word(fake.exec ? 1 : 0)}`;
    }
    // Base's gas price oracle and anything else priced by the fee module.
    return `0x${word(1000)}`;
  };

  const receipt = () => {
    if (!sent) return null;
    const log = (topic: string) => ({ address: SAFE, topics: [topic, sent!.hash], data: `0x${word(0)}` });
    const status = sent.how === 'beaten' || sent.how === 'reverted' ? '0x0' : '0x1';
    const logs = sent.how === 'success' ? [log(SUCCESS)] : sent.how === 'failure' ? [log(FAILURE)] : [];
    return { status, logs, transactionHash: sent.txid };
  };

  const node = (method: string, params: unknown[]): unknown => {
    switch (method) {
      case 'eth_chainId':
        return '0x2105';
      case 'eth_getCode':
        return String(params[0]).toLowerCase() === SAFE.toLowerCase() ? fake.code : '0x';
      case 'eth_getStorageAt': {
        const slot = params[1] as string;
        if (slot === GUARD_SLOT) return `0x${addr(fake.guard)}`;
        if (slot === HANDLER_SLOT) return `0x${addr(fake.handler)}`;
        return `0x${addr(SAFE_NEW.singletonL2)}`;
      }
      case 'eth_getBalance':
        return quantity(String(params[0]).toLowerCase() === SAFE.toLowerCase() ? fake.balance : 10n ** 17n);
      case 'eth_call': {
        const c = params[0] as { data: string; to: string };
        return call(c.data, c.to);
      }
      case 'eth_estimateGas':
        return quantity(100_000);
      case 'eth_gasPrice':
      case 'eth_maxPriorityFeePerGas':
        return quantity(1_000_000);
      case 'eth_feeHistory':
        return { oldestBlock: '0x1', baseFeePerGas: ['0xf4240', '0xf4240'], gasUsedRatio: [0.5], reward: [['0xf4240', '0xf4240', '0xf4240']] };
      case 'eth_blockNumber':
        return '0x100';
      case 'eth_getBlockByNumber':
        return { number: '0x100', timestamp: '0x66f00000', baseFeePerGas: '0xf4240' };
      case 'eth_getTransactionCount':
        return '0x0';
      case 'eth_sendRawTransaction': {
        const txid = `0x${bytesToHex(keccak_256(hexToBytes(String(params[0]).slice(2))))}`;
        fake.broadcast.push(params[0] as string);
        if (fake.receipt) {
          sent = { txid, hash: lastHash, how: fake.receipt };
          if (fake.receipt !== 'reverted') fake.nonce += 1n;
        }
        return txid;
      }
      case 'eth_getTransactionReceipt':
        return receipt();
      default:
        throw new Error(`unexpected ${method}`);
    }
  };

  const service = (url: URL, init: RequestInit | undefined): Response => {
    const method = init?.method ?? 'GET';
    fake.service.push({ method, url: url.pathname });
    if (fake.down) return new Response('{}', { status: fake.down });
    if (method === 'GET') {
      return new Response(JSON.stringify({ count: fake.rows.length, next: null, results: fake.rows }), { status: 200 });
    }
    const body = String(init?.body);
    fake.posted.push({ path: url.pathname, body });
    // The amounts come as whole numbers too long for a JavaScript one.
    const got = JSON.parse(body.replace(/:(\d+)(?=[,}])/g, ':"$1"')) as Record<string, string> & { signatures: string[] };
    const confirmations = got.signatures.map((signature) => ({ signature, signatureType: 'EOA' }));
    const hash = /multisig-transactions\/(0x[0-9a-f]{64})\/signatures$/.exec(url.pathname)?.[1];
    if (hash) {
      const row = fake.rows.find((r) => r.safeTxHash === hash);
      if (!row) return new Response('{}', { status: 404 });
      (row.confirmations as unknown[]).push(...confirmations);
      return new Response(JSON.stringify(confirmations.map((c) => ({ safeTxHash: hash, signature: c.signature }))), { status: 201 });
    }
    const tx: SafeTx = {
      to: got.to,
      value: BigInt(got.value),
      data: got.data,
      operation: Number(got.operation) as 0 | 1,
      safeTxGas: BigInt(got.safeTxGas),
      baseGas: BigInt(got.baseGas),
      gasPrice: BigInt(got.gasPrice),
      gasToken: got.gasToken,
      refundReceiver: got.refundReceiver,
      nonce: BigInt(got.nonce),
    };
    const made = safeTxHash(CHAIN, SAFE, tx);
    fake.rows.push({ ...rowOf(tx, made, []), confirmations });
    return new Response(JSON.stringify({ safeTxHash: made }), { status: 201 });
  };

  const fake: FakeSafe = {
    code: PROXY_CODE,
    owners: [O1, O2, O3],
    threshold: 2,
    nonce: 0n,
    modules: [],
    guard: ZERO_ADDRESS,
    handler: SAFE_NEW.fallbackHandler,
    approved: [],
    balance: 10n ** 18n,
    tokenBalance: 5_000_000n,
    exec: true,
    receipt: null,
    down: null,
    rows: [],
    service: [],
    posted: [],
    broadcast: [],
    wait(tx, keys, extra = {}) {
      lastHash = safeTxHash(CHAIN, SAFE, tx);
      const signatures = [...keys.map((k) => signSafeTx(CHAIN, SAFE, tx, k)), ...(extra.extra ?? [])];
      fake.rows.push(rowOf(tx, extra.safeTxHash ?? lastHash, signatures));
    },
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.host === 'api.safe.global') return service(url, init);
      type Req = { id: number; method: string; params?: unknown[] };
      const body = JSON.parse(String(init?.body)) as Req | Req[];
      const answer = (r: Req) => ({ jsonrpc: '2.0', id: r.id, result: node(r.method, r.params ?? []) });
      return new Response(JSON.stringify(Array.isArray(body) ? body.map(answer) : answer(body)), { status: 200 });
    }) as typeof fetch,
  };
  return fake;
}
