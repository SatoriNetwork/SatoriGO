// The numbers the database is handed. SQLite keeps NaN as NULL (the site's DuckDB kept NaN), so a column that is NOT NULL
// refuses it and its whole call with it; and a STRICT INTEGER column refuses a fraction.
import { beforeEach, describe, expect, test } from 'vitest';
import { memoryConn } from '../../test/memory-db.js';
import { normalizeObservation } from '../central/index.js';
import { cycle } from '../neuron/index.js';
import { createWatch } from '../neuron/records.js';
import { generateNostrSecret, signEvent } from '../nostr/event.js';
import { announceEvent, catalog, numericValue } from '../nostr/satori.js';
import { DEFAULT_CADENCE_S } from '../window.js';
import { openDb } from './index.js';

let conn;
let db;
beforeEach(async () => {
  conn = await memoryConn();
  db = await openDb(conn);
});

describe('NaN', () => {
  const T0 = 1_700_000_000;

  test('neither intake hands one on: an observation from the Service is dropped, a relay value is no number', () => {
    const bad = [NaN, Infinity, -Infinity, 'nan', 'inf', '1e400'];
    for (const value of bad) expect(normalizeObservation({ stream_uuid: 'u', ts: T0, value })).toBe(null);
    for (const ts of bad) expect(normalizeObservation({ stream_uuid: 'u', ts, value: 1 })).toBe(null);
    for (const v of [...bad, { value: NaN }, { raw: 'nan' }]) expect(numericValue(v)).toBe(null);
  });

  // Finite values so large that the engine's own sums overflow: its phi or its fade weight comes out NaN.
  const HARD = { phi: (i) => (i % 4 < 2 ? 1e200 : -1e200), weight: (i) => (i % 4 < 2 ? 1.7e308 : -1.7e308) };

  test.each(Object.keys(HARD))('the engine can hand one as %s: its row and its poll are kept, the number reads null', async (number) => {
    const batch = Array.from({ length: 60 }, (_, i) => ({ stream_uuid: 'hard', ts: T0 + i * 43_200, value: HARD[number](i) }));
    let sent;
    const central = {
      observations: async () => batch,
      submitPredictions: async (items) => { sent = items; return { successful: items.length }; },
    };
    const handed = [];
    const spy = { ...db, addPredictions: (list) => { handed.push(...list); return db.addPredictions(list); } };
    const { poll } = await cycle({ db: spy, central, seed: 'seed', backfill: async () => {} });

    expect(handed.map((p) => p[number])).toEqual([NaN]); // the engine did hand it
    expect([poll.error, poll.predicted]).toEqual([undefined, 1]);
    const [row] = await db.predictions('hard');
    expect(row[number]).toBe(null);
    expect([Number.isFinite(row.t1), Number.isFinite(row.t2), row.status]).toEqual([true, true, 'sent']);
    expect(sent).toHaveLength(1);
  });

  test("retrain's and the training pass's writers only fill columns that take one: a NaN there loses no row", async () => {
    const spec = { spec: {}, score: 1, persist: 1, generation: 0, accepted: 0 };
    const fit = (uuid, n) => ({ uuid, spec: '{}', score: n, persist: n, influence: null, fit_key: 'k' });
    await db.saveSpecs(new Map([['u', spec], ['v', spec]]), T0);
    expect(await db.saveFits([fit('u', NaN), fit('v', 2)], T0)).toBe(2);
    expect([...(await db.specs()).values()].map((r) => [r.score, r.persist])).toEqual([[null, null], [2, 2]]);
    expect(await db.saveRetrained({ uuid: 'v', from: '{}', spec: {}, score: NaN, persist: NaN, influence: null, fit_key: 'k', retrain: {} }, T0)).toBe(1);
    await db.subscribeRelay({ uuid: 'r', stream_name: 's', provider_pubkey: 'p', now: T0 });
    await db.addRelayPrediction({ stream_uuid: 'r', seq: 1, value: '1', made_at: T0, event_id: 'e', relays: 0 });
    await db.setRelayFit('r', 1, { score: NaN, persist: NaN, tests: 0 });
    const relay = await db.relayStream('r');
    expect([relay.p_seq, relay.p_score, relay.p_persist, relay.p_tests]).toEqual([1, null, null, 0]);
  });

  test('Infinity, the other number a backtest of such a stream gives, is kept as it is', async () => {
    await db.saveSpecs(new Map([['u', { spec: {}, score: Infinity, persist: Infinity, generation: 0, accepted: 0 }]]), T0);
    const { score, persist } = (await db.specs()).get('u');
    expect([score, persist]).toEqual([Infinity, Infinity]);
  });
});

