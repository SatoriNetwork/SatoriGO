// The database's driver: one SQLite connection, the same from either make (driver-app.android.js in the app, driver-node.js
// in the tests). run(sql, params) → how many rows changed; all(sql, params) → rows as plain objects; transaction(fn) with
// fn({ run, all }), which commits, or rolls back when fn throws; close(). Nothing here keeps calls apart: index.js runs
// them one at a time.

// A string is run one statement at a time: node:sqlite's prepare drops what follows the first without a word. No
// statement of ours holds a comment.
const statements = (sql) => (sql.match(/(?:'[^']*'|[^';])+/g) ?? []).filter((s) => s.trim());

/** `exec(one statement, params)` → { rows, changes }, `close()`: a make's two. */
export function driver({ exec, close }) {
  const direct = {
    /** A string of several statements runs them all. → the last one's count */
    run: async (sql, params = []) => {
      let changes = 0;
      for (const s of statements(sql)) ({ changes } = await exec(s, params));
      return changes;
    },
    all: async (sql, params = []) => (await exec(sql, params)).rows,
  };
  return {
    ...direct,
    /** `fn` is given the connection's run and all. */
    transaction: async (fn) => {
      await direct.run('BEGIN');
      try {
        const out = await fn(direct);
        await direct.run('COMMIT');
        return out;
      } catch (err) {
        await direct.run('ROLLBACK').catch(() => {}); // SQLite may have rolled back itself: the first error is the one to tell
        throw err;
      }
    },
    close: async () => close(), // both SQLites close at once: a promise all the same
  };
}
