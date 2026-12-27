// What a stop part way leaves behind: the app can be closed, or the disk fill up, between any two statements.
import { describe, expect, test } from 'vitest';
import { openNodeDb } from './driver-node.js';
import { openDb } from './index.js';

/** A database whose statement fails once: the `n`th from `arm(n)` on. `seen()`: how many ran since. */
function stoppable() {
  let left = Infinity;
  let seen = 0;
  const conn = openNodeDb(':memory:', { before: () => {
    seen += 1;
    if (left-- === 0) throw new Error('stopped here');
  } });
  return { conn, seen: () => seen, arm: (n = Infinity) => { left = n; seen = 0; } };
}

/** The tables and indexes, and every row. */
async function everything(conn) {
  const out = await conn.all('SELECT type, name, sql FROM sqlite_master ORDER BY name');
  for (const t of out.filter((x) => x.type === 'table')) t.rows = await conn.all(`SELECT * FROM ${t.name}`);
  return out;
}

test('a start stopped at any statement leaves whole steps only: the next one finishes, to the same database', async () => {
  const whole = stoppable();
  await openDb(whole.conn);
  const statements = whole.seen();
  const made = await everything(whole.conn);
  for (let n = 0; n < statements; n++) {
    const { conn, arm } = stoppable();
    arm(n);
    await expect(openDb(conn)).rejects.toThrow('stopped here');
    await openDb(conn);
    expect([n, await everything(conn)]).toEqual([n, made]);
  }
}, 60_000);

const MANY = 1001; // one more row than one statement takes
const many = (f) => Array.from({ length: MANY }, (_, i) => f(i));
const obs = (i) => ({ stream_uuid: `s${i}`, name: `n${i}`, meta: null, ts: 1000, value: i });
const pred = (i) => ({ stream_uuid: `s${i}`, made_at: 100, model: 'm', t1: 1, t2: 2, observed_at: '1000', hash: 'h', obs_ts: 1000 });
const spec = (i) => [`s${i}`, { spec: {}, score: 1, generation: 0, accepted: 0 }];
const fit = (i) => ({ uuid: `s${i}`, spec: '{}', score: 2, persist: 3, influence: null, fit_key: 'k' });
const watch = (i) => ({ uuid: `w${i}`, pubkey: 'p', stream_name: `s${i}`, kind: 'pred', cadence_seconds: 60, seen_at: 5 });

/** Each write of more than one statement: what is there before it, the call, and where its `MANY` rows are then. */
const WRITES = {
  addObservations: [() => {}, (db) => db.addObservations(many(obs)), ['streams', 'observations']],
  addHistories: [
    (db) => db.addObservations(many(obs)),
    (db) => db.addHistories(many((i) => ({ uuid: `s${i}`, rows: [{ ts: 10, value: i }] })), 2000),
    ['observations WHERE ts = 10', 'streams WHERE history_at = 10'],
  ],
  saveSpecs: [() => {}, (db) => db.saveSpecs(new Map(many(spec)), 100), ['model_specs']],
  saveFits: [
    (db) => db.saveSpecs(new Map(many(spec)), 100),
    async (db) => { expect(await db.saveFits(many(fit), 200)).toBe(MANY); }, // how many took it
    ['model_specs WHERE score = 2'],
  ],
  addPredictions: [
    (db) => db.addObservations(many(obs)),
    (db) => db.addPredictions(many(pred)),
    ['predictions', 'streams WHERE predicted_ts = 1000'],
  ],
  markSent: [(db) => db.addPredictions(many(pred)), (db) => db.markSent(many((i) => i + 1), 200), ["predictions WHERE status = 'sent'"]],
  saveWatch: [() => {}, (db) => db.saveWatch(many(watch)), ['watch_streams']],
  retainWatch: [
    async (db) => {
      await db.saveWatch([watch(1), watch(2)]);
      await db.addWatchObservation({ stream_uuid: 'w2', seq: 1, ts: 1, value: 1, received_at: 1, event_id: 'e' });
    },
    (db) => db.retainWatch(['w1']),
    [],
  ],
  addRelayObservation: [
    (db) => db.subscribeRelay({ uuid: 'r', stream_name: 's', provider_pubkey: 'p', now: 1 }),
    (db) => db.addRelayObservation({ stream_uuid: 'r', seq: 1, ts: 1, value: 1, event_id: 'e', received_at: 1 }),
    [],
  ],
};

describe('a write of several statements is all or nothing', () => {
  const ready = async (before) => {
    const s = stoppable();
    const db = await openDb(s.conn);
    await before(db);
    return { ...s, db };
  };

  test.each(Object.keys(WRITES))('%s: stopped at any of them, nothing of it is kept, and the call can be made again', async (name) => {
    const [before, write, rows] = WRITES[name];
    const whole = await ready(before);
    whole.arm();
    const answer = await write(whole.db);
    const statements = whole.seen();
    expect(statements).toBeGreaterThan(3); // BEGIN, two writes or more, COMMIT
    for (const where of rows) expect([where, (await whole.conn.all(`SELECT count(*) AS n FROM ${where}`))[0].n]).toEqual([where, MANY]);
    const after = await everything(whole.conn);

    const s = await ready(before);
    const kept = await everything(s.conn);
    for (let n = 0; n < statements; n++) {
      s.arm(n);
      await expect(write(s.db)).rejects.toThrow('stopped here');
      s.arm();
      expect([n, await everything(s.conn)]).toEqual([n, kept]);
    }
    expect(await write(s.db)).toEqual(answer);
    expect(await everything(s.conn)).toEqual(after);
  }, 60_000);
});
