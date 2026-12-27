// Ordered migrations. Never edit a shipped entry: append a new one. In SQLite's SQL, the tables STRICT (a column holds
// only its type, as DuckDB's do); a boolean is an INTEGER, 1 or 0; a sequence is AUTOINCREMENT (an id is never reused).
// meta.schema_version holds how many have run. An entry is SQL, or a function
// given the meta rows ({ get, set, remove }) for what SQL can't do; each runs
// in its own transaction. Mark each new one in ADDITIVE when it is.
/**
 * The migrations (by number, from 1) that only add what an older build can live without: a new table, or a nullable
 * column that no code before it reads and whose null means "not yet" (computed again, asked again). An older build
 * may open a database whose newer migrations are all additive (docs/design/storage.md#migrations): a rollback, or an
 * old cache offline, does not dead-end. Not additive: a table dropped or recreated (1, 2), a column the code must keep
 * in step at every write (5's obs_*, 9's predicted_ts), the keys' move (7), rows rewritten (10). 15 rewrites words an older
 * build only displays, and writes again in its own: it lives with either.
 */
export const ADDITIVE = new Set([3, 4, 6, 8, 11, 12, 13, 14, 15, 17, 18]);

export const MIGRATIONS = [
  // 1 (step 1): streams fetched from a URL; times in ms.
  `CREATE TABLE streams (name TEXT PRIMARY KEY, url TEXT NOT NULL,
     path TEXT NOT NULL, interval_s INTEGER NOT NULL, created_at REAL NOT NULL,
     last_error TEXT, last_error_at REAL) STRICT;
   CREATE TABLE observations (stream TEXT NOT NULL, ts REAL NOT NULL, value REAL NOT NULL) STRICT;
   CREATE TABLE predictions (id INTEGER PRIMARY KEY AUTOINCREMENT,
     stream TEXT NOT NULL, ts REAL NOT NULL, target_ts REAL NOT NULL,
     value REAL NOT NULL, model TEXT NOT NULL, address TEXT NOT NULL,
     message TEXT NOT NULL, signature TEXT NOT NULL, published_at REAL) STRICT;`,
  // 2 (step 3): central's streams replace them (docs/design/central.md). Times
  // are unix seconds, as central and Satori Lite keep them. observations is
  // Lite's StreamStore: one row per (stream, whole second), insert or ignore.
  // predictions: status 'pending' until a batch with successful > 0 takes it.
  `DROP TABLE predictions; DROP TABLE observations; DROP TABLE streams;
   CREATE TABLE streams (uuid TEXT PRIMARY KEY, name TEXT NOT NULL, meta TEXT) STRICT;
   CREATE TABLE observations (stream_uuid TEXT NOT NULL, ts INTEGER NOT NULL, value REAL NOT NULL,
     PRIMARY KEY (stream_uuid, ts)) STRICT;
   CREATE TABLE predictions (id INTEGER PRIMARY KEY AUTOINCREMENT,
     stream_uuid TEXT NOT NULL, made_at REAL NOT NULL, model TEXT NOT NULL,
     t1 REAL NOT NULL, t2 REAL NOT NULL, observed_at TEXT NOT NULL, hash TEXT NOT NULL,
     status TEXT NOT NULL DEFAULT 'pending', sent_at REAL) STRICT;`,
  // 3 (step 4): the engine's AR coefficient and fade weight (docs/design/engine.md);
  // null for `naive` and for older rows.
  `ALTER TABLE predictions ADD COLUMN phi REAL;
   ALTER TABLE predictions ADD COLUMN weight REAL;`,
  // 4 (step 5): relay (Nostr) streams, apart from central's, as Lite's network.db
  // (docs/design/nostr.md#storage-migration-4). uuid = Lite's relay model uuid.
  // relay_streams: a subscription and its `_pred` publication (created_at, last seq).
  // relay_observations: deduped on the event id and on (stream, seq); value is
  // the unwrapped number or null. relay_predictions: what we published, to how many relays.
  `CREATE TABLE relay_streams (uuid TEXT PRIMARY KEY, stream_name TEXT NOT NULL, provider_pubkey TEXT NOT NULL,
     name TEXT, cadence_seconds INTEGER, meta TEXT, active INTEGER NOT NULL, subscribed_at INTEGER NOT NULL,
     unsubscribed_at INTEGER, pred_created_at INTEGER NOT NULL, pred_seq INTEGER NOT NULL DEFAULT 0) STRICT;
   CREATE TABLE relay_observations (stream_uuid TEXT NOT NULL, seq INTEGER NOT NULL, ts INTEGER, value REAL,
     raw TEXT, event_id TEXT NOT NULL UNIQUE, received_at INTEGER NOT NULL, PRIMARY KEY (stream_uuid, seq)) STRICT;
   CREATE TABLE relay_predictions (stream_uuid TEXT NOT NULL, seq INTEGER NOT NULL, value TEXT NOT NULL,
     model TEXT, obs_seq INTEGER, made_at INTEGER NOT NULL, event_id TEXT NOT NULL, relays INTEGER NOT NULL,
     PRIMARY KEY (stream_uuid, seq)) STRICT;`,
  // 5 (step 5 review): each relay stream keeps its latest observation, latest
  // prediction and observation count on its row, set at insert time, so the
  // status (on every change) reads one row per stream, not every observation.
  // (arg_max: in SQLite, a query's bare columns come from the row that holds its one max())
  `ALTER TABLE relay_streams ADD COLUMN observations INTEGER DEFAULT 0;
   ALTER TABLE relay_streams ADD COLUMN obs_seq INTEGER;
   ALTER TABLE relay_streams ADD COLUMN obs_ts INTEGER;
   ALTER TABLE relay_streams ADD COLUMN obs_value REAL;
   ALTER TABLE relay_streams ADD COLUMN obs_raw TEXT;
   ALTER TABLE relay_streams ADD COLUMN obs_received_at INTEGER;
   ALTER TABLE relay_streams ADD COLUMN p_seq INTEGER;
   ALTER TABLE relay_streams ADD COLUMN p_value TEXT;
   ALTER TABLE relay_streams ADD COLUMN p_model TEXT;
   ALTER TABLE relay_streams ADD COLUMN p_made_at INTEGER;
   ALTER TABLE relay_streams ADD COLUMN p_relays INTEGER;
   UPDATE relay_streams SET observations = x.n, obs_seq = x.seq, obs_ts = x.ts, obs_value = x.value, obs_raw = x.raw,
     obs_received_at = x.received_at
   FROM (SELECT stream_uuid, count(*) AS n, max(seq) AS seq, ts, value, raw, received_at FROM relay_observations
     GROUP BY stream_uuid) x
   WHERE x.stream_uuid = relay_streams.uuid;
   UPDATE relay_streams SET p_seq = x.seq, p_value = x.value, p_model = x.model, p_made_at = x.made_at, p_relays = x.relays
   FROM (SELECT stream_uuid, max(seq) AS seq, value, model, made_at, relays FROM relay_predictions GROUP BY stream_uuid) x
   WHERE x.stream_uuid = relay_streams.uuid;`,
  // 6 (bvar): each central target's champion spec, drawn from the identity and
  // evolved after each poll (docs/design/engine.md#bvar-a-model-per-central-stream-unique-to-each-neuron):
  // spec = JSON {companions, lambda1, lambda2}; score = its backtest error (null
  // until 5 origins); generation = mutations proposed; accepted = mutations kept.
  // streams.history_at: how far central's history is fetched for the stream, a row's time (null = never fetched).
  `CREATE TABLE model_specs (target_uuid TEXT PRIMARY KEY, spec TEXT NOT NULL, score REAL,
     generation INTEGER NOT NULL DEFAULT 0, accepted INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL) STRICT;
   ALTER TABLE streams ADD COLUMN history_at INTEGER;`,
  // 7 (2026-10-16): on the site, the keys move from the Docker app's texts into meta `keys`. A phone's database never
  // held them (this section makes and imports no keys): the number stays, nothing runs.
  async () => {},
  // 8 (2026-10-16): the activity log Home's health is read from (docs/design/health.md#the-activity-log).
  // ts: when (the API's `at`); last_ts: a merged row's last change (`until`: a session's heartbeat, a repeated
  // failure); level: ok | warn | bad | idle; data: JSON; count and mkey: how many identical events a merged row
  // stands for, and its key. (The site's columns are not `at` and `until`: DuckDB keeps those words.)
  `CREATE TABLE activity (id INTEGER PRIMARY KEY AUTOINCREMENT, ts REAL NOT NULL, last_ts REAL,
     kind TEXT NOT NULL, level TEXT NOT NULL, data TEXT, count INTEGER NOT NULL DEFAULT 1, mkey TEXT) STRICT;`,
  // 9 (2026-10-17): streams.predicted_ts, the observation (its ts) the stream's latest prediction was made from,
  // so a poll predicts every stream whose latest observation has none, not only those with a new row
  // (docs/design/central.md#deviations-from-satori-lite-and-why). Which observation an earlier prediction came from
  // is not known: a stream predicted before counts as predicted through its latest one (never predicted twice).
  `ALTER TABLE streams ADD COLUMN predicted_ts INTEGER;
   UPDATE streams SET predicted_ts = (SELECT max(o.ts) FROM observations o WHERE o.stream_uuid = streams.uuid)
   WHERE EXISTS (SELECT 1 FROM predictions p WHERE p.stream_uuid = streams.uuid);`,
  // 10 (2026-10-18): the vault's delegatePredictionPower(identity) is called staking (docs/design/base.md): the
  // activity log's earlier rows say it in those words too, so the feed never shows the old ones.
  `UPDATE activity SET data = replace(replace(replace(replace(data, '"undelegate"', '"unstake"'), '"delegate"', '"stake"'),
     'Delegated to this neuron', 'Staked with this neuron'), 'Stopped delegating', 'Unstaked') WHERE kind = 'wallet';
   UPDATE activity SET data = replace(data, 'no prediction power delegated to the identity', 'nothing staked with this neuron'),
     mkey = replace(mkey, 'no prediction power delegated to the identity', 'nothing staked with this neuron') WHERE kind = 'base';`,
  // 11 (2026-10-18): what the Models tab shows for each central target (docs/design/models.md), kept by the poll that
  // ran it: persist = no change's median backtest error on the same origins as `score` (null until 5 origins);
  // influence = JSON [share of the target's own lag, then each companion's] in the bvar forecast (null: not bvar).
  // Specs stored before have both null until their next poll.
  `ALTER TABLE model_specs ADD COLUMN persist REAL;
   ALTER TABLE model_specs ADD COLUMN influence TEXT;`,
  // 12 (2026-10-18): the training pass (docs/design/models.md#the-training-pass). model_specs.fit_key: the data the
  // score, persist and influence were computed on (the spec's λs and each input's row count and newest time); a spec
  // whose key is not its data's now is scored again from the stored history, without a poll (null: never, so specs
  // stored before are). relay_streams.p_score, p_persist, p_tests: the latest `_pred`'s backtest, made with it (tests:
  // its origins, 0 for naive; null: not computed, so a `_pred` kept before is scored by the pass).
  `ALTER TABLE model_specs ADD COLUMN fit_key TEXT;
   ALTER TABLE relay_streams ADD COLUMN p_score REAL;
   ALTER TABLE relay_streams ADD COLUMN p_persist REAL;
   ALTER TABLE relay_streams ADD COLUMN p_tests INTEGER;`,
  // 13 (2026-10-18): Retrain (docs/design/models.md#retrain). model_specs.retrain: JSON, the target's retrain asked by
  // the user, kept with its spec: { n (the retrain counter), status 'running' | 'done', asked_at, state (the search's
  // place, to resume), result (the last one's summary) }; null: never asked.
  `ALTER TABLE model_specs ADD COLUMN retrain TEXT;`,
  // 14 (2026-10-20, additive): the track record (docs/design/track-record.md). watch_streams: every prediction stream the
  // neuron watches and each one's source (uuid = relayUuid; kind 'pred' | 'source'; source_uuid: a pred's source; meta:
  // JSON, a pred's announced_at; seen_at: the last scan that selected it; added_at). watch_observations: what each sent
  // and when it arrived here (received_at: this clock, whole seconds rounded up), insert or ignore on (stream, seq) and
  // on the event id. Two new tables: an older build never reads them.
  `CREATE TABLE watch_streams (uuid TEXT PRIMARY KEY, pubkey TEXT NOT NULL, stream_name TEXT NOT NULL,
     kind TEXT NOT NULL, source_uuid TEXT, name TEXT, cadence_seconds INTEGER, meta TEXT,
     seen_at INTEGER NOT NULL, added_at INTEGER NOT NULL) STRICT;
   CREATE TABLE watch_observations (stream_uuid TEXT NOT NULL, seq INTEGER NOT NULL, ts INTEGER, value REAL,
     received_at INTEGER NOT NULL, event_id TEXT NOT NULL UNIQUE, PRIMARY KEY (stream_uuid, seq)) STRICT;`,
  // 15 (2026-10-23): the word "neuron" is phased out for "the Satori app": the activity log's earlier rows say "this
  // app" too ("Staked with this app", "nothing staked with this app"), so the feed never shows the old words.
  `UPDATE activity SET data = replace(data, 'this neuron', 'this app'), mkey = replace(mkey, 'this neuron', 'this app')
   WHERE data LIKE '%this neuron%' OR mkey LIKE '%this neuron%';`,
  // 16 (2026-10-23): the keys record names its keys alias and wallet (docs/design/wallets.md). An older build can't
  // read the record, so not additive.
  async ({ get, set }) => {
    const r = await get('keys');
    if (!r || !('identity' in r || 'vault' in r)) return;
    const { identity, vault, ...rest } = r;
    await set('keys', { ...rest, alias: identity, wallet: vault });
  },
  // 17 (2026-10-23): the activity log's rows in the same words.
  `UPDATE activity SET data = replace(replace(data, 'vault', 'wallet'), 'identity', 'alias')
   WHERE data LIKE '%vault%' OR data LIKE '%identity%';`,
  // 18 (2026-10-25, additive): following a stream is not predicting it (docs/design/nostr.md#follow-and-predict).
  // relay_streams.predict: its `<stream>_pred` is forecast and published; the streams followed before were all
  // predicted, so they stay so.
  `ALTER TABLE relay_streams ADD COLUMN predict INTEGER DEFAULT 1;
   UPDATE relay_streams SET predict = 1 WHERE predict IS NULL;`,
];
