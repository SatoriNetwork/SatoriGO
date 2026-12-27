// Test helper (never imported by the app): the database on Node's SQLite (src/db/driver-node.js). Each call is a fresh
// database.
import { openNodeDb } from '../src/db/driver-node.js';
import { openDb } from '../src/db/index.js';

/** A driver on an empty database: in memory, or the file at `path`. */
export const memoryConn = async (path) => openNodeDb(path);

export const memoryDb = async () => openDb(await memoryConn());
