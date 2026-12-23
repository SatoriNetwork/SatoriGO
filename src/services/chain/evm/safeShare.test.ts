// A shared wallet's payment as text: what goes in comes out, the receiver works
// the hash out again, and anything else is a plain refusal. Keys here are the
// numbers 1 to 6, made for these tests.

import { describe, expect, it } from 'vitest';
import QRCode from 'qrcode';
import { base64urlnopad } from '@scure/base';
import { safePayment, safeTokenPayment, safeTxHash, verifiedSignatures, type SafeTx } from './safe';
import { signSafeTx } from '../../../test/fakeSafe';
import { evmChainByKey } from './chains';
import { privateKeyToEvmKey } from './keys';
import { readSafeShare, writeSafeShare } from './safeShare';

const SAFE = '0x117b315296A93b5e8Fd9381964DFd2A18f777362';
const OTHER_SAFE = '0x90F79bf6EB2c4f870365E785982E1f101E93b906';
const PAYEE = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const TOKEN = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const KEYS = [1, 2, 3, 4, 5, 6].map((n) => {
  const key = new Uint8Array(32);
  key[31] = n;
  return key;
});
const OWNERS = KEYS.map((k) => privateKeyToEvmKey(k).address);

const signed = (tx: SafeTx, keys: number) => KEYS.slice(0, keys).map((k) => signSafeTx(8453, SAFE, tx, k));
const PAYMENT = safeTokenPayment(TOKEN, PAYEE, 1_500_000n, 7n);

function read(text: string) {
  const got = readSafeShare(text);
  if (!got.ok) throw new Error(`${got.why}: ${got.message}`);
  return got;
}

const bytesOf = (text: string) => base64urlnopad.decode(text.slice('satori-safe:1:'.length));
const textOf = (bytes: Uint8Array) => `satori-safe:1:${base64urlnopad.encode(bytes)}`;

describe('writing and reading', () => {
  it('gives back the payment, the hash of it and the signatures', () => {
    const signatures = signed(PAYMENT, 2);
    const got = read(writeSafeShare('base', SAFE, PAYMENT, signatures));
    expect(got).toMatchObject({ chainKey: 'base', safe: SAFE, signatures });
    expect(got.tx).toEqual(PAYMENT);
    expect(got.hash).toBe(safeTxHash(8453, SAFE, PAYMENT));
    expect(verifiedSignatures(got.hash, got.signatures, OWNERS).map((s) => s.owner)).toEqual(OWNERS.slice(0, 2));
  });

  it('keeps every field exact, up to the largest numbers', () => {
    const top = (1n << 256n) - 1n;
    const tx: SafeTx = {
      to: PAYEE,
      value: top,
      data: `0x${'00ab'.repeat(400)}`,
      operation: 1,
      safeTxGas: 2n ** 53n + 1n,
      baseGas: 256n,
      gasPrice: 255n,
      gasToken: TOKEN,
      refundReceiver: '0x0000000000000000000000000000000000000001',
      nonce: top,
    };
    expect(read(writeSafeShare('ethereum', SAFE, tx, [])).tx).toEqual(tx);
    expect(read(writeSafeShare('ethereum', SAFE, safePayment(PAYEE, 0n, 0n), [])).tx).toEqual(safePayment(PAYEE, 0n, 0n));
  });

  it('is read through line breaks and spaces around or inside it', () => {
    const text = writeSafeShare('base', SAFE, PAYMENT, signed(PAYMENT, 1));
    const wrapped = `\n  ${text.replace(/(.{40})/g, '$1\n')}  \n`;
    expect(read(wrapped).tx).toEqual(PAYMENT);
  });

  it('carries only 65-byte signatures, each once', () => {
    const [one] = signed(PAYMENT, 1);
    const got = read(writeSafeShare('base', SAFE, PAYMENT, [one, one.toUpperCase().replace('0X', '0x'), '0x1234', 'nonsense']));
    expect(got.signatures).toEqual([one]);
  });

  it('stays a QR a phone can scan: a token paid by 3 of 6, two signed', () => {
    const text = writeSafeShare('base', SAFE, PAYMENT, signed(PAYMENT, 2));
    expect(text.length).toBeLessThan(400);
    // Level M is what QRCodeView draws.
    expect(QRCode.create(text, { errorCorrectionLevel: 'M' }).version).toBeLessThanOrEqual(14);
  });
});

