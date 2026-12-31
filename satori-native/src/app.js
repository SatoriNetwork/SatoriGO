// The app's wiring: the website's src/main.js, the page taken out. It fills `state` and makes the calls; the frame and the
// screens draw it. The wallet turns Satori on for an account and gives the section that account's alias and Nostr key
// (keys); here each such account has its database, the one in use runs the neuron, and the day's run does the others'.
// What only the wallet signs, the logic asks of the open account's wallet (keys/connect.js over `provider`), and the person
// answers on the wallet's own Sign screen. The day's job with the app closed has no signer.
//
//   app()                          // the phone's, one a JavaScript runtime: { actions, start(), runDaily() }
//   const section = createApp({ db, keys, platform, store? })   // on whatever is given (the tests')
//   await section.start()          // the section opens
//   await section.runDaily()       // the day's job: → { ran, why, … }; what it starts, it stops
//   await section.dailyStatus()    // → { next (unix s, or null), … } as neuron/daily.js's status()
//   section.actions                // what the screens call as `a.…`
//   await section.stop()           // everything this one runs, ended
//
//   db:       { open(path, { onStep }) → the database (db/index.js), made where there is none }
//   keys:     { accounts() → [{ address, name }] Satori is on for, newest first; read(address) → its entry (`created`:
//               when it was turned on) or null; record(entry) → the keys record of it (session.js); restKey() → what
//               seals and opens it }
//   platform: { copy(text), share({ title, url }), reload(), onWake(fn) → stop, nextStart(unix s | null, wallets left),
//               askNotices(), ring (ring.js's `native`), version }
//   provider: (address) → the app's wallet for that account, EIP-1193 (shell/walletProvider.js)
//   store:    { appGet, appPut, readWallets, writeWallets } (wallets.js's)
import './platform/globals'; // first: the day's job loads this file with no frame to install them
import { formatEther, getAddress, isAddress, zeroAddress } from 'viem';
import { state } from './parts/state.js';
import { subscribe } from './parts/reactive.js';
import { box as modelBox } from './parts/models.js';
import { played } from './parts/gameflow.js';
import { createHold } from './parts/hold.js';
import { shortHash, fmtNum } from './parts/format.js';
import { readPref, writePref, GAME_KEY, snapshotOf, readSnapshot, writeSnapshot, dropSnapshot } from './parts/prefs.js';
import { env } from './platform/env.js';
import { DEFAULTS as CHAIN } from './chain/config.js';
import { same, toAccount } from './chain/index.js';
import { connectedWallet } from './keys/connect.js';
import { linkMessage } from './keys/link.js';
import { directionToDisplay, orientationFor } from './chain/streamOrientation.js';
import { createCentral } from './central/index.js';
import { createRingReport } from './ring.js';
import { cycle, registerSession, createPoller, centralStatus as statusOf, firstPollAt, SERVICE_PAUSED } from './neuron/index.js';
import { catchUpAll } from './neuron/schedule.js';
import { modelsOf, modelDetail, DESTS } from './neuron/models.js';
import { createTrainer } from './neuron/train.js';
import { createRetrain } from './neuron/retrain.js';
import { backfillHistory } from './neuron/history.js';
import { createNostr, networkStreams, contractCalls } from './neuron/nostr.js';
import { createDirect } from './neuron/direct.js';
import { callResult, dayOf, dayRange, networkMark } from './neuron/day.js';
import { createBase } from './neuron/base.js';
import { sendsToday } from './neuron/play.js';
import { ROLE_IDS, doneText } from './neuron/roles.js';
import { createReward } from './neuron/reward.js';
import { createPool } from './neuron/pool.js';
import { createActivity } from './neuron/activity.js';
import { healthOf, toneOf } from './neuron/health.js';
import { createWork, workText, leading, HERO } from './neuron/work.js';
import { createDaily } from './neuron/daily.js';
import { createClosedWallets, sendOwn, walletRunner } from './neuron/dailywallet.js';
import { activeOf, pathOf, withAdded, withActive, walletsView, appGet, appPut, readWallets, writeWallets } from './wallets.js';
import { createSession } from './session.js';
import { createActions } from './actions.js';
import { errorWords, isHttps, serial } from './util.js';
import { defaultsFrom, BUILD_DEFAULTS } from './config.js';
import { phone } from './platform/phone';

const WALLET_TASKS = ['stake', 'unstake', 'claim'];
/** The website: what an invite link opens. */
const ORIGIN = 'https://app.satorinet.io';
const NOT_SAFE = "The Safe tab is only for an owner of the Safe that holds the token's keys (docs/design/safe.md).";
const nowS = () => Date.now() / 1000;
const fixAddress = (a) => (isAddress(String(a ?? '').trim()) ? getAddress(String(a).trim()) : '');

/** What a Dev Fee action did, in its card (docs/design/devfee.md#the-cards). */
const DEV_FEE_DONE = {
  claim: (amount) => `Claimed ${amount} SATORI.`,
  trigger: (caller) => (caller ? `Only ${shortHash(caller)} (and you) can trigger your payout now.` : 'Anyone can trigger your payout again.'),
  moveSlot: (to) => `Moved: ${shortHash(to)} holds the slot now.`,
  vote: (to) => `You agreed to redirect it to ${shortHash(to)}.`,
  unvote: () => 'Your agreement is taken back.',
  redirect: (to) => `Redirected to ${shortHash(to)}.`,
  offer: (to) => `Offered to ${shortHash(to)}: it moves when they accept.`,
  accept: () => 'You hold its authority now.',
  giveUp: () => "Given up for good: only its payees' agreement can redirect it now.",
};

