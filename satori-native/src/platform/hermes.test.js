// The logic as the phone's engine has it: no WebCrypto but the random values (README.md, "What Hermes lacks").
import { afterEach, expect, test, vi } from 'vitest';
import { secp256k1 } from '@noble/curves/secp256k1';
import { nip04Decrypt, nip04Encrypt } from '../nostr/nip04.js';

afterEach(() => vi.unstubAllGlobals());

const [A, B] = [1, 2].map(() => secp256k1.utils.randomPrivateKey()).map((k) => ({
  secret: Buffer.from(k).toString('hex'),
  pubkey: Buffer.from(secp256k1.getPublicKey(k)).toString('hex').slice(2),
}));

test('NIP-04 needs no crypto.subtle', async () => {
  const real = globalThis.crypto;
  vi.stubGlobal('crypto', { getRandomValues: (a) => real.getRandomValues(a) });
  const sent = await nip04Encrypt(A.secret, B.pubkey, 'Ünïcode ✓ 101.25');
  expect(await nip04Decrypt(B.secret, A.pubkey, sent)).toBe('Ünïcode ✓ 101.25');
});
