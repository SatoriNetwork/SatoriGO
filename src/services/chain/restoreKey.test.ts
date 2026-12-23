// What a restore is told when the key it was given is right and the record
// cannot be sealed under the new password: that nothing could be written,
// never that the code was wrong.

import { describe, expect, it, vi } from 'vitest';

const sealing = vi.hoisted(() => ({ fails: false }));

vi.mock('./appKey', () => ({
  deriveMasterKey: async () => new Uint8Array(32).fill(7),
  deriveMasterKeyFromRecovery: async (_record: unknown, code: string) => {
    if (code !== 'the right code') throw new Error('no');
    return new Uint8Array(32).fill(7);
  },
  rewrapAppKeyRecord: async (record: object) => {
    if (sealing.fails) throw new Error('could not seal');
    return { ...record, sealedAgain: true };
  },
  zeroKey: (key?: Uint8Array | null) => key?.fill(0),
}));

import { openRestoreKey } from './restoreKey';
import type { AppKeyRecord } from './appKey';

const record = { version: 2 } as unknown as AppKeyRecord;

describe('what a backup opens with: the recovery code', () => {
  it('says the code is wrong only when it is', async () => {
    expect(await openRestoreKey(record, { code: 'another code', newPassword: 'a new password' })).toEqual({
      ok: false,
      reason: 'wrong-code',
    });
  });

  it('says nothing could be written when the code is right and the new password cannot seal it', async () => {
    sealing.fails = true;
    try {
      expect(await openRestoreKey(record, { code: 'the right code', newPassword: 'a new password' })).toEqual({
        ok: false,
        reason: 'write-failed',
      });
    } finally {
      sealing.fails = false;
    }
  });

  it('opens with the right code, the record sealed under the new password', async () => {
    const opened = await openRestoreKey(record, { code: 'the right code', newPassword: 'a new password' });
    expect(opened).toMatchObject({ ok: true, record: { sealedAgain: true } });
  });
});