describe('the Safe asked about', () => {
  const text = writeSafeShare('base', SAFE, PAYMENT, []);

  it('takes a text for that Safe, however its address is written', () => {
    expect(readSafeShare(text, { chainKey: 'base', safe: SAFE.toLowerCase() }).ok).toBe(true);
  });

  it.each([
    ['another Safe', { chainKey: 'base', safe: OTHER_SAFE }],
    ['the same address on another network', { chainKey: 'ethereum', safe: SAFE }],
  ])('refuses one for %s, and says which it names', (_what, open) => {
    expect(readSafeShare(text, open)).toMatchObject({ ok: false, why: 'other-safe', named: { chainKey: 'base', safe: SAFE } });
  });
});

describe('text that is not a payment', () => {
  const good = writeSafeShare('base', SAFE, PAYMENT, signed(PAYMENT, 2));
  const why = (text: string) => {
    const got = readSafeShare(text);
    return got.ok ? 'ok' : got.why;
  };

  it('says what is wrong with it', () => {
    for (const text of ['', 'hello', PAYEE, 'https://app.safe.global', '{"safe":1}']) expect(why(text)).toBe('not-ours');
    expect(why(good.replace('satori-safe:1:', 'satori-safe:2:'))).toBe('newer');
    expect(why(good.slice(0, -5))).toBe('broken');
    expect(why(`${good}AAAA`)).toBe('broken');
    expect(why(`${good}!`)).toBe('broken');
    expect(why('satori-safe:1:')).toBe('broken');
    expect(why(`satori-safe:1:${'A'.repeat(10_000_000)}`)).toBe('broken');
  });

  it('refuses a number written with a leading zero, an operation of 2 and a count that lies', () => {
    const bytes = bytesOf(good);
    // chain id 8453 is 02 21 05: as 03 00 21 05 it says the same, another way.
    expect(why(textOf(Uint8Array.of(3, 0, ...bytes.subarray(1))))).toBe('broken');
    // After chain id, two addresses, value 0 (one byte), data length (01 44) and 68 bytes of data.
    const operationAt = 3 + 20 + 20 + 1 + 2 + 68;
    expect(bytes[operationAt]).toBe(0);
    const two = bytes.slice();
    two[operationAt] = 2;
    expect(why(textOf(two))).toBe('broken');
    const countAt = bytes.length - 2 * 65 - 1;
    expect(bytes[countAt]).toBe(2);
    for (const count of [1, 3, 255]) {
      const lying = bytes.slice();
      lying[countAt] = count;
      expect(why(textOf(lying))).toBe('broken');
    }
  });

  it('refuses a network without shared wallets', () => {
    const bytes = bytesOf(good);
    const onEpix = bytes.slice();
    onEpix.set([0x07, 0x7c], 1); // 1916
    expect(why(textOf(onEpix))).toBe('network');
  });

  it('never throws, whatever the bytes', () => {
    const bytes = bytesOf(good);
    let seed = 1;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let i = 0; i < 1000; i++) {
      const bad = bytes.slice(0, random(bytes.length + 1));
      for (let hits = random(4); hits > 0 && bad.length; hits--) bad[random(bad.length)] = random(256);
      const got = readSafeShare(textOf(bad));
      if (got.ok) expect(got.hash).toBe(safeTxHash(evmChainByKey(got.chainKey)!.chainId, got.safe, got.tx));
    }
  });
});
