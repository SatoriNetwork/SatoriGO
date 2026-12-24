// Reading and writing a Safe, against a node that answers the way Safe's own
// contracts did on a local fork of Base: the proxy's code, the owners list,
// the events of a payment on 1.3.0 and 1.5.0 and the factory's creation log
// are the bytes read there. safeChain.fork.test.ts runs the same against the
// contracts themselves.

import { describe, expect, it } from 'vitest';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { evmChainByKey } from './chains';
import { selector } from './erc20';
import { EvmRpcError, EvmRpcUnavailableError, toQuantity, type EvmRpcBatchResult, type EvmRpcCall, type EvmRpcClient } from './rpc';
import {
  SAFE_NEW,
  ZERO_ADDRESS,
  approvedSignature,
  encodeCreateProxyWithNonce,
  encodeExecTransaction,
  encodeSetup,
  joinSignatures,
  safePayment,
  safeRejection,
  safeTokenPayment,
  safeTxHash,
  type SafeTx,
  type SafeVersion,
} from './safe';
import { signSafeTx } from '../../../test/fakeSafe';
import { MULTICALL3 } from './multicall3';
import { answerAggregate3 } from './testing/multicall3';
import {
  newSafeCall,
  newSafeOutcome,
  newSafeProblem,
  predictNewSafe,
  prepareSafeExec,
  readSafe,
  safeExecLost,
  safeExecOutcome,
  safeRefusal,
  safeSignatures,
  trySafeExec,
  type SafeState,
} from './safeChain';

const CHAIN = 8453;
const SAFE = '0xeA02c23C9633a477553005b80d8E5EAC37095308';
const O1 = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const O2 = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
const O3 = '0x90F79bf6EB2c4f870365E785982E1f101E93b906';
const K1 = hexToBytes('59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d');
const K2 = hexToBytes('5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a');
const STRANGER_KEY = hexToBytes('11'.repeat(32));
const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const PROXY_CODE =
  '0x608060405260005463a619486e60003560e01c14156024578060601b606c5260206060f35b3660008037600080366000845af43d6000803e806040573d6000fd5b3d6000f3fea2646970667358221220e61834ebd2d8cd909d362bf67c47ef58fd665df38e6dd036ce65611101d072e964736f6c63430007060033';
/** getOwners() of a Safe of O1, O2, O3, as the contract answered. */
const OWNERS_ANSWER =
  '0x0000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000000300000000000000000000000070997970c51812dc3a010c7d01b50e0d17dc79c80000000000000000000000003c44cdddb6a900fa2b585dd299e03d12fa4293bc00000000000000000000000090f79bf6eb2c4f870365e785982e1f101e93b906';

const GUARD_SLOT = '0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8';
const HANDLER_SLOT = '0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5';
const SUCCESS = '0x442e715f626346e8c54381002da614f62bee8d27386535b2521ec8540898556e';
const FAILURE = '0x23428b18acfb3ea64b08dc0c1d296ea9c09702c09083ca5272e64d115b687d23';
const PROXY_CREATION = '0x4f51faf6c4561ff95f067657e43439f0f856d97c04d9ec9070a6199ad418e235';

const word = (n: bigint | number) => BigInt(n).toString(16).padStart(64, '0');
const addr = (a: string) => word(BigInt(a));
const list = (a: readonly string[]) => word(a.length) + a.map(addr).join('');
const text = (s: string) => {
  const bytes = bytesToHex(new TextEncoder().encode(s));
  return `0x${word(32)}${word(s.length)}${bytes.padEnd(Math.ceil(bytes.length / 64) * 64, '0')}`;
};
const revert = (reason: string) =>
  new EvmRpcError('eth_call', 3, reason ? `execution reverted: ${reason}` : 'execution reverted', '0x');

interface Log {
  address: string;
  topics: string[];
  data: string;
}

