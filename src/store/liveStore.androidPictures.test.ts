/**
 * The Android app's early test builds read every answer from the gateway as text, a token's picture
 * too. No picture survives that, so each token was taken for one with no picture and kept as not
 * vouched for. An app updated over such a build must ask again, once; no other build may.
 */

import { describe, expect, it, vi } from 'vitest';

vi.mock('#platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#platform-native')>()),
  picturesWereReadAsText: true,
}));

const mod = await import('./liveStore');
const token = { address: '0xabc', symbol: 'X', decimals: 18 };

describe("what the Android app's early builds kept of token pictures", () => {
  it('is recorded under a rule of its own from now on', () => {
    expect(mod.TOKEN_TRUST_RULE).toBe(3);
  });

  it('asks again about a token kept as not vouched for', () => {
    expect(mod.retireStaleTrust({ ...token, trusted: false, trustRule: 2 })).toEqual(token);
    expect(mod.retireStaleTrust({ ...token, trusted: false })).toEqual(token);
  });

  it('asks only once: what this build decided stands, yes or no', () => {
    const no = { ...token, trusted: false as const, trustRule: 3 };
    expect(mod.retireStaleTrust(no)).toBe(no);
    const yes = { ...token, trusted: true as const, logo: 'data:x', trustRule: 3 };
    expect(mod.retireStaleTrust(yes)).toBe(yes);
  });

  it('leaves a token not yet asked about alone', () => {
    expect(mod.retireStaleTrust(token)).toBe(token);
  });
});
