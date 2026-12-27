// The database's opener on the phone: a file a wallet (README.md, "Where the data lives"). Nothing here removes, renames
// or copies one: one that will not open stays, and app.js gives the account a new file name. The names are the site's,
// whose files are the browser's own: `opfs://<name>` is the file <name> here. Import './driver-app' without the extension.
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