interface Fake {
  code?: string;
  singleton?: string;
  owners?: string[];
  threshold?: number;
  nonce?: bigint;
  modules?: string[];
  guard?: string;
  handler?: string;
  version?: string;
  approved?: string[];
  balance?: bigint;
  tokenBalance?: bigint;
  /** What execTransaction gives back to eth_call. */
  exec?: boolean | Error;
  created?: string;
  receipt?: { status: string; logs: Log[] } | null;
  /** What the node holds under a transaction's hash; nothing when left out. */
  known?: { hash: string };
  /** Calls the node refuses, by signature. */
  refuses?: string[];
  /** Requests the node answers with an error, by method. */
  fails?: string[];
}

/** A node that knows one Safe. */
function node(fake: Fake = {}, chainKey = 'base') {
  const calls: Array<{ method: string; params: unknown[] }> = [];
  const owners = fake.owners ?? [O1, O2, O3];
  const answers: Record<string, () => string> = {
    'VERSION()': () => text(fake.version ?? '1.5.0'),
    'getOwners()': () => (fake.owners ? `0x${word(32)}${list(owners)}` : OWNERS_ANSWER),
    'getThreshold()': () => `0x${word(fake.threshold ?? 2)}`,
    'nonce()': () => `0x${word(fake.nonce ?? 0n)}`,
    'getModulesPaginated(address,uint256)': () => `0x${word(64)}${word(1)}${list(fake.modules ?? [])}`,
    'approvedHashes(address,bytes32)': () => `0x${word(0)}`,
    'balanceOf(address)': () => `0x${word(fake.tokenBalance ?? 10n ** 9n)}`,
    'createProxyWithNonce(address,bytes,uint256)': () => `0x${addr(fake.created ?? SAFE)}`,
    'execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes)': () => {
      if (fake.exec instanceof Error) throw fake.exec;
      return `0x${word((fake.exec ?? true) ? 1 : 0)}`;
    },
  };
  const answer = (method: string, params: unknown[]): unknown => {
    calls.push({ method, params });
    if (fake.fails?.includes(method)) throw new EvmRpcError(method, -32000, 'internal error');
    if (method === 'eth_getCode') return fake.code ?? PROXY_CODE;
    if (method === 'eth_getStorageAt') {
      const slot = params[1] as string;
      if (slot === GUARD_SLOT) return `0x${addr(fake.guard ?? ZERO_ADDRESS)}`;
      if (slot === HANDLER_SLOT) return `0x${addr(fake.handler ?? SAFE_NEW.fallbackHandler)}`;
      if (BigInt(slot) === 0n) return `0x${addr(fake.singleton ?? SAFE_NEW.singletonL2)}`;
      throw new Error(`unexpected slot ${slot}`);
    }
    if (method === 'eth_getBalance') return toQuantity(fake.balance ?? 10n ** 18n);
    if (method === 'eth_getTransactionReceipt') return fake.receipt ?? null;
    if (method === 'eth_getTransactionByHash') return fake.known ?? null;
    if (method === 'eth_call') {
      const { to, data } = params[0] as { to: string; data: string };
      if (to === MULTICALL3) {
        return answerAggregate3(data, (innerTo, inner) => {
          try {
            return answer('eth_call', [{ to: innerTo, data: inner }]) as string;
          } catch (error) {
            if (error instanceof EvmRpcError) return null;
            throw error;
          }
        });
      }
      const name = Object.keys(answers).find((n) => data.startsWith(selector(n)));
      if (!name) throw new Error(`unexpected call ${data.slice(0, 10)}`);
      if (fake.refuses?.includes(name)) throw revert('');
      if (name === 'approvedHashes(address,bytes32)') {
        const owner = `0x${data.slice(34, 74)}`;
        return `0x${word(fake.approved?.some((a) => a.toLowerCase() === owner) ? 1 : 0)}`;
      }
      return answers[name]();
    }
    throw new Error(`unexpected ${method}`);
  };
  const rpc = {
    chain: evmChainByKey(chainKey)!,
    async call(method: string, params: unknown[] = []) {
      return answer(method, params);
    },
    async batch(batch: EvmRpcCall[]): Promise<EvmRpcBatchResult[]> {
      return batch.map((c) => {
        try {
          return { ok: true, result: answer(c.method, c.params ?? []) };
        } catch (error) {
          if (error instanceof EvmRpcError) return { ok: false, error };
          throw error;
        }
      });
    },
    activeEndpoint: () => 'https://fake',
    lastLatencyMs: () => 1,
  } as unknown as EvmRpcClient;
  return { rpc, calls };
}

