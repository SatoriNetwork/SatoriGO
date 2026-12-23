// Safe (shared wallet) encodings, checked against Safe's own deployed
// contracts: every expected value below was read from a Safe 1.5.0 on a local
// fork of Base (getTransactionHash, VERSION and the calldata its ABI takes), and
// the signatures are the published anvil test keys'.

import { describe, expect, it } from 'vitest';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { encodeApprove, encodeTransfer } from './erc20';
import {
  SAFE_NEW,
  ZERO_ADDRESS,
  approvedSignature,
  describeSafeTx,
  isSafeFallbackHandler,
  safeVersionOfSingleton,
  encodeCreateProxyWithNonce,
  encodeExecTransaction,
  encodeSetup,
  joinSignatures,
  judgeSignatures,
  safePayment,
  recoverSafeSigner,
  safeRejection,
  safeTxHash,
  verifiedSignatures,
  type SafeTx,
} from './safe';
import { signSafeTx } from '../../../test/fakeSafe';

const CHAIN = 8453;
const SAFE = '0x117b315296A93b5e8Fd9381964DFd2A18f777362';
const ZERO = '0x0000000000000000000000000000000000000000';
const O1 = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const O2 = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
const O3 = '0x90F79bf6EB2c4f870365E785982E1f101E93b906';
const K1 = hexToBytes('59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d');
const K2 = hexToBytes('5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a');
const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';

const PLAIN = {
  data: '0x',
  operation: 0 as const,
  safeTxGas: 0n,
  baseGas: 0n,
  gasPrice: 0n,
  gasToken: ZERO,
  refundReceiver: ZERO,
};
const V1: SafeTx = { ...PLAIN, to: O1, value: 10n ** 15n, nonce: 0n };
const V1_HASH = '0x9da7f30e5ead1b9e20c80050a81429798c90d43f95096115c770f480e955ff19';
const V1_SIG_O1 =
  '0x1b8188428056af1e940e248fae4e48ca76638b97dc2476158c49612859e9f14163a0851d6e2d8142458e93b67224cb7d48b26002eab25f94f5ef19634e9d152d1b';
// The same key signing the hash the eth_sign way, with v raised by 4 as Safe reads it.
const V1_ETH_SIGN_O1 =
  '0x09c99de1b978be28fed5d7942325101d87f65f75ef1e123f0dad9c2b8af69f30760634371caa5536efe8583418082908b2cfd3b8e1d5bae1e1353c488182c4071f';
const SETUP =
  '0xb63e800d00000000000000000000000000000000000000000000000000000000000001000000000000000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000001800000000000000000000000003efcbb83a4a7afcb4f68d501e2c2203a38be77f4000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000300000000000000000000000070997970c51812dc3a010c7d01b50e0d17dc79c80000000000000000000000003c44cdddb6a900fa2b585dd299e03d12fa4293bc00000000000000000000000090f79bf6eb2c4f870365e785982e1f101e93b9060000000000000000000000000000000000000000000000000000000000000000';
const EXEC =
  '0x6a761202000000000000000000000000833589fcd6edb6e08f4c7c32d4f71b54bda029130000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000014000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000001c00000000000000000000000000000000000000000000000000000000000000044a9059cbb00000000000000000000000070997970c51812dc3a010c7d01b50e0d17dc79c8000000000000000000000000000000000000000000000000000000000016e360000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000003aabbcc0000000000000000000000000000000000000000000000000000000000';
const CREATE =
  '0x1688f0b9000000000000000000000000edd160febbd92e350d4d398fb636302fccd67c7e0000000000000000000000000000000000000000000000000000000000000060000000000000000000000000000000000000000000000000000000000000006f00000000000000000000000000000000000000000000000000000000000000020102000000000000000000000000000000000000000000000000000000000000';

const hex = (b: Uint8Array) => `0x${bytesToHex(b)}`;

