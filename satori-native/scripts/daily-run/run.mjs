// Does the day's run start by itself with the app closed and the phone idle? By script, on a short day: a start is set a
// few minutes ahead, the phone is put where an idle phone is, each state forced by adb and read back, and what the
// run did is read from its log. See satori-native/README.md.
//
//   node scripts/daily-run/run.mjs [out-folder]
//
// ADB= says how adb is run where `adb` is not it. The phone: an emulator (root by su) with Satori on for its accounts
// and the app built with -PsatoriDailyTest=true on it (platforms/android/app/src/dailytest).
//   STATES=control,idle,deep,rare,restricted,reboot,saver   which states, in this order (the default: all of them)
//   STARTS=3     starts in each state; the first and the last are whole runs, which send real predictions
//   LEAD=3       minutes from a start being set to its time (a reboot's: 6)
//   GRACE=       minutes after its time before a start is taken as missed, and the phone is then woken. Default: as
//                long again as the wait, as Android may start a job up to three quarters of its wait late
//   WAY=job      what starts the run (WAYS below)
//   PIN=<pin>    opens the phone's lock after a restart, where it has one: until then no app of it runs
// The phone is restarted before the first state.
// Exit 1 when a start was missed, did not finish or lost the network; 2 when the test could not do what it says.
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { adb, root, sh, sleep } from '../main-paths/phone.mjs';

const PKG = 'com.satori.wallet.test';
const HAND = `${PKG}/com.satori.wallet.dailytest.Hand`;
const STORE = `/data/data/${PKG}/files/satori-device.db`; // db/device.js: what the day's run keeps is app:daily there
const JOB = 7303; // daily/DailyPhone.kt's
const OUT = resolve(process.argv[2] ?? 'daily-run-out');
const STARTS = Number(process.env.STARTS ?? 3);
const LEAD = Number(process.env.LEAD ?? 3);
const GRACE = Number(process.env.GRACE ?? 0);
const RUN_LIMIT_S = 10 * 60; // Daily cuts a run off at 8

