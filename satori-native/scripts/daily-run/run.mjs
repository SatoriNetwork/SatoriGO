// Does the day's run start by itself with the app closed and the phone idle? By script, on a short day: a start is set a
// few minutes ahead, the phone is put where an idle phone is, each state forced by adb and read back, and what the
// run did is read from its log. See satori-native/README.md.
//
// A start is missed where no run has opened by the latest Android may ring its alarm, which is three quarters of the
// wait after its time (an hour at most), the phone idle and not woken until then. A start the phone holds for any time
// but the one set has failed before the wait. A start more than 35 minutes off, as every real day's is, is held as an
// early alarm first, which must ring in its own window and set the one for the start itself (LEAD=45 tries that).
//
//   node scripts/daily-run/run.mjs [out-folder]
//
// ADB= says how adb is run where `adb` is not it. The phone: an emulator (root by su) with Satori on for its accounts
// and the app built with -PsatoriDailyTest=true on it (platforms/android/app/src/dailytest).
//   STATES=behind,swiped,reboot,control,idle,deep,rare,restricted,saver   which states, in this order (default: all)
//   STARTS=3     starts in each state; the first and the last are whole runs, which send real predictions
//   LEAD=2       minutes, at least, from a start being set to its time, a whole minute (a reboot's: 5). An app left
//                behind counts as in use for a minute yet: a shorter wait would not try an idle one
//   PIN=<pin>    opens the app (behind, swiped), and the phone's lock after a restart, where it has one
// The phone is restarted before the first state.
// Exit 1 when a start was missed, did not finish or lost the network; 2 when the test could not do what it says.
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { adb, root, sh, sleep } from '../main-paths/phone.mjs';
import { booked, push } from './booked.mjs';

const PKG = 'com.satori.wallet.test';
const HAND = `${PKG}/com.satori.wallet.dailytest.Hand`;
const STORE = `/data/data/${PKG}/files/satori-device.db`; // db/device.js: what the day's run keeps is app:daily there
const JOB = 7303; // daily/DailyPhone.kt's, what holds a run
const OUT = resolve(process.argv[2] ?? 'daily-run-out');
const STARTS = Number(process.env.STARTS ?? 3);
const LEAD = Number(process.env.LEAD ?? 2);
const RING_S = 15; // from an alarm's ring to the run open
const AHEAD_S = 35 * 60; // daily/Daily.kt's AHEAD_MS: a start further off has an early alarm, this long before it
const DAY_S = 24 * 60 * 60;
const RUN_LIMIT_S = 10 * 60; // Daily cuts a run off at 8

// Every start has the app's process killed, but `behind`'s. The control is on its charger, to show that a start is seen
// when one is made; every other state is unplugged with its screen off (idle), and may add to that. `app`: the app is
// opened on its Satori section first and then left, for another app (alive behind it) or off the recents screen.
const STATES = {
  behind: { app: 'behind', doze: 'deep' },
  swiped: { app: 'swiped', doze: 'deep' },
  control: { charging: true },
  idle: {},
  deep: { doze: 'deep' },
  rare: { bucket: 'rare' },
  restricted: { bucket: 'restricted' },
  reboot: { reboot: true, doze: 'deep', lead: 5 },
  saver: { saver: true },
};
const BUCKET = { active: '10', rare: '40', restricted: '45' };
// A day's job quota counts over 24 hours of the phone, and the short day puts many days' runs into one: in the rare
// bucket Android gives 3 runs in them, in the restricted 1. A phone that runs once a day is inside both, so the
// counts and the time are raised while this runs, and put back.
// So is the count of alarms an idle phone rings for one app, 7 an hour: a day has one or two of ours.
const QUOTA = [
  ...['rare', 'restricted'].flatMap((b) => [
    [`jobscheduler qc_max_session_count_${b}`, 1000], [`jobscheduler qc_max_job_count_${b}`, 1000],
    [`jobscheduler qc_allowed_time_per_period_${b}_ms`, 86_400_000],
  ]),
  ['alarm_manager allow_while_idle_compat_quota', 1000],
];

class Broken extends Error {} // the test could not do what it says: no verdict on the app

