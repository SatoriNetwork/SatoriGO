// Safe (safe.global) shared wallets: the contracts Safe deployed, the hash its
// owners sign, their signatures, the calls this wallet makes to it, and what a
// waiting transaction does in words the person can check.
//
// The hash is worked out here, from the same fields the screen shows. Nothing a
// server says is signed: a transaction from Safe's service or from a pasted
// message is only its fields, and these functions decide what they mean.
//
// We deploy nothing: a new Safe comes from Safe's own factory, sent by the
// person. Addresses are from safe-global/safe-deployments, and the code at each
// was read on every chain listed (2026-12-22).

import * as secp256k1 from '@noble/secp256k1';
import { keccak_256 } from '@noble/hashes/sha3';
import { sha256 } from '@noble/hashes/sha256';
import { hmac } from '@noble/hashes/hmac';
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from '@noble/hashes/utils';
import { decodeErc20Calldata, encodeTransfer, selector } from './erc20';
import { isSameEvmAddress, publicKeyToEvmAddress, toChecksumAddress } from './keys';
import { signTypedData, typedDataDigest, parseTypedData, type TypedData } from './typedData';

secp256k1.etc.hmacSha256Sync = (key: Uint8Array, ...msgs: Uint8Array[]): Uint8Array =>
  hmac(sha256, key, concatBytes(...msgs));

export const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

export type SafeVersion = '1.3.0' | '1.4.1' | '1.5.0';

/** The wallet's chains Safe is on: its short name in Safe's service and whether
 *  new Safes there use the L2 singleton (which logs what Safe's indexer reads).
 *  Epix has no Safe contracts. */
export const SAFE_CHAINS: Readonly<Record<string, { service: string; l2: boolean }>> = Object.freeze({
  base: { service: 'base', l2: true },
  ethereum: { service: 'eth', l2: false },
  bsc: { service: 'bnb', l2: true },
  avalanche: { service: 'avax', l2: true },
  robinhood: { service: 'robinhood', l2: true },
});

/** What a new Safe is made of: 1.5.0, the version Safe's own chain config names
 *  as recommended on all five chains. */
export const SAFE_NEW = Object.freeze({
  version: '1.5.0' as SafeVersion,
  factory: '0x14F2982D601c9458F93bd70B218933A6f8165e7b',
  singletonL1: '0xFf51A5898e281Db6DfC7855790607438dF2ca44b',
  singletonL2: '0xEdd160fEBBD92E350D4D398fb636302fccd67C7e',
  fallbackHandler: '0x3EfCBb83A4A7AfcB4F68D501E2c2203a38be77f4',
});

/** The singletons this wallet signs for (lower case), Safe and SafeL2 of each. */
const SINGLETONS: Readonly<Record<string, SafeVersion>> = Object.freeze({
  '0xd9db270c1b5e3bd161e8c8503c55ceabee709552': '1.3.0',
  '0x3e5c63644e683549055b9be8653de26e0b4cd36e': '1.3.0',
  '0x69f4d1788e39c87893c980c06edf4b7f686e2938': '1.3.0',
  '0xfb1bffc9d739b8d520daf37df666da4c687191ea': '1.3.0',
  '0x41675c099f32341bf84bfc5382af534df5c7461a': '1.4.1',
  '0x29fcb43b46531bca003ddc8fcb67ffe91900c762': '1.4.1',
  '0xff51a5898e281db6dfc7855790607438df2ca44b': '1.5.0',
  '0xedd160febbd92e350d4d398fb636302fccd67c7e': '1.5.0',
});

/** keccak256 of the runtime code of each Safe proxy factory's proxy (1.0.0 and
 *  1.1.1 too: an old Safe upgraded to a newer singleton keeps its proxy). A
 *  contract with other code at an address is not a Safe, whatever it answers. */
export const SAFE_PROXY_CODE_HASHES: ReadonlySet<string> = new Set([
  '0xf8fffcb9b9c73fbc4ffb6dc52f0001fa998951e0d4177894b1b899f7732b6eaf',
  '0xaea7d4252f6245f301e540cfbee27d3a88de543af8e49c5c62405d5499fab7e5',
  '0xb89c1b3bdf2cf8827818646bce9a8f6e372885f8c55e5c07acbd307cb133b000',
  '0xd7d408ebcd99b2b70be43e20253d6d92a8ea8fab29bd3be7f55b10032331fb4c',
  '0x4e381985ca68b3e5d27b4425fa581c19cf33146d3f887a3cfca96f55528ea46f',
]);

/** Safe's own fallback handlers (lower case). Another one can answer "yes, the
 *  Safe signed this" on its own, which tokens such as USDC accept. */