export function createApp({ db: databases, keys, platform, provider, store = { appGet, appPut, readWallets, writeWallets }, defaults }) {
  // app.satorinet.io's build's settings in the app (platform/env.js); in Node none is set, as in the site's tests
  const DEFAULTS = defaults ?? defaultsFrom(env, BUILD_DEFAULTS);
  const DEFAULT_CENTRAL = DEFAULTS.central;
  /** android-<package version>+<build>: register's neuron-version and Settings. */
  const VERSION = platform.version;

  let db = null;
  let wallets = null; // the accounts' databases as stored (wallets.js), one an account Satori was ever on for
  let dbPath = ''; // the account in use's database
  let nostr = null; // the Nostr flow
  let central = null;
  let registration = null; // this start's register result
  let wallet = () => null; // the wallet's signer for the account the neuron is up on (walletOf), asked at each act
  let linking = false; // a fresh link is being signed: the entry's link changes under the heartbeat
  let poller = null;
  let base = null; // the Base flow
  let pool = null; // the pool this wallet stakes with (neuron/pool.js): read when the Satori Service page opens
  let reward = null; // the reward address, as the Satori Service keeps it (neuron/reward.js): read with the pool
  let activity = null; // the activity log Home's health reads
  let trainer = null; // the training pass (neuron/train.js)
  let retrain = null; // Retrain (neuron/retrain.js)
  let heartbeat = null;
  let unwake = null;
  let begun = null; // the neuron's first register, then its poll schedule
  /** The poll schedule's timers, so that stop() ends them. */
  const pollTimers = new Set();
  const later = (fn, ms) => {
    const t = setTimeout(() => {
      pollTimers.delete(t);
      fn();
    }, ms);
    pollTimers.add(t);
    return t;
  };
  const cancel = (t) => {
    pollTimers.delete(t);
    clearTimeout(t);
  };

  /** What the neuron is doing now (neuron/work.js): Home's hero and action lines. */
  const work = createWork({ onChange: () => { state.work = work.all(); } });
  /** The keys (session.js): the record and everything read from it, kept nowhere else. */
  const session = createSession({ db: { get: (k) => db.get(k), set: (k, v) => db.set(k, v), checkpoint: () => db.checkpoint() },
    restKey: keys.restKey });

  // ── the accounts ──
  const oneAtATime = serial();
  const addresses = async () => (await keys.accounts()).map((a) => a.address);
  const isOn = (on) => (w) => on.some((a) => same(a, w.address));
  /** An account's database, named by its address: no list, and no order the accounts came in, decides whose a file is. */
  const fileOf = (address, setAsideAt) => `satori-${address.toLowerCase()}${setAsideAt ? `-${setAsideAt}` : ''}.db`;
  /**
   * The stored list brought up to what Satori is on for: a new entry for a new account. The newest is put in use when it
   * was turned on since the last read (`turnedOn`: when the newest then was, as its entry says), or the one in use is
   * off; else the choice stays. An account turned off keeps its entry and its database. → { list, on, accounts }
   */
  const syncWallets = () => oneAtATime(async () => {
    const accounts = await keys.accounts();
    const on = accounts.map((a) => a.address);
    const turnedOn = on.length ? (await keys.read(on[0]))?.created ?? 0 : 0;
    const stored = await store.readWallets();
    let list = stored;
    for (const address of [...on].reverse()) { // the oldest first, so ids follow the order they were turned on
      if (!list) list = { v: 1, active: 1, wallets: [{ id: 1, file: fileOf(address), address }] };
      else if (!list.wallets.some((w) => same(w.address, address))) {
        const added = withAdded(list);
        list = { ...added, active: list.active, wallets: added.wallets.map((w) => (w.id === added.active ? { ...w, address, file: fileOf(address) } : w)) };
      }
    }
    if (on.length && (!stored || turnedOn > stored.turnedOn || !on.some((a) => same(a, activeOf(list).address)))) {
      list = withActive(list, list.wallets.find((w) => same(w.address, on[0])).id);
      dropSnapshot(); // another account is in use: the saved Home is not its own
    }
    if (list && list.turnedOn !== turnedOn) list = { ...list, turnedOn };
    if (list !== stored) await store.writeWallets(list);
    return { list, on, accounts };
  });
  /** What the screens list: the accounts Satori is on for (wallets.js walletsView), each by the name the wallet gives it, or null. */
  const shown = (list, accounts) => {
    if (!list) return { active: 1, wallets: [] };
    const view = walletsView(list);
    return { ...view, wallets: view.wallets.filter(isOn(accounts.map((a) => a.address))).map((w) => ({ ...w, name: accounts.find((a) => same(a.address, w.address)).name || null })) };
  };
  /**
   * The wallet's signer of `address`, the account a neuron is up on. None with no screen (the day's job with the app
   * closed signs nothing), and none once the section is on another account, so that what was asked under one is never
   * signed by another.
   */
  const walletOf = (address) => () => (provider && screened && same(session.walletPublic.evmAddress, address)
    ? connectedWallet({ address, name: 'Your wallet', provider: provider(address) }) : null);
  async function showWallets(list) {
    wallets = list;
    state.wallets = shown(list, await keys.accounts());
  }
  /** The account's keys record stored in its database the first time (the wallet's own setup is turning Satori on). */
  async function adopt(into, address) {
    if (await into.load()) return true;
    const entry = await keys.read(address);
    if (!entry) return false;
    await into.save(keys.record(entry));
    return true;
  }
  // ── the daily run (neuron/daily.js) ──
  /** The accounts not in use, each opened for its run alone (neuron/dailywallet.js). */
  const closedWallets = createClosedWallets({ has: async () => true, open: (p) => databases.open(p, {}), restKey: keys.restKey,
    version: VERSION, defaults: DEFAULTS, ws: false, adopt: (s, w) => adopt(s, w.address) });
  const inPage = walletRunner({ closed: closedWallets, page: () => ({ path: dbPath, screen: state.screen, db, poller, pollNow, base }) });
  const daily = createDaily({
    onChange: readDaily,
    store: { get: store.appGet, put: store.appPut },
    wallets: async () => {
      const { list, on } = await syncWallets();
      return (list?.wallets ?? []).filter(isOn(on));
    },
    runWallet: inPage,
  });
  /**
   * The daily run as it is now: for Settings' row, and its next start to the app, which sets the run's alarm by it, with
   * how many wallets are still to be tried again. Told at every change, while the section runs: the app can be left in
   * any way, some with no time for anything to be read.
   */
  function readDaily() {
    daily.status().then((s) => {
      state.daily = s;
      // With no screen, the day's job tells it itself, before the section ends (dayJob), and asks the person nothing.
      if (screened) {
        tellPhone(s);
        // A ring from outside shows a notification, which needs the person's leave where a run is booked.
        if (s.next != null) platform.askNotices?.().catch((err) => console.warn('[satori] daily run: asking to notify', err));
      }
      return platform.nextStart?.(s.next, s.last?.left ?? 0);
    }).catch((err) => console.warn('[satori] daily run: reading it', err));
  }
  const ringReport = platform.ring && createRingReport({ native: platform.ring, send: (body) => central.phone(body) });
  /** This phone told to the Satori Service (ring.js), by the account in use. Never throws: a warning says it failed. */
  async function tellPhone(status, answered) {
    if (!ringReport || !central || state.screen !== 'home') return;
    try {
      await ringReport({ status, paused: !!(await db.get(SERVICE_PAUSED)), answered });
    } catch (err) {
      console.warn('[satori] daily run: telling the Service of this phone', err);
    }
  }
  /** The daily run, if it is due. */
  function runDue() {
    daily.run().catch((err) => console.error('[satori] daily run', err));
  }
  /** A prediction was sent: the first one saves the time of day the run keeps. */
  function predicted() {
    daily.predicted().catch((err) => console.warn('[satori] daily run: saving its time', err));
  }
  let job = null; // the day's job under way
  /**
   * The day's job: the account in use's neuron up, what is due run, and the latest
   * of each stream that account follows or bought predicted. Then all of it is stopped, unless a screen asked for the
   * section, before, during or meanwhile: what a screen holds is never stopped here.
   */
  function runDaily() {
    return (job ??= dayJob().finally(() => { job = null; }));
  }
  async function dayJob() {
    try {
      // What the heartbeat has not seen yet, the app left first: the account in use turned off, whose neuron is not one to
      // predict with, or the first one turned on. The section ends and is opened on what is on now.
      const on = await addresses();
      if (state.screen === 'setup' ? on.length : state.screen === 'home' && !on.some((a) => same(a, state.wallet))) await end();
      await open();
      await begun;
      const r = await daily.run();
      await settle().catch((err) => console.warn('[satori] daily run: what the account follows', err));
      await tellPhone(await daily.status(), true);
      return r;
    } finally {
      await Promise.all(sends); // out before end() stops the relays, also where the run or settle() fails
      if (!screened) await end();
    }
  }
  /**
   * What the neuron would still do, done while it is up, so that a stop cuts nothing off: what its start began, a poll
   * or a check whose time has come, and the latest of the followed and bought streams (the relays send them to a follow,
   * which has no end to wait for), with all that sends.
   */
  async function settle() {
    if (state.screen !== 'home') return;
    await following; // or a stop would be followed by its relays opening
    await filling;
    await poller.catchUp()?.catch(() => {});
    await poller.idle();
    await base.catchUp()?.catch(() => {});
    await base.idle();
    await nostr.takeLatest();
    await Promise.all(sends);
  }

  // ── what is read ──
  /** status().central: central's state, and the reward address as last read. */
  const centralStatus = async () => ({ ...(await statusOf({ db, central, registration, poller })), reward: reward?.status ?? null });

  async function refresh() {
    state.central = await centralStatus();
    state.streams = await db.streams();
    state.sparks = await db.sparks();
    if (state.streamOpen) state.streamPreds = await db.predictions(state.streamOpen, 10);
  }

  let halted = false; // halt() has come: a run under way ends, none follows it
  /** `fn` one run at a time: calls during a run ask for one more run after it. Never rejects (an error is logged). */
  function coalesce(name, fn) {
    let running = null;
    let stale = false;
    return () => {
      stale = true;
      running ??= (async () => {
        while (stale && !halted) {
          stale = false;
          await fn();
        }
      })().catch((err) => console.error(`[satori] ${name}`, err)).finally(() => { running = null; });
      return running;
    };
  }

  /** The Nostr and Base cards: their status, read again on each change. */
  const refreshNostr = coalesce('nostr status', async () => { state.nostr = await nostr.status(); });
  /** The track record: records() and the open stream's record(), only while Streams shows, at most about once a second. */
  const recordOf = (key) => nostr.record(key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1));
  const refreshRecords = coalesce('records', async () => {
    if (state.tab !== 'streams' || state.screen !== 'home' || !nostr) return;
    state.records = await nostr.records();
    if (state.recordOpen) state.recordDetail = await recordOf(state.recordOpen);
    await new Promise((r) => setTimeout(r, 1000));
  });
  const refreshBase = coalesce('base status', async () => {
    state.base = await base.status();
    void refreshDevFee();
    void refreshAdmin();
    void refreshRoles();
    void refreshSafe();
  });

  /** A special key's tab read: with the Base card at most every 15 min, at once when the tab opens and after its actions. */
  function tabRead(name, slot, read) {
    let at = 0;
    const run = coalesce(name, async () => {
      try {
        await read(); // in place: an action's outcome and the tally stay
        state[slot].error = '';
        at = nowS();
      } catch (err) {
        state[slot].error = errorWords(err);
      }
    });
    return { read: run, refresh: (now = false) => (now || nowS() - at > 900 ? run() : undefined) };
  }
  const { refresh: refreshDevFee } = tabRead('dev fee', 'devFee', async () => {
    const tree = await base.devFee();
    Object.assign(state.devFee, { tree, shown: tree.shown });
  });
  const { refresh: refreshAdmin } = tabRead('admin', 'admin', async () => {
    const { admin, isAdmin } = await base.adminRole();
    const levers = isAdmin ? await base.adminState() : null;
    Object.assign(state.admin, { address: admin, shown: isAdmin, levers });
  });
  const { refresh: refreshRoles } = tabRead('special keys', 'roles', async () => {
    state.roles.of = await base.roles();
  });
  const { refresh: refreshSafe } = tabRead('safe', 'safe', async () => {
    state.safe.safes = (await base.safes()).safes;
  });
  const theSafe = () => {
    const x = state.safe.safes?.[0];
    if (!x) throw new Error(NOT_SAFE);
    return x.address;
  };

  // ── the Models page ──
  async function listModels({ streams, nostrStatus, baseStatus }) {
    return modelsOf({ streams, subscriptions: nostrStatus.subscriptions, lastBatch: baseStatus.lastBatch, baseFits: trainer?.baseFits });
  }
  /** The Models list, the open model with it; then the training pass, when a model lacks a current fit. */
  const refreshModels = coalesce('models', async () => {
    modelBox.list = await listModels({ streams: state.streams, nostrStatus: state.nostr, baseStatus: state.base });
    state.modelsRev++;
    if (state.modelOpen) await loadModel(state.modelOpen);
    if (!halted) trainer?.run();
  });
  const detailOf = (id, { streams, nostrStatus, baseStatus }) => modelDetail({ db, id, streams, subscriptions: nostrStatus.subscriptions,
    lastBatch: baseStatus.lastBatch, baseHistory: (streamId) => base.history(streamId) });
  let modelAsked = 0; // the latest drill-in asked for wins
  /** The open model, (re)computed; its error is shown in place. */
  async function loadModel(id) {
    const n = ++modelAsked;
    try {
      const d = await detailOf(id, { streams: state.streams, nostrStatus: state.nostr, baseStatus: state.base });
      if (n !== modelAsked || state.modelOpen !== id) return;
      if (d) console.info(`[satori] model ${d.id} in ${d.ms} ms`);
      modelBox.detail = d;
      state.modelError = d ? '' : `No such model: ${id}. It may not have predicted yet.`;
    } catch (err) {
      if (n !== modelAsked) return;
      modelBox.detail = null;
      state.modelError = `This model could not be opened: ${errorWords(err)}`;
    }
    state.modelRev++;
  }

  // ── the neuron ──
  /** The stored (or default) central; a new client means a new register result. */
  async function connect() {
    const url = (await db.get('central_url')) || DEFAULT_CENTRAL;
    central = createCentral({ url, alias: session.serviceAlias, version: VERSION });
    registration = null;
    return central;
  }

  /** Register, as Lite does on every start; the result is shown, never thrown. */
  async function registerWith(c) {
    const r = await registerSession(c, session);
    if (c !== central) return; // the URL changed meanwhile
    registration = r;
    console[r.ok && !r.walletMismatch ? 'info' : 'warn']('[satori] central register', c.url, r);
    await refresh();
  }

  /** Central's history for the streams that need it (neuron/history.js): at load and in each poll. Never throws. */
  const backfill = coalesce('history', () => work.run('central', async (step) => {
    const t0 = nowS();
    const r = await backfillHistory({ db, central, onProgress: (done, total) => step('history', done, total) });
    if (r?.streams) console.info('[satori] central history', r);
    if (r?.at >= t0) await activity.history(r); // this run's, not the last one's kept result
  }));

  /** A poll (createPoller's run): its steps are central's work on Home. */
  async function runCycle(report) {
    if (await db.get(SERVICE_PAUSED)) return { paused: true };
    if (!registration?.ok) { // the last register failed: again before each poll until it succeeds
      report('register');
      await registerWith(central);
    }
    const r = await cycle({ db, central, seed: session.alias.pubkey, backfill, report });
    console[r.poll.error || r.submit?.error ? 'warn' : 'info']('[satori] central cycle', r);
    if (r.submit?.successful > 0) predicted();
    await refresh();
    await activity.central(r, state.central.pending);
    if (r.poll?.predicted > 0) publishNetwork(r.poll.at);
    return r;
  }

  /** The account in use's streams under way to the relays: runDaily() answers once they are out. */
  const sends = new Set();
  /** Our own streams to the relays, never failing what made them; once a relay is open (sendOwn). */
  function publishMine(list) {
    const sent = Promise.resolve(list).then((l) => sendOwn(nostr, l))
      .catch((err) => console.warn('[satori] publishing to the relays', err))
      .finally(() => sends.delete(sent));
    sends.add(sent);
  }
  function publishNetwork(since) {
    publishMine(db.streams().then((rows) => networkStreams(rows, since)));
  }
  function publishContract(games, at) {
    publishMine(contractCalls(games, at));
  }

  let following = null; // the relays' start under way
  let filling = null; // central's history under way, at the start
  async function startNeuron() {
    halted = false;
    const { alias, walletPublic } = session;
    state.alias = alias.evmAddress;
    state.serviceAlias = session.serviceAlias.evmAddress;
    state.contractAlias = session.contractAlias.evmAddress;
    state.wallet = walletPublic.evmAddress;
    state.keysFrom = session.from;
    wallet = walletOf(walletPublic.evmAddress);
    await showWallets(wallets);
    state.centralDefault = DEFAULT_CENTRAL;
    activity = createActivity({ db, onChange: () => { state.activityRev++; } });
    await activity.start();
    trainer = createTrainer({ db, work, baseHistory: (streamId) => base.history(streamId),
      read: async () => ({ streams: state.streams, subscriptions: state.nostr.subscriptions, lastBatch: state.base.lastBatch }),
      after: async (r) => {
        console.info('[satori] training pass', r);
        if (r.central) await refresh();
        if (r.nostr) await refreshNostr();
        await refreshModels();
      } });
    retrain = createRetrain({ db, work, seed: () => alias.pubkey, nameOf: (u) => state.streams.find((r) => r.uuid === u)?.name ?? u,
      onChange: () => {
        modelBox.retrains = retrain.all();
        state.retrainRev++;
      },
      after: async (uuid, result) => {
        console.info('[satori] retrain', uuid, result);
        await refresh();
        await refreshModels();
      } });
    state.now = nowS();
    const c = await connect();
    reward = createReward({ central: () => central, work, alias: alias.evmAddress, wallet: walletPublic.evmAddress,
      onChange: (st) => { state.reward = st; } });
    pool = createPool({ central: () => central, wallet: walletPublic.evmAddress, alias: session.serviceAlias.evmAddress,
      onChange: (st) => { state.pool = st; } });
    poller = createPoller(runCycle, { db, work, setTimeout: later, clearTimeout: cancel, onChange: ({ next, running }) => {
      state.now = nowS();
      state.central = { ...state.central, nextPoll: next, polling: running };
    } });
    await refresh();
    nostr = createNostr({ db, key: session.nostr, direct: createDirect({ key: session.nostr, central: () => central, onChange: () => refreshNostr() }),
      aliasPubkey: alias.pubkey, central: () => central, ws: false,
      defaults: { relays: DEFAULTS.relays, centralWrite: DEFAULTS.centralWrite, wss: DEFAULTS.wss },
      onChange: refreshNostr, onPublished: () => activity.published(), onError: (err) => activity.error('nostr', err),
      onRecords: refreshRecords, work,
      scanWanted: () => screened, // the day's job alone reads no catalog: it is for a screen's pages
      alias, walletAddress: walletPublic.evmAddress, wallet, chain: () => base.channels() });
    await refreshNostr();
    base = createBase({ db, alias: session.contractAlias, walletAddress: walletPublic.evmAddress, wallet, central: () => central,
      defaultRpc: DEFAULTS.rpc, origin: ORIGIN, onChange: refreshBase, onCheck: (r) => {
        activity.base(r);
        if (!r.sent) return;
        publishContract(r.sent.games, r.sent.at);
        predicted();
      }, onConfigDiffers: (names, url) => activity.configDiffers(names, url), work, sw: null });
    state.base = { ...state.base, play: await base.play() }; // at once: the Game page never shows the wrong switch
    await refreshBase();
    const signIn = firstPollAt(await db.get('next_poll_at'), nowS()) <= nowS() ? work.start('central') : null;
    signIn?.step('register');
    Object.assign(state, { screen: 'home', cached: null });
    if (state.tab === 'service') readReward();
    // register, as Lite does, then the schedule: a new neuron or a due poll polls at once, a time still ahead is kept
    begun = registerWith(c).catch((err) => console.error('[satori] register', err))
      .then(() => poller.start()).catch((err) => console.error('[satori] poll schedule', err))
      .finally(() => {
        signIn?.end();
        runDue();
      });
    filling = backfill().then(refresh).catch((err) => console.error('[satori] history', err));
    following = nostr.start().catch((err) => console.error('[satori] nostr start', err));
    base.start();
    if (state.modelOpen) loadModel(state.modelOpen);
    if (screened) resumeRetrains();
  }
  const resumeRetrains = () => retrain?.resume().catch((err) => console.error('[satori] retrain resume', err));

  /**
   * The heartbeat and every wake: an account turned on or off in the wallet is seen; then the session's heartbeat (a
   * late one means the app did not run) and the catch-up pass, as timers don't count the time a phone sleeps.
   */
  async function tick(why) {
    state.now = nowS();
    const on = await addresses();
    if (state.screen === 'setup') {
      if (!on.length) return;
      state.screen = 'loading'; // before the first wait: a look made at the same moment opens nothing
      return void (await openAccounts());
    }
    if (state.screen !== 'home') return;
    const { list } = await syncWallets();
    // turned off, or the choice moved (another turned on, perhaps read first by the day's job): start again on it
    if (!on.length || !same(activeOf(list).address, state.wallet)) {
      // dropped here too: the day's job may have moved the stored choice, with this account's page still saving
      return startAgain(dropSnapshot);
    }
    // off and on again between two looks leaves it on, with a new link: only a start reads that one
    if (why === 'visible' && !linking && (await keys.read(state.wallet))?.link.signature !== session.record.link.signature) {
      return startAgain();
    }
    await showWallets(list);
    await activity.beat();
    catchUpAll({ poll: poller.catchUp, base: base.catchUp, relays: nostr.catchUp, train: () => void trainer.run() }, why);
    runDue();
  }
  /**
   * The section started again. What is being signed goes out first: signing takes turns, so this can come in the middle
   * of it, and a reload would drop the rest. `last`: what to do with nothing more of this page to come between.
   */
  async function startAgain(last) {
    await nostr?.ownSigned();
    last?.();
    platform.reload();
  }
  const ticked = (why) => tick(why).catch((err) => console.error('[satori] tick', err));

  /** A cycle now (the Poll now button); one at a time. */
  const pollNow = () => poller.poll();

  // ── settings ──
  /** Pause predictions to the Satori Service, or resume them with a poll at once. */
  async function setServicePaused(on) {
    const paused = !!on;
    state.central = { ...state.central, paused };
    await db.set(SERVICE_PAUSED, paused);
    if (!paused) void pollNow().catch((err) => console.error('[satori] poll', err));
  }

  /**
   * Save the central URL ('' = the default) and register there at once. Another central has other stream uuids, so its
   * pending predictions and stream list are dropped. Its relays and its Base config follow.
   */
  async function setCentral(raw) {
    const url = String(raw ?? '').trim().replace(/\/+$/, '');
    if (url && !isHttps(url)) throw new Error('The Satori Service address must be an https:// address.');
    const moved = (url || DEFAULT_CENTRAL) !== central.url;
    if (moved) {
      await poller.idle();
      await db.resetCentral();
      reward.reset();
      pool.reset();
      Object.assign(state, { rewardDone: '', rewardError: '', poolDone: '', poolError: '', workerPoolError: '' });
    }
    await db.set('central_url', url);
    if (moved) await activity.setting('central', url, url ? undefined : DEFAULT_CENTRAL);
    await db.checkpoint();
    const c = await connect();
    await refresh();
    await registerWith(c);
    await nostr.reconcile();
    await base.refresh();
    readReward();
  }

  function readRewardNow() {
    state.rewardDone = '';
    return reward.read();
  }
  /** The reward address and the pool, read once the Satori Service page shows. */
  function readReward() {
    if (state.tab === 'service' && reward && !reward.known && !reward.status.reading) void readRewardNow();
    if (state.tab === 'service' && pool && !pool.known && !pool.status.reading) void readPoolNow();
  }
  function readPoolNow() {
    state.poolDone = '';
    return pool.read();
  }

  /** One action at a time per slot; state[slot] says which. */
  async function exclusive(what, fn, slot = 'busy') {
    if (state[slot]) throw new Error(`Busy (${state[slot]}). Try again when it is done.`);
    state[slot] = what;
    try {
      return await fn();
    } finally {
      state[slot] = '';
    }
  }

  /** Stake with a pool (its 0x address) or unstake (null or ''): signed in by the alias, no wallet, no gas. */
  const setPool = (address) => exclusive(address == null || !String(address).trim() ? 'unstake' : 'stake', async () => {
    state.poolDone = '';
    const unstake = address == null || !String(address).trim();
    const st = unstake ? await pool.unstake() : await pool.stake(address);
    if (st.error) throw new Error(st.error);
    state.poolDone = unstake ? 'Unstaked: this wallet no longer stakes with a pool.'
      : `Staked with ${st.name ? `${st.name} (${st.address})` : st.address}.`;
    return st;
  }, 'poolBusy');
  const leaveWorkerPool = () => exclusive('leave', async () => {
    const st = await pool.leave();
    if (st.error) throw new Error(st.error);
    return st;
  }, 'poolBusy');
  /** Set the reward address (a 0x address) or clear it (null or ''): signed in by the alias. */
  const setReward = (address) => exclusive(address == null || !String(address).trim() ? 'clear' : 'save', async () => {
    state.rewardDone = '';
    const r = await reward.set(address);
    if (r.changed) await activity.setting('reward', r.address ?? '');
    state.rewardDone = !r.address ? 'Cleared: rewards go to your wallet.'
      : `Saved: the Satori Service sends this app's rewards to ${r.address}${r.whose === 'wallet' ? ', your wallet' : ''}.`;
    return reward.status;
  }, 'rewardBusy');
  /** The Base RPC and the max fee: base.setSettings, and a changed RPC is logged, so Home notes it for 24 h. */
  async function setBaseSettings(o) {
    const before = (await db.get('base_rpc_url')) || '';
    const s = await base.setSettings(o);
    if (o.rpc !== undefined && s.rpcSetting !== before) await activity.setting('rpc', s.rpcSetting, s.rpcSetting ? undefined : s.rpc[0]);
    return s;
  }

  // ── accounts, as the screens change them ──
  async function keepWallets(list) {
    await store.writeWallets(list);
    await showWallets(list);
  }
  /** Another account opens: the list's active one set, the last visit's Home dropped, the app started again. */
  const switchWallet = (id) => exclusive('wallets', async () => {
    // the stored one: the day's job may have read a new account since `wallets`, and that must not count again
    const list = withActive(await store.readWallets(), Number(id));
    await store.writeWallets(list);
    if (pathOf(activeOf(list)) !== dbPath) await closedWallets.letGo(activeOf(list).file); // the daily run may hold it
    await startAgain(dropSnapshot);
  });

  /** "Set aside and start again" (the database file won't open): left where it is; a fresh one, and the neuron. */
  const setAsideDb = () => exclusive('setAside', async () => {
    if (state.screen !== 'damaged') throw new Error(`Nothing to set aside (screen: ${state.screen}).`);
    state.setAsideError = '';
    const old = activeOf(wallets);
    const file = fileOf(old.address, Date.now());
    try {
      await keepWallets({ ...wallets, wallets: wallets.wallets.map((w) => (w.id === old.id ? { ...w, file } : w)) });
    } catch (err) {
      state.setAsideError = `It could not be set aside: ${errorWords(err)}`;
      throw err;
    }
    dbPath = pathOf(activeOf(wallets));
    state.setAside = old.file; // left where it is, never deleted
    console.warn('[satori] the database file that would not open was set aside:', old.file);
    Object.assign(state, { screen: 'loading', fatal: '', cached: null });
    await openWallet();
  });

  async function setSubscribed(pubkey, stream, on, { predict = false } = {}) {
    const r = on ? await nostr.subscribe(pubkey, stream, { predict }) : await nostr.unsubscribe(pubkey, stream);
    state.catalog = state.catalog.map((s) => (s.pubkey === pubkey && s.stream_name === stream ? { ...s, subscribed: on } : s));
    await refreshNostr();
    return r;
  }

  // ── the chain's actions ──
  const marketAction = (what, fn) => exclusive(what, fn, 'marketBusy').finally(() => { void refreshNostr(); });
  const baseAction = (what, fn) => exclusive(what, fn, 'baseBusy').finally(() => { void refreshBase(); });
  function safeAction(name, fn) {
    return exclusive(name, fn, 'safeBusy').finally(() => {
      void refreshSafe(true);
      void refreshRoles(true);
      void refreshBase();
    });
  }
  function roleAction(role, action, typed) {
    const values = state.roles.of?.[role]?.values;
    return exclusive(`${role}:${action}`, async () => {
      const txs = await base.roleAct(role, action, typed);
      return { txs, said: doneText(role, action, typed, values) };
    }, 'rolesBusy').finally(() => {
      void refreshRoles(true);
      void refreshAdmin(true);
      void refreshBase();
    });
  }

  /** The game's calls sent, from the alias when the wallet is staked with it, else the wallet's. → { count, hash, by, at, round } */
  async function playCalls(calls, { by, round }) {
    const real = calls.filter((c) => !played(c.stream));
    const made = calls.map((c) => ({ streamId: c.stream.streamId, name: c.stream.name, direction: c.direction }));
    let sent = { hash: null, by, count: calls.length, calls: made, at: Math.floor(nowS()), round };
    if (!real.length) activity.wallet('play', `Played the game by hand: ${calls.length} prediction${calls.length === 1 ? '' : 's'}`);
    if (real.length) {
      const r = await baseAction('play', () => base.playHand(real.map((c) => ({ gameId: c.stream.gameId, direction: c.direction }))));
      publishContract(real.map((c) => ({ streamId: c.stream.streamId, direction: c.direction })), r.at);
      activity.wallet('play', `Sent ${real.length} prediction${real.length === 1 ? '' : 's'} to the Satori contract by hand`);
      sent = { ...r, count: calls.length, calls: made };
    }
    await base.notePlay(sent).catch((err) => console.warn('[satori] game', err));
    return sent;
  }

  /** What an Admin action did, in its card. */
  const ADMIN_DONE = {
    capabilities: () => 'Saved: the capabilities are as ticked now.',
    game: (gameId, approved) => {
      const g = state.admin.levers?.games.find((x) => x.gameId === Number(gameId));
      const name = g ? `"${g.name}"` : `Game ${gameId}`;
      return approved ? `${name} is approved: it can earn now.` : `${name} is disapproved: it earns nothing now.`;
    },
    relayer: (to) => (fixAddress(to) && fixAddress(to) !== zeroAddress ? `The official relayer is ${shortHash(fixAddress(to))} now.` : 'There is no official relayer now.'),
    registrationFee: (v) => `The registration fee is ${String(v).trim()} SATORI now.`,
    reporter: (to) => (fixAddress(to) && fixAddress(to) !== zeroAddress ? `The off-chain reporter is ${shortHash(fixAddress(to))} now.` : 'Off-chain reporting is off.'),
    registerAdapter: (kind, impl, name) => `Registered the ${kind} adapter "${String(name).trim()}".`,
    transfer: (to) => `Transferred: ${shortHash(fixAddress(to))} is the admin now.`,
  };
  function adminAction(op, ...args) {
    return exclusive(op, () => base.adminAct(op, ...args), 'adminBusy').finally(() => {
      void refreshAdmin(true);
      void refreshBase();
    });
  }
  function devFeeAction(op, splitter, ...args) {
    return exclusive(`${op}:${splitter}`, async () => {
      const mine = state.devFee.tree?.mine.find((m) => same(m.node, splitter));
      const txs = await base.devFeeAct(op, splitter, ...args);
      if (op === 'claim' && mine) activity.wallet('claim', `Claimed ${fmtNum(Number(formatEther(mine.claimable + mine.waiting)))} SATORI of the dev fee`);
      return txs;
    }, 'devFeeBusy').finally(() => {
      void refreshDevFee(true);
      void refreshBase();
    });
  }

  /** The wallet's Base actions; the activity log says what each did. */
  const walletOps = {
    async delegate() {
      const r = await base.delegate();
      if (r.steps.length) activity.wallet('stake', 'Staked with this app');
      state.game = { ...state.game, loaded: 0 };
      return r;
    },
    async undelegate() {
      const r = await base.undelegate();
      if (r.steps.length) activity.wallet('unstake', 'Unstaked');
      state.game = { ...state.game, loaded: 0 };
      return r;
    },
    async claim() {
      const r = await base.claim();
      const sum = [r.rewards, r.merkle, r.airdrop].filter((x) => x?.hash).reduce((n, x) => n + Number(x.amount), 0);
      if (sum > 0) activity.wallet('claim', `Claimed ${fmtNum(sum)} SATORI`);
      return r;
    },
    async vote(o) {
      const r = await base.vote(o);
      activity.wallet('vote', `Voted for ${r.name}: burned ${fmtNum(Number(r.amount))} SATORI`);
      return r;
    },
  };

  // ── where the person is ──
  /** Open a model's drill-in ('' closes it), computed now. */
  function showModel(id) {
    if (id === state.modelOpen) return;
    Object.assign(state, { modelOpen: id, modelOutput: 0, modelHover: null, modelError: '', retrainError: '' });
    modelBox.detail = null;
    state.modelRev++;
    if (id && db) loadModel(id);
  }
  /** Show a page; 'models/<id>' opens a model's drill-in. The frame draws it, and scrolls to `state.section`. */
  function go(where, section = '') {
    const [tab, ...id] = where.split('/');
    if (state.tab !== tab && tab === 'models') state.modelTo = [...DESTS]; // a visit to the page: every filter on
    state.tab = tab;
    state.section = section;
    state.menuOpen = false;
    if (tab === 'models') showModel(id.join('/'));
  }

  /** What needs the wallet goes on: the wallet asks the person on its own Sign screen, and unlocks there. */
  const withWallet = (_slot, fn) => fn();
  /**
   * A fresh link to the alias, issued now: only the wallet signs one. It keeps it in the account's entry, where the
   * session reads it from, so it is registered at once with no start anew.
   */
  async function relinkWallet() {
    const v = wallet();
    if (!v) throw new Error('Unlock the wallet first.');
    const address = v.evmAddress;
    const signer = toAccount(v);
    const message = linkMessage({ alias: session.alias.evmAddress, wallet: address, issued: Math.floor(nowS()) });
    linking = true;
    try {
      await signer.signMessage({ message });
      await session.load();
    } finally {
      linking = false;
    }
    await registerWith(central);
    if (registration?.ok && registration.walletMismatch) {
      throw new Error(`The Satori Service did not take the link${registration.walletLinkError ? `: ${registration.walletLinkError}` : ''}.`);
    }
    return registration;
  }

  const actions = createActions({
    ADMIN_DONE, DEV_FEE_DONE, adminAction, baseAction, dayDetail, devFeeAction, go, marketAction, nowS, platform, playCalls,
    pollNow, readPoolNow, readRewardNow, recordOf, refreshAdmin, refreshBase, refreshDevFee, refreshNostr, refreshRoles,
    refreshSafe, relinkWallet, roleAction, safeAction, session, setAsideDb, setBaseSettings, setCentral, setPool, setReward,
    setSubscribed, switchWallet, theSafe, walletOps, withWallet, leaveWorkerPool,
    setDailyOn: daily.setOn,
    setServicePaused,
    get base() { return base; },
    get db() { return db; },
    get nostr() { return nostr; },
    get retrain() { return retrain; },
    get reward() { return reward; },
  });

  /** When this neuron began: the log's first session, or the keys' creation when earlier. */
  const since = () => Math.min(activity.first() ?? Infinity, session.record?.created ?? Infinity);

  /** A day on Home's strip: its network predictions marked against no change, its contract calls with their results. */
  async function dayDetail(date) {
    const [a, b] = dayRange(date);
    const sent = await db.sentBetween(a, b);
    const obs = await db.observationsBetween([...new Set(sent.map((p) => p.stream_uuid))], a - 86400, b + 2 * 86400);
    const predictions = sent.map((p) => ({ ...p, mark: networkMark(p, obs.get(p.stream_uuid)) }));
    const day = dayOf({ date, rows: activity.rows(), predictions });
    const histories = new Map();
    const historyOf = (id) => {
      if (!histories.has(id)) histories.set(id, base.chainHistory(id).then((h) => h.map((v) => ({ hour: Number(v.hour), value: v.value }))).catch(() => null));
      return histories.get(id);
    };
    for (const batch of day.contract.batches) {
      if (!batch.calls) continue;
      batch.calls = await Promise.all(batch.calls.map(async (c) => {
        const h = await historyOf(c.streamId);
        return { ...c, direction: directionToDisplay(c.direction, orientationFor(c.streamId)), result: h ? callResult(c, h) : null };
      }));
    }
    return day;
  }

  // ── what follows the state (main.js's ArrowJS watch()es) ──
  const watchers = [];
  /** `run(...deps())` after a change to any of them. */
  const watch = (deps, run) => watchers.push({ deps, run, last: null });
  function look() {
    for (const w of watchers) {
      const now = w.deps();
      if (w.last && now.every((v, i) => Object.is(v, w.last[i]))) continue;
      w.last = now;
      try {
        w.run(...now);
      } catch (err) {
        console.error('[satori] watch', err);
      }
    }
  }
  let looking = false;
  let unwatch = null;
  function watchState() {
    unwatch ??= subscribe(() => {
      if (looking) return;
      looking = true;
      queueMicrotask(() => {
        looking = false;
        look();
      });
    });
  }

  /** Home's health, kept current from the log and the statuses. */
  watch(() => [state.screen, state.now, state.activityRev, state.central, state.base, state.nostr, state.work, state.nextStepDismissed], () => {
    if (state.screen !== 'home' || !activity) return;
    state.health = healthOf({ now: state.now, rows: activity.rows(), central: state.central, base: state.base, nostr: state.nostr,
      storage: state.storage, app: state.app,
      backedUp: true, backupSkipped: false, // the keys come back with the wallet's words
      since: since(), installDismissed: true, // it is installed
      nextStepDismissed: state.nextStepDismissed, work: state.work });
  });
  let heroWas = null;
  const heroHold = createHold({ show: (v) => {
    const from = v.tone !== 'idle' ? null : heroWas?.tone === 'idle' ? heroWas.from : heroWas?.tone ?? null;
    state.hero = heroWas = { ...v, from };
  } });
  watch(() => [state.health, state.work], (h) => {
    if (!h) return;
    const w = leading(state.work, HERO);
    const view = { status: h.status, tone: toneOf(h.status, w), title: h.title };
    heroHold(w ? { ...view, key: `${w.task}:${w.step}`, working: true, line: workText(w, { keepOpen: state.phone }) }
      : { ...view, key: 'idle', working: false, line: h.line });
  });
  /** An action's line, at a pace a person can read. */
  const line = (tasks, key, delay) => {
    const hold = createHold({ ...(delay && { delay }), show: (v) => { state[key] = v.line; } });
    watch(() => [state.work], () => {
      const w = tasks.map((t) => state.work[t]).find(Boolean);
      hold(w ? { key: `${w.task}:${w.step}:${w.done}`, working: true, line: workText(w) } : { key: 'idle', working: false, line: '' });
    });
  };
  line(WALLET_TASKS, 'actionLine');
  line(['discover', 'subscribe'], 'networkLine', 1000);
  line(['watch'], 'watchLine');
  line(['vote'], 'voteLine');
  line(['reward'], 'rewardLine');
  const engineHold = createHold({ show: (v) => { state.engineWork = v.working ? { line: v.line, critical: v.critical } : null; } });
  watch(() => [state.work], () => {
    const w = leading(state.work, ['central', 'base', 'train', 'retrain']);
    engineHold(w ? { key: `${w.task}:${w.step}`, working: true, line: workText(w), critical: w.critical } : { key: 'idle', working: false, line: '' });
  });
  watch(() => [state.streams, state.nostr, state.base, state.screen], () => {
    if (state.screen === 'home') refreshModels();
  });
  let centralWas = false;
  watch(() => [!!state.work.central], (now) => {
    if (centralWas && !now && state.screen === 'home') {
      trainer?.run();
      retrain?.wake();
    }
    centralWas = now;
  });
  watch(() => [state.nostr, state.tab, state.screen], () => {
    if ((state.tab === 'streams' || state.tab === 'market') && state.screen === 'home') refreshRecords();
  });
  /** A page that opens reads what is its own. */
  const opens = (tab, run) => watch(() => [state.tab === tab && state.screen === 'home'], (open) => { if (open) run(); });
  opens('devfee', () => void refreshDevFee(true));
  opens('admin', () => void refreshAdmin(true));
  opens('safe', () => void refreshSafe(true));
  watch(() => [ROLE_IDS.includes(state.tab) && state.screen === 'home'], (open) => { if (open) void refreshRoles(true); });
  opens('market', () => { if (!state.saleRead && !state.discovering) void actions.discoverSale(); });
  opens('service', readReward);
  opens('game', () => {
    const g = state.game;
    if (!g.loading && (!g.loaded || g.sent || Date.now() - g.loaded > 5 * 60_000)) void actions.loadGame();
  });
  watch(() => [state.tab], (tab) => writePref(GAME_KEY, tab === 'game' ? 'in' : 'out'));
  /** A page not for this wallet (the slot moved on, the admin handed on): Home. */
  watch(() => [state.tab, state.devFee.tree, state.devFee.shown, state.roles.of, state.safe.safes, state.admin.address, state.admin.shown], () => {
    const { tab, devFee, roles, safe, admin } = state;
    if ((tab === 'devfee' && devFee.tree && !devFee.shown) || (ROLE_IDS.includes(tab) && roles.of && !roles.of[tab]?.held)
      || (tab === 'safe' && safe.safes && !safe.safes.length) || (tab === 'admin' && admin.address && !admin.shown)) state.tab = 'home';
  });
  /** The last visit's Home, painted at once on the next one until the neuron's own arrives; kept at most every 10 s. */
  let snapshotAt = 0;
  watch(() => [state.health], (health) => {
    if (!health || state.screen !== 'home' || Date.now() - snapshotAt <= 10_000) return;
    snapshotAt = Date.now();
    writeSnapshot(snapshotOf({ health, base: state.base.config ? state.base : null, at: snapshotAt }));
  });

  // ── the start ──
  /**
   * The account in use's database, its keys, then the neuron; a failure is said on its own screen.
   */
  async function openWallet() {
    try {
      (await closedWallets.letGo(activeOf(wallets).file))(); // the daily run may hold it; from here it takes the parts that run
      db = await databases.open(dbPath, { onStep: (e) => { state.engine = e; } });
      state.engine = { step: 'ready' };
      if (!(await adopt(session, activeOf(wallets).address))) return void Object.assign(state, { screen: 'setup', cached: null });
      state.retiredKeys = session.retired;
      await startNeuron();
    } catch (err) {
      console.error('[satori] start', err);
      state.fatal = `${err?.dbFile ? 'The database file could not be opened' : 'The app did not start'}: ${errorWords(err)}`;
      Object.assign(state, { screen: err?.dbFile ? 'damaged' : 'fatal', cached: null });
    }
  }

  /** The accounts Satori is on for: the one in use opened; with none, the screen that says where to turn it on. */
  async function openAccounts() {
    readDaily();
    try {
      const { list, on, accounts } = await syncWallets();
      wallets = list;
      state.wallets = shown(list, accounts);
      if (!on.length) {
        state.screen = 'setup';
        return;
      }
      state.screen = 'loading';
      dbPath = pathOf(activeOf(list));
      if (state.tab === 'home') {
        state.cached = readSnapshot();
        if (state.cached) state.lastCard = state.cached.health.action ?? null;
      }
    } catch (err) {
      console.error('[satori] start', err);
      Object.assign(state, { screen: 'fatal', cached: null, fatal: `The app did not start: ${errorWords(err)}` });
      return;
    }
    await openWallet();
  }

  /**
   * What only a screen needs, which a section the day's job started goes without: the heartbeat and the wakes, what
   * follows the state (Home's figures, the pages' reads, the training pass) and the Retrains asked for.
   */
  function forScreen() {
    watchState();
    ringReport?.again(); // opened
    heartbeat ??= setInterval(() => void ticked('tick'), 30_000);
    unwake ??= platform.onWake(() => {
      ringReport?.again(); // brought back
      void ticked('visible');
    });
  }

  async function boot() {
    // the database is a file in the app's own files folder, never a cache: kept, with no browser to ask
    Object.assign(state, { version: VERSION, phone: true, fatal: '', storage: { persisted: true, usage: null, quota: null } });
    if (state.tab === 'home' && readPref(GAME_KEY, ['in', 'out'], 'out') === 'in') state.tab = 'game';
    if (screened) forScreen();
    await openAccounts();
    if (state.screen !== 'home') runDue(); // not running: the other accounts' run all the same
  }

  /** The neuron's running parts and its database ended. */
  async function halt() {
    for (const t of [...pollTimers]) cancel(t);
    base?.stop();
    nostr?.stop();
    await begun;
    await poller?.idle();
    for (const t of [...pollTimers]) cancel(t);
    await Promise.all(sends);
    halted = true;
    // the statuses being read now, which closing the database would fail (a call hands back the run under way)
    await Promise.all([refreshNostr(), refreshRecords(), refreshBase(), refreshModels()]);
    await db?.close();
    db = base = nostr = poller = activity = trainer = retrain = central = reward = pool = null;
    begun = following = filling = null;
    session.forget();
  }

  let starting = null;
  let stopping = null;
  let screened = false; // a screen asked for the section: it stays until stop()
  /** The section up: once, again after a start that failed (its "Try again"), and after a stop under way. */
  function open() {
    if (stopping) return stopping.then(open);
    if (!starting) starting = boot();
    else if (state.screen === 'fatal' || state.screen === 'damaged') starting = starting.then(halt).then(boot);
    return starting;
  }
  /** A screen opens the section. One the day's job started is the screen's from here. */
  function start() {
    if (!screened) {
      screened = true;
      if (starting && !stopping) {
        forScreen();
        look();
        resumeRetrains();
        nostr?.scanIfDue(); // the job's section read no catalog as its relays opened
      }
    }
    return open();
  }

  /** All that runs ended, and the state no longer says it is up: the next open() is a first one. */
  function end() {
    stopping ??= (async () => {
      clearInterval(heartbeat);
      unwake?.();
      unwatch?.();
      heartbeat = unwake = unwatch = null;
      await starting;
      await halt();
      for (const w of watchers) w.last = null;
      Object.assign(state, { screen: 'loading', cached: null, tab: 'home' });
      starting = null;
    })().finally(() => { stopping = null; });
    return stopping;
  }
  function stop() {
    screened = false;
    return end();
  }

  return { actions, start, runDaily, dailyStatus: daily.status, stop };
}

let one = null;
/** The phone's own: one neuron a JavaScript runtime, which the open section and the day's job share. */
export function app() {
  return (one ??= createApp(phone()));
}