const wanted = (process.env.STATES ?? Object.keys(STATES).join()).split(',');
const unknown = wanted.filter((s) => !STATES[s]);
if (unknown.length) throw new Error(`no state ${unknown}: ${Object.keys(STATES)}`);
mkdirSync(OUT, { recursive: true });
const started = Date.now();
const say = (line) => {
  const text = `[${String(Math.round((Date.now() - started) / 1000)).padStart(5)}s] ${line}`;
  console.log(text);
  appendFileSync(join(OUT, 'log.txt'), `${text}\n`);
};

// ── the phone ──
function phoneNow() {
  const t = Number(sh('date +%s').trim());
  if (!t) throw new Broken('the phone does not answer adb');
  return t;
}
const pid = () => sh(`pidof ${PKG}`).trim();
let uid;
const clock = (s) => (s ? new Date(s * 1000).toISOString().slice(11, 19) : '-');

async function kill() {
  for (let i = 0; i < 4 && pid(); i++) {
    sh(`am kill ${PKG}`); // the process only: a force stop would take the job with it
    await sleep(2);
  }
  if (pid()) root(`kill -9 ${pid()}`);
  await sleep(1);
  if (pid()) throw new Broken(`the app's process ${pid()} would not die`);
}

/** The app's two tags in the phone's log since `since` (its epoch seconds): [{ t, tag, text }]. */
function logged(since) {
  return sh(`logcat -d -v epoch -t ${since}.000 --uid=${uid} -s Daily:I DailyTest:I`).split('\n').flatMap((l) => {
    const m = l.match(/^\s*(\d+\.\d+)\s+\d+\s+\d+\s+\w\s+(Daily(?:Test)?)\s*:\s(.*)$/);
    return m ? [{ t: Number(m[1]), tag: m[2], text: m[3].trim() }] : [];
  });
}

/** What the phone says of each thing a state is made of. */
function readBack() {
  const [charging, screen, deep, light, bucket, saver, up] = sh(`for w in charging screen deep light; do dumpsys deviceidle get $w; done
    am get-standby-bucket ${PKG}; settings get global low_power; cut -d. -f1 /proc/uptime`).trim().split('\n').map((l) => l.trim());
  return { charging, screen, deep, light, bucket, saver: saver === '1' ? '1' : '0', pid: pid() || 'none', up: Number(up) };
}
const shown = (r) => `charging=${r.charging} screen=${r.screen} deep=${r.deep} light=${r.light} bucket=${r.bucket} saver=${r.saver} pid=${r.pid}`;

