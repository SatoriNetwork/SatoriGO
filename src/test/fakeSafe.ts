// A node that knows a 2 of 3 Safe on Base (and others a test puts beside it, or makes), and a stand-in for Safe's
// service, both behind one fetch. The keys are made here; the proxy's code and the event topics are those read on a local fork (evm/safeChain.test.ts).

import { sha256 } from '@noble/hashes/sha256';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils';
import { privateKeyToEvmKey, toChecksumAddress } from '../services/chain/evm/keys';
import { decodeSignedTx } from '../services/chain/evm/tx';
import { AGGREGATE3_SELECTOR, MULTICALL3 } from '../services/chain/evm/multicall3';
import { answerAggregate3 } from '../services/chain/evm/testing/multicall3';
import { selector } from '../services/chain/evm/erc20';
import { SAFE_NEW, ZERO_ADDRESS, recoverSafeSigner, safeTxHash, safeTxTypedData, type SafeTx } from '../services/chain/evm/safe';
import { signTypedData } from '../services/chain/evm/typedData';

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

/** One owner's signature with a bare key: r, s, v (27 or 28). The app signs through the wallet instead. */
export function signSafeTx(chainId: number, safe: string, tx: SafeTx, privateKey: Uint8Array): string {
  return signTypedData(safeTxTypedData(chainId, safe, tx), privateKey);
}

const CHAIN = 8453;
const PROXY_CODE =
  '0x608060405260005463a619486e60003560e01c14156024578060601b606c5260206060f35b3660008037600080366000845af43d6000803e806040573d6000fd5b3d6000f3fea2646970667358221220e61834ebd2d8cd909d362bf67c47ef58fd665df38e6dd036ce65611101d072e964736f6c63430007060033';
const GUARD_SLOT = '0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8';
const HANDLER_SLOT = '0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5';
const SUCCESS = '0x442e715f626346e8c54381002da614f62bee8d27386535b2521ec8540898556e';
const FAILURE = '0x23428b18acfb3ea64b08dc0c1d296ea9c09702c09083ca5272e64d115b687d23';
const CREATION = `0x${bytesToHex(keccak_256(utf8ToBytes('ProxyCreation(address,address)')))}`;

const word = (n: bigint | number) => BigInt(n).toString(16).padStart(64, '0');
const addr = (a: string) => word(BigInt(a));
const list = (a: readonly string[]) => word(a.length) + a.map(addr).join('');
const text = (s: string) => `0x${word(32)}${word(s.length)}${bytesToHex(utf8ToBytes(s)).padEnd(64, '0')}`;
const quantity = (n: bigint | number) => `0x${BigInt(n).toString(16)}`;

export type FakeReceipt = 'success' | 'failure' | 'beaten' | 'reverted' | 'silent';

/** A Safe beside the one at SAFE: what differs from a 2 of 3 of the three owners. */
export type OtherSafe = Partial<Pick<FakeSafe, 'code' | 'owners' | 'threshold' | 'modules' | 'guard' | 'handler' | 'singleton'>>;

export interface FakeSafe {
  fetch: typeof fetch;
  singleton: string;
  /** By lower-case address. */
  others: Record<string, OtherSafe>;
  /** The Safes the service says an owner has, whoever asks. */
  owned: string[];
  /** The node answers nothing at all. */
  nodeDown: boolean;
  /** The node's words when it refuses a transaction, or null when it takes it. */
  refuse: string | null;
  /** A sent transaction gets no answer: 'lost' fails the request, 'hang' never ends. With 'never' the request fails
   *  and the node never got it. */
  silent: 'lost' | 'hang' | 'never' | null;
  /** The node stops answering once a transaction was sent to it, whether it answered that or not. */
  diesOnceSent: boolean;
  /** A token's balance does not answer. */
  balanceFails: boolean;
  /** What differs in a new Safe from what was asked. */
  madeAs: OtherSafe;
  code: string;
  owners: string[];
  threshold: number;
  nonce: bigint;
  modules: string[];
  guard: string;
  handler: string;
  /** Who approved on the chain: an owner alone has approved every payment. */
  approved: Array<string | { owner: string; hash: string }>;
  /** The owner whose approval the node cannot read. */
  approvalFails: string | null;
  balance: bigint;
  tokenBalance: bigint;
  /** What the Safe holds of one token, by its lower-case address, where a test sets it apart. */
  heldOf: Record<string, bigint>;
  /** A token beside USDC that the Safe holds as much of, and whose decimals() does not answer. */
  bareToken: string | null;
  /** What any other address holds of the coin: what an account pays fees from. */
  accountBalance: bigint;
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
  /** The payment last sent gets its receipt now. */
  mine(how: FakeReceipt): void;
  /** From now on a request with `what` in its address or body is not answered till letGo(). */
  hold(what: string): { asked(): boolean; letGo(): void };
}