const FALLBACK_HANDLERS: ReadonlySet<string> = new Set([
  '0xf48f2b2d2a534e402487b3ee7c18c33aec0fe5e4',
  '0x017062a1de2fe6b99be3d9d37841fed19f573804',
  '0xfd0732dc9e303f09fcef3a7388ad10a83459ec99',
  '0x3efcbb83a4a7afcb4f68d501e2c2203a38be77f4',
  '0x2f55e8b20d0b9fefa187aa7d00b6cbe563605bf5', // ExtensibleFallbackHandler 1.4.1
  '0x85a8ca358d388530ad0fb95d0cb89dd44fc242c3', // ExtensibleFallbackHandler 1.5.0
]);

export function safeVersionOfSingleton(singleton: string): SafeVersion | null {
  return SINGLETONS[singleton.toLowerCase()] ?? null;
}

export function isSafeFallbackHandler(handler: string): boolean {
  return handler === ZERO_ADDRESS || FALLBACK_HANDLERS.has(handler.toLowerCase());
}

/** The ten fields an owner signs. */
export interface SafeTx {
  to: string;
  value: bigint;
  /** 0x hex. */
  data: string;
  /** 0 is a call, 1 a delegatecall (the other contract's code, run as the Safe). */
  operation: 0 | 1;
  safeTxGas: bigint;
  baseGas: bigint;
  gasPrice: bigint;
  gasToken: string;
  refundReceiver: string;
  nonce: bigint;
}

function plain(to: string, value: bigint, data: string, nonce: bigint): SafeTx {
  return {
    to,
    value,
    data,
    operation: 0,
    safeTxGas: 0n,
    baseGas: 0n,
    gasPrice: 0n,
    gasToken: ZERO_ADDRESS,
    refundReceiver: ZERO_ADDRESS,
    nonce,
  };
}

/** Send the chain's coin from the Safe. */
export function safePayment(to: string, amount: bigint, nonce: bigint): SafeTx {
  return plain(toChecksumAddress(to), amount, '0x', nonce);
}

/** Send a token from the Safe. */
export function safeTokenPayment(token: string, to: string, amount: bigint, nonce: bigint): SafeTx {
  return plain(toChecksumAddress(token), 0n, `0x${bytesToHex(encodeTransfer(to, amount))}`, nonce);
}

/** A rejection: a transaction that does nothing but use up number `nonce`, as
 *  Safe's own app rejects one. */
export function safeRejection(safe: string, nonce: bigint): SafeTx {
  return plain(toChecksumAddress(safe), 0n, '0x', nonce);
}

// ---------------------------------------------------------------------------
// The hash and the signatures
// ---------------------------------------------------------------------------

/** The EIP-712 form of a Safe transaction, the same for 1.3.0 and later. */
export function safeTxTypedData(chainId: number, safe: string, tx: SafeTx): TypedData {
  return parseTypedData({
    types: {
      EIP712Domain: [
        { name: 'chainId', type: 'uint256' },
        { name: 'verifyingContract', type: 'address' },
      ],
      SafeTx: [
        { name: 'to', type: 'address' },
        { name: 'value', type: 'uint256' },
        { name: 'data', type: 'bytes' },
        { name: 'operation', type: 'uint8' },
        { name: 'safeTxGas', type: 'uint256' },
        { name: 'baseGas', type: 'uint256' },
        { name: 'gasPrice', type: 'uint256' },
        { name: 'gasToken', type: 'address' },
        { name: 'refundReceiver', type: 'address' },
        { name: 'nonce', type: 'uint256' },
      ],
    },
    primaryType: 'SafeTx',
    domain: { chainId, verifyingContract: safe },
    message: { ...tx },
  });
}

export function safeTxHash(chainId: number, safe: string, tx: SafeTx): string {
  return `0x${bytesToHex(typedDataDigest(safeTxTypedData(chainId, safe, tx)))}`;
}

/** One owner's signature: r, s, v (27 or 28). */
export function signSafeTx(chainId: number, safe: string, tx: SafeTx, privateKey: Uint8Array): string {
  return signTypedData(safeTxTypedData(chainId, safe, tx), privateKey);
}

/** The address that made a 65-byte signature of `hash`, or null. Both forms
 *  an owner's key can give: over the hash itself (v 27/28), and the way
 *  eth_sign does it (v 31/32). Contract signatures (v 0) are not checked here. */