// ── what starts the run ──
// A start is set through the app's own code, and read back from the phone: its alarm, or the job that holds a run.
const set = (at, lengthMs) => sh(`am broadcast -n ${HAND} --el at ${at * 1000} --el length_ms ${lengthMs}`);
function held() {
  const has = booked(PKG);
  return has ? `${has.state}${has.at ? ` for ${clock(has.at)}` : ''}` : 'gone';
}
/** The scheduler's and the alarms' own words on ours: what they wait for. */
function why() {
  const block = sh(`dumpsys jobscheduler ${PKG}`).split(/\n(?= *JOB #)/)
    .find((b) => new RegExp(`JOB #\\S+/${JOB}:`).test(b)) ?? '';
  return block.split(/\n(?=\S)/)[0];
}
const alarms = () => sh(`dumpsys alarm | grep -B3 -A6 ${PKG}`);
const field = (block, name) => block.match(new RegExp(`${name}:(.*)`))?.[1].trim();

// ── the app, opened and left ──
const onPhone = (line) => root(`. /data/local/tmp/open.sh; P=${PKG}; ${line}`);
async function openApp() {
  const since = phoneNow();
  const out = onPhone(`open_app ${PKG} ${process.env.PIN}`);
  if (/MISSED/.test(out)) throw new Broken(out.trim());
  const up = () => sh(`logcat -d -t ${since}.000 -s ReactNativeJS:I`).includes('Running "SatoriNative"');
  while (!up()) {
    if (phoneNow() > since + 120) throw new Broken('the section never came up');
    await sleep(5);
  }
  await sleep(20); // its accounts are read, and what it says of the next start is said
}
async function leaveBy(app) {
  if (app === 'behind') sh('am start -a android.settings.SETTINGS');
  else onPhone('swipe_away');
  await sleep(3);
}
const inFront = () => sh('dumpsys window | grep -m1 mCurrentFocus').includes(`${PKG}/`);

// ── the day's record: a whole run has to be due ──
function record(sql) {
  return sh(`su ${uid} sqlite3 -cmd ".timeout 10000" ${STORE} "${sql}"`).trim();
}
const readDay = () => record(`SELECT value FROM storage WHERE key='app:daily'`);
/** Today's run done: an app opened now holds none. */
const nothingDue = () => record(`UPDATE storage SET value=json_set(json_remove(value,'\\$.run'),'\\$.day','${sh('date +%F').trim()}') WHERE key='app:daily'`);
/**
 * A run due at `at`, a whole minute, and not before: the day's time is `at`'s and yesterday's run is done. The app, left
 * alive, books its next start from this record, so the record says the start under test too.
 */
function makeDue(at) {
  const [h, m, done] = sh(`date -d @${at} +%H:%M:; date -d @${at - 86400} +%F`).trim().split(/[:\n]+/);
  const minute = Number(h) * 60 + Number(m);
  record(`UPDATE storage SET value=json_set(json_remove(value,'\\$.run'),'\\$.minute',${minute},'\\$.day','${done}','\\$.tries',0,'\\$.retryAt',0) WHERE key='app:daily'`);
  const day = JSON.parse(readDay() || '{}');
  if (day.minute !== minute || day.day !== done) throw new Broken("the day's record could not be made due");
}

async function reboot() {
  adb('reboot');
  await sleep(20);
  const until = Date.now() + 400_000;
  while (sh('getprop sys.boot_completed').trim() !== '1' || !sh('pm path android').includes('package:')) {
    if (Date.now() > until) throw new Broken('the phone did not boot again');
    await sleep(5);
  }
  const locked = () => !sh('am get-started-user-state 0').includes('RUNNING_UNLOCKED');
  // a phone just started is slow, and what is typed before its PIN screen is up is lost: typed again then
  for (let i = 0; i < 3 && locked() && process.env.PIN; i++) {
    sh(`input keyevent 224; wm dismiss-keyguard; sleep 2; input text ${process.env.PIN}; input keyevent 66; sleep 5`);
  }
  if (locked()) throw new Broken("the phone's lock is still up after the restart: PIN=<pin> opens it");
  await sleep(30); // what starts at boot and at the first unlock starts
}

/** The idle phone, and what the state adds. The screen is woken first, so that no earlier start's Doze is left. */
async function force({ charging, doze, bucket = 'active', saver, app }) {
  // on its charger first: a phone with a lock is not taken out of an earlier start's Doze by waking it alone
  sh('dumpsys deviceidle unforce; dumpsys battery reset; input keyevent KEYCODE_WAKEUP');
  if (!charging) sh('dumpsys battery unplug; sleep 1; input keyevent KEYCODE_SLEEP');
  if (app !== 'behind') await kill();
  sh(`am set-standby-bucket ${PKG} ${bucket}; settings put global low_power ${saver ? 1 : 0}`);
  await sleep(3);
  if (doze) sh(`dumpsys deviceidle force-idle ${doze}`);
  await sleep(2);
}

/** What was forced and did not take. */
function notReached({ charging = false, doze, bucket = 'active', saver, app }, r) {
  return [
    [r.charging === String(charging), charging ? 'on its charger' : 'unplugged'], [charging || r.screen === 'false', 'screen off'],
    app === 'behind' ? [r.pid !== 'none' && !inFront(), 'alive behind another app'] : [r.pid === 'none', 'process gone'],
    [doze === 'deep' ? r.deep === 'IDLE' : r.deep !== 'IDLE', doze ? 'deep Doze' : 'no deep Doze yet'],
    [r.bucket === BUCKET[bucket], `bucket ${bucket}`], [r.saver === (saver ? '1' : '0'), `saver ${saver ? 'on' : 'off'}`],
  ].filter(([ok]) => !ok).map(([, name]) => name);
}

/** Waits for `find` to see something in the log, until the phone's second `until`. */
async function awaited(since, until, find) {
  for (;;) {
    const hit = find(logged(since));
    if (hit) return hit;
    if (phoneNow() >= until) return null;
    await sleep(10);
  }
}
const opened = (lines) => lines.find((l) => l.tag === 'DailyTest' && l.text.startsWith('open '));

/** The line the app logs as it books anew at the early alarm's ring, `early` or later. */
const rebooked = (early) => (lines) => lines.find((l) => l.tag === 'Daily' && l.t >= early - 5 && l.text.startsWith('next run in '));

/** What the run that opened at `open` did, once it is over. */
async function follow(since, open, kind) {
  const over = (lines) => {
    const after = lines.filter((l) => l.t >= open.t);
    return after.some((l) => l.tag === 'DailyTest' && l.text.startsWith('closed'))
      && after.some((l) => l.tag === 'Daily' && /ended|stopped by Android/.test(l.text)) ? after : null;
  };
  const lines = (await awaited(since, phoneNow() + RUN_LIMIT_S, over)) ?? logged(since).filter((l) => l.t >= open.t);
  const closed = lines.find((l) => l.text.startsWith('closed'));
  const answer = lines.find((l) => l.text.startsWith('answered:'))?.text;
  const bad = lines.find((l) => /stopped by Android|cut off|the run failed|could not be had|closed: no task/.test(l.text))?.text;
  // said by the app as it asks for the job that holds the run, just before it
  const asked = logged(since).find((l) => l.t <= open.t + 1 && / job asked$/.test(l.text));
  if (kind === 'real' && /ran=false/.test(answer ?? '')) throw new Broken(`the whole run was not due: ${answer}`);
  const asks = lines.filter((l) => l.text.startsWith('ask '));
  const failed = asks.filter((l) => !/ 200 /.test(l.text));
  const tail = closed && asks.length ? closed.t - asks.at(-1).t : Infinity;
  const gap = Math.max(0, ...asks.slice(1).map((l, i) => l.t - asks[i].t));
  const network = failed.length ? `no: ${failed.length}/${asks.length} asks failed` : tail > 10 ? 'no: silent at the end'
    : `yes (${asks.length} asks, longest gap ${Math.round(gap)} s)`;
  const done = !bad && /ran=true/.test(answer ?? '') && (kind !== 'real' || /left=0/.test(answer));
  return {
    ended: closed?.t,
    network,
    online: network.startsWith('yes'),
    finished: done ? `yes${kind === 'real' ? ` (${answer.replace(/^answered: ran=true /, '')})` : ''}` : `no: ${bad ?? answer ?? 'no end in the log'}`,
    done,
    seconds: closed ? closed.t - open.t : null,
    heldBy: asked ? `${asked.text.replace(' asked', '')}` : 'the job set for later',
  };
}

const rows = [];
function write(row) {
  rows.push(row);
  writeFileSync(join(OUT, 'starts.json'), JSON.stringify(rows, null, 1));
  const head = '| state | # | run | read back before the wait | set for | latest allowed | alarms rang | started | late by | held by | ended | run length | network to the end | finished | not started |\n|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|';
  writeFileSync(join(OUT, 'table.md'), `${head}\n${rows.map((r) => `| ${[r.state, r.n, r.kind, r.read, clock(r.setFor), r.allowed && `+${r.allowed} s`, r.rang?.join(', ') || null, clock(r.started), r.late, r.heldBy, clock(r.ended), r.seconds && `${Math.round(r.seconds)} s`, r.network, r.finished, r.missed].map((c) => c ?? '-').join(' | ')} |`).join('\n')}\n`);
}

let standInMs = 60_000; // the longest whole run seen here, and a minute at least

async function start(name, n, kind) {
  const state = STATES[name];
  const lead = (state.lead ?? LEAD) * 60;
  sh('dumpsys deviceidle unforce; settings put global low_power 0');
  await kill();
  // nothing of an earlier start is left: today's run done, and the app's next start a day off, so that what opens the
  // app now holds no run that would take the start set below for its own
  nothingDue();
  set(phoneNow() + DAY_S, 0);
  await sleep(3);
  if (state.app) {
    sh('dumpsys battery reset; input keyevent KEYCODE_WAKEUP');
    await openApp(); // before the time is set: opening takes a while
  }
  const at = Math.ceil((phoneNow() + lead) / 60) * 60;
  makeDue(at);
  let since = phoneNow();
  const setAt = since;
  set(at, kind === 'real' ? 0 : Math.round(standInMs));
  if (!(await awaited(since, since + 30, (ls) => ls.find((l) => l.text.startsWith('booked '))))) {
    throw new Broken('the app did not take the start: is it the build made with -PsatoriDailyTest=true?');
  }
  if (held() === 'gone') throw new Broken('the start was set and the phone holds none');
  if (state.app) await leaveBy(state.app);
  if (state.reboot) {
    await reboot();
    since = 1; // the log began again
    say(`after the restart: ${held()}`);
  }
  await force(state);
  const before = readBack();
  const missing = notReached(state, before);
  if (state.reboot && before.up > lead) missing.push('reboot');
  if (missing.length) throw new Broken(`not reached: ${missing.join(', ')} (${shown(before)})`);
  if (phoneNow() >= at) throw new Broken('the state was forced only after the start was due: LEAD is too short');
  const read = shown(before) + (state.reboot ? ` up=${before.up}s` : '');
  const has = booked(PKG);
  say(`${name} ${n} (${kind}) set for ${clock(at)}, held as ${held()}${has?.window ? `, may ring ${has.window} s late` : ''}; ${read}`);

  const row = { state: name, n, kind, read, setFor: at, rang: [] };
  const keep = () => writeFileSync(join(OUT, `${name}-${n}.log`), logged(since).map((l) => `${l.t} ${l.tag}: ${l.text}`).join('\n'));
  const fail = (missed) => {
    Object.assign(row, { late: '-', finished: 'no', missed });
    keep();
    write(row);
    say(`${name} ${n} FAILED: ${missed}`);
  };
  const early = at - AHEAD_S > setAt ? at - AHEAD_S : null;
  if (!has?.at || Math.abs(has.at - (early ?? at)) > 10) return fail(`held for another time than set: ${held()}`);
  let alarm = has;
  if (early) {
    const latestEarly = early + (has.window ?? 0) + RING_S;
    const rung = await awaited(since, latestEarly, rebooked(early));
    if (!rung || rung.t > latestEarly) return fail(`the early alarm did not ring by ${clock(latestEarly)}: ${held()}`);
    alarm = booked(PKG);
    const then = readBack();
    row.rang.push(`early ${clock(rung.t)} (set for ${clock(early)}, deep=${then.deep})`);
    say(`${name} ${n}: the early alarm rang at ${clock(rung.t)}; now held as ${held()}${alarm?.window ? `, may ring ${alarm.window} s late` : ''}; ${shown(then)}`);
    if (!alarm?.at || Math.abs(alarm.at - at) > 10) return fail(`after the early alarm, held for another time than the start: ${held()}`);
  }
  // an alarm's own window; a job set for later has none, and is held to an alarm's, set when it was
  row.allowed = alarm.window ?? Math.round(Math.min(0.75 * (at - setAt), 3600));
  const latest = at + row.allowed + RING_S;
  let open = await awaited(since, latest + 30, opened);
  if (open && open.t > latest) row.missed = 'after the latest ring its alarm allows';
  if (!open) {
    const then = readBack();
    const still = held();
    const words = why();
    const file = `${name}-${n}-missed.txt`;
    // a job with nothing unsatisfied may still wait: Android holds it to start with others (31 minutes at most)
    const batched = field(words, 'Time since first force batch attempt');
    writeFileSync(join(OUT, file), [`at ${clock(phoneNow())}, past the latest ring`, `booked: ${still}`, shown(then),
      '\n== dumpsys jobscheduler', words, '\n== dumpsys alarm', alarms(), '\n== dumpsys deviceidle', sh('dumpsys deviceidle')].join('\n'));
    row.missed = `not by +${row.allowed + RING_S} s: ${still === 'gone' ? 'NOTHING booked' : `booked (${still})`}, unsatisfied: ${field(words, 'Unsatisfied constraints') || 'none'}${batched ? `, held to be batched (first tried ${batched.replace('-', '')} ago)` : ''}, deep=${then.deep} light=${then.light} bucket=${then.bucket} (${file})`;
    say(`${name} ${n} MISSED: ${row.missed}`);
    if (still !== 'gone') {
      const woken = phoneNow();
      sh('dumpsys deviceidle unforce; dumpsys battery reset; input keyevent KEYCODE_WAKEUP');
      open = await awaited(since, woken + 120, opened);
      row.missed += open ? `; started ${Math.max(0, Math.round(open.t - woken))} s after the phone was woken` : '; not in 2 min of the phone woken either';
    }
  }
  const due = logged(since).find((l) => l.tag === 'Daily' && l.text === 'due');
  if (due) row.rang.push(`start ${clock(due.t)}`);
  if (open) {
    const late = `${Math.round(open.t - at)} s`;
    Object.assign(row, { started: open.t, late }, await follow(since, open, kind));
    if (kind === 'real' && row.done) standInMs = Math.max(standInMs, row.seconds * 1000);
  } else {
    Object.assign(row, { late: '-', finished: 'no' });
  }
  keep();
  write(row);
  say(`${name} ${n}: started ${clock(row.started)} (${row.late} late), network ${row.network ?? '-'}, finished ${row.finished}`);
}

// ── the run ──
let restore = () => {};
function tidy() {
  sh('dumpsys deviceidle unforce; dumpsys battery reset; settings put global low_power 0; input keyevent KEYCODE_WAKEUP');
  for (const [key] of QUOTA) sh(`device_config delete ${key}`);
  if (uid) sh(`am set-standby-bucket ${PKG} active`);
  restore();
}
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    tidy();
    process.exit(2);
  });
}

