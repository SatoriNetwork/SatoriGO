import { describe, expect, test, vi } from 'vitest';
import { privateKeyToAccount, sign } from 'viem/accounts';
import { checkKey, generateSecret, publicKey, evmAddress, signDigest } from './keys.js';

vi.setConfig({ testTimeout: 60_000 }); // shared box; noble builds tables on first use

const hex = (h) => Uint8Array.from(h.match(/../g), (b) => parseInt(b, 16));
const hexOf = (b) => Buffer.from(b).toString('hex');
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

// Only published values here: the entropy of BIP39's own test vectors, used as secrets.
const PUBLISHED = ['7f'.repeat(32), '80'.repeat(32), '68a79eaca2324873eacc50cb9c6eca8cc68ea5d936f98787c60c7ebc74e6ce7c'];

/** The same key by another library: viem's public key, compressed, and its address. */
function byViem(h) {
  const { publicKey: full, address } = privateKeyToAccount(`0x${h}`);
  const odd = parseInt(full.slice(-1), 16) % 2;
  return { pubkey: `0${2 + odd}${full.slice(4, 68)}`, address };
}

describe('one secret: its public key and Base address', () => {
  test('the secret 1: the curve’s generator and its well known address', () => {
    const one = hex('1'.padStart(64, '0'));
    expect(publicKey(one)).toBe('0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798');
    expect(evmAddress(publicKey(one))).toBe('0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf');
  });
  test('published secrets, and ones made now, as viem makes them', () => {
    for (const h of [...PUBLISHED, ...Array.from({ length: 5 }, () => hexOf(generateSecret()))]) {
      const theirs = byViem(h);
      expect(publicKey(hex(h))).toBe(theirs.pubkey);
      expect(evmAddress(theirs.pubkey)).toBe(theirs.address);
    }
  });
});

describe('keygen', () => {
  test('32 bytes in [1, n), a new one each time', () => {
    const made = new Set();
    for (let i = 0; i < 10; i++) {
      const s = generateSecret();
      expect(s.length).toBe(32);
      const k = BigInt('0x' + hexOf(s));
      expect(k > 0n && k < N).toBe(true);
      expect(checkKey(s)).toBe(s);
      made.add(hexOf(s));
    }
    expect(made.size).toBe(10);
  });
  test('rejects out-of-range keys', () => {
    expect(() => publicKey(new Uint8Array(32))).toThrow(/range/);
    expect(() => checkKey(hex(N.toString(16)))).toThrow(/range/);
    expect(checkKey(hex((N - 1n).toString(16)))).toHaveLength(32);
    expect(() => publicKey(new Uint8Array(31).fill(1))).toThrow(/32 bytes/);
    expect(() => checkKey('11'.repeat(32))).toThrow(/32 bytes/);
  });
});

describe('Base (EVM)', () => {
  test('an uncompressed or malformed public key', () => {
    const { publicKey: full, address } = privateKeyToAccount(`0x${PUBLISHED[0]}`);
    expect(() => evmAddress('02' + '00'.repeat(32))).toThrow();
    expect(() => evmAddress('nope')).toThrow();
    expect(evmAddress(full.slice(2))).toBe(address);
    expect(evmAddress(publicKey(hex(PUBLISHED[0])).toUpperCase())).toBe(address);
  });
  test('signDigest is viem’s sign over the same 32 bytes (RFC 6979, low-S)', async () => {
    const h = PUBLISHED[2];
    const ours = signDigest(hex(h), hex('ab'.repeat(32)));
    const theirs = await sign({ hash: `0x${'ab'.repeat(32)}`, privateKey: `0x${h}` });
    expect(ours).toEqual({ r: theirs.r, s: theirs.s, yParity: theirs.yParity, v: theirs.v });
    expect(() => signDigest(hex(h), new Uint8Array(31))).toThrow(/digest/);
  });
});
