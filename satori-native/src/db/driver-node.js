// The tests' make of the driver (driver.js), on Node's own SQLite, made to bind, read and count as the phone's does
// (@op-engineering/op-sqlite). Never imported by the app.
import { DatabaseSync } from 'node:sqlite';
import { driver } from './driver.js';

// What op-sqlite binds (its cpp/OPUtils.cpp, to_variant): a whole number that fits 32 bits as an integer, any other
// number as a real (node:sqlite would bind every number as a real: 7/2 would be 3.5 here and 3 on the phone), a
// boolean as 1 or 0, undefined as NULL.
const bound = (v) => {
  if (typeof v === 'boolean') return v ? 1n : 0n;
  if (v === undefined) return null;
  return Number.isInteger(v) && v >= -(2 ** 31) && v < 2 ** 31 ? BigInt(v) : v;
};

/** A database in memory, or in the file at `path`. `before`: called before each statement; what it throws is that statement's failure. */
export function openNodeDb(path = ':memory:', { before } = {}) {
  // as the phone's SQLite is built: no foreign key checks, "text" may stand for a string
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  return driver({
    exec: (sql, params) => {
      before?.();
      const rows = db.prepare(sql).all(...params.map(bound)).map((r) => ({ ...r }));
      return { rows, changes: db.prepare('SELECT changes() AS n').get().n };
    },
    close: () => db.close(),
  });
}
