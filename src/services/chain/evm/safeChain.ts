// A Safe as the chain has it, read through the wallet's own RPC: what is at an
// address and who may spend from it, a new one from Safe's factory, a payment
// checked before it is sent and how it ended. Nothing here signs or sends; the
// wallet's own send path does that with the calls made here.
//
// Owners, threshold, number, modules and guard come from here and nowhere else.
// Safe's service and a pasted message only bring signatures, and one counts when
// it is an owner's of the hash worked out on this phone.

import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { decodeBool, decodeString, decodeUint256, encodeBalanceOf } from './erc20';
import { isEvmAddress, isSameEvmAddress, toChecksumAddress } from './keys';
import { MULTICALL3, decodeAggregate3, encodeAggregate3 } from './multicall3';
import { EvmRpcError, toHexData, toQuantity, fromQuantity, type EvmRpcCall, type EvmRpcClient } from './rpc';
import {
  SAFE_CHAINS,
  SAFE_NEW,
  SAFE_PROXY_CODE_HASHES,
  ZERO_ADDRESS,
  abiCall,
  approvedSignature,
  describeSafeTx,
  encodeCreateProxyWithNonce,
  encodeExecTransaction,
  encodeSetup,
  isSafeFallbackHandler,
  joinSignatures,
  safeTxHash,
  safeVersionOfSingleton,
  verifiedSignatures,
  type SafeSignature,
  type SafeTx,
  type SafeTxMeaning,
  type SafeVersion,
} from './safe';

/** Head of the linked lists Safe keeps its owners and modules in. */
const SENTINEL = '0x0000000000000000000000000000000000000001';
const SINGLETON_SLOT = '0x0';
const GUARD_SLOT = '0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8';
const HANDLER_SLOT = '0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5';

const topic = (event: string) => `0x${bytesToHex(keccak_256(new TextEncoder().encode(event)))}`;
const PROXY_CREATION = topic('ProxyCreation(address,address)');
const EXECUTION_SUCCESS = topic('ExecutionSuccess(bytes32,uint256)');
const EXECUTION_FAILURE = topic('ExecutionFailure(bytes32,uint256)');

/** A call to make: what the wallet's send path takes. */
export interface SafeCall {
  to: string;
  value: bigint;
  data: Uint8Array;
}

// ---------------------------------------------------------------------------
// What the node answers
// ---------------------------------------------------------------------------

/** The 32-byte words of an answer, or null when it is not a whole number of them. */
function words(answer: unknown): string[] | null {
  if (typeof answer !== 'string' || !/^0x(?:[0-9a-fA-F]{64})+$/.test(answer)) return null;
  return answer.slice(2).match(/.{64}/g);
}

function addressOfWord(word: string): string | null {
  return /^0{24}/.test(word) ? toChecksumAddress(`0x${word.slice(24)}`) : null;
}

function uintOf(answer: unknown): bigint | null {
  const all = words(answer);
  return all?.length === 1 ? BigInt(`0x${all[0]}`) : null;
}

/** An address[] that is the last part of an answer with `head` words before it. */
function addressesOf(answer: unknown, head: number): string[] | null {
  const all = words(answer);
  if (!all || all.length <= head || BigInt(`0x${all[0]}`) !== BigInt(head * 32)) return null;
  if (BigInt(`0x${all[head]}`) !== BigInt(all.length - head - 1)) return null;
  const out = all.slice(head + 1).map(addressOfWord);
  return out.every((a) => a !== null) ? (out as string[]) : null;
}

/** What a contract calls itself, when it is something fit to show. */
function nameOf(answer: unknown): string | null {
  try {
    const name = decodeString(answer as string);
    return /^[0-9A-Za-z.+-]{1,20}$/.test(name) ? name : null;
  } catch {
    return null;
  }
}

function ethCall(to: string, data: Uint8Array | string): EvmRpcCall {
  return { method: 'eth_call', params: [{ to, data: typeof data === 'string' ? data : toHexData(data) }, 'latest'] };
}

// ---------------------------------------------------------------------------
// Reading a Safe
// ---------------------------------------------------------------------------

