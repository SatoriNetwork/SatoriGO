import { describe, expect, it } from 'vitest';
import { bech32, bech32m } from '@scure/base';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { NebAddressError, decodeNebAddress, encodeNebAddress, isValidNebAddress, nebAddressOfLockHex } from './address';

function codeOf(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (err) {
    expect(err).toBeInstanceOf(NebAddressError);
    return (err as NebAddressError).code;
  }
}

// The author's vectors/pq-locks.txt (lock data hex -> type 3 address).
const TYPE3 = [
  ['daa42dbb909a7606c50ce6f11986a961ef9264c999c6c037791f359bc58580db', 'neb1q0d2gtdmjzd8vpk9pnn0zxvx49s7lynyexvudsph0y0ntx79skqdkpkl0vk'],
  ['8cd7665297e045e7605bbbab8fee891eff102c03647c74dfc21d935fb104cbc4', 'neb1qwxdwejjjlsytemqtwa6hrlw3y007ypvqdj8caxlcgwexha3qn9ugah0jq6'],
  ['61fe5bcd3821b9b8c3fb5bdba25a60fb97cc997444646b104d7c4b0cee719fcc', 'neb1qdsluk7d8qsmnwxrlddahgj6vrae0nyew3zxg6csf47ykr8wwx0ucg4ntsx'],
] as const;
const T1_LOCK = 'f496567d2c1ac9c5da605992210eb6785e1e2476110bf78ea1cc58c55eef196b';
const T1_ADDR = 'neb17jt9vlfvrtyutknqtxfzzr4k0p0pufrkzy9l0r4pe3vv2hh0r94szgtx22';

describe('NEB address vectors', () => {
  for (const [lock, addr] of TYPE3) {
    it(`type 3 ${addr.slice(0, 14)}`, () => {
      expect(encodeNebAddress(hexToBytes(lock), 3)).toBe(addr);
      expect(addr).toHaveLength(63);
      const d = decodeNebAddress(addr);
      expect(d.lockType).toBe(3);
      expect(bytesToHex(d.lockData)).toBe(lock);
      expect(nebAddressOfLockHex(lock, 3)).toBe(addr);
    });
  }

  it('type 1 example', () => {
    expect(encodeNebAddress(hexToBytes(T1_LOCK))).toBe(T1_ADDR);
    expect(encodeNebAddress(hexToBytes(T1_LOCK), 1)).toBe(T1_ADDR);
    expect(T1_ADDR).toHaveLength(62);
    const d = decodeNebAddress(T1_ADDR);
    expect(d.lockType).toBe(1);
    expect(bytesToHex(d.lockData)).toBe(T1_LOCK);
    expect(nebAddressOfLockHex(T1_LOCK, 1)).toBe(T1_ADDR);
    expect(nebAddressOfLockHex(T1_LOCK.toUpperCase(), 1)).toBe(T1_ADDR);
  });

  it('accepts all upper case and trims whitespace', () => {
    expect(bytesToHex(decodeNebAddress(T1_ADDR.toUpperCase()).lockData)).toBe(T1_LOCK);
    expect(bytesToHex(decodeNebAddress(`  ${T1_ADDR}\n`).lockData)).toBe(T1_LOCK);
    expect(isValidNebAddress(T1_ADDR)).toBe(true);
  });

  it('multisig and unknown lock types have no address', () => {
    expect(nebAddressOfLockHex(T1_LOCK, 2)).toBeNull();
    expect(nebAddressOfLockHex(T1_LOCK, 0)).toBeNull();
    expect(nebAddressOfLockHex(T1_LOCK, 4)).toBeNull();
    expect(nebAddressOfLockHex('abcd', 1)).toBeNull();
    expect(nebAddressOfLockHex('z'.repeat(64), 1)).toBeNull();
  });

  it('encode refuses wrong lengths and lock types', () => {
    expect(() => encodeNebAddress(new Uint8Array(31))).toThrow(NebAddressError);
    expect(() => encodeNebAddress(new Uint8Array(32), 2 as unknown as 1)).toThrow(NebAddressError);
  });
});

describe('NEB address refusals', () => {
  const lock = hexToBytes(T1_LOCK);

  it('mixed case', () => {
    const mixed = 'NEB1' + T1_ADDR.slice(4);
    expect(codeOf(() => decodeNebAddress(mixed))).toBe('case');
  });

  it('a bech32 (not bech32m) checksum', () => {
    const b32 = bech32.encode('neb', bech32.toWords(lock), 90);
    expect(codeOf(() => decodeNebAddress(b32))).toBe('checksum');
    expect(isValidNebAddress(b32)).toBe(false);
  });

  it('a typo', () => {
    const last = T1_ADDR[T1_ADDR.length - 1];
    const typo = T1_ADDR.slice(0, -1) + (last === 'q' ? 'p' : 'q');
    expect(codeOf(() => decodeNebAddress(typo))).toBe('checksum');
  });

  it('another prefix', () => {
    expect(codeOf(() => decodeNebAddress(bech32m.encode('nec', bech32m.toWords(lock), 90)))).toBe('prefix');
    expect(codeOf(() => decodeNebAddress(bech32m.encode('tneb', bech32m.toWords(lock), 90)))).toBe('prefix');
    expect(codeOf(() => decodeNebAddress('bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4'))).toBe('prefix');
  });

  it('payloads of the wrong length', () => {
    for (const n of [0, 20, 31, 34, 40]) {
      const enc = bech32m.encode('neb', bech32m.toWords(new Uint8Array(n).fill(3)), 90);
      expect(codeOf(() => decodeNebAddress(enc))).toBe('length');
    }
  });

  it('a 33-byte payload whose first byte is not 0x03', () => {
    for (const first of [0, 1, 2, 4, 0xff]) {
      const payload = new Uint8Array(33);
      payload[0] = first;
      payload.set(lock, 1);
      const enc = bech32m.encode('neb', bech32m.toWords(payload), 90);
      expect(codeOf(() => decodeNebAddress(enc))).toBe('format');
    }
  });

  it('characters outside the charset, empty, no separator, too long', () => {
    expect(codeOf(() => decodeNebAddress(T1_ADDR.slice(0, 10) + 'b' + T1_ADDR.slice(11)))).toBe('format');
    expect(codeOf(() => decodeNebAddress(''))).toBe('format');
    expect(codeOf(() => decodeNebAddress('nebqqqq'))).toBe('format');
    expect(codeOf(() => decodeNebAddress('neb1' + 'q'.repeat(100)))).toBe('length');
    expect(codeOf(() => decodeNebAddress(123 as unknown as string))).toBe('format');
  });
});
