// WHAT A BACKUP CARRIES BESIDE THE WALLETS.
//
// A person's recovery words bring back their keys. They do not bring back the
// script of a shared wallet, the signatures collected on a payment under way,
// or the signed payments of a channel that are not yet claimed, which are
// money. The stores keep those as rows under storage keys of their own, and a
// backup without them would restore every wallet and say nothing of what is
// gone.
//
// THIS IS THE ONE PLACE THAT SAYS WHICH KEYS THOSE ARE. A store that keeps such
// rows adds its line to RECORDS and nothing else changes: a backup seals
// whatever is under the keys the lines name, and a restore puts it back
// (liveWallet.ts exportBackup, applyRestore). The code below the lines never
// looks inside a row. A line says the three things only its store can know:
// which keys, what tells one row from another, and what is kept where the
// phone's row and the file's are the same one.
//
// WHERE ROWS MEET, THE PHONE'S OWN STAYS AS IT IS. A file is as old as the day
// it was saved and the phone may have moved on since. A line gives `met` only
// where its store can do better than that and still never go back.
//
// The stores' row types are imported as types only: the stores use the wallet
// service, which uses this. Like backup.ts, this knows nothing about wallets
// and is handed the storage it works on.

import type { Row as ChannelRow } from '../../store/channels';
import type { Kept as GroupKept } from '../../store/groupList';
import type { Kept as GroupPaymentKept } from '../../store/groupPayments';
import type { Kept as SafeKept, Pending as SafePending } from '../../store/safeList';
import type { Kept as SafePaymentKept } from '../../store/safePayments';
import type { KeyValueStorage } from '../storage';
import { loadEvmModules } from './engine';

/** A storage key and the list under it, as its store wrote it. */
export type BackupRecords = Record<string, unknown[]>;

interface RecordLine<R> {
  /** The key itself, or what stands before its first ':'. */
  keys: string;
  /** What tells one row of a list from another. */
  row(row: R): string | Promise<string>;
  /** The phone's row and the file's are the same one: what is kept. Without
   *  it, the phone's own as it is. It never gives less than the phone had. */
  met?(here: R, file: R): R;
}

const line = <R>(l: RecordLine<R>): RecordLine<unknown> => l;

const RECORDS: readonly RecordLine<unknown>[] = [
  // Shared wallets on Evrmore and Ravencoin (store/groupList.ts): the script
  // and who signs. One list a chain and wallet, the wallet by its first key.
  line<GroupKept>({ keys: 'groupList', row: (r) => r.record.p2shAddress }),

  // Their payments under way, with the signatures collected
  // (store/groupPayments.ts). One list a shared wallet.
  line<GroupPaymentKept>({ keys: 'groupPayments', row: (r) => r.record.id }),

  // Payment channels (store/channels.ts): the script, the lock and the signed
  // payments. One list a chain and wallet, the wallet by its first key.
  line<ChannelRow>({
    keys: 'channels',
    row: (r) => r.script,
    // Every payment either side knows, the phone's first. The payer's next
    // payment counts from all of them and the receiver claims the best of
    // them, so neither goes back whichever side is the older. A payer told to
    // sign no more stays told. All else of the row is the phone's.
    met: (here, file) => ({
      ...here,
      commitments: [
        ...here.commitments,
        ...file.commitments.filter((c) => !here.commitments.some((mine) => mine.partialTxHex === c.partialTxHex)),
      ],
      ...(file.noMore ? { noMore: true as const } : {}),
    }),
  }),

  // Shared wallets on Base (store/safeList.ts): one list a chain, and those
  // being made.
  line<SafeKept>({ keys: 'safeList', row: (r) => r.address.toLowerCase() }),
  line<SafePending>({ keys: 'safeNew', row: (r) => r.txid }),

  // Their payments under way (store/safePayments.ts), one list a shared
  // wallet. A row is the payment and its signatures in one text, so the same
  // payment is known by what the engine reads of it.
  line<SafePaymentKept>({
    keys: 'safePayments',
    row: async (r) => {
      const read = (await loadEvmModules())?.readSafeShare(r.share);
      return read?.ok ? read.hash : r.share;
    },
  }),
];

const lineOf = (key: string) => RECORDS.find((l) => key === l.keys || key.startsWith(`${l.keys}:`));

/** Every record on this phone, for a backup: each list as it is stored. */
export async function readRecords(storage: KeyValueStorage): Promise<BackupRecords> {
  const records: BackupRecords = {};
  for (const key of await storage.keys()) {
    if (!lineOf(key)) continue;
    const rows = await storage.get<unknown>(key);
    if (Array.isArray(rows) && rows.length) records[key] = rows;
  }
  return records;
}

/**
 * What of a file's records a restore may put back: the keys a line names, each
 * with a list. A file is data from outside the wallet, and no other key of it
 * is ever written.
 */
export function recordsOf(value: unknown): BackupRecords {
  const records: BackupRecords = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return records;
  for (const [key, rows] of Object.entries(value)) {
    if (lineOf(key) && Array.isArray(rows) && rows.length) records[key] = rows;
  }
  return records;
}

/** What a row is known by in its list; null for what is no row. */
async function nameOf(l: RecordLine<unknown>, row: unknown): Promise<string | null> {
  try {
    const name = row && typeof row === 'object' ? await l.row(row) : null;
    return typeof name === 'string' && name ? name : null;
  } catch {
    return null;
  }
}

/** A list of the phone's with the file's rows put back among them. */
async function together(l: RecordLine<unknown>, here: readonly unknown[], file: readonly unknown[]): Promise<unknown[]> {
  const rows = [...here];
  const names = await Promise.all(rows.map((row) => nameOf(l, row)));
  for (const row of file) {
    const name = await nameOf(l, row);
    if (name === null) continue;
    const at = names.indexOf(name);
    if (at < 0) {
      rows.push(row);
      names.push(name);
    } else if (l.met) {
      try {
        rows[at] = l.met(rows[at], row);
      } catch {
        // The file's row cannot be read: the phone's own stays.
      }
    }
  }
  return rows;
}

/** How often the lists are gone through before giving up on a phone whose
 *  stores keep writing. One pass writes, the next finds nothing to write. */
const PASSES = 5;

/**
 * Puts a file's records back among the phone's own. A row the phone does not
 * have is added to its list; one it has is the line's to settle.
 *
 * RUN AGAIN, IT CHANGES NOTHING, which is what lets a restore that was cut
 * short finish at the next start. It also ends only on a pass that found
 * nothing to write: a store writing its list at the same moment, from what it
 * read before, would otherwise undo what was put back.
 */
export async function putBackRecords(storage: KeyValueStorage, records: BackupRecords): Promise<void> {
  const lists = Object.entries(recordsOf(records));
  for (let pass = 0; pass < PASSES; pass++) {
    let wrote = false;
    for (const [key, file] of lists) {
      const stored = await storage.get<unknown>(key);
      const here = Array.isArray(stored) ? stored : [];
      const rows = await together(lineOf(key)!, here, file);
      if (JSON.stringify(rows) === JSON.stringify(here)) continue;
      wrote = true;
      // Written meanwhile, a payment just signed perhaps: not over that. The
      // next pass starts from it.
      if (JSON.stringify(await storage.get(key)) !== JSON.stringify(stored)) continue;
      await storage.set(key, rows);
    }
    if (!wrote) return;
  }
  throw new Error('The records of the backup could not be put back.');
}