export interface SafeState {
  address: string;
  /** Null: not one of the contracts this wallet signs for (older than 1.3.0,
   *  or not Safe's own). Shown, and nothing signed or sent. */
  version: SafeVersion | null;
  /** What the contract calls itself: for words only. */
  named: string | null;
  singleton: string;
  owners: string[];
  threshold: number;
  /** The number the next transaction has. */
  nonce: bigint;
  /** Contracts that can spend from the Safe with no owner signing. */
  modules: string[];
  /** A contract that can refuse any of its transactions. */
  guard: string | null;
  /** A fallback handler that is not one of Safe's: it can say the Safe signed
   *  something on its own. */
  foreignHandler: string | null;
}

/** What is at `address`: a Safe, nothing, or a contract (or a delegated
 *  account) that is not one. Only the code of a Safe's proxy is believed: any
 *  contract can answer the questions a Safe answers. */
export async function readSafe(rpc: EvmRpcClient, address: string): Promise<SafeState | 'no-contract' | 'not-a-safe'> {
  const safe = toChecksumAddress(address);
  const slot = (at: string): EvmRpcCall => ({ method: 'eth_getStorageAt', params: [safe, at, 'latest'] });
  const answers = await rpc.batch([
    { method: 'eth_getCode', params: [safe, 'latest'] },
    slot(SINGLETON_SLOT),
    slot(GUARD_SLOT),
    slot(HANDLER_SLOT),
    ethCall(safe, abiCall('VERSION()')),
    ethCall(safe, abiCall('getOwners()')),
    ethCall(safe, abiCall('getThreshold()')),
    ethCall(safe, abiCall('nonce()')),
    ethCall(safe, abiCall('getModulesPaginated(address,uint256)', [{ address: SENTINEL }, { uint: 20 }])),
  ]);
  const got = answers.map((a) => (a.ok ? a.result : null));
  // The first four are reads of the chain's state: a refusal of one is a fault
  // of the node, not something the contract said.
  for (const a of answers.slice(0, 4)) if (!a.ok) throw a.error;

  const code = got[0] as string;
  if (code === '0x') return 'no-contract';
  if (!SAFE_PROXY_CODE_HASHES.has(`0x${bytesToHex(keccak_256(hexToBytes(code.slice(2))))}`)) return 'not-a-safe';

  const [singleton, guard, handler] = [got[1], got[2], got[3]].map((a) => addressOfWord(words(a)?.[0] ?? ''));
  const version = singleton ? safeVersionOfSingleton(singleton) : null;
  // One of Safe's own versions always says who its owners are, how many sign and its number: a refusal of one is the
  // node's too.
  if (version) for (const a of answers.slice(5, 8)) if (!a.ok) throw a.error;
  const owners = addressesOf(got[5], 1);
  const threshold = uintOf(got[6]);
  const nonce = uintOf(got[7]);
  if (!singleton || !guard || !handler || !owners || threshold === null || nonce === null) return 'not-a-safe';
  if (threshold < 1n || threshold > BigInt(owners.length)) return 'not-a-safe';

  // Two words before the list: where it starts, and where the next page would.
  const modules = addressesOf(got[8], 2);
  if (!modules && version) throw new Error('safe: its modules could not be read');

  return {
    address: safe,
    version,
    named: nameOf(got[4]),
    singleton,
    owners,
    threshold: Number(threshold),
    nonce,
    modules: modules ?? [],
    guard: guard === ZERO_ADDRESS ? null : guard,
    foreignHandler: isSafeFallbackHandler(handler) ? null : handler,
  };
}

// ---------------------------------------------------------------------------
// Receipts
// ---------------------------------------------------------------------------

interface Receipt {
  status: string;
  logs: Array<{ address: string; topics: string[]; data: string }>;
}

function receiptOf(rpc: EvmRpcClient, txid: string): Promise<Receipt | null> {
  return rpc.call<Receipt | null>('eth_getTransactionReceipt', [txid]);
}

// ---------------------------------------------------------------------------
// A new Safe
// ---------------------------------------------------------------------------

export type NewSafeProblem = 'owner' | 'duplicate' | 'threshold';

/** What is wrong with what a new Safe was asked to be, or null. */
export function newSafeProblem(owners: readonly string[], threshold: number): NewSafeProblem | null {
  if (!owners.length || owners.some((o) => !isEvmAddress(o) || BigInt(o) <= BigInt(SENTINEL))) return 'owner';
  if (new Set(owners.map((o) => o.toLowerCase())).size !== owners.length) return 'duplicate';
  if (!Number.isInteger(threshold) || threshold < 1 || threshold > owners.length) return 'threshold';
  return null;
}

const singletonFor = (chainKey: string) => (SAFE_CHAINS[chainKey].l2 ? SAFE_NEW.singletonL2 : SAFE_NEW.singletonL1);