describe('the Safe transaction hash', () => {
  it('is the one the Safe contract works out', () => {
    expect(safeTxHash(CHAIN, SAFE, V1)).toBe(V1_HASH);
    expect(
      safeTxHash(CHAIN, SAFE, { ...PLAIN, to: USDC, value: 0n, data: hex(encodeTransfer(O1, 1_500_000n)), nonce: 7n }),
    ).toBe('0x418dada0005b717dc13b103aeb448d7c320adf63cca91e2be7ad294e5930f3db');
    expect(
      safeTxHash(CHAIN, SAFE, {
        to: O2,
        value: 5n,
        data: '0x1234',
        operation: 1,
        safeTxGas: 100000n,
        baseGas: 21000n,
        gasPrice: 1000000000n,
        gasToken: USDC,
        refundReceiver: O3,
        nonce: 3n,
      }),
    ).toBe('0xcc023a02a8faaaba9cdac9894634d3f661b6beb6834042bdff45943e34ab0efe');
  });

  it('changes with the chain, the Safe and the number', () => {
    expect(safeTxHash(1, SAFE, V1)).not.toBe(V1_HASH);
    expect(safeTxHash(CHAIN, O1, V1)).not.toBe(V1_HASH);
    expect(safeTxHash(CHAIN, SAFE, { ...V1, nonce: 1n })).not.toBe(V1_HASH);
  });
});

describe('signatures', () => {
  it('signs as the reference signer does, and reads both forms back', () => {
    expect(signSafeTx(CHAIN, SAFE, V1, K1)).toBe(V1_SIG_O1);
    expect(recoverSafeSigner(V1_HASH, V1_SIG_O1)).toBe(O1);
    expect(recoverSafeSigner(V1_HASH, V1_ETH_SIGN_O1)).toBe(O1);
  });

  it('keeps only the signatures of owners, one each, whatever order they come in', () => {
    const stranger = signSafeTx(CHAIN, SAFE, V1, hexToBytes('11'.repeat(32)));
    const otherPayment = signSafeTx(CHAIN, SAFE, { ...V1, value: 1n }, K2);
    const got = verifiedSignatures(
      V1_HASH,
      [stranger, V1_SIG_O1, 'junk', '0x', otherPayment, V1_ETH_SIGN_O1, signSafeTx(CHAIN, SAFE, V1, K2)],
      [O1, O2, O3],
    );
    expect(got.map((s) => s.owner).sort()).toEqual([O2, O1].sort());
  });

  it("does not count an owner's second signature among those that are no owner's", () => {
    const stranger = signSafeTx(CHAIN, SAFE, V1, hexToBytes('11'.repeat(32)));
    expect(judgeSignatures(V1_HASH, [V1_SIG_O1, V1_ETH_SIGN_O1, stranger], [O1, O2, O3])).toEqual({
      signed: [{ owner: O1, signature: V1_SIG_O1 }],
      strangers: 1,
    });
  });

  it('joins them in the order of the owners addresses, which the contract demands', () => {
    const one = { owner: O1, signature: V1_SIG_O1 };
    const two = { owner: O2, signature: signSafeTx(CHAIN, SAFE, V1, K2) };
    const joined = `${two.signature}${one.signature.slice(2)}`;
    expect(hex(joinSignatures([one, two]))).toBe(joined);
    expect(hex(joinSignatures([two, one]))).toBe(joined);
    expect(() => joinSignatures([one, one])).toThrow();
  });

  it("writes an owner's own approval as the contract reads it", () => {
    expect(approvedSignature(O1)).toBe(`0x${'0'.repeat(24)}${O1.slice(2).toLowerCase()}${'0'.repeat(64)}01`);
  });
});

describe('calldata', () => {
  it('matches the contract ABI', () => {
    // Built from SAFE_NEW, so an address changed there does not go unseen.
    expect(hex(encodeSetup([O1, O2, O3], 2, SAFE_NEW.fallbackHandler))).toBe(SETUP);
    expect(
      hex(
        encodeExecTransaction(
          { ...PLAIN, to: USDC, value: 0n, data: hex(encodeTransfer(O1, 1_500_000n)), nonce: 0n },
          hexToBytes('aabbcc'),
        ),
      ),
    ).toBe(EXEC);
    expect(hex(encodeCreateProxyWithNonce(SAFE_NEW.singletonL2, hexToBytes('0102'), 111n))).toBe(CREATE);
  });
});