const read = async (fake: Fake = {}) => {
  const got = await readSafe(node(fake).rpc, SAFE);
  if (typeof got === 'string') throw new Error(got);
  return got;
};

describe('reading a Safe', () => {
  it('reads what it is from the chain', async () => {
    expect(await read({ nonce: 7n, owners: undefined })).toEqual<SafeState>({
      address: SAFE,
      version: '1.5.0',
      named: '1.5.0',
      singleton: SAFE_NEW.singletonL2,
      owners: [O1, O2, O3],
      threshold: 2,
      nonce: 7n,
      modules: [],
      guard: null,
      foreignHandler: null,
    });
  });

  it('says so when there is nothing there, or something that is not a Safe', async () => {
    expect(await readSafe(node({ code: '0x' }).rpc, SAFE)).toBe('no-contract');
    // The same code with one byte more: it would answer every question alike.
    expect(await readSafe(node({ code: `${PROXY_CODE}00` }).rpc, SAFE)).toBe('not-a-safe');
    // An account that has handed its code to another contract (EIP-7702).
    expect(await readSafe(node({ code: `0xef0100${O1.slice(2)}` }).rpc, SAFE)).toBe('not-a-safe');
    // A Safe's proxy in front of something that does not answer as a Safe.
    expect(await readSafe(node({ refuses: ['getOwners()'], singleton: USDC }).rpc, SAFE)).toBe('not-a-safe');
    // Three owners cannot give four signatures, and none is not a number of them.
    expect(await readSafe(node({ threshold: 4 }).rpc, SAFE)).toBe('not-a-safe');
    expect(await readSafe(node({ threshold: 0 }).rpc, SAFE)).toBe('not-a-safe');
  });

  it('takes the version from the contract it runs, never from what it calls itself', async () => {
    expect(await read({ singleton: USDC, version: '1.5.0' })).toMatchObject({ version: null, named: '1.5.0' });
  });

  it('shows an old Safe, though it cannot be asked everything', async () => {
    const old = await read({
      singleton: '0x34CfAC646f301356fAa8B21e94227e3583Fe3F5F',
      version: '1.1.1',
      refuses: ['getModulesPaginated(address,uint256)'],
    });
    expect(old).toMatchObject({ version: null, named: '1.1.1', owners: [O1, O2, O3], threshold: 2 });
  });

  it('will not say a Safe it signs for has no module when it could not ask', async () => {
    await expect(read({ refuses: ['getModulesPaginated(address,uint256)'] })).rejects.toThrow();
  });

  it.each(['getOwners()', 'getThreshold()', 'nonce()'])(
    'takes a refusal of %s by a Safe it signs for as the node\'s, not as no Safe',
    async (question) => {
      await expect(readSafe(node({ refuses: [question] }).rpc, SAFE)).rejects.toBeInstanceOf(EvmRpcError);
    },
  );

  it('names a module, a guard and a handler that is not one of Safe\'s', async () => {
    expect(await read({ modules: [O3], guard: USDC, handler: O2 })).toMatchObject({
      modules: [O3],
      guard: USDC,
      foreignHandler: O2,
    });
  });

  it('refuses an answer that is not an address list', async () => {
    const { rpc } = node();
    const bent = {
      ...rpc,
      batch: async (calls: EvmRpcCall[]) =>
        (await rpc.batch(calls)).map((r, i) =>
          (calls[i].params?.[0] as { data?: string })?.data === selector('getOwners()')
            ? { ok: true as const, result: `0x${word(32)}${word(3)}${addr(O1)}` }
            : r,
        ),
    } as EvmRpcClient;
    expect(await readSafe(bent, SAFE)).toBe('not-a-safe');
  });
});