export function recoverSafeSigner(hash: string, signature: string): string | null {
  if (!/^0x[0-9a-fA-F]{130}$/.test(signature)) return null;
  const bytes = hexToBytes(signature.slice(2));
  let v = bytes[64];
  let digest = hexToBytes(hash.slice(2));
  if (v > 30) {
    v -= 4;
    digest = keccak_256(concatBytes(utf8ToBytes('\x19Ethereum Signed Message:\n32'), digest));
  }
  if (v !== 27 && v !== 28) return null;
  try {
    const point = secp256k1.Signature.fromCompact(bytes.subarray(0, 64))
      .addRecoveryBit(v - 27)
      .recoverPublicKey(digest);
    return publicKeyToEvmAddress(point.toRawBytes(true));
  } catch {
    return null;
  }
}

export interface SafeSignature {
  owner: string;
  signature: string;
}

/** Of signatures from anywhere (Safe's service, a pasted message), those an
 *  owner made of this very hash, one per owner, and how many are no owner's.
 *  Whose each is is worked out once: that is the slow part. */
export function judgeSignatures(hash: string, candidates: readonly string[], owners: readonly string[]): { signed: SafeSignature[]; strangers: number } {
  const found = new Map<string, SafeSignature>();
  let strangers = 0;
  for (const signature of candidates) {
    const signer = recoverSafeSigner(hash, signature);
    const owner = signer && owners.find((o) => isSameEvmAddress(o, signer));
    if (!owner) strangers++;
    else if (!found.has(owner)) found.set(owner, { owner, signature });
  }
  return { signed: [...found.values()], strangers };
}

export function verifiedSignatures(hash: string, candidates: readonly string[], owners: readonly string[]): SafeSignature[] {
  return judgeSignatures(hash, candidates, owners).signed;
}

/** The "signature" of an owner who approved the hash on chain, or who sends the
 *  transaction: the owner's address, and v 1. */
export function approvedSignature(owner: string): string {
  return `0x${'0'.repeat(24)}${owner.slice(2).toLowerCase()}${'0'.repeat(64)}01`;
}

/** execTransaction's `signatures`: end to end, by ascending owner address. */
export function joinSignatures(signatures: readonly SafeSignature[]): Uint8Array {
  const sorted = [...signatures].sort((a, b) => (BigInt(a.owner) < BigInt(b.owner) ? -1 : 1));
  for (let i = 1; i < sorted.length; i++) {
    if (isSameEvmAddress(sorted[i].owner, sorted[i - 1].owner)) throw new Error('safe: one owner signed twice');
  }
  return concatBytes(...sorted.map((s) => hexToBytes(s.signature.slice(2))));
}

// ---------------------------------------------------------------------------
// Calldata
// ---------------------------------------------------------------------------

export type AbiArg = { uint: bigint | number } | { address: string } | { bytes: Uint8Array } | { addresses: readonly string[] };