/** What the node says no to, in its own words: an error for that one request, in a batch too. */
class Refusal extends Error {}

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
  let last: { txid: string; hash: string } | null = null;
  /** The transactions the node has, by hash. */
  const has = new Set<string>();
  let making: { txid: string; address: string; owners: string[]; threshold: number } | null = null;
  let held: { what: string; until: Promise<void>; asked: boolean } | null = null;

  const at = (address: string): (OtherSafe & { code: string }) | null => {
    if (address.toLowerCase() === SAFE.toLowerCase()) return fake;
    const other = fake.others[address.toLowerCase()];
    return other ? { ...plain(), ...other } : null;
  };
  const plain = () => ({
    code: PROXY_CODE,
    owners: [O1, O2, O3],
    threshold: 2,
    modules: [] as string[],
    guard: ZERO_ADDRESS,
    handler: SAFE_NEW.fallbackHandler,
    singleton: SAFE_NEW.singletonL2,
  });
  const madeAddress = (data: string) => toChecksumAddress(`0x${bytesToHex(keccak_256(utf8ToBytes(data))).slice(-40)}`);
  /** The owners and threshold in a createProxyWithNonce call's set-up. */
  const askedFor = (data: string) => {
    const setup = data.slice(10 + 4 * 64 + 8);
    const read = (i: number) => setup.slice(i * 64, (i + 1) * 64);
    const start = Number(BigInt(`0x${read(0)}`) / 32n);
    const count = Number(BigInt(`0x${read(start)}`));
    const owners = Array.from({ length: count }, (_, i) => toChecksumAddress(`0x${read(start + 1 + i).slice(24)}`));
    return { owners, threshold: Number(BigInt(`0x${read(1)}`)) };
  };

  const call = (data: string, to: string): string => {
    const is = (signature: string) => data.startsWith(selector(signature));
    const safe = at(to) ?? fake;
    if (to?.toLowerCase() === MULTICALL3.toLowerCase() && data.startsWith(AGGREGATE3_SELECTOR)) {
      return answerAggregate3(data, (innerTo, inner) => {
        try {
          return call(inner, innerTo);
        } catch (err) {
          if (!(err instanceof Refusal)) throw err;
          return null;
        }
      });
    }
    if (is('createProxyWithNonce(address,bytes,uint256)')) return `0x${addr(madeAddress(data))}`;
    if (is('VERSION()')) return text('1.5.0');
    if (is('getOwners()')) return `0x${word(32)}${list(safe.owners!)}`;
    if (is('getThreshold()')) return `0x${word(safe.threshold!)}`;
    if (is('nonce()')) return `0x${word(fake.nonce)}`;
    if (is('getModulesPaginated(address,uint256)')) return `0x${word(64)}${word(1)}${list(safe.modules!)}`;
    if (is('approvedHashes(address,bytes32)')) {
      const owner = `0x${data.slice(34, 74)}`;
      if (fake.approvalFails?.toLowerCase() === owner) throw new Refusal('execution reverted');
      const hash = `0x${data.slice(74, 138)}`;
      const by = fake.approved.some((a) => (typeof a === 'string' ? a.toLowerCase() === owner : a.owner.toLowerCase() === owner && a.hash === hash));
      return `0x${word(by ? 1 : 0)}`;
    }
    if (is('balanceOf(address)') && fake.balanceFails) throw new Refusal('execution reverted');
    const bare = to.toLowerCase() === fake.bareToken?.toLowerCase();
    if (is('balanceOf(address)')) {
      const usual = bare || to.toLowerCase() === USDC.toLowerCase() ? fake.tokenBalance : 0n;
      return `0x${word(fake.heldOf[to.toLowerCase()] ?? usual)}`;
    }
    if (is('decimals()') && bare) throw new Refusal('execution reverted');
    if (is('decimals()')) return `0x${word(6)}`;
    if (is('execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes)')) {
      return `0x${word(fake.exec ? 1 : 0)}`;
    }
    // Base's gas price oracle and anything else priced by the fee module.
    return `0x${word(1000)}`;
  };

  const receipt = (txid: string) => {
    if (making && making.txid === txid) {
      if (!fake.receipt) return null;
      if (fake.receipt !== 'success') return { status: '0x0', logs: [], transactionHash: txid };
      const { address, owners, threshold } = making;
      fake.others[address.toLowerCase()] ??= { owners, threshold, ...fake.madeAs };
      const log = { address: SAFE_NEW.factory, topics: [CREATION, `0x${addr(address)}`], data: '0x' };
      return { status: '0x1', logs: [log], transactionHash: txid };
    }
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
        return at(String(params[0]))?.code ?? '0x';
      case 'eth_getStorageAt': {
        const slot = params[1] as string;
        const safe = at(String(params[0]));
        if (!safe) return `0x${word(0)}`;
        if (slot === GUARD_SLOT) return `0x${addr(safe.guard!)}`;
        if (slot === HANDLER_SLOT) return `0x${addr(safe.handler!)}`;
        return `0x${addr(safe.singleton!)}`;
      }
      case 'eth_getBalance':
        return quantity(String(params[0]).toLowerCase() === SAFE.toLowerCase() ? fake.balance : fake.accountBalance);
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
        has.add(txid);
        const { tx } = decodeSignedTx(hexToBytes(String(params[0]).slice(2)));
        if (tx.to.toLowerCase() === SAFE_NEW.factory.toLowerCase()) {
          const data = `0x${bytesToHex(tx.data)}`;
          making = { txid, address: madeAddress(data), ...askedFor(data) };
        } else {
          last = { txid, hash: lastHash };
          if (fake.receipt) fake.mine(fake.receipt);
        }
        return txid;
      }
      case 'eth_getTransactionReceipt':
        return receipt(String(params[0]));
      case 'eth_getTransactionByHash':
        return has.has(String(params[0])) ? { hash: params[0] } : null;
      default:
        throw new Error(`unexpected ${method}`);
    }
  };

  /** What Safe's own service answers to what it has already: nothing is added. */
  const has409 = (detail: string) => new Response(JSON.stringify({ detail }), { status: 409 });

  const service = (url: URL, init: RequestInit | undefined): Response => {
    const method = init?.method ?? 'GET';
    fake.service.push({ method, url: url.pathname });
    if (fake.down) return new Response('{}', { status: fake.down });
    if (method === 'GET' && url.pathname.includes('/owners/')) {
      const results = fake.owned.map((address) => ({ address }));
      return new Response(JSON.stringify({ count: results.length, next: null, results }), { status: 200 });
    }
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
      const had = row.confirmations as Array<{ signature: string }>;
      // By owner, not by its bytes.
      const by = (signature: string) => recoverSafeSigner(hash, signature);
      if (got.signatures.some((s) => had.some((c) => by(s) !== null && by(c.signature) === by(s)))) {
        return has409('Confirmation for owner already exists.');
      }
      had.push(...confirmations);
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
    // Another owner's proposal of the same payment too: their signature is not added by it.
    if (fake.rows.some((r) => r.safeTxHash === made)) return has409('MultisigTransaction with the same safeTxHash already exists.');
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
    approvalFails: null,
    singleton: SAFE_NEW.singletonL2,
    others: {},
    owned: [],
    nodeDown: false,
    refuse: null,
    silent: null,
    diesOnceSent: false,
    balanceFails: false,
    madeAs: {},
    balance: 10n ** 18n,
    tokenBalance: 5_000_000n,
    heldOf: {},
    bareToken: null,
    accountBalance: 10n ** 17n,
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
    mine(how) {
      if (!last) return;
      sent = { ...last, how };
      if (how !== 'reverted') fake.nonce += 1n;
    },
    hold(what) {
      let letGo = () => {};
      const until = new Promise<void>((resolve) => (letGo = resolve));
      const now = (held = { what, until, asked: false });
      return { asked: () => now.asked, letGo };
    },
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      if (held && `${url} ${init?.body}`.includes(held.what)) {
        held.asked = true;
        await held.until;
      }
      if (url.host === 'api.safe.global') return service(url, init);
      type Req = { id: number; method: string; params?: unknown[] };
      const body = JSON.parse(String(init?.body)) as Req | Req[];
      if (fake.nodeDown) throw new TypeError('fetch failed');
      const sending = !Array.isArray(body) && body.method === 'eth_sendRawTransaction';
      if (sending && fake.diesOnceSent) {
        fake.diesOnceSent = false;
        // Once this request has had its answer, or none.
        queueMicrotask(() => (fake.nodeDown = true));
      }
      if (sending && fake.refuse) {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32000, message: fake.refuse } }), { status: 200 });
      }
      if (sending && fake.silent) {
        // The node has it all the same, but for 'never'.
        if (fake.silent !== 'never') node(body.method, body.params ?? []);
        if (fake.silent === 'hang') return new Promise<Response>(() => {});
        throw new TypeError('fetch failed');
      }
      /** A transaction handed over in a batch, as a node takes one: not when it refuses, nor a second time. */
      const handed = (r: Req) => {
        if (!Array.isArray(body) || r.method !== 'eth_sendRawTransaction') return;
        if (fake.refuse) throw new Refusal(fake.refuse);
        if (has.has(`0x${bytesToHex(keccak_256(hexToBytes(String(r.params?.[0]).slice(2))))}`)) throw new Refusal('already known');
      };
      const answer = (r: Req) => {
        try {
          handed(r);
          return { jsonrpc: '2.0', id: r.id, result: node(r.method, r.params ?? []) };
        } catch (err) {
          if (!(err instanceof Refusal)) throw err;
          return { jsonrpc: '2.0', id: r.id, error: { code: -32000, message: err.message } };
        }
      };
      return new Response(JSON.stringify(Array.isArray(body) ? body.map(answer) : answer(body)), { status: 200 });
    }) as typeof fetch,
  };
  return fake;
}