describe('a new Safe', () => {
  it('needs owners once each, and a number of them to sign', () => {
    expect(newSafeProblem([O1, O2, O3], 2)).toBe(null);
    expect(newSafeProblem([O1], 1)).toBe(null);
    expect(newSafeProblem([], 1)).toBe('owner');
    expect(newSafeProblem([O1, ZERO_ADDRESS], 1)).toBe('owner');
    expect(newSafeProblem([O1, '0x0000000000000000000000000000000000000001'], 1)).toBe('owner');
    expect(newSafeProblem([O1, 'alice'], 1)).toBe('owner');
    expect(newSafeProblem([O1, O2, O1.toLowerCase()], 2)).toBe('duplicate');
    expect(newSafeProblem([O1, O2], 0)).toBe('threshold');
    expect(newSafeProblem([O1, O2], 3)).toBe('threshold');
    expect(newSafeProblem([O1, O2], 1.5)).toBe('threshold');
  });

  it("is asked of Safe's factory, on the singleton the chain takes", () => {
    const setup = encodeSetup([O1, O2], 2, SAFE_NEW.fallbackHandler);
    expect(newSafeCall('base', [O1, O2], 2, 111n)).toEqual({
      to: SAFE_NEW.factory,
      value: 0n,
      data: encodeCreateProxyWithNonce(SAFE_NEW.singletonL2, setup, 111n),
    });
    expect(newSafeCall('ethereum', [O1, O2], 2, 111n).data).toEqual(
      encodeCreateProxyWithNonce(SAFE_NEW.singletonL1, setup, 111n),
    );
    expect(() => newSafeCall('epix', [O1], 1)).toThrow();
    expect(() => newSafeCall('base', [O1], 2)).toThrow();
  });

  it('takes a number of its own each time, so the same owners can have two', () => {
    expect(newSafeCall('base', [O1], 1).data).not.toEqual(newSafeCall('base', [O1], 1).data);
  });

  it('has its address told before it is made', async () => {
    const { rpc, calls } = node({ created: SAFE });
    expect(await predictNewSafe(rpc, O1, newSafeCall('base', [O1], 1, 5n))).toBe(SAFE);
    expect(calls[0].params[0]).toMatchObject({ from: O1, to: SAFE_NEW.factory });
  });

  const made: Log = {
    address: SAFE_NEW.factory.toLowerCase(),
    topics: [PROXY_CREATION, `0x${addr(SAFE)}`],
    data: `0x${addr(SAFE_NEW.singletonL2)}`,
  };
  const after = (fake: Fake) => newSafeOutcome(node(fake).rpc, '0xabc', [O1, O2, O3], 2);

  it('is read back once made', async () => {
    expect(await after({ receipt: null })).toEqual({ kind: 'pending' });
    expect(await after({ receipt: { status: '0x0', logs: [] } })).toEqual({ kind: 'failed' });
    expect(await after({ receipt: { status: '0x1', logs: [made] } })).toMatchObject({
      kind: 'made',
      safe: { address: SAFE, threshold: 2 },
    });
    // A node that has not caught up with its own receipt.
    expect(await after({ receipt: { status: '0x1', logs: [made] }, code: '0x' })).toEqual({ kind: 'pending' });
  });

  it('is not the one asked for when anything about it differs', async () => {
    const receipt = { status: '0x1', logs: [made] };
    const wrong = { kind: 'wrong', address: SAFE };
    expect(await after({ receipt, threshold: 1 })).toEqual(wrong);
    expect(await after({ receipt, owners: [O1, O2] })).toEqual(wrong);
    expect(await after({ receipt, owners: [O1, O2, USDC] })).toEqual(wrong);
    expect(await after({ receipt, modules: [O3] })).toEqual(wrong);
    expect(await after({ receipt, guard: O3 })).toEqual(wrong);
    expect(await after({ receipt, handler: O3 })).toEqual(wrong);
    expect(await after({ receipt, singleton: SAFE_NEW.singletonL1 })).toEqual(wrong);
  });

  it('is not taken from a log that is not the factory\'s', async () => {
    const receipt = { status: '0x1', logs: [{ ...made, address: USDC }] };
    expect(await after({ receipt })).toEqual({ kind: 'wrong', address: null });
  });
});

