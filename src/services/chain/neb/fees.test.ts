import { describe, expect, it } from 'vitest';
import {
  NEB_BASE_PER_COIN,
  NEB_COINBASE_MATURITY,
  NEB_DUST,
  NEB_MAX_FEE,
  NEB_MAX_INPUTS,
  NEB_MIN_FEE_PER_BYTE,
  NEB_MIN_OUTPUT,
  NEB_WALLET_FEE,
  NebFeeError,
  assertNebFeeSane,
  formatNeb,
  nebFeeForSize,
  parseNeb,
} from './fees';
import { nebPaymentSize } from './tx';

describe('NEB fee', () => {
  it('constants match the design', () => {
    expect(NEB_BASE_PER_COIN).toBe(100_000_000n);
    expect(NEB_WALLET_FEE).toBe(10_000n);
    expect(NEB_MIN_FEE_PER_BYTE).toBe(1n);
    expect(NEB_MIN_OUTPUT).toBe(522n);
    expect(NEB_DUST).toBe(1_000n);
    expect(NEB_MAX_FEE).toBe(1_000_000n);
    expect(NEB_COINBASE_MATURITY).toBe(100);
    expect(NEB_MAX_INPUTS).toBe(255);
  });

  it('is max(10_000, bytes): 9,999 / 10,000 / 10,001 bytes', () => {
    expect(nebFeeForSize(9_999)).toBe(10_000n);
    expect(nebFeeForSize(10_000)).toBe(10_000n);
    expect(nebFeeForSize(10_001)).toBe(10_001n);
    expect(nebFeeForSize(177)).toBe(10_000n);
    expect(nebFeeForSize(33_961)).toBe(33_961n);
  });

  it('the largest payment (255 in, 2 out) stays far below the cap', () => {
    expect(nebFeeForSize(nebPaymentSize(255, 2)) < NEB_MAX_FEE).toBe(true);
  });

  it('refuses nonsense sizes', () => {
    expect(() => nebFeeForSize(0)).toThrow(NebFeeError);
    expect(() => nebFeeForSize(-1)).toThrow(NebFeeError);
    expect(() => nebFeeForSize(1.5)).toThrow(NebFeeError);
  });
});

describe('assertNebFeeSane', () => {
  const code = (fn: () => void) => {
    try {
      fn();
      return null;
    } catch (err) {
      expect(err).toBeInstanceOf(NebFeeError);
      return (err as NebFeeError).code;
    }
  };
  it('accepts the cap exactly and refuses one above', () => {
    expect(code(() => assertNebFeeSane(NEB_MAX_FEE, 218))).toBeNull();
    expect(code(() => assertNebFeeSane(NEB_MAX_FEE + 1n, 218))).toBe('fee-cap');
  });
  it('refuses below 1 per byte', () => {
    expect(code(() => assertNebFeeSane(10_001n, 10_001))).toBeNull();
    expect(code(() => assertNebFeeSane(10_000n, 10_001))).toBe('below-relay');
  });
  it('refuses a number fee', () => {
    expect(code(() => assertNebFeeSane(10_000 as unknown as bigint, 218))).toBe('invalid');
  });
  it('messages carry no em dash', () => {
    try {
      assertNebFeeSane(2_000_000n, 218);
    } catch (err) {
      expect((err as Error).message).toContain('0.02 NEB');
      expect((err as Error).message).not.toMatch(/—/);
    }
  });
});

describe('NEB text', () => {
  it('formats exactly', () => {
    expect(formatNeb(150_000_000n)).toBe('1.5');
    expect(formatNeb(1n)).toBe('0.00000001');
    expect(formatNeb(10_000n)).toBe('0.0001');
    expect(formatNeb(0n)).toBe('0');
    expect(formatNeb(18_000_000_123_456_789n)).toBe('180000001.23456789');
  });

  it('parses exactly and refuses bad text', () => {
    expect(parseNeb('1.5')).toBe(150_000_000n);
    expect(parseNeb('0.00000001')).toBe(1n);
    expect(parseNeb(' 0.0001 ')).toBe(10_000n);
    expect(parseNeb('180000001.23456789')).toBe(18_000_000_123_456_789n);
    expect(() => parseNeb('0.000000001')).toThrow(/at most 8/);
    expect(() => parseNeb('-1')).toThrow();
    expect(() => parseNeb('1e8')).toThrow();
    expect(() => parseNeb('abc')).toThrow();
    expect(() => parseNeb('')).toThrow();
    expect(() => parseNeb('1,5')).toThrow();
    expect(() => parseNeb('184467440737.09551616')).toThrow(/more NEB/);
    expect(parseNeb('184467440737.09551615')).toBe((1n << 64n) - 1n);
  });
});