/** The call to Safe's factory that makes a Safe. `saltNonce` tells one Safe of
 *  the same owners from the next, and with them decides its address. */
export function newSafeCall(
  chainKey: string,
  owners: readonly string[],
  threshold: number,
  saltNonce: bigint = BigInt(`0x${bytesToHex(crypto.getRandomValues(new Uint8Array(32)))}`),
): SafeCall {
  if (!SAFE_CHAINS[chainKey]) throw new Error(`safe: no Safe contracts on ${chainKey}`);
  const problem = newSafeProblem(owners, threshold);
  if (problem) throw new Error(`safe: a new Safe with a bad ${problem}`);
  const setup = encodeSetup(owners, threshold, SAFE_NEW.fallbackHandler);
  return { to: SAFE_NEW.factory, value: 0n, data: encodeCreateProxyWithNonce(singletonFor(chainKey), setup, saltNonce) };
}

/** The address the call will make the Safe at. */
export async function predictNewSafe(rpc: EvmRpcClient, from: string, call: SafeCall): Promise<string> {
  const answer = await rpc.call<string>('eth_call', [{ from, to: call.to, data: toHexData(call.data) }, 'latest']);
  const address = addressOfWord(words(answer)?.[0] ?? '');
  if (!address) throw new Error('safe: the factory gave no address');
  return address;
}

export type NewSafeOutcome =
  | { kind: 'pending' }
  | { kind: 'failed' }
  | { kind: 'made'; safe: SafeState }
  /** Something was made that is not what was asked for: not to be paid into. */
  | { kind: 'wrong'; address: string | null };

/** How the making ended, with the new Safe read back and held to what was asked. */
export async function newSafeOutcome(
  rpc: EvmRpcClient,
  txid: string,
  owners: readonly string[],
  threshold: number,
): Promise<NewSafeOutcome> {
  const receipt = await receiptOf(rpc, txid);
  if (!receipt) return { kind: 'pending' };
  if (receipt.status !== '0x1') return { kind: 'failed' };
  const log = receipt.logs.find((l) => isSameEvmAddress(l.address, SAFE_NEW.factory) && l.topics[0] === PROXY_CREATION);
  const address = log && addressOfWord(log.topics[1]?.slice(2) ?? '');
  if (!address) return { kind: 'wrong', address: null };
  const safe = await readSafe(rpc, address);
  // A node behind its own receipt has not seen the contract yet.
  if (safe === 'no-contract') return { kind: 'pending' };
  const asked = new Set(owners.map((o) => o.toLowerCase()));
  const asAsked =
    typeof safe !== 'string' &&
    safe.version === SAFE_NEW.version &&
    isSameEvmAddress(safe.singleton, singletonFor(rpc.chain.key)) &&
    safe.threshold === threshold &&
    safe.owners.length === asked.size &&
    safe.owners.every((o) => asked.has(o.toLowerCase())) &&
    !safe.modules.length &&
    !safe.guard &&
    !safe.foreignHandler;
  return asAsked ? { kind: 'made', safe } : { kind: 'wrong', address };
}

// ---------------------------------------------------------------------------
// A payment: its signatures, the try before it is sent, how it ended
// ---------------------------------------------------------------------------

/** The most reads put into one request. Ethereum's public node answered 750 and turned 2,500 away. */
const READS_AT_ONCE = 500;

/** For each payment, which of its `owners` approved its `hash` by a transaction of their own. All of them are asked
 *  together, through Multicall3: one request, or for very many one after another. */
async function approvers(
  rpc: EvmRpcClient,
  safe: string,
  payments: ReadonlyArray<{ hash: string; owners: readonly string[] }>,
): Promise<string[][]> {
  const asked = payments.flatMap(({ hash, owners }, at) => owners.map((owner) => ({ at, hash, owner })));
  const out: string[][] = payments.map(() => []);
  for (let i = 0; i < asked.length; i += READS_AT_ONCE) {
    const group = asked.slice(i, i + READS_AT_ONCE);
    const calls = group.map(({ hash, owner }) => ({
      to: safe,
      data: toHexData(abiCall('approvedHashes(address,bytes32)', [{ address: owner }, { uint: BigInt(hash) }])),
    }));
    const answer = await rpc.call('eth_call', [{ to: MULTICALL3, data: encodeAggregate3(calls) }, 'latest']);
    decodeAggregate3(answer, group.length).forEach((said, n) => {
      // One that was not answered is not one that was not approved.
      if (said === null) throw new Error('safe: who approved a payment could not be read');
      if (decodeUint256(said) !== 0n) out[group[n].at].push(group[n].owner);
    });
  }
  return out;
}