// Every start has the app's process killed. The control is on its charger, to show that a start is seen when one is
// made; every other state is unplugged with its screen off (idle), and may add one thing to that:
const STATES = {
  control: { charging: true },
  idle: {},
  deep: { doze: 'deep' },
  rare: { bucket: 'rare' },
  restricted: { bucket: 'restricted' },
  reboot: { reboot: true, lead: 6 },
  saver: { saver: true },
};
const BUCKET = { active: '10', rare: '40', restricted: '45' };
// A day's job quota counts over 24 hours of the phone, and the short day puts many days' runs into one: in the rare
// bucket Android gives 3 runs in them, in the restricted 1. A phone that runs once a day is inside both, so the
// counts and the time are raised while this runs, and put back.
const QUOTA = Object.fromEntries(['rare', 'restricted'].flatMap((b) => [
  [`qc_max_session_count_${b}`, 1000], [`qc_max_job_count_${b}`, 1000], [`qc_allowed_time_per_period_${b}_ms`, 86_400_000],
]));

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
// A way sets a start through the app's own code, and reads whether the phone still holds it.
const WAYS = {
  // today's: daily/DailyPhone.kt's one job, booked as the app books it when it is left
  job: {
    set: (at, lengthMs) => sh(`am broadcast -n ${HAND} --el at ${at * 1000} --el length_ms ${lengthMs}`),
    state() {
      const out = sh(`cmd jobscheduler get-job-state ${PKG} ${JOB} 2>&1`).trim();
      return /unknown|Could not find/.test(out) ? 'gone' : out.replace(/\s+/g, ' ');
    },
    /** The scheduler's own words on the job: what it waits for. */
    why() {
      const block = sh(`dumpsys jobscheduler ${PKG}`).split(/\n(?= *JOB #)/)
        .find((b) => new RegExp(`JOB #\\S+/${JOB}:`).test(b)) ?? '';
      return block.split(/\n(?=\S)/)[0];
    },
  },
};
const way = WAYS[process.env.WAY ?? 'job'];
if (!way) throw new Error(`no way ${process.env.WAY}: ${Object.keys(WAYS)}`);
const field = (block, name) => block.match(new RegExp(`${name}:(.*)`))?.[1].trim();

// ── the day's record: a whole run has to be due ──
function record(sql) {
  return sh(`su ${uid} sqlite3 ${STORE} "${sql}"`).trim();
}
const readDay = () => record(`SELECT value FROM storage WHERE key='app:daily'`);
/** The run day begins a minute before `at`: after the last prediction, so every wallet is due at `at`. */
function makeDue(at) {
  const [h, m] = sh(`date -d @${at - 60} +%H:%M`).trim().split(':').map(Number);
  record(`UPDATE storage SET value=json_set(json_remove(value,'\\$.day','\\$.run'),'\\$.minute',${h * 60 + m},'\\$.tries',0,'\\$.retryAt',0) WHERE key='app:daily'`);
  const day = JSON.parse(readDay());
  if (day.minute !== h * 60 + m || day.day !== undefined) throw new Broken("the day's record could not be made due");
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
  if (locked() && process.env.PIN) sh(`input keyevent 224; wm dismiss-keyguard; sleep 2; input text ${process.env.PIN}; input keyevent 66; sleep 5`);
  if (locked()) throw new Broken("the phone's lock is still up after the restart: PIN=<pin> opens it");
  await sleep(30); // what starts at boot and at the first unlock starts
}

/** The idle phone, and what the state adds. The screen is woken first, so that no earlier start's Doze is left. */
async function force({ charging, doze, bucket = 'active', saver }) {
  sh(`dumpsys deviceidle unforce; dumpsys battery ${charging ? 'reset' : 'unplug'}; input keyevent KEYCODE_WAKEUP`);
  if (!charging) sh('sleep 1; input keyevent KEYCODE_SLEEP');
  await kill();
  sh(`am set-standby-bucket ${PKG} ${bucket}; settings put global low_power ${saver ? 1 : 0}`);
  await sleep(3);
  if (doze) sh(`dumpsys deviceidle force-idle ${doze}`);
  await sleep(2);
}

/** What was forced and did not take. */
function notReached({ charging = false, doze, bucket = 'active', saver }, r) {
  return [
    [r.charging === String(charging), charging ? 'on its charger' : 'unplugged'], [charging || r.screen === 'false', 'screen off'],
    [r.pid === 'none', 'process killed'],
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
  };
}

const rows = [];
function write(row) {
  rows.push(row);
  writeFileSync(join(OUT, 'starts.json'), JSON.stringify(rows, null, 1));
  const head = '| state | # | run | read back before the wait | set for | started | late by | ended | network to the end | finished | not started |\n|---|---|---|---|---|---|---|---|---|---|---|';
  writeFileSync(join(OUT, 'table.md'), `${head}\n${rows.map((r) => `| ${[r.state, r.n, r.kind, r.read, clock(r.setFor), clock(r.started), r.late, clock(r.ended), r.network, r.finished, r.missed].map((c) => c ?? '-').join(' | ')} |`).join('\n')}\n`);
}

let standInMs = 90_000; // a whole run's length, once one has been timed here

async function start(name, n, kind) {
  const state = STATES[name];
  const lead = (state.lead ?? LEAD) * 60;
  const grace = GRACE * 60 || lead;
  sh('dumpsys deviceidle unforce; settings put global low_power 0');
  await kill();
  const at = phoneNow() + lead;
  if (kind === 'real') makeDue(at);
  let since = phoneNow();
  way.set(at, kind === 'real' ? 0 : Math.round(standInMs));
  if (!(await awaited(since, since + 30, (ls) => ls.find((l) => l.text.startsWith('booked '))))) {
    throw new Broken('the app did not take the start: is it the build made with -PsatoriDailyTest=true?');
  }
  if (way.state() === 'gone') throw new Broken('the start was set and the phone holds none');
  if (state.reboot) {
    await reboot();
    since = 1; // the log began again
  }
  await force(state);
  const before = readBack();
  const missing = notReached(state, before);
  if (state.reboot && before.up > lead) missing.push('reboot');
  if (missing.length) throw new Broken(`not reached: ${missing.join(', ')} (${shown(before)})`);
  if (phoneNow() >= at) throw new Broken('the state was forced only after the start was due: LEAD is too short');
  const read = shown(before) + (state.reboot ? ` up=${before.up}s` : '');
  say(`${name} ${n} (${kind}) set for ${clock(at)}, held as ${way.state()}; ${read}`);

  const row = { state: name, n, kind, read, setFor: at };
  let open = await awaited(since, at + grace, opened);
  if (!open) {
    const then = readBack();
    const held = way.state();
    const why = way.why();
    const file = `${name}-${n}-missed.txt`;
    // a job with nothing unsatisfied may still wait: Android holds it to start with others (31 minutes at most)
    const batched = field(why, 'Time since first force batch attempt');
    writeFileSync(join(OUT, file), [`at ${clock(phoneNow())}, ${grace / 60} min after it was due`, `job state: ${held}`, shown(then),
      '\n== dumpsys jobscheduler', why, '\n== dumpsys deviceidle', sh('dumpsys deviceidle')].join('\n'));
    row.missed = `not by +${grace / 60} min: job ${held === 'gone' ? 'GONE' : `held (${held})`}, unsatisfied: ${field(why, 'Unsatisfied constraints') || 'none'}${batched ? `, held to be batched (first tried ${batched.replace('-', '')} ago)` : ''}, deep=${then.deep} light=${then.light} bucket=${then.bucket} (${file})`;
    say(`${name} ${n} MISSED: ${row.missed}`);
    if (held !== 'gone') {
      const woken = phoneNow();
      sh('dumpsys deviceidle unforce; dumpsys battery reset; input keyevent KEYCODE_WAKEUP');
      open = await awaited(since, woken + 120, opened);
      row.missed += open ? `; started ${Math.max(0, Math.round(open.t - woken))} s after the phone was woken` : '; not in 2 min of the phone woken either';
    }
  }
  if (open) {
    const late = row.missed ? `over ${grace / 60} min` : `${Math.round(open.t - at)} s`;
    Object.assign(row, { started: open.t, late }, await follow(since, open, kind));
    if (kind === 'real' && row.done) standInMs = row.seconds * 1000;
  } else {
    Object.assign(row, { late: '-', finished: 'no' });
  }
  write(row);
  say(`${name} ${n}: started ${clock(row.started)} (${row.late} late), network ${row.network ?? '-'}, finished ${row.finished}`);
}

// ── the run ──
let restore = () => {};
function tidy() {
  sh('dumpsys deviceidle unforce; dumpsys battery reset; settings put global low_power 0; input keyevent KEYCODE_WAKEUP');
  for (const key of Object.keys(QUOTA)) sh(`device_config delete jobscheduler ${key}`);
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
  for (const [key, value] of Object.entries(QUOTA)) sh(`device_config put jobscheduler ${key} ${value}`);
  const first = JSON.parse(readDay() || '{}');
  if (first.minute == null || first.on === false) throw new Broken("the section's daily run is off, or has no time: predict once first");
  // the run's own time of day, as it was, when this is over
  restore = () => record(`UPDATE storage SET value=json_set(value,'\\$.minute',${first.minute}) WHERE key='app:daily'`);
  say(`${PKG} ${sh(`dumpsys package ${PKG} | grep -m1 -o 'versionCode=[0-9]*'`).trim()}, Android ${sh('getprop ro.build.version.release').trim()}, way ${process.env.WAY ?? 'job'}`);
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
