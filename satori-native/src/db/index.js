// The database: SQLite, one connection (driver.js), calls run one at a time in order.
// Times are unix seconds (docs/design/central.md).
//
//   const db = await openDb(conn, close?)    // runs migrations
//   await db.get(key) / db.set(key, value)   // meta, JSON values
//   await db.addObservations(rows) → uuids with a new row / db.history(uuid) → [{ts, value}]
//   await db.centralHistories() → Map(uuid → [{ts, value}]) / db.histories(uuids) / db.specs() / db.saveSpecs(map, at)
//   await db.saveFits(list, at) → how many: the training pass's scores (src/neuron/train.js)
//   await db.setRetrain(uuid, value) / db.saveRetrained(row, at) → how many: Retrain's request and result (src/neuron/retrain.js)
//   await db.needHistory() → [{uuid, since, newest}] / db.addHistories([{uuid, rows}], at) → rows added (older than the newest polled only)
//   await db.keepHistorySpan({ span }) → how many central observations older than the span went
//   await db.unpredicted() → uuids whose latest observation has no prediction made from it
//   await db.addPredictions(list) → ids / db.pending() / db.pendingCount() / db.markSent(ids, at) / db.dropPending(before)
//   await db.resetCentral()                  // the central URL changed
//   await db.streams() / db.predictions(uuidOrName, limit) / db.sparks(n)   // for the UI and agents
//   relay (Nostr) streams, apart from central's (docs/design/nostr.md):
//   db.subscribeRelay(s) / unsubscribeRelay(uuid) / setRelayPredict(uuid, on) / setRelayPredPlace(uuid, created, seq) / relayStream(uuid) / relayStreams({active}) / countActiveRelay()
//   db.addRelayObservation(o) → new? / relayHistory(uuid, windowS?) / pruneRelay({ buckets, now }) / nextPredSeq(uuid) / addRelayPrediction(p) / relayPredictions(uuid, limit)
//   db.setRelayFit(uuid, seq, { score, persist, tests }): a `_pred`'s backtest, kept later (the training pass)
//   the track record (docs/design/track-record.md): db.watchStreams() / saveWatch(rows) / retainWatch(uuids) → streams dropped
//   db.addWatchObservation(o) → new? / watchObservations(uuids, { last }) → Map(uuid → [{seq, ts, value, received_at}]) / watchCounts(uuids)
//   db.pruneWatch({ buckets, now })
//   the activity log (docs/design/health.md): db.addActivity(row) → id / updateActivity(id, fields) / activity(since) / firstSession() / pruneActivity(before)
//   await db.checkpoint() / db.close()
// `conn` is a driver: openPhoneDb() (driver-app.android.js, the app) or openNodeDb() (driver-node.js, the tests).
import { MIGRATIONS, ADDITIVE } from './schema.js';
import { serial } from '../util.js';
import { DEFAULT_CADENCE_S } from '../window.js';

/** How far ahead of its arrival an observation's timestamp may be: max(its stream's cadence, this) s (docs/design/nostr.md#data-growth). */
export const AHEAD_S = 300;
/** A central stream whose newest row is more than this past what its history was last fetched to has a hole: fetched again. */
export const HISTORY_STALE_S = 3600;

/** A value for an INTEGER column: whole, as DuckDB made one of a fraction (the STRICT tables refuse a fraction). */
const int = (x) => (x == null ? null : Math.round(x));
/** `?, ?, …`: n parameters. */
const marks = (n) => Array(n).fill('?').join(', ');
/** Rows of equal length as `(?, ?), (?, ?), …`, their values in one list: `values(part).sql`, `.params`. */
const values = (part) => ({ sql: part.map((r) => `(${marks(r.length)})`).join(', '), params: part.flat() });
const ROWS = 1000; // rows per statement at most (SQLite takes 32,766 parameters in one)
const parts = (list) => Array.from({ length: Math.ceil(list.length / ROWS) }, (_, i) => list.slice(i * ROWS, (i + 1) * ROWS));
/** A relay stream's row, its booleans (SQLite keeps 1 and 0) as booleans. */
const flags = (r) => ({ ...r, active: r.active === 1, predict: r.predict === 1 });

/** How many migrations a build must know to use a database migrated this far: up to the last one that is not additive. */
const readableBy = (n) => Math.max(0, ...Array.from({ length: n }, (_, i) => i + 1).filter((k) => !ADDITIVE.has(k)));