/** For each payment its `signed`, the signatures owners made of its `hash`, as the Safe would count them now: with
 *  the owners who approved it on the chain, and `sender`, when an owner, whose sending is a signature. In the order
 *  the contract takes them. */
export async function withApprovals(
  rpc: EvmRpcClient,
  safe: SafeState,
  payments: ReadonlyArray<{ hash: string; signed: readonly SafeSignature[] }>,
  sender?: string,
): Promise<SafeSignature[][]> {
  const asked = payments.map(({ hash, signed }) => ({ hash, owners: safe.owners.filter((o) => !signed.some((s) => s.owner === o)) }));
  const approved = await approvers(rpc, safe.address, asked);
  return payments.map(({ signed }, i) => {
    const also = asked[i].owners.filter((o) => approved[i].includes(o) || (sender !== undefined && isSameEvmAddress(o, sender)));
    return [...signed, ...also.map((owner) => ({ owner, signature: approvedSignature(owner) }))].sort((a, b) =>
      BigInt(a.owner) < BigInt(b.owner) ? -1 : 1,
    );
  });
}

/** The signatures a payment has: of `candidates`, those its owners made of it,
 *  and the approvals. */
export async function safeSignatures(
  rpc: EvmRpcClient,
  safe: SafeState,
  tx: SafeTx,
  candidates: readonly string[],
  sender?: string,
): Promise<SafeSignature[]> {
  const hash = safeTxHash(rpc.chain.chainId, safe.address, tx);
  const [all] = await withApprovals(rpc, safe, [{ hash, signed: verifiedSignatures(hash, candidates, safe.owners) }], sender);
  return all;
}

/** False when the Safe plainly does not hold what is to be paid. Safe 1.5.0
 *  passes on the payment's own refusal, which for the coin says nothing. */
async function holds(rpc: EvmRpcClient, safe: string, pays: SafeTxMeaning): Promise<boolean> {
  if (pays.kind === 'coin') return fromQuantity(await rpc.call('eth_getBalance', [safe, 'latest'])) >= pays.amount;
  if (pays.kind !== 'token') return true;
  const answer = await rpc.call<string>('eth_call', [{ to: pays.token, data: encodeBalanceOf(safe) }, 'latest']);
  return decodeUint256(answer) >= pays.amount;
}

export type SafeExecProblem =
  | {
      why:
        | 'no-contract'
        | 'not-a-safe'
        | 'not-signable'
        | 'unsupported'
        | 'number-used'
        | 'earlier-first'
        | 'not-enough';
    }
  | { why: 'too-few'; have: number; need: number };

export interface SafeExec extends SafeCall {
  safe: SafeState;
  hash: string;
  signatures: SafeSignature[];
}

/** The call that carries a payment out, made from the Safe as the chain has it
 *  now, or why there is none. It still has to be tried (trySafeExec). */
export async function prepareSafeExec(
  rpc: EvmRpcClient,
  safeAddress: string,
  tx: SafeTx,
  candidates: readonly string[],
  sender: string,
): Promise<SafeExec | SafeExecProblem> {
  const safe = await readSafe(rpc, safeAddress);
  if (typeof safe === 'string') return { why: safe };
  if (!safe.version) return { why: 'not-signable' };
  const pays = describeSafeTx(safe.address, tx);
  if (pays.kind === 'unsupported') return { why: 'unsupported' };
  if (tx.nonce < safe.nonce) return { why: 'number-used' };
  if (tx.nonce > safe.nonce) return { why: 'earlier-first' };
  const signatures = await safeSignatures(rpc, safe, tx, candidates, sender);
  if (signatures.length < safe.threshold) return { why: 'too-few', have: signatures.length, need: safe.threshold };
  if (!(await holds(rpc, safe.address, pays))) return { why: 'not-enough' };
  return {
    safe,
    hash: safeTxHash(rpc.chain.chainId, safe.address, tx),
    signatures,
    to: safe.address,
    value: 0n,
    data: encodeExecTransaction(tx, joinSignatures(signatures)),
  };
}

export type SafeExecRefusal =
  | { why: 'payment-fails' }
  /** `code` is Safe's own (GS026 and the like), when it gave one. */
  | { why: 'refused'; code: string | null };