function word(n: bigint): Uint8Array {
  const out = new Uint8Array(32);
  let v = n;
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

/** A call's selector and its ABI-encoded arguments, for the few types Safe's
 *  functions take. */
export function abiCall(signature: string, args: readonly AbiArg[] = []): Uint8Array {
  const head: Uint8Array[] = [];
  const tail: Uint8Array[] = [];
  let tailBytes = 0;
  const dynamic = (part: Uint8Array) => {
    head.push(word(BigInt(args.length * 32 + tailBytes)));
    tail.push(part);
    tailBytes += part.length;
  };
  for (const arg of args) {
    if ('uint' in arg) head.push(word(BigInt(arg.uint)));
    else if ('address' in arg) head.push(word(BigInt(toChecksumAddress(arg.address))));
    else if ('bytes' in arg) {
      const padded = new Uint8Array(Math.ceil(arg.bytes.length / 32) * 32);
      padded.set(arg.bytes);
      dynamic(concatBytes(word(BigInt(arg.bytes.length)), padded));
    } else {
      dynamic(concatBytes(word(BigInt(arg.addresses.length)), ...arg.addresses.map((a) => word(BigInt(toChecksumAddress(a))))));
    }
  }
  return concatBytes(hexToBytes(selector(signature).slice(2)), ...head, ...tail);
}

/** The data a new Safe is set up with: owners and how many must sign, Safe's
 *  own fallback handler, no module, no payment to anyone. */
export function encodeSetup(owners: readonly string[], threshold: number, fallbackHandler: string): Uint8Array {
  return abiCall('setup(address[],uint256,address,bytes,address,address,uint256,address)', [
    { addresses: owners },
    { uint: threshold },
    { address: ZERO_ADDRESS },
    { bytes: new Uint8Array() },
    { address: fallbackHandler },
    { address: ZERO_ADDRESS },
    { uint: 0 },
    { address: ZERO_ADDRESS },
  ]);
}

export function encodeCreateProxyWithNonce(singleton: string, initializer: Uint8Array, saltNonce: bigint): Uint8Array {
  return abiCall('createProxyWithNonce(address,bytes,uint256)', [
    { address: singleton },
    { bytes: initializer },
    { uint: saltNonce },
  ]);
}

export function encodeExecTransaction(tx: SafeTx, signatures: Uint8Array): Uint8Array {
  return abiCall('execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes)', [
    { address: tx.to },
    { uint: tx.value },
    { bytes: hexToBytes(tx.data.slice(2)) },
    { uint: tx.operation },
    { uint: tx.safeTxGas },
    { uint: tx.baseGas },
    { uint: tx.gasPrice },
    { address: tx.gasToken },
    { address: tx.refundReceiver },
    { bytes: signatures },
  ]);
}

// ---------------------------------------------------------------------------
// What a transaction does
// ---------------------------------------------------------------------------

export type SafeSettingsAction =
  | 'addOwner'
  | 'removeOwner'
  | 'swapOwner'
  | 'changeThreshold'
  | 'enableModule'
  | 'disableModule'
  | 'setGuard'
  | 'setModuleGuard'
  | 'setFallbackHandler'
  | 'upgrade';

/** What a transaction does. Only the first three can be signed here; the rest
 *  are named so the person knows what someone else is asking the Safe to do. */
export type SafeTxMeaning =
  | { kind: 'coin'; to: string; amount: bigint }
  | { kind: 'token'; token: string; to: string; amount: bigint }
  | { kind: 'cancel' }
  | { kind: 'unsupported'; why: 'delegatecall'; to: string; batch: boolean }
  | { kind: 'unsupported'; why: 'refund'; refundTo: string | null; refundToken: string | null }
  | { kind: 'unsupported'; why: 'settings'; action: SafeSettingsAction | null }
  | { kind: 'unsupported'; why: 'approve'; token: string; spender: string; amount: bigint; unlimited: boolean }
  | { kind: 'unsupported'; why: 'call'; to: string; value: bigint };

const SETTINGS_CALLS: ReadonlyMap<string, SafeSettingsAction> = new Map(
  (
    [
      ['addOwnerWithThreshold(address,uint256)', 'addOwner'],
      ['removeOwner(address,address,uint256)', 'removeOwner'],
      ['swapOwner(address,address,address)', 'swapOwner'],
      ['changeThreshold(uint256)', 'changeThreshold'],
      ['enableModule(address)', 'enableModule'],
      ['disableModule(address,address)', 'disableModule'],
      ['setGuard(address)', 'setGuard'],
      ['setModuleGuard(address)', 'setModuleGuard'],
      ['setFallbackHandler(address)', 'setFallbackHandler'],
      ['changeMasterCopy(address)', 'upgrade'],
    ] as const
  ).map(([signature, action]) => [selector(signature), action]),
);

export function describeSafeTx(safe: string, tx: SafeTx): SafeTxMeaning {
  const data = tx.data.toLowerCase();
  if (tx.operation !== 0) {
    return { kind: 'unsupported', why: 'delegatecall', to: tx.to, batch: data.startsWith(selector('multiSend(bytes)')) };
  }
  // A price above zero makes the Safe pay whoever is named for sending it: an
  // amount the signers never see as a payment.
  if (tx.gasPrice !== 0n) {
    return {
      kind: 'unsupported',
      why: 'refund',
      refundTo: tx.refundReceiver === ZERO_ADDRESS ? null : toChecksumAddress(tx.refundReceiver),
      refundToken: tx.gasToken === ZERO_ADDRESS ? null : toChecksumAddress(tx.gasToken),
    };
  }
  if (isSameEvmAddress(tx.to, safe)) {
    if (data !== '0x') return { kind: 'unsupported', why: 'settings', action: SETTINGS_CALLS.get(data.slice(0, 10)) ?? null };
    if (tx.value === 0n) return { kind: 'cancel' };
  }
  if (data === '0x') return { kind: 'coin', to: toChecksumAddress(tx.to), amount: tx.value };
  const other: SafeTxMeaning = { kind: 'unsupported', why: 'call', to: toChecksumAddress(tx.to), value: tx.value };
  if (tx.value !== 0n) return other;
  let call: ReturnType<typeof decodeErc20Calldata>;
  try {
    call = decodeErc20Calldata(hexToBytes(data.slice(2)));
  } catch {
    return other;
  }
  if (!call) return other;
  const token = toChecksumAddress(tx.to);
  if (call.kind === 'transfer') return { kind: 'token', token, to: call.to, amount: call.amount };
  return {
    kind: 'unsupported',
    why: 'approve',
    token,
    spender: call.spender,
    amount: call.amount,
    unlimited: call.unlimited,
  };
}