async function migrate(conn) {
  await conn.run('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT) STRICT');
  const metaOf = async (key, on = conn) => {
    const [r] = await on.all('SELECT value FROM meta WHERE key = ?', [key]);
    return r ? JSON.parse(r.value) : undefined;
  };
  let version = (await metaOf('schema_version')) ?? 0;
  if (version > MIGRATIONS.length) {
    // a newer build's: opened as it is when what it added is additive only (it says how much a reader must know)
    const min = await metaOf('schema_min');
    if (Number.isInteger(min) && min <= MIGRATIONS.length) {
      console.warn(`[satori] a newer version's database (schema ${version}; this version knows ${MIGRATIONS.length}): its later migrations are additive, so it opens as it is`);
      return version;
    }
    throw Object.assign(new Error(`This database was written by a newer version of Satori (schema ${version}; this version knows `
      + `${MIGRATIONS.length}) in a way this version can't read. Reload to get the newer version; offline, connect first.`), { newer: true });
  }
  for (; version < MIGRATIONS.length; version++) {
    const step = MIGRATIONS[version];
    await conn.transaction(async (tx) => {
      const meta = {
        get: (key) => metaOf(key, tx),
        set: (key, value) => tx.run('INSERT OR REPLACE INTO meta VALUES (?, ?)', [key, JSON.stringify(value)]),
        remove: (...keys) => tx.run(`DELETE FROM meta WHERE key IN (${marks(keys.length)})`, keys),
      };
      await (typeof step === 'function' ? step(meta) : tx.run(step));
      await tx.run(`INSERT OR REPLACE INTO meta VALUES ('schema_version', '${version + 1}')`);
    });
  }
  if ((await metaOf('schema_min')) !== readableBy(version)) {
    await conn.run(`INSERT OR REPLACE INTO meta VALUES ('schema_min', '${readableBy(version)}')`);
  }
  return version;
}