try {
  phoneNow();
  if (!root('id').includes('uid=0')) throw new Broken('this phone gives no root (su): an emulator is needed');
  uid = sh(`cmd package list packages -U ${PKG}`).match(/uid:(\d+)/)?.[1];
  if (!uid) throw new Broken(`${PKG} is not on the phone`);
  // Android counts an app's late answers (ANRs) of the last hours and then holds its jobs back: a restart drops the
  // counts, so that nothing done on this phone before decides a row.
  say('the phone is restarted first');
  await reboot();
  sh('logcat -G 16M');
  for (const [key, value] of QUOTA) sh(`device_config put ${key} ${value}`);
  push('open.sh');
  const first = JSON.parse(readDay() || '{}');
  if (first.minute == null || first.on === false) throw new Broken("the section's daily run is off, or has no time: predict once first");
  // the run's own time of day, as it was, when this is over
  restore = () => record(`UPDATE storage SET value=json_set(value,'\\$.minute',${first.minute}) WHERE key='app:daily'`);
  say(`${PKG} ${sh(`dumpsys package ${PKG} | grep -m1 -o 'versionCode=[0-9]*'`).trim()}, Android ${sh('getprop ro.build.version.release').trim()}`);
  say(`the phone's limits on a job: ${sh("dumpsys jobscheduler | grep -E 'runtime_min_ej_guarantee_ms|runtime_min_guarantee_ms|runtime_free_quota_max_limit|qc_ej_limit_active'").trim().replace(/\s+/g, ' ')}`);
  say(`job quota of rare and restricted raised for the short day: ${sh("dumpsys jobscheduler | grep -E 'qc_max_session_count_(rare|restricted)'").trim().replace(/\s+/g, ' ')}`);
  for (const name of wanted) {
    for (let n = 1; n <= STARTS; n++) await start(name, n, n === 1 || n === STARTS ? 'real' : 'stand-in');
  }
  const bad = rows.filter((r) => r.missed || !r.done || !r.online);
  say(`${rows.length} starts, ${bad.length} failed${bad.length ? `: ${[...new Set(bad.map((r) => r.state))].join(', ')}` : ''}. The table: ${join(OUT, 'table.md')}`);
  process.exitCode = bad.length ? 1 : 0;
} catch (err) {
  say(`THE TEST ITSELF FAILED: ${err instanceof Broken ? err.message : err.stack}`);
  process.exitCode = 2;
} finally {
  tidy();
}