const PAY = safePayment(O3, 1000n, 0n);
const hashOf = (tx: SafeTx) => safeTxHash(CHAIN, SAFE, tx);

describe('the signatures a payment has', () => {
  it('counts owners of this Safe, for this payment, once each', async () => {
    const safe = await read();
    const got = await safeSignatures(node().rpc, safe, PAY, [
      signSafeTx(CHAIN, SAFE, PAY, STRANGER_KEY),
      signSafeTx(CHAIN, SAFE, { ...PAY, value: 1n }, K2),
      signSafeTx(CHAIN, SAFE, PAY, K1),
      signSafeTx(CHAIN, SAFE, PAY, K1),
    ]);
    expect(got.map((s) => s.owner)).toEqual([O1]);
  });

  it('counts an approval made on the chain, and the sender when an owner', async () => {
    const safe = await read();
    const { rpc } = node({ approved: [O2] });
    const got = await safeSignatures(rpc, safe, PAY, [], O1);
    expect(got).toEqual([
      { owner: O2, signature: approvedSignature(O2) },
      { owner: O1, signature: approvedSignature(O1) },
    ]);
    expect(await safeSignatures(node().rpc, safe, PAY, [], USDC)).toEqual([]);
  });

  it('prefers the signature an owner made to their own sending', async () => {
    const safe = await read();
    const signed = signSafeTx(CHAIN, SAFE, PAY, K1);
    expect(await safeSignatures(node().rpc, safe, PAY, [signed], O1)).toEqual([{ owner: O1, signature: signed }]);
  });
});

describe('getting a payment ready to send', () => {
  /** Somebody who is not an owner and only pays for the sending. */
  const SENDER = '0x1111111111111111111111111111111111111111';
  const two = [signSafeTx(CHAIN, SAFE, PAY, K1), signSafeTx(CHAIN, SAFE, PAY, K2)];
  const ready = (fake: Fake, tx: SafeTx = PAY, sigs: string[] = two, sender: string = SENDER) =>
    prepareSafeExec(node(fake).rpc, SAFE, tx, sigs, sender);

  it("gives the call to the Safe once enough owners have signed", async () => {
    const got = await ready({});
    expect(got).toMatchObject({ to: SAFE, value: 0n, hash: hashOf(PAY) });
    if ('why' in got) throw new Error(got.why);
    const joined = joinSignatures(
      [
        { owner: O2, signature: two[1] },
        { owner: O1, signature: two[0] },
      ],
    );
    expect(got.data).toEqual(encodeExecTransaction(PAY, joined));
  });

  it('takes the number of signers from the chain', async () => {
    expect(await ready({ threshold: 3 })).toEqual({ why: 'too-few', have: 2, need: 3 });
    expect(await ready({}, PAY, [two[0]])).toEqual({ why: 'too-few', have: 1, need: 2 });
    // The third owner sends it: their sending is their signature.
    expect(await ready({ threshold: 3 }, PAY, two, O3)).toMatchObject({ to: SAFE });
  });

  it('counts nobody the chain no longer names', async () => {
    expect(await ready({ owners: [O1, O3] }, PAY, two)).toEqual({ why: 'too-few', have: 1, need: 2 });
  });

  it('wants the number the Safe is at', async () => {
    expect(await ready({ nonce: 1n })).toEqual({ why: 'number-used' });
    expect(await ready({}, { ...PAY, nonce: 1n })).toEqual({ why: 'earlier-first' });
  });

  it('says when the Safe does not hold what is to be paid', async () => {
    expect(await ready({ balance: 999n })).toEqual({ why: 'not-enough' });
    const tokens = safeTokenPayment(USDC, O3, 5_000_000n, 0n);
    const sigs = [signSafeTx(CHAIN, SAFE, tokens, K1), signSafeTx(CHAIN, SAFE, tokens, K2)];
    expect(await ready({ tokenBalance: 4_999_999n }, tokens, sigs)).toEqual({ why: 'not-enough' });
    expect(await ready({ tokenBalance: 5_000_000n }, tokens, sigs)).toMatchObject({ to: SAFE });
  });

  it('sends a rejection, which pays nothing', async () => {
    const no = safeRejection(SAFE, 0n);
    const sigs = [signSafeTx(CHAIN, SAFE, no, K1), signSafeTx(CHAIN, SAFE, no, K2)];
    expect(await ready({ balance: 0n }, no, sigs)).toMatchObject({ to: SAFE, hash: hashOf(no) });
  });

  it('sends nothing it would not sign, whoever else did', async () => {
    const bad: SafeTx = { ...PAY, operation: 1 };
    const sigs = [signSafeTx(CHAIN, SAFE, bad, K1), signSafeTx(CHAIN, SAFE, bad, K2)];
    expect(await ready({}, bad, sigs, O1)).toEqual({ why: 'unsupported' });
    expect(await ready({ singleton: USDC })).toEqual({ why: 'not-signable' });
    expect(await ready({ code: '0x' })).toEqual({ why: 'no-contract' });
    expect(await ready({ code: '0x00' })).toEqual({ why: 'not-a-safe' });
  });
});