test('a fraction handed to any writer of a whole-number column is stored whole', async () => {
  const F = 1000.5;
  await db.addObservations([{ stream_uuid: 'u', name: 'n', meta: null, ts: F, value: 1 }]);
  await db.addHistories([{ uuid: 'u', rows: [{ ts: 10.5, value: 1 }] }], F);
  await db.addPredictions([{ stream_uuid: 'u', made_at: F, model: 'm', t1: 1, t2: 2, observed_at: '1', hash: 'h', obs_ts: F }]);
  await db.saveSpecs(new Map([['u', { spec: {}, score: 1, generation: 1.5, accepted: 1.5 }]]), F);
  await db.saveFits([{ uuid: 'u', spec: '{}', score: 1, persist: 1, influence: null, fit_key: 'k' }], F);
  expect(await db.saveRetrained({ uuid: 'u', from: '{}', spec: {}, score: 1, persist: 1, influence: null, fit_key: 'k', retrain: {} }, F)).toBe(1);
  await db.subscribeRelay({ uuid: 'r', stream_name: 's', provider_pubkey: 'p', cadence_seconds: 1.5, now: F });
  await db.setRelayPredPlace('r', F, 2.5);
  await db.nextPredSeq('r');
  await db.addRelayObservation({ stream_uuid: 'r', seq: 1.5, ts: F, value: 1, event_id: 'e', received_at: F });
  await db.addRelayPrediction({ stream_uuid: 'r', seq: 4.5, value: '1', obs_seq: 1.5, made_at: F, event_id: 'f', relays: 0.5, score: 1, persist: 1, tests: 5.5 });
  await db.setRelayFit('r', 5, { score: 1, persist: 1, tests: 6.5 });
  await db.setPredictionRelays('r', 5, 1.5);
  await db.saveWatch([{ uuid: 'w', pubkey: 'p', stream_name: 's', kind: 'pred', cadence_seconds: 1.5, seen_at: F }]);
  await db.addWatchObservation({ stream_uuid: 'w', seq: 1.5, ts: F, value: 1, received_at: F, event_id: 'g' });
  const id = await db.addActivity({ at: F, kind: 'k', level: 'ok', data: {} });
  await db.updateActivity(id, { count: 2.5 });

  // every whole-number column of the schema was given one: a column added later asks for its writer here
  const empty = [];
  for (const { name: table } of await conn.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")) {
    for (const { name } of await conn.all("SELECT name FROM pragma_table_info(?) WHERE type = 'INTEGER'", [table])) {
      const [{ n }] = await conn.all(`SELECT count(${name}) AS n FROM ${table}`);
      if (!n) empty.push(`${table}.${name}`);
    }
  }
  expect(empty).toEqual(['relay_streams.unsubscribed_at']); // nothing writes it any more
});

test('a cadence a stranger announces past what a whole-number column holds counts as none announced, and refuses no write', async () => {
  const secret = generateNostrSecret();
  const announced = (stream, cadence_seconds) => signEvent(announceEvent({ stream_name: `${stream}_pred`, cadence_seconds,
    metadata: { source_stream_name: stream, source_provider_pubkey: 'a'.repeat(64) } }, 1_700_000_000), secret);
  const watch = createWatch({ db, me: null, now: () => 1_700_000_000 });
  await watch.apply(catalog([announced('huge', 1e300), announced('hourly', 3600)]));
  expect((await db.watchStreams()).map((r) => [r.stream_name, r.cadence_seconds]).sort()).toEqual(
    [['hourly', 3600], ['hourly_pred', 3600], ['huge', DEFAULT_CADENCE_S], ['huge_pred', DEFAULT_CADENCE_S]]);
  // and the database's own guard, for a writer handed one all the same
  await db.saveWatch([{ uuid: 'w', pubkey: 'p', stream_name: 'w', kind: 'pred', cadence_seconds: 1e300, seen_at: 1 }]);
  expect((await db.watchStreams()).find((r) => r.stream_name === 'w').cadence_seconds).toBe(null);
  expect(await db.subscribeRelay({ uuid: 'r', stream_name: 's', provider_pubkey: 'p', cadence_seconds: 1e300, now: 1 }))
    .toMatchObject({ cadence_seconds: null });
});
