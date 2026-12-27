// The phone's make of the driver (driver.js), on @op-engineering/op-sqlite: a file in the app's own files folder, never
// its cache. op-sqlite reads integers and reals alike as numbers, and binds as driver-node.js says.
import { ANDROID_FILES_PATH, open } from '@op-engineering/op-sqlite';
import { driver } from './driver.js';

export function openPhoneDb(name = 'satori.db') {
  const db = open({ name, location: ANDROID_FILES_PATH });
  return driver({
    exec: async (sql, params) => {
      const r = await db.execute(sql, params);
      return { rows: r.rows, changes: r.rowsAffected };
    },
    close: () => db.close(),
  });
}