describe('trying a payment before it is sent', () => {
  const call = { to: SAFE, value: 0n, data: encodeExecTransaction(PAY, new Uint8Array(130)) };
  const wallet = (version: SafeVersion = '1.5.0', guard: string | null = null) => ({ ...call, safe: { version, guard } as SafeState });
  const tried = (exec: Fake['exec'], version?: SafeVersion, guard?: string | null) =>
    trySafeExec(node({ exec }).rpc, O1, wallet(version, guard), 90_000n);

  it('runs it as it will be sent, with the gas it will be sent with', async () => {
    const { rpc, calls } = node();
    expect(await trySafeExec(rpc, O1, wallet(), 90_000n)).toBe(null);
    expect(calls).toEqual([
      { method: 'eth_call', params: [{ from: O1, to: SAFE, value: '0x0', gas: '0x15f90', data: `0x${bytesToHex(call.data)}` }, 'latest'] },
    ]);
  });

  it('reads the value given back: no revert is not yet paid', async () => {
    expect(await tried(false)).toEqual({ why: 'payment-fails' });
  });

  const FAILS = { why: 'payment-fails' };
  const NO = { why: 'refused', code: null };

  // 1.5.0 passes on whatever the payment itself reverted with, so with no guard a revert with no code of Safe's is
  // the payment's. Older versions say GS013 for that, and a guard's no looks the same as a payment's.
  it.each([
    ['1.5.0', 'no guard', null, FAILS],
    ['1.5.0', 'a guard', USDC, NO],
    ['1.4.1', 'no guard', null, NO],
    ['1.4.1', 'a guard', USDC, NO],
    ['1.3.0', 'no guard', null, NO],
    ['1.3.0', 'a guard', USDC, NO],
  ] as const)('reads a refusal of a %s wallet with %s', async (version, _with, guard, noCode) => {
    expect(await tried(revert('GS013'), version, guard)).toEqual(FAILS);
    expect(await tried(revert('GS026'), version, guard)).toEqual({ why: 'refused', code: 'GS026' });
    expect(await tried(revert(''), version, guard)).toEqual(noCode);
    expect(await tried(revert('ERC20: transfer amount exceeds balance'), version, guard)).toEqual(noCode);
  });

  it('reads only a revert as a payment that fails', async () => {
    const busy = new EvmRpcError('eth_call', -32000, 'the node is busy');
    expect(safeRefusal({ version: '1.5.0', guard: null }, busy.message)).toBe(null);
    // The dry run keeps the words it had for it.
    expect(await tried(busy)).toEqual(NO);
  });

  it('is not an answer when nobody answered', async () => {
    await expect(tried(new EvmRpcUnavailableError('eth_call', []))).rejects.toThrow(EvmRpcUnavailableError);
  });
});

