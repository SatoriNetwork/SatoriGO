// The database's opener on the phone: SQLite, a file a wallet in the app's own files folder, never its cache. Android
// carries none of it off the phone: op-sqlite puts it in the app's files/ folder, which the manifest's backup rules
// (res/xml/data_extraction_rules.xml) leave out, as they do the vault. The names are the site's, whose files are the
// browser's own: `opfs://<name>` is the file <name> here. Nothing here removes, renames or copies a file: one that will
// not open stays, and app.js gives the account a new file name. Import './driver-app' without the extension.
import { openPhoneDb } from './driver-app';
import { openDb } from './index.js';

// SQLite's words for a failure that is not the file's own
const NOT_THE_FILE = /database is locked|database or disk is full|disk I\/O error|out of memory/i;

/** A failure of the database file itself (not a newer version's database, a lock or a full disk): `dbFile: true`. */
function fileError(err) {
  const e = err instanceof Error ? err : new Error(String(err));
  return e.newer || NOT_THE_FILE.test(e.message) ? e : Object.assign(e, { dbFile: true });
}

/** The database, migrated; made where there is none. `recovered` is always null: SQLite settles its own journal. */
export async function openOpfsDb(path, { onStep = () => {} } = {}) {
  onStep({ step: 'open' });
  // SQLite reads nothing of the file yet: what fails here is not its damage
  const conn = openPhoneDb(path.slice('opfs://'.length));
  try {
    return Object.assign(await openDb(conn), { recovered: null });
  } catch (err) {
    await conn.close().catch(() => {});
    throw fileError(err);
  }
}