describe("Safe's own contracts", () => {
  it('are what a new Safe is made of', () => {
    expect(safeVersionOfSingleton(SAFE_NEW.singletonL1)).toBe(SAFE_NEW.version);
    expect(safeVersionOfSingleton(SAFE_NEW.singletonL2)).toBe(SAFE_NEW.version);
    expect(isSafeFallbackHandler(SAFE_NEW.fallbackHandler)).toBe(true);
  });

  it('are told from any other', () => {
    expect(safeVersionOfSingleton(USDC)).toBe(null);
    expect(safeVersionOfSingleton(ZERO_ADDRESS)).toBe(null);
    expect(isSafeFallbackHandler(USDC)).toBe(false);
    // No handler at all answers nothing on the Safe's behalf.
    expect(isSafeFallbackHandler(ZERO_ADDRESS)).toBe(true);
  });
});

describe('what a waiting transaction does', () => {
  const d = (tx: Partial<SafeTx>) => describeSafeTx(SAFE, { ...PLAIN, to: O1, value: 0n, nonce: 0n, ...tx });
  const call = (sig: string) => `0x${sig}${'0'.repeat(64)}`;

  it('reads a payment of the coin and of a token', () => {
    expect(d({ value: 5n })).toEqual({ kind: 'coin', to: O1, amount: 5n });
    expect(d({ to: USDC, data: hex(encodeTransfer(O2, 9n)) })).toEqual({ kind: 'token', token: USDC, to: O2, amount: 9n });
    expect(safePayment(O1, 5n, 3n)).toMatchObject({ to: O1, value: 5n, data: '0x', nonce: 3n, gasPrice: 0n, operation: 0 });
  });

  it('knows a rejection: nothing, to itself', () => {
    expect(safeRejection(SAFE, 4n)).toEqual({ ...PLAIN, to: SAFE, value: 0n, nonce: 4n });
    expect(d({ to: SAFE })).toEqual({ kind: 'cancel' });
    // Coin sent to itself is a payment, not a rejection.
    expect(d({ to: SAFE, value: 5n })).toEqual({ kind: 'coin', to: SAFE, amount: 5n });
  });

  it('will not call a delegatecall signable, whatever it says it is', () => {
    expect(d({ operation: 1, value: 5n })).toMatchObject({ kind: 'unsupported', why: 'delegatecall' });
    expect(d({ to: USDC, data: hex(encodeTransfer(O2, 9n)), operation: 1 })).toMatchObject({ why: 'delegatecall' });
  });

  it('will not call a payment signable when the Safe would pay for its sending', () => {
    expect(d({ value: 5n, gasPrice: 1n, refundReceiver: O3 })).toMatchObject({
      kind: 'unsupported',
      why: 'refund',
      refundTo: O3,
    });
    expect(d({ value: 5n, gasPrice: 1n })).toMatchObject({ why: 'refund', refundTo: null });
    // A gas figure with no price moves nothing.
    expect(d({ value: 5n, safeTxGas: 50000n, baseGas: 100n, refundReceiver: O3 })).toMatchObject({ kind: 'coin' });
  });

  it('names a change of owners, a module, a guard, an allowance and any other call, and signs none', () => {
    expect(d({ to: SAFE, data: call('0d582f13') })).toMatchObject({ why: 'settings', action: 'addOwner' });
    expect(d({ to: SAFE, data: call('610b5925') })).toMatchObject({ why: 'settings', action: 'enableModule' });
    expect(d({ to: SAFE, data: call('e19a9dd9') })).toMatchObject({ why: 'settings', action: 'setGuard' });
    expect(d({ to: SAFE, data: '0xdeadbeef' })).toMatchObject({ why: 'settings', action: null });
    expect(d({ to: USDC, data: hex(encodeApprove(O3, 7n)) })).toMatchObject({
      why: 'approve',
      token: USDC,
      spender: O3,
      amount: 7n,
    });
    expect(d({ to: USDC, data: '0x12345678' })).toMatchObject({ why: 'call' });
    // A transfer that also sends the coin, or with bytes added, is not a plain transfer.
    expect(d({ to: USDC, value: 1n, data: hex(encodeTransfer(O2, 9n)) })).toMatchObject({ why: 'call' });
    expect(d({ to: USDC, data: `${hex(encodeTransfer(O2, 9n))}00` })).toMatchObject({ why: 'call' });
  });
});