describe('how a sent payment ended', () => {
  const HASH = hashOf(PAY);
  const log = (topic: string, layout: '1.3.0' | '1.5.0', hash = HASH, address = SAFE): Log =>
    layout === '1.3.0'
      ? { address: address.toLowerCase(), topics: [topic], data: `${hash}${word(0)}` }
      : { address: address.toLowerCase(), topics: [topic, hash], data: `0x${word(0)}` };
  const ended = (fake: Fake) => safeExecOutcome(node(fake).rpc, '0xabc', SAFE, PAY);
  const mined = (...logs: Log[]) => ({ receipt: { status: '0x1', logs } });

  it('waits for the receipt', async () => {
    expect(await ended({ receipt: null })).toEqual({ kind: 'pending' });
  });

  it("is what the Safe's own event says, on either version", async () => {
    for (const layout of ['1.3.0', '1.5.0'] as const) {
      expect(await ended(mined(log(SUCCESS, layout)))).toEqual({ kind: 'done' });
      // The transaction succeeded and nobody was paid.
      expect(await ended(mined(log(FAILURE, layout)))).toEqual({ kind: 'payment-failed' });
    }
  });

  it('is not taken from another contract or another payment', async () => {
    expect(await ended(mined(log(SUCCESS, '1.5.0', HASH, USDC)))).toEqual({ kind: 'unclear' });
    expect(await ended(mined(log(SUCCESS, '1.5.0', hashOf({ ...PAY, value: 2n }))))).toEqual({ kind: 'unclear' });
    expect(await ended(mined())).toEqual({ kind: 'unclear' });
    expect(await ended(mined(log(SUCCESS, '1.5.0', HASH, USDC), log(FAILURE, '1.5.0')))).toEqual({
      kind: 'payment-failed',
    });
  });

  it('tells a number someone else used from one still free', async () => {
    const receipt = { status: '0x0', logs: [] };
    expect(await ended({ receipt, nonce: 0n })).toEqual({ kind: 'reverted', numberUsed: false });
    expect(await ended({ receipt, nonce: 1n })).toEqual({ kind: 'reverted', numberUsed: true });
  });
});

describe('a sent payment the node has no receipt for', () => {
  const lost = (fake: Fake) => safeExecLost(node(fake).rpc, '0xabc', SAFE, PAY);

  it('has left no trace when its number is free and the node does not know its hash', async () => {
    expect(await lost({})).toBe('no-trace');
  });

  it('has lost its number when the Safe is past it', async () => {
    expect(await lost({ nonce: 1n })).toBe('number-used');
    expect(await lost({ nonce: 1n, known: { hash: '0xabc' } })).toBe('number-used');
  });

  it('is not lost while the node holds it', async () => {
    expect(await lost({ known: { hash: '0xabc' } })).toBeNull();
  });

  it('says nothing once there is a receipt: how it ended is read from that', async () => {
    // Mined between the two looks: the number it used is its own, not another's.
    expect(await lost({ receipt: { status: '0x1', logs: [] }, nonce: 1n })).toBeNull();
    expect(await lost({ receipt: { status: '0x0', logs: [] } })).toBeNull();
  });

  it.each([
    ['the receipt', { fails: ['eth_getTransactionReceipt'] }],
    ['the hash', { fails: ['eth_getTransactionByHash'] }],
    ["the Safe's number", { refuses: ['nonce()'] }],
  ] as Array<[string, Fake]>)('says nothing when the node failed to look up %s: no answer is not no trace', async (_what, fake) => {
    expect(await lost(fake)).toBeNull();
    // Nor with the number used: without all three answers nothing is said.
    if (!fake.refuses) expect(await lost({ ...fake, nonce: 1n })).toBeNull();
  });
});
