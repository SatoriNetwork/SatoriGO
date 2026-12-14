import { describe, expect, it } from 'vitest';
import { ed25519 } from '@noble/curves/ed25519';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { mnemonicToSeed } from '../keys';
import { decodeNebAddress } from './address';
import {
  NEB_COIN_TYPE,
  NebKeyError,
  nebAccountFromSecret,
  nebPath,
  nebSecretFromMnemonic,
  nebSecretFromSeed,
  nebSecretToHex,
  parseNebSecretHex,
  slip10Ed25519,
  zeroNebAccount,
} from './keys';

const PHRASE = 'test test test test test test test test test test test junk';
const ACCOUNT0 = {
  secret: '839085dfcdf252086922a5dbe65b67705f7c298905e85e8a2e4c626db6f5e451',
  address: 'neb1c08rqkk8lz739r325lq86ua65znxhjewarqv0zmapvcvs5ef0ltqjs33c5',
};
const ACCOUNT1 = {
  secret: '13f6f2246f1ef68c1c8ae8965a78bc9f862b2dab5595776a4cdc401d2acbf444',
  address: 'neb1awrnyc7s5kunlngj333ngd6xq2xmwt5zfgrkarcy97fy9tsr700sw2v2ky',
};

describe('SLIP-0010 Ed25519, test vector 1', () => {
  const seed = hexToBytes('000102030405060708090a0b0c0d0e0f');
  it('m', () => {
    expect(bytesToHex(slip10Ed25519(seed, []))).toBe('2b4be7f19ee27bbf30c667b642d5f4aa69fd169872f8fc3059c08ebae2eb19e7');
  });
  it("m/0'", () => {
    expect(bytesToHex(slip10Ed25519(seed, [0]))).toBe('68e0fe46dfb67e368c75379acec591dad19df3cde26e63b93a8e704f1dade7a3');
  });
  it("m/0'/1'/2'/2'/1000000000' and its public key", () => {
    const k = slip10Ed25519(seed, [0, 1, 2, 2, 1000000000]);
    expect(bytesToHex(k)).toBe('8f94d394a8e8fd6b1bc2f3f49f5c47e385281d5c17e65324b0f62483e37e8793');
    expect(bytesToHex(ed25519.getPublicKey(k))).toBe('3c24da049451555d51a7014a37337aa4e12d41e485abccfa46b47dfb2af54b7a');
  });
  it('an index already hardened is taken as is; the seed is not modified', () => {
    const copy = Uint8Array.from(seed);
    expect(bytesToHex(slip10Ed25519(seed, [0x80000000]))).toBe(bytesToHex(slip10Ed25519(seed, [0])));
    expect(bytesToHex(seed)).toBe(bytesToHex(copy));
  });
  it('refuses bad seeds and indexes', () => {
    expect(() => slip10Ed25519(new Uint8Array(15), [])).toThrow();
    expect(() => slip10Ed25519(new Uint8Array(65), [])).toThrow();
    expect(() => slip10Ed25519(seed, [-1])).toThrow();
    expect(() => slip10Ed25519(seed, [1.5])).toThrow();
    expect(() => slip10Ed25519(seed, [2 ** 32])).toThrow();
  });
});

describe('NEB derivation from the public test phrase', () => {
  it("path is m/44'/5129538'/account'/0'/0'", () => {
    expect(NEB_COIN_TYPE).toBe(5129538);
    expect(NEB_COIN_TYPE).toBe(0x4e4542);
    expect(nebPath(0)).toEqual([44, 5129538, 0, 0, 0]);
    expect(nebPath(1)).toEqual([44, 5129538, 1, 0, 0]);
    expect(() => nebPath(-1)).toThrow();
    expect(() => nebPath(2 ** 31)).toThrow();
  });

  it('account 0 equals the official wallet', async () => {
    const secret = await nebSecretFromMnemonic(PHRASE);
    expect(nebSecretToHex(secret)).toBe(ACCOUNT0.secret);
    const acc = nebAccountFromSecret(secret);
    expect(acc.address).toBe(ACCOUNT0.address);
    expect(bytesToHex(decodeNebAddress(acc.address).lockData)).toBe(acc.lockHex);
  });

  it('account 1', async () => {
    const secret = await nebSecretFromMnemonic(PHRASE, '', 1);
    expect(nebSecretToHex(secret)).toBe(ACCOUNT1.secret);
    expect(nebAccountFromSecret(secret).address).toBe(ACCOUNT1.address);
  });

  it('from the seed directly, and the passphrase changes the key', async () => {
    const seed = await mnemonicToSeed(PHRASE);
    expect(bytesToHex(nebSecretFromSeed(seed))).toBe(ACCOUNT0.secret);
    expect(bytesToHex(nebSecretFromSeed(seed, 1))).toBe(ACCOUNT1.secret);
    expect(nebSecretToHex(await nebSecretFromMnemonic(PHRASE, 'x'))).not.toBe(ACCOUNT0.secret);
  });

  it('refuses an invalid phrase', async () => {
    await expect(nebSecretFromMnemonic('test test test test test test test test test test test test')).rejects.toThrow(NebKeyError);
  });
});

describe('NEB account and secret text', () => {
  it('copies the secret and zeroes only its own copy', () => {
    const input = hexToBytes(ACCOUNT0.secret);
    const acc = nebAccountFromSecret(input);
    expect(acc.secret).not.toBe(input);
    zeroNebAccount(acc);
    expect(acc.secret.every((b) => b === 0)).toBe(true);
    expect(bytesToHex(input)).toBe(ACCOUNT0.secret);
    expect(acc.address).toBe(ACCOUNT0.address);
  });

  it('refuses a secret that is not 32 bytes', () => {
    expect(() => nebAccountFromSecret(new Uint8Array(31))).toThrow(NebKeyError);
    expect(() => nebAccountFromSecret(new Uint8Array(64))).toThrow(NebKeyError);
  });

  it('parses exactly 64 hex, either case, trimmed', () => {
    expect(bytesToHex(parseNebSecretHex(ACCOUNT0.secret))).toBe(ACCOUNT0.secret);
    expect(bytesToHex(parseNebSecretHex(` ${ACCOUNT0.secret.toUpperCase()}\n`))).toBe(ACCOUNT0.secret);
    expect(nebSecretToHex(parseNebSecretHex(ACCOUNT0.secret))).toBe(ACCOUNT0.secret);
  });

  it('refuses other secret text with the right code', () => {
    const code = (t: string) => {
      try {
        parseNebSecretHex(t);
        return null;
      } catch (err) {
        expect(err).toBeInstanceOf(NebKeyError);
        return (err as NebKeyError).code;
      }
    };
    expect(code(ACCOUNT0.secret.slice(1))).toBe('length');
    expect(code(ACCOUNT0.secret + '00')).toBe('length');
    expect(code('')).toBe('length');
    expect(code('0x' + ACCOUNT0.secret.slice(2))).toBe('format');
    expect(code(ACCOUNT0.secret.slice(0, 63) + 'g')).toBe('format');
    expect(code(ACCOUNT0.secret.slice(0, 32) + ' ' + ACCOUNT0.secret.slice(32))).toBe('format');
  });
});
