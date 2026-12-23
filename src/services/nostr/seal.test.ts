import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { chacha20 } from '@noble/ciphers/chacha';
import { secp256k1 } from '@noble/curves/secp256k1';
import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from '@noble/hashes/utils';
import { base64 } from '@scure/base';
import { calcPaddedLen, conversationKey, decrypt, encrypt, messageKeys } from './seal';
// The vectors NIP-44 publishes, unchanged: 44.md gives this file's sha256.
import vectors from '../../test/nip44.vectors.json';

const { valid, invalid } = vectors.v2;

const testSecret = (i: number) => sha256(utf8ToBytes(`nip44 test key ${i}`));
/** As a script carries it: 33 bytes. */
const publicKey = (secret: Uint8Array) => bytesToHex(secp256k1.getPublicKey(secret, true));
const hashOf = (text: string) => bytesToHex(sha256(utf8ToBytes(text)));
const KEY = conversationKey(testSecret(0), publicKey(testSecret(1)));
const NONCE = new Uint8Array(32).fill(7);

// What each of the file's refused payloads is refused for, in this code's words.
const REFUSED_FOR: Record<string, RegExp> = {
  'unknown encryption version': /unknown version/,
  'unknown encryption version 0': /unknown version 0/,
  'invalid base64': /Unknown letter/,
  'invalid MAC': /invalid MAC/,
  'invalid padding': /invalid padding/,
  'invalid payload length: 0': /unknown version/,
  'invalid payload length: 4': /invalid payload size/,
  'invalid payload length: 48': /invalid payload size/,
  'invalid payload length: 92': /invalid payload size/,
};

describe('the published vectors', () => {
  it('are the file the standard names, and every list in it is run below', () => {
    const file = readFileSync(new URL('../../test/nip44.vectors.json', import.meta.url));
    expect(bytesToHex(sha256(file))).toBe('269ed0f69e4c192512cc779e78c555090cebc7c785b609e338a62afc3ce25040');
    expect(Object.keys(valid)).toEqual([
      'get_conversation_key',
      'get_message_keys',
      'calc_padded_len',
      'encrypt_decrypt',
      'encrypt_decrypt_long_msg',
    ]);
    expect(Object.keys(invalid)).toEqual(['encrypt_msg_lengths', 'get_conversation_key', 'decrypt']);
  });

  it.each(valid.get_conversation_key)('valid.get_conversation_key $sec1', (v) => {
    expect(bytesToHex(conversationKey(hexToBytes(v.sec1), v.pub2))).toBe(v.conversation_key);
  });

  it.each(valid.get_message_keys.keys)('valid.get_message_keys $nonce', (v) => {
    const keys = messageKeys(hexToBytes(valid.get_message_keys.conversation_key), hexToBytes(v.nonce));
    expect([keys.chachaKey, keys.chachaNonce, keys.hmacKey].map(bytesToHex)).toEqual([v.chacha_key, v.chacha_nonce, v.hmac_key]);
  });

  it.each(valid.calc_padded_len)('valid.calc_padded_len %i -> %i', (length, padded) => {
    expect(calcPaddedLen(length)).toBe(padded);
  });

  it.each(valid.encrypt_decrypt)('valid.encrypt_decrypt $nonce', (v) => {
    const mine = conversationKey(hexToBytes(v.sec1), publicKey(hexToBytes(v.sec2)));
    expect(bytesToHex(mine)).toBe(v.conversation_key);
    expect(encrypt(v.plaintext, mine, hexToBytes(v.nonce))).toBe(v.payload);
    const theirs = conversationKey(hexToBytes(v.sec2), publicKey(hexToBytes(v.sec1)));
    expect(bytesToHex(theirs)).toBe(v.conversation_key);
    expect(decrypt(v.payload, theirs)).toBe(v.plaintext);
  });

  it.each(valid.encrypt_decrypt_long_msg)('valid.encrypt_decrypt_long_msg $pattern x $repeat', (v) => {
    const text = v.pattern.repeat(v.repeat);
    const key = hexToBytes(v.conversation_key);
    const payload = encrypt(text, key, hexToBytes(v.nonce));
    expect([hashOf(text), hashOf(payload)]).toEqual([v.plaintext_sha256, v.payload_sha256]);
    expect(decrypt(payload, key)).toBe(text);
  });

  it.each(invalid.encrypt_msg_lengths)('invalid.encrypt_msg_lengths %i', (length) => {
    expect(() => encrypt('a'.repeat(length), KEY)).toThrow(/invalid plaintext length/);
  });

  it.each(invalid.get_conversation_key)('invalid.get_conversation_key $note', (v) => {
    const why = v.note.startsWith('sec1') ? /private key|scalar/i : /point|sqrt/i;
    expect(() => conversationKey(hexToBytes(v.sec1), v.pub2)).toThrow(why);
  });

  it.each(invalid.decrypt)('invalid.decrypt $note', (v) => {
    expect(REFUSED_FOR[v.note]).toBeDefined();
    expect(() => decrypt(v.payload, hexToBytes(v.conversation_key))).toThrow(REFUSED_FOR[v.note]);
  });
});

