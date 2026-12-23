// WHAT A BACKUP'S WALLETS OPEN WITH, PROVED BEFORE THE RESTORE IS WRITTEN.
//
// A backup file carries the app-key record its wallets were saved under. A
// restore that is to end in an open wallet (the first screen, where there is no
// wallet to lose and nothing to go back to if the key turns out wrong) is given
// that record's app password, or its recovery code with a new password, and
// this decides whether it is the right one WITHOUT touching storage: the caller
// writes only after a yes, and holds the returned master key from then on.
//
// A pure transform over the record, like backup.ts: it reads and writes nothing.

import {
  deriveMasterKey,
  deriveMasterKeyFromRecovery,
  rewrapAppKeyRecord,
  zeroKey,
  type AppKeyRecord,
  type AppKeyRecordV2,
} from './appKey';

/** The app password the backup was saved under, or its recovery code with the
 *  password that replaces the forgotten one. */
export type RestoreKey = { password: string } | { code: string; newPassword: string };

export type RestoreKeyResult =
  | {
      ok: true;
      /** The caller's to hold or to zero. */
      master: Uint8Array;
      /** The record to write: the file's own, or for a code the same master key
       *  sealed under the new password (the code keeps working). */
      record: AppKeyRecord;
    }
  | { ok: false; reason: 'wrong-password' | 'wrong-code' | 'write-failed' };

export async function openRestoreKey(record: AppKeyRecord, key: RestoreKey): Promise<RestoreKeyResult> {
  if ('password' in key) {
    try {
      return { ok: true, master: await deriveMasterKey(record, key.password), record };
    } catch {
      return { ok: false, reason: 'wrong-password' };
    }
  }
  let master: Uint8Array;
  try {
    // Throws for a record with no code as for a wrong one: neither opens it.
    master = await deriveMasterKeyFromRecovery(record, key.code);
  } catch {
    return { ok: false, reason: 'wrong-code' };
  }
  try {
    // Only a v2 record can carry a code, so this one is v2.
    return { ok: true, master, record: await rewrapAppKeyRecord(record as AppKeyRecordV2, master, key.newPassword) };
  } catch {
    // The code was right: what failed is the sealing, so nothing can be written.
    zeroKey(master);
    return { ok: false, reason: 'write-failed' };
  }
}