export async function openDb(conn, closeDb = async () => conn.close()) {
  const version = await migrate(conn);
  // no migration: nothing is read by it that a build without it would miss, and the site's numbers stay the site's
  await conn.run('CREATE INDEX IF NOT EXISTS predictions_stream ON predictions (stream_uuid)');

  const line = serial();
  const inOrder = (fn) => (...args) => line(() => fn(...args));
  // on(a transaction's connection, or the database's): rows(sql, ...params), and changed → how many rows it changed
  const on = (c) => ({ rows: (sql, ...params) => c.all(sql, params), changed: (sql, ...params) => c.run(sql, params) });
  const { rows, changed } = on(conn);
  const run = async (sql, ...params) => void (await changed(sql, ...params));
  const transaction = (fn) => conn.transaction((tx) => fn(on(tx)));
  /**
   * One batch of a prune (pruneRelay, pruneWatch): each stream's rows older than its window, `buckets` of its cadence (a
   * day without one) back from its newest time that is not in the future (`now`), a row with no time by its arrival;
   * and any row more than max(cadence, AHEAD_S) ahead of `now` (stored before the intake refused them: one such row
   * would otherwise move the window past the whole history).
   */
  const pruneBatch = (obsTable, streamTable) => inOrder(async (buckets, batch, now) => {
    const cadence = `(CASE WHEN s.cadence_seconds > 0 THEN s.cadence_seconds ELSE ${DEFAULT_CADENCE_S} END)`; // window.js cadenceOf
    return changed(`DELETE FROM ${obsTable} WHERE rowid IN (
        SELECT o.rowid FROM ${obsTable} o JOIN (
          SELECT s.uuid, n.newest - ? * ${cadence} AS cutoff, ? + max(${cadence}, ?) AS ahead
          FROM ${streamTable} s JOIN (SELECT stream_uuid, max(ts) FILTER (WHERE ts <= ?) AS newest FROM ${obsTable} GROUP BY stream_uuid) n
            ON n.stream_uuid = s.uuid) c ON c.uuid = o.stream_uuid
        WHERE coalesce(o.ts, o.received_at) < c.cutoff OR o.ts > c.ahead LIMIT ?)`, buckets, Math.floor(now), AHEAD_S, Math.floor(now), batch);
  });
  // A stream's newest time, sought in the index: a max() over every stream at once reads every row, and a year of
  // hourly rows is over a million. CROSS JOIN below: the streams first, then each one's rows.
  const NEWEST = '(SELECT max(ts) FROM observations x WHERE x.stream_uuid = s.uuid)';
  /** One batch of keepHistorySpan. */
  const keepSpanBatch = inOrder((span, batch) => changed(`DELETE FROM observations WHERE rowid IN (
        SELECT o.rowid FROM (SELECT s.uuid, s.history_at, ${NEWEST} AS newest FROM streams s) c
          CROSS JOIN observations o ON o.stream_uuid = c.uuid AND o.ts < min(coalesce(c.history_at, c.newest), c.newest) - ?
        LIMIT ?)`, span, batch));
  const pruneWatchBatch = pruneBatch('watch_observations', 'watch_streams');
  const pruneRelayBatch = pruneBatch('relay_observations', 'relay_streams');
  /** A batch's DELETE (`one`, its own call in the queue) until one takes fewer than `batch`. → how many went */
  const inBatches = async (batch, one) => {
    let total = 0;
    for (;;) {
      const n = await one();
      total += n;
      if (n < batch) return total;
    }
  };
  const prune = (batchOf, { buckets, batch = 10_000, now = Date.now() / 1000 }) => inBatches(batch, () => batchOf(buckets, batch, now));

  return {
    version,
    get: inOrder(async (key) => {
      const [row] = await rows('SELECT value FROM meta WHERE key = ?', key);
      return row ? JSON.parse(row.value) : undefined;
    }),
    set: inOrder((key, value) => run('INSERT OR REPLACE INTO meta VALUES (?, ?)', key, JSON.stringify(value))),

    /** One row per stream: its latest observation and our latest prediction. */
    streams: inOrder(() => rows(`
      SELECT s.uuid, s.name, s.meta,
        (SELECT count(*) FROM observations x WHERE x.stream_uuid = s.uuid) AS observations,
        o.ts AS obs_ts, o.value AS obs_value,
        p.model, p.t1, p.t2, p.phi, p.weight, p.made_at, p.status, p.sent_at,
        m.spec, m.score, m.persist, m.influence, m.generation, m.accepted, m.updated_at AS spec_at, m.fit_key, m.retrain, s.history_at
      FROM streams s
      LEFT JOIN model_specs m ON m.target_uuid = s.uuid
      LEFT JOIN observations o ON o.stream_uuid = s.uuid
        AND o.ts = (SELECT max(ts) FROM observations x WHERE x.stream_uuid = s.uuid)
      LEFT JOIN predictions p ON p.id = (SELECT max(id) FROM predictions x WHERE x.stream_uuid = s.uuid)
      ORDER BY s.name, s.uuid`)),

    /** Each central stream's last `n` observations, oldest first: { uuid: [value] } (Home's trend lines). */
    sparks: inOrder(async (n = 24) => {
      const out = {};
      for (const r of await rows(`SELECT o.stream_uuid, o.value FROM streams s
        CROSS JOIN observations o ON o.stream_uuid = s.uuid AND o.ts >= coalesce((SELECT ts FROM observations x
          WHERE x.stream_uuid = s.uuid ORDER BY ts DESC LIMIT 1 OFFSET ?), -9e18)
        ORDER BY o.stream_uuid, o.ts`, n - 1)) {
        (out[r.stream_uuid] ??= []).push(r.value);
      }
      return out;
    }),

    /**
     * Upsert each row's stream (its last row in the list names it); insert or ignore the observations (a second
     * seen twice keeps the first). Two statements, one commit. The uuids that got a new row, in the list's order.
     */
    addObservations: inOrder(async (list) => {
      if (!list.length) return [];
      const streams = [...new Map(list.map((o) => [o.stream_uuid, o])).values()];
      const added = await transaction(async (tx) => {
        for (const part of parts(streams)) {
          const v = values(part.map((o) => [o.stream_uuid, o.name, o.meta]));
          await tx.changed(`INSERT INTO streams (uuid, name, meta) VALUES ${v.sql}
            ON CONFLICT (uuid) DO UPDATE SET name = excluded.name, meta = excluded.meta`, ...v.params);
        }
        const out = [];
        for (const part of parts(list)) {
          const v = values(part.map((o) => [o.stream_uuid, int(o.ts), o.value]));
          out.push(...await tx.rows(`INSERT INTO observations VALUES ${v.sql} ON CONFLICT DO NOTHING RETURNING stream_uuid`, ...v.params));
        }
        return out;
      });
      const fresh = new Set(added.map((r) => r.stream_uuid));
      return streams.map((o) => o.stream_uuid).filter((u) => fresh.has(u));
    }),
    /** A stream's observations, oldest first: [{ts, value}]. */
    history: inOrder((uuid) => rows('SELECT ts, value FROM observations WHERE stream_uuid = ? ORDER BY ts', uuid)),
    /** Every central stream's observations, oldest first, in one read: Map(uuid → [{ts, value}]). */
    centralHistories: inOrder(async () => {
      const out = new Map();
      for (const r of await rows(`SELECT o.stream_uuid, o.ts, o.value FROM observations o
        JOIN streams s ON s.uuid = o.stream_uuid ORDER BY o.stream_uuid, o.ts`)) {
        let list = out.get(r.stream_uuid);
        if (!list) out.set(r.stream_uuid, (list = []));
        list.push({ ts: r.ts, value: r.value });
      }
      return out;
    }),
    /** Some streams' observations in one read, oldest first: Map(uuid → [{ts, value}]), in the order asked (the Models tab's drill-in). */
    histories: inOrder(async (uuids) => {
      const out = new Map(uuids.map((u) => [u, []]));
      if (!uuids.length) return out;
      for (const r of await rows(`SELECT stream_uuid, ts, value FROM observations
        WHERE stream_uuid IN (${marks(uuids.length)}) ORDER BY stream_uuid, ts`, ...uuids)) out.get(r.stream_uuid).push({ ts: r.ts, value: r.value });
      return out;
    }),
    /**
     * Central streams whose history to fetch: never fetched (history_at null), or with a newest row over HISTORY_STALE_S
     * past history_at. since: the newest stored row at or before history_at (null: none), where it is whole to; not
     * history_at itself, which a database from before holds as the device's clock. newest: its newest row's time.
     */
    needHistory: inOrder(() => rows(`SELECT uuid, since, newest FROM (SELECT s.uuid, s.history_at,
        (SELECT max(ts) FROM observations x WHERE x.stream_uuid = s.uuid AND x.ts <= s.history_at) AS since,
        ${NEWEST} AS newest FROM streams s)
      WHERE history_at IS NULL OR newest > history_at + ${HISTORY_STALE_S}
      ORDER BY uuid`)),
    /**
     * Streams' history from central, [{ uuid, rows: [{ts, value}] }], in one commit: for each, insert or ignore the rows older than its newest stored (polled) one, so a backfill
     * never pre-empts a poll's new row; mark them fetched: history_at = the stream's newest row then, or the fetch's
     * newest if older (a row stored meanwhile is past what was fetched). Central's time; `at`, the clock, only for a
     * stream with no rows, so one central does not know is not asked again. → how many rows were added
     */
    addHistories: inOrder(async (list, at) => {
      if (!list.length) return 0;
      return transaction(async (tx) => {
        let added = 0;
        for (const part of parts(list.flatMap((x) => x.rows.map((o) => [x.uuid, int(o.ts), o.value])))) {
          const v = values(part);
          // a count of the rows inserted, the ignored ones not counted
          added += await tx.changed(`WITH x (u, t, v) AS (VALUES ${v.sql})
            INSERT INTO observations SELECT u, t, v FROM x
            WHERE t < (SELECT max(ts) FROM observations o WHERE o.stream_uuid = x.u)
            ON CONFLICT DO NOTHING`, ...v.params);
        }
        const newest = list.map((x) => [x.uuid, x.rows.length ? int(x.rows.reduce((m, o) => Math.max(m, o.ts), -Infinity)) : null]);
        for (const part of parts(newest)) {
          const v = values(part);
          await tx.changed(`WITH f (u, newest) AS (VALUES ${v.sql})
            UPDATE streams SET history_at = x.t FROM (SELECT u,
                CASE WHEN stored IS NULL THEN ? WHEN newest < stored THEN newest ELSE stored END AS t
              FROM (SELECT f.u, f.newest, (SELECT max(ts) FROM observations o WHERE o.stream_uuid = f.u) AS stored FROM f)) x
            WHERE streams.uuid = x.u`, ...v.params, int(at));
        }
        return added;
      });
    }),
    /**
     * Each central stream keeps what a newcomer is given: the rows within `span` seconds of its newest; older ones go,
     * `batch` at a time. Central's times only, no clock. While the history is not fetched up to the newest row, counted
     * from history_at: a poll after a long absence stores one row far ahead of the rest, and needHistory reads where
     * to fetch from in them. → how many went
     */
    keepHistorySpan: ({ span, batch = 10_000 }) => inBatches(batch, () => keepSpanBatch(span, batch)),
    /** Each target's champion spec: Map(uuid → {spec, score, persist, influence, generation, accepted, updated_at, fit_key, retrain}). */
    specs: inOrder(async () => new Map((await rows('SELECT * FROM model_specs')).map((r) =>
      [r.target_uuid, { spec: JSON.parse(r.spec), score: r.score, persist: r.persist ?? null,
        influence: r.influence == null ? null : JSON.parse(r.influence), generation: r.generation, accepted: r.accepted,
        updated_at: r.updated_at, fit_key: r.fit_key ?? null, retrain: r.retrain == null ? null : JSON.parse(r.retrain) }]))),
    /**
     * Store the specs a poll touched: Map(uuid → {spec, score, persist?, influence?, generation, accepted, fit_key?}). One
     * statement. persist and influence: what the Models tab shows (migration 11); fit_key: the data they were computed on (12).
     */
    saveSpecs: inOrder(async (specs, at) => {
      if (!specs.size) return;
      await transaction(async (tx) => {
        for (const part of parts([...specs])) {
          const v = values(part.map(([u, r]) => [u, JSON.stringify(r.spec), r.score, int(r.generation), int(r.accepted), int(at),
            r.persist, r.influence ? JSON.stringify(r.influence) : null, r.fit_key ?? null]));
          await tx.changed(`INSERT INTO model_specs (target_uuid, spec, score, generation, accepted, updated_at, persist, influence, fit_key)
              VALUES ${v.sql}
            ON CONFLICT (target_uuid) DO UPDATE SET spec = excluded.spec, score = excluded.score, generation = excluded.generation,
              accepted = excluded.accepted, updated_at = excluded.updated_at, persist = excluded.persist, influence = excluded.influence,
              fit_key = excluded.fit_key`, ...v.params);
        }
      });
    }),
    /**
     * The training pass's scores ([{ uuid, spec (the stored text it fit), score, persist, influence, fit_key }]), one
     * statement: only where that spec is still the stored one (a poll that evolved it meanwhile wins); the spec, its
     * generation and accepted untouched; updated_at = at (when it last trained). → how many rows took it
     */
    saveFits: inOrder(async (list, at) => {
      if (!list.length) return 0;
      return transaction(async (tx) => {
        let took = 0;
        for (const part of parts(list)) {
          const v = values(part.map((r) => [r.uuid, r.spec, r.score, r.persist, r.influence ? JSON.stringify(r.influence) : null,
            r.fit_key, int(at)]));
          took += await tx.changed(`WITH x (u, spec, score, persist, influence, fit_key, at) AS (VALUES ${v.sql})
            UPDATE model_specs SET score = x.score, persist = x.persist, influence = x.influence, fit_key = x.fit_key, updated_at = x.at
            FROM x WHERE model_specs.target_uuid = x.u AND model_specs.spec = x.spec`, ...v.params);
        }
        return took;
      });
    }),

    /** A target's retrain (migration 13): the request, its progress, its result, as JSON on its spec's row (null clears it). → rows changed */
    setRetrain: inOrder((uuid, value) => changed('UPDATE model_specs SET retrain = ? WHERE target_uuid = ?',
      value == null ? null : JSON.stringify(value), uuid)),
    /**
     * A retrain's new champion (docs/design/models.md#retrain), one statement: the spec with its fit (score, persist,
     * influence, fit_key: as the poll scores it), generation + 1, accepted + 1, the retrain's summary; only where the
     * stored spec is still `from` (the text it was compared with: a poll that evolved it meanwhile wins). → rows changed
     */
    saveRetrained: inOrder(({ uuid, from, spec, score, persist, influence, fit_key, retrain }, at) => changed(
      `UPDATE model_specs SET spec = ?, score = ?, persist = ?, influence = ?, fit_key = ?,
          generation = generation + 1, accepted = accepted + 1, updated_at = ?, retrain = ?
        WHERE target_uuid = ? AND spec = ?`,
      JSON.stringify(spec), score, persist, influence ? JSON.stringify(influence) : null, fit_key, int(at), JSON.stringify(retrain), uuid, from)),

    /** Central streams whose latest observation has no prediction made from it (newer than predicted_ts). */
    unpredicted: inOrder(async () => (await rows(`SELECT uuid FROM (SELECT s.uuid, s.predicted_ts, ${NEWEST} AS newest FROM streams s)
      WHERE newest IS NOT NULL AND (predicted_ts IS NULL OR newest > predicted_ts) ORDER BY uuid`)).map((r) => r.uuid)),
    /**
     * A poll's predictions, in one transaction; each with an obs_ts (the observation it was made
     * from) marks its stream predicted through it. → their ids, in order
     */
    addPredictions: inOrder(async (list) => {
      if (!list.length) return [];
      const marked = [...new Map(list.filter((p) => p.obs_ts != null).map((p) => [p.stream_uuid, int(p.obs_ts)]))]; // its last
      return transaction(async (tx) => {
        const ids = [];
        // AUTOINCREMENT gives the ids in the list's order
        for (const part of parts(list)) {
          const v = values(part.map((p) => [p.stream_uuid, p.made_at, p.model, p.t1, p.t2, p.phi, p.weight, p.observed_at, p.hash]));
          ids.push(...(await tx.rows(`INSERT INTO predictions (stream_uuid, made_at, model, t1, t2, phi, weight, observed_at, hash)
            VALUES ${v.sql} RETURNING id`, ...v.params)).map((r) => r.id));
        }
        for (const part of parts(marked)) {
          const v = values(part);
          await tx.changed(`WITH x (u, t) AS (VALUES ${v.sql})
            UPDATE streams SET predicted_ts = x.t FROM x WHERE streams.uuid = x.u`, ...v.params);
        }
        return ids.sort((a, b) => a - b);
      });
    }),
    /** The kept queue: every pending prediction, oldest first, with its stream's name. */
    pending: inOrder(() => rows(`SELECT p.*, s.name FROM predictions p JOIN streams s ON s.uuid = p.stream_uuid
      WHERE p.status = 'pending' ORDER BY p.id`)),
    pendingCount: inOrder(async () => (await rows("SELECT count(*) AS n FROM predictions WHERE status = 'pending'"))[0].n),
    markSent: inOrder(async (ids, at) => {
      if (!ids.length) return;
      await transaction(async (tx) => {
        for (const part of parts(ids)) {
          await tx.changed(`UPDATE predictions SET status = 'sent', sent_at = ? WHERE id IN (${marks(part.length)})`, at, ...part);
        }
      });
    }),
    /** The cap on the kept queue: pending predictions made before `before` are deleted. */
    dropPending: inOrder((before) => run("DELETE FROM predictions WHERE status = 'pending' AND made_at < ?", before)),
    /** Another central: its uuids differ, so the pending queue, the stream list, the specs and the last poll/submission/history go. */
    resetCentral: inOrder(async () => {
      await run("DELETE FROM predictions WHERE status = 'pending'");
      await run('DELETE FROM streams');
      await run('DELETE FROM model_specs');
      await run("DELETE FROM meta WHERE key IN ('central_last_poll', 'central_last_submit', 'central_history')");
    }),
    /** The predictions sent that were made in [from, to), oldest first (a day opened on Home). */
    sentBetween: inOrder((from, to) => rows(`SELECT id, stream_uuid, made_at, t2 FROM predictions
      WHERE status = 'sent' AND made_at >= ? AND made_at < ? ORDER BY made_at`, from, to)),
    /** Each stream's observations in [from, to], oldest first: Map uuid → [{ ts, value }]. */
    observationsBetween: inOrder(async (uuids, from, to) => {
      const out = new Map(uuids.map((u) => [u, []]));
      if (!uuids.length) return out;
      for (const r of await rows(`SELECT stream_uuid, ts, value FROM observations WHERE ts >= ? AND ts <= ?
        AND stream_uuid IN (${marks(uuids.length)}) ORDER BY stream_uuid, ts`, Math.floor(from), Math.ceil(to), ...uuids)) {
        out.get(r.stream_uuid).push({ ts: Number(r.ts), value: r.value });
      }
      return out;
    }),
    /** A stream's predictions (by uuid or name), newest first. */
    predictions: inOrder((stream, limit = 20) => rows(`SELECT p.*, s.name FROM predictions p
      JOIN streams s ON s.uuid = p.stream_uuid WHERE p.stream_uuid = ? OR s.name = ? ORDER BY p.id DESC LIMIT ?`,
      stream, stream, limit)),

    // ── relay (Nostr) streams ──
    /**
     * Subscribe (again): active from `now`; a row that exists keeps its
     * pred_created_at and pred_seq. (meta and unsubscribed_at, from migration
     * 4, are no longer written: nothing read them.)
     */
    subscribeRelay: inOrder(async ({ uuid, stream_name, provider_pubkey, name, cadence_seconds, now, predict = false }) => {
      await run(`INSERT INTO relay_streams (uuid, stream_name, provider_pubkey, name, cadence_seconds, active,
          subscribed_at, pred_created_at, pred_seq, predict) VALUES (?, ?, ?, ?, ?, true, ?, ?, 0, ? = 1)
        ON CONFLICT (uuid) DO UPDATE SET name = excluded.name, cadence_seconds = excluded.cadence_seconds,
          active = true, subscribed_at = excluded.subscribed_at, predict = excluded.predict`,
      uuid, stream_name, provider_pubkey, name ?? '', int(cadence_seconds), int(now), int(now), predict ? 1 : 0); // a boolean is kept as 1 or 0
      return flags((await rows('SELECT * FROM relay_streams WHERE uuid = ?', uuid))[0]);
    }),
    /** A restored backup: where its `_pred` stream had got to, so it goes on from there. */
    setRelayPredPlace: inOrder((uuid, created, seq) => run(`UPDATE relay_streams SET pred_created_at = ${Math.trunc(created)}, pred_seq = ${Math.trunc(seq)} WHERE uuid = ?`, uuid)),
    unsubscribeRelay: inOrder((uuid) => run('UPDATE relay_streams SET active = false WHERE uuid = ?', uuid)),
    /** Predict a followed stream (its `<stream>_pred` forecast and published), or only follow it. */
    setRelayPredict: inOrder((uuid, on) => run('UPDATE relay_streams SET predict = (? = 1) WHERE uuid = ?', on ? 1 : 0, uuid)),
    relayStream: inOrder(async (uuid) => (await rows('SELECT * FROM relay_streams WHERE uuid = ?', uuid)).map(flags)[0] ?? null),
    countActiveRelay: inOrder(async () => (await rows('SELECT count(*) AS n FROM relay_streams WHERE active'))[0].n),
    /**
     * Each relay stream, newest subscription first, with its latest observation
     * (obs_*, the highest seq), our latest `_pred` (p_*) and its observation
     * count: all kept on the stream's row at insert time (migration 5).
     */
    relayStreams: inOrder(async ({ active } = {}) =>
      (await rows(`SELECT * FROM relay_streams ${active ? 'WHERE active' : ''} ORDER BY subscribed_at DESC, uuid`)).map(flags)),
    /** Insert or ignore (the event id, or the stream's seq, seen before): true when new (network_db.py:597-636). */
    addRelayObservation: inOrder((o) => transaction(async (tx) => {
      const [seq, ts, at] = [int(o.seq), int(o.ts), int(o.received_at)];
      const fresh = (await tx.rows('INSERT INTO relay_observations VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING seq',
        o.stream_uuid, seq, ts, o.value, o.raw ?? null, o.event_id, at)).length > 0;
      if (fresh) {
        await tx.changed('UPDATE relay_streams SET observations = observations + 1 WHERE uuid = ?', o.stream_uuid);
        await tx.changed(`UPDATE relay_streams SET obs_seq = ?, obs_ts = ?, obs_value = ?, obs_raw = ?, obs_received_at = ?
          WHERE uuid = ? AND (obs_seq IS NULL OR obs_seq < ?)`, seq, ts, o.value, o.raw ?? null, at, o.stream_uuid, seq);
      }
      return fresh;
    })),
    /**
     * The engine's input for a relay stream: [{ts, value}] with a number and a time, oldest first; with `windowS`, only
     * those within that many seconds of its newest (the engine's window, docs/design/nostr.md#data-growth: a year of a
     * 1-minute stream read whole took seconds per observation).
     */
    relayHistory: inOrder((uuid, windowS) => (windowS == null
      ? rows(`SELECT ts, value FROM relay_observations WHERE stream_uuid = ? AND value IS NOT NULL AND ts IS NOT NULL ORDER BY ts, seq`, uuid)
      : rows(`SELECT ts, value FROM relay_observations WHERE stream_uuid = ? AND value IS NOT NULL AND ts IS NOT NULL
          AND ts >= (SELECT max(ts) FROM relay_observations WHERE stream_uuid = ? AND value IS NOT NULL) - ? ORDER BY ts, seq`,
        uuid, uuid, windowS))),
    /**
     * Each relay stream's observations older than its window (`buckets` of its cadence, a day when it has none, back
     * from its newest time not after `now`; a row with no time of its own by its arrival), and any more than
     * max(cadence, AHEAD_S) ahead of `now`, deleted `batch` at a time, each batch its own statement in the queue so other
     * calls go between. The streams' counts stay what was received. → how many went
     */
    pruneRelay: (o) => prune(pruneRelayBatch, o),
    /** The `_pred` seq for the next publish: last + 1, kept (network_db.py:835-848). */
    nextPredSeq: inOrder(async (uuid) =>
      (await rows('UPDATE relay_streams SET pred_seq = pred_seq + 1 WHERE uuid = ? RETURNING pred_seq', uuid))[0].pred_seq),
    /** A `_pred` we publish, and on its stream's row (the latest): with its backtest (score, persist, tests) when it has one. */
    addRelayPrediction: inOrder(async (p) => {
      const [seq, madeAt, relays] = [int(p.seq), int(p.made_at), int(p.relays)];
      await run('INSERT INTO relay_predictions VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        p.stream_uuid, seq, p.value, p.model ?? null, int(p.obs_seq), madeAt, p.event_id, relays);
      await run(`UPDATE relay_streams SET p_seq = ?, p_value = ?, p_model = ?, p_made_at = ?, p_relays = ?, p_score = ?,
          p_persist = ?, p_tests = ? WHERE uuid = ? AND (p_seq IS NULL OR p_seq < ?)`,
      seq, p.value, p.model ?? null, madeAt, relays, p.score, p.persist, int(p.tests), p.stream_uuid, seq);
    }),
    /** The latest `_pred`'s backtest, computed later (the training pass): only while `seq` is still the latest. */
    setRelayFit: inOrder((uuid, seq, { score, persist, tests }) => run(`UPDATE relay_streams SET p_score = ?, p_persist = ?,
      p_tests = ? WHERE uuid = ? AND p_seq = ?`, score, persist, int(tests), uuid, seq)),
    /** How many relays took a published `_pred` (known after it is kept). */
    setPredictionRelays: inOrder(async (uuid, seq, n) => {
      await run('UPDATE relay_predictions SET relays = ? WHERE stream_uuid = ? AND seq = ?', int(n), uuid, seq);
      await run('UPDATE relay_streams SET p_relays = ? WHERE uuid = ? AND p_seq = ?', int(n), uuid, seq);
    }),
    relayPredictions: inOrder((uuid, limit = 20) =>
      rows('SELECT * FROM relay_predictions WHERE stream_uuid = ? ORDER BY seq DESC LIMIT ?', uuid, limit)),

    // ── the track record (docs/design/track-record.md): watched prediction streams and their sources ──
    /** Every watched stream (watch_streams rows), preds first. */
    watchStreams: inOrder(() => rows('SELECT * FROM watch_streams ORDER BY kind, uuid')),
    /**
     * A scan's selection (watchRows: { uuid, pubkey, stream_name, kind, source_uuid, name, cadence_seconds, meta, seen_at }),
     * one statement: new ones added (added_at = seen_at), known ones updated; added_at kept.
     */
    saveWatch: inOrder(async (list) => {
      if (!list.length) return;
      await transaction(async (tx) => {
        for (const part of parts(list)) {
          const v = values(part.map((r) => [r.uuid, r.pubkey, r.stream_name, r.kind, r.source_uuid, r.name, int(r.cadence_seconds),
            r.meta, int(r.seen_at), int(r.seen_at)]));
          await tx.changed(`INSERT INTO watch_streams (uuid, pubkey, stream_name, kind, source_uuid, name, cadence_seconds, meta, seen_at, added_at)
              VALUES ${v.sql}
            ON CONFLICT (uuid) DO UPDATE SET kind = excluded.kind, source_uuid = excluded.source_uuid, name = excluded.name,
              cadence_seconds = excluded.cadence_seconds, meta = excluded.meta, seen_at = excluded.seen_at`, ...v.params);
        }
      });
    }),
    /** Every watched stream not in `uuids`, and its observations, in one commit. → how many streams went */
    retainWatch: inOrder((uuids) => transaction(async (tx) => {
      const keep = `(${marks(uuids.length)})`; // none: `NOT IN ()`, every one goes
      await tx.changed(`DELETE FROM watch_observations WHERE stream_uuid NOT IN ${keep}`, ...uuids);
      return tx.changed(`DELETE FROM watch_streams WHERE uuid NOT IN ${keep}`, ...uuids);
    })),
    /**
     * Insert or ignore (the stream's seq, or the event id, seen before: the first copy and its arrival stay), only while
     * its stream is watched: one that arrives as a scan drops its stream is not kept after the drop. → true when new
     */
    addWatchObservation: inOrder(async (o) => (await rows(`INSERT INTO watch_observations SELECT ?, ?, ?, ?, ?, ?
        WHERE EXISTS (SELECT 1 FROM watch_streams WHERE uuid = ?) ON CONFLICT DO NOTHING RETURNING seq`,
      o.stream_uuid, int(o.seq), int(o.ts), o.value, int(o.received_at), o.event_id, o.stream_uuid)).length > 0),
    /**
     * Some watched streams' observations in one read: Map(uuid → [{seq, ts, value, received_at}]), each by time (then
     * seq), in the order asked; with `last`, only each stream's last `last` by time (a record reads ~60, not 400 cadences).
     */
    watchObservations: inOrder(async (uuids, { last = null } = {}) => {
      const out = new Map(uuids.map((u) => [u, []]));
      if (!uuids.length) return out;
      const found = await rows(`SELECT stream_uuid, seq, ts, value, received_at FROM (SELECT *,
          row_number() OVER (PARTITION BY stream_uuid ORDER BY ts DESC NULLS LAST, seq DESC) AS newest
          FROM watch_observations WHERE stream_uuid IN (${marks(uuids.length)}))
        ${last == null ? '' : 'WHERE newest <= ?'}
        ORDER BY stream_uuid, ts NULLS LAST, seq`, ...uuids, ...(last == null ? [] : [last]));
      for (const { stream_uuid: u, ...r } of found) out.get(u).push(r);
      return out;
    }),
    /** How many observations each watched stream holds: Map(uuid → n), in the order asked. */
    watchCounts: inOrder(async (uuids) => {
      const out = new Map(uuids.map((u) => [u, 0]));
      if (!uuids.length) return out;
      for (const r of await rows(`SELECT stream_uuid, count(*) AS n FROM watch_observations
        WHERE stream_uuid IN (${marks(uuids.length)}) GROUP BY stream_uuid`, ...uuids)) out.set(r.stream_uuid, r.n);
      return out;
    }),
    /**
     * Each watched stream's observations older than its window (`buckets` of its cadence back from its newest time not
     * after `now`), and any more than max(cadence, AHEAD_S) ahead of `now`, `batch` at a time. → how many went
     */
    pruneWatch: (o) => prune(pruneWatchBatch, o),

    // ── the activity log (docs/design/health.md) ──
    /** One event: { at, kind, level, data, until?, mkey? } → its id. */
    addActivity: inOrder(async ({ at, kind, level, data, until = null, mkey = null }) =>
      (await rows('INSERT INTO activity (ts, last_ts, kind, level, data, mkey) VALUES (?, ?, ?, ?, ?, ?) RETURNING id',
        at, until, kind, level, JSON.stringify(data ?? null), mkey))[0].id),
    /** A merged row's change: any of until, level, data, count. */
    updateActivity: inOrder(async (id, fields) => {
      const COLUMN = { until: 'last_ts = ?', level: 'level = ?', data: 'data = ?', count: 'count = ?' };
      const set = [];
      const args = [];
      for (const [k, v] of Object.entries(fields)) {
        if (!COLUMN[k]) throw new Error(`activity has no ${k} to update`);
        set.push(COLUMN[k]);
        args.push(k === 'data' ? JSON.stringify(v) : k === 'count' ? int(v) : v);
      }
      if (set.length) await run(`UPDATE activity SET ${set.join(', ')} WHERE id = ?`, ...args, id);
    }),
    /** The rows that started or last changed at or after `since`, oldest first, data parsed. */
    activity: inOrder(async (since) => (await rows(`SELECT id, ts, last_ts, kind, level, data, count, mkey FROM activity
      WHERE max(ts, coalesce(last_ts, ts)) >= ? ORDER BY ts, id`, since))
      .map(({ ts, last_ts: until, data, ...r }) => ({ id: r.id, at: ts, until, kind: r.kind, level: r.level,
        data: JSON.parse(data), count: r.count, mkey: r.mkey }))),
    /** When the log's oldest session began (unix seconds), or null. */
    firstSession: inOrder(async () => (await rows("SELECT min(ts) AS at FROM activity WHERE kind = 'open'"))[0].at ?? null),
    /** The 90-day bound: rows that ended before `before` go. */
    pruneActivity: inOrder((before) => run('DELETE FROM activity WHERE max(ts, coalesce(last_ts, ts)) < ?', before)),

    /** Nothing to do: SQLite has a commit in the file when it returns. */
    checkpoint: inOrder(async () => {}),
    close: inOrder(async () => {
      await closeDb();
    }),
  };
}