describe('a payload with one byte changed', () => {
  const payload = encrypt('pay 5 to the one who did the work', KEY, NONCE);
  const bytes = base64.decode(payload);
  const changed = (at: number) => {
    const copy = bytes.slice();
    copy[at] ^= 1;
    return base64.encode(copy);
  };

  // A byte of version, 32 of nonce, the sealed text, 32 of MAC.
  it.each([
    ['nonce', 1, 33],
    ['text', 33, bytes.length - 32],
    ['MAC', bytes.length - 32, bytes.length],
  ])('throws, whichever byte of the %s it is', (_, from, to) => {
    expect(decrypt(payload, KEY)).toBe('pay 5 to the one who did the work');
    for (let at = from; at < to; at++) expect(() => decrypt(changed(at), KEY), `byte ${at}`).toThrow(/invalid MAC/);
  });
});

describe('wrong padding', () => {
  /** A payload whose MAC is right for whatever it holds: only the padding check is in its way. */
  function forge(padded: Uint8Array): string {
    const { chachaKey, chachaNonce, hmacKey } = messageKeys(KEY, NONCE);
    const sealed = chacha20(chachaKey, chachaNonce, padded);
    const mac = hmac(sha256, hmacKey, concatBytes(NONCE, sealed));
    return base64.encode(concatBytes(new Uint8Array([2]), NONCE, sealed, mac));
  }
  /** A 2-byte length that says `says`, then `block` bytes, that many of them text. */
  function padded(says: number, block: number, letter = 0x61): Uint8Array {
    const bytes = new Uint8Array(2 + block);
    bytes.set([says >> 8, says & 0xff]);
    bytes.fill(letter, 2, 2 + Math.min(says, block));
    return bytes;
  }

  it('opens when it is right (so the forger is sound)', () => {
    expect(decrypt(forge(padded(40, 64)), KEY)).toBe('a'.repeat(40));
  });

  it.each([
    ['a length of nothing', padded(0, 32)],
    ['a length past the end', padded(100, 32)],
    ['a block too big for its length', padded(1, 64)],
    ['a block too small for its length', padded(40, 40)],
  ])('throws on %s', (_, bytes) => {
    expect(() => decrypt(forge(bytes), KEY)).toThrow(/invalid padding/);
  });

  it('throws on a text that is not UTF-8', () => {
    expect(() => decrypt(forge(padded(3, 32, 0xff)), KEY)).toThrow();
  });
});

describe('sealing', () => {
  it('never gives the same payload twice for the same text', () => {
    const first = encrypt('the same words', KEY);
    const second = encrypt('the same words', KEY);
    expect(second).not.toBe(first);
    expect([decrypt(first, KEY), decrypt(second, KEY)]).toEqual(['the same words', 'the same words']);
  });

  it('gives the text back as it was, a leading byte order mark too', () => {
    const text = '\uFEFF h\u00e9llo \ud83e\udd84';
    expect(decrypt(encrypt(text, KEY), KEY)).toBe(text);
  });

  it('refuses a payload over the most this wallet takes, before reading it', () => {
    // 87,472 characters is the longest there is: the long vectors above open at just under it.
    expect(() => decrypt('A'.repeat(87_476), KEY)).toThrow(/invalid payload size/);
  });
});

describe('the one key two keys share', () => {
  const starting = (prefix: string) =>
    Array.from({ length: 20 }, (_, i) => testSecret(i)).filter((secret) => publicKey(secret).startsWith(prefix));

  it.each([
    ['02', '02'],
    ['02', '03'],
    ['03', '02'],
    ['03', '03'],
  ])('is the same from both sides and both forms, a %s key with a %s key', (a, b) => {
    const mine = starting(a)[0];
    const theirs = starting(b)[1];
    const [myKey, theirKey] = [publicKey(mine), publicKey(theirs)];
    expect([myKey.slice(0, 2), theirKey.slice(0, 2)]).toEqual([a, b]);
    const want = bytesToHex(conversationKey(mine, theirKey));
    expect(bytesToHex(conversationKey(mine, theirKey.slice(2)))).toBe(want);
    expect(bytesToHex(conversationKey(theirs, myKey))).toBe(want);
    expect(bytesToHex(conversationKey(theirs, myKey.slice(2)))).toBe(want);
  });
});