/** What a node's words refusing the sending say, at the estimate or at the dry run; null when they are no revert,
 *  but the network's own trouble. Before 1.5.0 a payment that fails is GS013. 1.5.0 passes on what the payment
 *  reverted with, so there a revert with no code of Safe's is the payment's, unless a guard may have said no. */
export function safeRefusal(safe: Pick<SafeState, 'version' | 'guard'>, words: string): SafeExecRefusal | null {
  if (!/revert/i.test(words)) return null;
  const code = /\bGS\d{3}\b/.exec(words)?.[0] ?? null;
  const fails = code === 'GS013' || (!code && safe.version === '1.5.0' && !safe.guard);
  return fails ? { why: 'payment-fails' } : { why: 'refused', code };
}

/** Run the call as it will be sent, with the gas it will be sent with, and read
 *  what it gives back: with safeTxGas above zero a payment can fail while the
 *  transaction succeeds, using up the number and paying nobody. Null: it pays. */
export async function trySafeExec(
  rpc: EvmRpcClient,
  from: string,
  call: SafeCall & Pick<SafeExec, 'safe'>,
  gas: bigint,
): Promise<SafeExecRefusal | null> {
  const request = {
    from,
    to: call.to,
    value: toQuantity(call.value),
    gas: toQuantity(gas),
    data: toHexData(call.data),
  };
  try {
    return decodeBool(await rpc.call<string>('eth_call', [request, 'latest'])) ? null : { why: 'payment-fails' };
  } catch (err) {
    if (!(err instanceof EvmRpcError)) throw err;
    return safeRefusal(call.safe, err.message) ?? { why: 'refused', code: null };
  }
}

export type SafeExecOutcome =
  | { kind: 'pending' }
  /** The Safe carried it out. */
  | { kind: 'done' }
  /** Sent, but the payment failed: the number is used and nobody was paid. */
  | { kind: 'payment-failed' }
  /** The sending itself failed. With the number used, someone else got there
   *  first, and may well have paid it: look before paying again. */
  | { kind: 'reverted'; numberUsed: boolean }
  /** Mined, with no word from the Safe about this payment. */
  | { kind: 'unclear' };

/** How a sent execTransaction ended, from the Safe's own event for this hash:
 *  the receipt's status alone does not say the payment was made. */
export async function safeExecOutcome(
  rpc: EvmRpcClient,
  txid: string,
  safe: string,
  tx: SafeTx,
): Promise<SafeExecOutcome> {
  const receipt = await receiptOf(rpc, txid);
  if (!receipt) return { kind: 'pending' };
  if (receipt.status !== '0x1') {
    const now = decodeUint256(await rpc.call<string>('eth_call', ethCall(safe, abiCall('nonce()')).params));
    return { kind: 'reverted', numberUsed: now > tx.nonce };
  }
  const hash = safeTxHash(rpc.chain.chainId, safe, tx);
  for (const log of receipt.logs) {
    if (!isSameEvmAddress(log.address, safe)) continue;
    // 1.3.0 puts the hash in the data, later versions index it.
    if ((log.topics[1] ?? log.data.slice(0, 66)).toLowerCase() !== hash) continue;
    if (log.topics[0] === EXECUTION_SUCCESS) return { kind: 'done' };
    if (log.topics[0] === EXECUTION_FAILURE) return { kind: 'payment-failed' };
  }
  return { kind: 'unclear' };
}

/** What a node says of a sent execTransaction it has no receipt for, asked in
 *  one request so that one node answers it all. 'number-used': the Safe's
 *  number went to another transaction. 'no-trace': the number is free and the
 *  node does not know the hash at all. Null: it has a receipt after all, holds
 *  the transaction, or did not say. */
export async function safeExecLost(
  rpc: EvmRpcClient,
  txid: string,
  safe: string,
  tx: SafeTx,
): Promise<'number-used' | 'no-trace' | null> {
  const [receipt, known, nonce] = await rpc.batch([
    { method: 'eth_getTransactionReceipt', params: [txid] },
    { method: 'eth_getTransactionByHash', params: [txid] },
    ethCall(safe, abiCall('nonce()')),
  ]);
  if (!receipt.ok || !known.ok || !nonce.ok || receipt.result) return null;
  if (decodeUint256(nonce.result as string) > tx.nonce) return 'number-used';
  return known.result ? null : 'no-trace';
}
