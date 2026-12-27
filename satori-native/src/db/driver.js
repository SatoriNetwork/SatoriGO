// The database's driver: one SQLite connection, the same from either make (driver-app.android.js in the app, driver-node.js
// in the tests). run(sql, params) → how many rows changed; all(sql, params) → rows as plain objects; transaction(fn) with
// fn({ run, all }), alone on the connection until it commits or rolls back; close(). Calls run one at a time, in order.
import { serial } from '../util.js';

// A string is run one statement at a time: node:sqlite's prepare drops what follows the first without a word. No
// statement of ours holds a comment.
const statements = (sql) => (sql.match(/(?:'[^']*'|[^';])+/g) ?? []).filter((s) => s.trim());

/** `exec(one statement, params)` → { rows, changes }, `close()`: a make's two. */
export function driver({ exec, close }) {
  const line = serial();
  const direct = {
    /** Several statements only with no params. → the last one's count */
    run: async (sql, params = []) => {
      const list = statements(sql);
      if (list.length > 1 && params.length) throw new Error('a string with parameters holds one statement');
      let changes = 0;
      for (const s of list) ({ changes } = await exec(s, params));
      return changes;
    },
    all: async (sql, params = []) => {
      const list = statements(sql);
      if (list.length !== 1) throw new Error('all() reads one statement');
      return (await exec(list[0], params)).rows;
    },
  };
  return {
    run: (sql, params) => line(() => direct.run(sql, params)),
    all: (sql, params) => line(() => direct.all(sql, params)),
    /** `fn` uses only what it is given: a call on the driver itself would wait for this transaction to end. */
    transaction: (fn) => line(async () => {
      await direct.run('BEGIN');
      try {
        const out = await fn(direct);
        await direct.run('COMMIT');
        return out;
      } catch (err) {
        await direct.run('ROLLBACK').catch(() => {}); // SQLite may have rolled back itself: the first error is the one to tell
        throw err;
      }
    }),
    close: () => line(close),
  };
}
