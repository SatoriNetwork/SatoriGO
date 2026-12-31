// Does the day's run start by itself with the app closed and the phone idle? By script, on a short day: a start is set a
// few minutes ahead, the phone is put where an idle phone is, each state forced by adb and read back, and what the
// run did is read from its log. See satori-native/README.md.
//
// Before the wait the phone has to hold an alarm for the start itself: exact, rung while idle, its window 0, no policy
// of Android's holding it later. Else the start has failed. Then, the phone idle and not woken, the run is on time within
// 15 s of the start, LATE after that, and MISSED more than 30 minutes after it.
//
//   node scripts/daily-run/run.mjs [out-folder]
//
// ADB= says how adb is run where `adb` is not it. The phone: an emulator (root by su) with Satori on for its accounts
// and the app built with -PsatoriDailyTest=true on it (platforms/android/app/src/dailytest).
//   STATES=behind,behind,behind,cancel,reboot,rare,restricted   one start for each name, in this order (the default);
//              control, idle, deep, swiped, saver, ring and shade are the others
//   WHOLE=1,7   which starts, counted from 1, are whole runs, which send real predictions; the others are stood in
//              for (default: the first and the last)
//   LEAD=2      minutes, at least, from a start being set to its time, a whole minute (a reboot's: 7). An app left
//              behind counts as in use for a minute yet: a shorter wait would not try an idle one
//   PIN=<pin>   opens the app (behind, swiped), and the phone's lock after a restart, where it has one
//   STANDIN_LOG=<file> and SATORI_FCM_SA=<the send-only service account, base64>, for ring and shade, the ring from
//              outside: the phone's account points at standin.mjs, which has its push id in that file (the README)
// The phone is restarted before the first start.
// Exit 1 when a start was late or missed, did not finish or lost the network; 2 when the test could not do what it says.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { adb, root, sh, sleep } from '../main-paths/phone.mjs';
import { alarm, booked, push } from './booked.mjs';
import { ring } from './ring.mjs';

const PKG = 'com.satori.wallet.test';
const HAND = `${PKG}/com.satori.wallet.dailytest.Hand`;
const STORE = `/data/data/${PKG}/files/satori-device.db`; // db/device.js: what the day's run keeps is app:daily there
const JOB = 7303; // daily/DailyPhone.kt's, what holds a run
const OUT = resolve(process.argv[2] ?? 'daily-run-out');
const LEAD = Number(process.env.LEAD ?? 2);
const ON_TIME_S = 15; // from an alarm's time to the run open
const MISS_S = 30 * 60; // a start this much later is missed
const DAY_S = 24 * 60 * 60;
const RUN_LIMIT_S = 10 * 60; // Daily cuts a run off at 8

// Every start has the app's process killed, but `behind`'s. The control is on its charger, to show that a start is seen
// when one is made; every other state is unplugged with its screen off (idle), and may add to that. `app`: the app is
// opened on its Satori section first and then left, for another app (alive behind it) or off the recents screen.
// `cancel`: the job that holds the run is cancelled as the alarm rings, so that the run is the next ring's.
// `ring`: cancelled so too, the closed, idle phone is then rung from outside, and the run is the ring's: rung again
// once it has answered (no run, and no notice of the run left standing), and, a stood-in start, while the run is held
// too (no second run): a whole run can be over in seconds, before a second ring from here lands. `shade`: rung so, and
// the phone's notifications pulled down while the run is held, for a picture of them (which wakes it out of Doze).
const STATES = {
  behind: { app: 'behind', doze: 'deep' },
  swiped: { app: 'swiped', doze: 'deep' },
  control: { charging: true },
  idle: {},
  deep: { doze: 'deep' },
  cancel: { cancel: true, doze: 'deep' },
  reboot: { reboot: true, doze: 'deep', lead: 7 },
  rare: { bucket: 'rare', doze: 'deep' },
  restricted: { bucket: 'restricted', doze: 'deep' },
  saver: { saver: true },
  ring: { ring: true, doze: 'deep' },
  shade: { ring: true, shade: true, doze: 'deep' },
};

class Broken extends Error {} // the test could not do what it says: no verdict on the app

const plan = (process.env.STATES ?? 'behind,behind,behind,cancel,reboot,rare,restricted').split(',');
const unknown = plan.filter((s) => !STATES[s]);
if (unknown.length) throw new Error(`no state ${unknown}: ${Object.keys(STATES)}`);
const whole = (process.env.WHOLE ?? `1,${plan.length}`).split(',').map(Number);
mkdirSync(OUT, { recursive: true });
const started = Date.now();
const say = (line) => {
  const text = `[${String(Math.round((Date.now() - started) / 1000)).padStart(5)}s] ${line}`;
  console.log(text);
  appendFileSync(join(OUT, 'log.txt'), `${text}\n`);
};

// ── the phone ──
// A wait of many minutes asks this over and over: one adb call that fails does not end the test.
function phoneNow() {
  for (let i = 0; i < 4; i++) {
    let why = 'nothing said';
    try {
      const t = Number(adb('shell', 'date +%s').trim());
      if (t) return t;
    } catch (err) {
      why = err.message;
    }
    say(`the phone did not answer (${why}): asked again`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000);
  }
  throw new Broken('the phone does not answer adb');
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
const jobState = () => sh(`cmd jobscheduler get-job-state ${PKG} ${JOB} 2>&1`).trim().replace(/\s+/g, ' ');
const bucketNow = () => sh(`am get-standby-bucket ${PKG}`).trim();

/** What of our alarm is not as it has to be for a run at `at`; nothing, where all is. */
function wrong(ours, at) {
  if (!ours) return 'no alarm';
  return [
    Math.abs(ours.at - at) > 1 && `for ${clock(ours.at)}, not ${clock(at)}`,
    ours.window !== 0 && `window ${ours.window} s`,
    !ours.exact && 'not an exact while-idle alarm',
    ours.held.length && `held by ${ours.held.join(', ')}`,
  ].filter(Boolean).join('; ');
}

/** The run's process's peak and swapped memory, MB, or null where there is none. */
function memory() {
  const id = pid();
  const kb = id ? root(`grep -E "VmHWM|VmSwap" /proc/${id.split(' ')[0]}/status`) : '';
  const [peak, swap] = ['VmHWM', 'VmSwap'].map((name) => Math.round(Number(kb.match(new RegExp(`${name}:\\s*(\\d+)`))?.[1]) / 1024));
  return Number.isFinite(peak) ? { peak, swap } : null;
}

/** Android's record of the app's processes that ended since `since`: [{ text, short }], the newest first. */
function exits(since) {
  return sh(`dumpsys activity exit-info ${PKG}`).split(/ApplicationExitInfo #\d+:/).slice(1).flatMap((text) => {
    const when = text.match(/timestamp=(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)/)?.[1];
    if (!when || Date.parse(`${when.replace(' ', 'T')}Z`) / 1000 < since) return [];
    const reason = text.match(/ reason=\d+ \(([^)]*)\)/)?.[1];
    const sub = text.match(/subreason=\d+ \(([^)]*)\)/)?.[1];
    const process = text.match(/process=(\S+)/)?.[1].split(':')[0];
    const other = process === PKG ? '' : ` (${process})`; // the web view's helpers are recorded as the app's too
    return [{ text: text.trim(), short: `${when.slice(11)} ${reason}${sub && sub !== 'UNKNOWN' ? `/${sub}` : ''}${other}` }];
  });
}

// ── the app, opened and left ──
const onPhone = (line) => root(`. /data/local/tmp/open.sh; P=${PKG}; ${line}`);
async function openApp() {
  const since = phoneNow();
  const out = onPhone(`open_app ${PKG} ${process.env.PIN}`);
  if (/MISSED/.test(out)) throw new Broken(out.trim());
  const up = () => sh(`logcat -d -t ${since}.000 -s ReactNativeJS:I`).includes('Running "SatoriNative"');
  while (!up()) {
    if (phoneNow() > since + 120) throw new Broken('the section never came up');
    await sleep(10);
    if (!up()) onPhone('satori_tab'); // a tap before a slow phone has drawn the bar is lost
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
// The bucket is not one of these: what it reads is recorded, whatever was set.
function notReached({ charging = false, doze, saver, app }, r) {
  return [
    [r.charging === String(charging), charging ? 'on its charger' : 'unplugged'], [charging || r.screen === 'false', 'screen off'],
    app === 'behind' ? [r.pid !== 'none' && !inFront(), 'alive behind another app'] : [r.pid === 'none', 'process gone'],
    [doze === 'deep' ? r.deep === 'IDLE' : r.deep !== 'IDLE', doze ? 'deep Doze' : 'no deep Doze yet'],
    [r.saver === (saver ? '1' : '0'), `saver ${saver ? 'on' : 'off'}`],
  ].filter(([ok]) => !ok).map(([, name]) => name);
}

/** Waits for `find` to see something in the log, until the phone's second `until`. */
async function awaited(since, until, find, every = 10) {
  for (;;) {
    const hit = find(logged(since));
    if (hit) return hit;
    if (phoneNow() >= until) return null;
    await sleep(every);
  }
}
const isOpen = (l) => l.tag === 'DailyTest' && l.text.startsWith('open ');
const opened = (lines) => lines.find(isOpen);

// ── the ring from outside ──
/** The push id the phone last told the Satori Service, as the stand-in for it has it (standin.mjs). */
function pushId() {
  const told = readFileSync(process.env.STANDIN_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).findLast((l) => l.body?.fid);
  if (!told) throw new Broken("the stand-in has no push id of the phone: open the app's Satori section on it once");
  return told.body.fid;
}
/**
 * Rings the phone as the Service's server is to (ring.mjs). { sent, posted }, in the phone's seconds: posted, when its
 * event log first had the app's notification after that, which is how a ring is seen to have come.
 */
async function ringPhone() {
  const sent = Number(sh('date +%s.%N').trim());
  await ring(pushId());
  for (let i = 0; i < 20; i++) {
    const posted = sh('logcat -d -b events -v epoch -s notification_enqueue').split('\n')
      .filter((l) => l.includes(`,${PKG},${JOB},`)).map((l) => Number(l.trim().split(/\s+/)[0])).find((t) => t >= sent);
    if (posted) return { sent, posted };
    await sleep(1);
  }
  return { sent };
}
const arrival = (r) => (r.posted ? `notice ${(r.posted - r.sent).toFixed(1)} s after` : 'NO notice in 20 s');
/** The app's notifications that stand, by their record's line. */
const standing = () => sh(`dumpsys notification --noredact | grep -E "NotificationRecord.*pkg=${PKG}"`).trim();
/** What a person sees: the phone woken and unlocked, its notifications pulled down, then put away again. */
function shade(file) {
  const png = sh(`input keyevent 224; wm dismiss-keyguard; sleep 2
    if dumpsys activity activities | grep -q mKeyguardShowing=true; then input text ${process.env.PIN}; input keyevent 66; sleep 2; fi
    cmd statusbar expand-notifications; sleep 2; screencap -p | base64
    cmd statusbar collapse; input keyevent KEYCODE_SLEEP`);
  writeFileSync(join(OUT, file), Buffer.from(png, 'base64'));
}

/** What the run that opened at `open` did, once it is over. */
async function follow(since, open, kind) {
  const over = (lines) => {
    const after = lines.filter((l) => l.t >= open.t);
    return after.some((l) => l.tag === 'DailyTest' && l.text.startsWith('closed'))
      // a job says its end; a ring's service says nothing after the word that ended its run
      && after.some((l) => l.tag === 'Daily' && /ended|stopped by Android|^answered:|cut off|run failed|could not be had/.test(l.text)) ? after : null;
  };
  const lines = (await awaited(since, phoneNow() + RUN_LIMIT_S, over)) ?? logged(since).filter((l) => l.t >= open.t);
  const closed = lines.find((l) => l.text.startsWith('closed'));
  const answer = lines.find((l) => l.text.startsWith('answered:'))?.text;
  const bad = lines.find((l) => /stopped by Android|cut off|the run failed|could not be had|closed: no task/.test(l.text))?.text;
  // said by the app as it asks for the job that holds the run, just before it
  const asked = logged(since).findLast((l) => l.t <= open.t + 1 && / job asked$/.test(l.text));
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
  const columns = {
    '#': (r) => r.n, state: (r) => r.state, run: (r) => r.kind, bucket: (r) => r.bucket, 'set for': (r) => clock(r.setFor),
    'alarm before the wait': (r) => r.alarm, rang: (r) => r.rang, 'rung from outside': (r) => r.ring,
    started: (r) => clock(r.started), late: (r) => r.late,
    verdict: (r) => r.verdict, 'held by': (r) => r.heldBy, 'run length': (r) => r.seconds && `${Math.round(r.seconds)} s`,
    network: (r) => r.network, finished: (r) => r.finished, 'peak memory': (r) => r.memory, 'processes ended': (r) => r.exits,
  };
  const line = (cells) => `| ${cells.join(' | ')} |`;
  writeFileSync(join(OUT, 'table.md'), `${[line(Object.keys(columns)), line(Object.keys(columns).map(() => '---')),
    ...rows.map((r) => line(Object.values(columns).map((cell) => cell(r) || '-')))].join('\n')}\n`);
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
  set(at, kind === 'real' ? 0 : Math.round(standInMs));
  if (!(await awaited(since, since + 30, (ls) => ls.find((l) => l.text.startsWith('booked '))))) {
    throw new Broken('the app did not take the start: is it the build made with -PsatoriDailyTest=true?');
  }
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
  const ours = alarm(PKG);
  const flaw = wrong(ours, at);
  say(`${n} ${name} (${kind}) set for ${clock(at)}: ${flaw || 'an exact alarm for it, window 0, held by nothing'}; ${read}`);

  const row = { n, state: name, kind, bucket: before.bucket, setFor: at, alarm: flaw || `exact, window 0, held by nothing` };
  const records = [`read back before the wait: ${read}`];
  const record = (title, text) => records.push(`\n== ${title}, ${clock(phoneNow())}\n${text}`);
  record('the alarm before the wait', ours?.text ?? 'none');
  const file = `${n}-${name}`;
  const keep = () => {
    writeFileSync(join(OUT, `${file}.log`), logged(since).map((l) => `${l.t} ${l.tag}: ${l.text}`).join('\n'));
    writeFileSync(join(OUT, `${file}.txt`), `${records.join('\n')}\n`);
    write(row);
  };
  const fail = (verdict, why) => {
    Object.assign(row, { verdict, finished: `no: ${why}` });
    keep();
    say(`${n} ${name} ${verdict}: ${why}`);
  };
  if (flaw) return fail('FAILED', flaw);

  // the run is the start's alarm's, or, where its job is cancelled, the next one's
  let due = at;
  let from = since;
  if (state.cancel || state.ring) {
    // on the phone, so that no round trip to it comes between the ring and the cancel
    const said = sh(`timeout ${lead + 90} logcat -v brief -T ${since}.000 -s Daily:I | { grep -m1 ": due" && cmd jobscheduler cancel ${PKG} ${JOB}; }`);
    from = phoneNow();
    const next = alarm(PKG);
    record('the ring, and the job cancelled', `${said.trim()}\njob ${JOB} now: ${jobState()}`);
    record('the alarm behind it', next?.text ?? 'none');
    if (!said.includes(': due')) return fail('MISSED', 'no ring at the start');
    if (!/unknown/.test(jobState())) return fail('FAILED', `the job was not cancelled: ${jobState()}`);
    const behind = wrong(next, next?.at);
    if (behind) return fail('FAILED', `the alarm behind: ${behind}`);
    due = next.at;
    say(`${n} ${name}: rang, job cancelled; the next alarm is for ${clock(due)}, exact`);
  }
  // the phone's own start prevented, a late day: the app closed and idle again, the ring from outside is its start
  let first;
  if (state.ring) {
    await force(state);
    const idle = readBack();
    const lost = notReached(state, idle);
    if (lost.length) throw new Broken(`not reached: ${lost.join(', ')} (${shown(idle)})`);
    first = await ringPhone();
    from = due = first.sent;
    row.ring = `sent ${clock(first.sent)}, ${arrival(first)}`;
    record('the ring from outside', `${row.ring}; read back before it: ${shown(idle)}`);
    say(`${n} ${name}: rung from outside, ${arrival(first)}; ${shown(idle)}`);
  }
  const openedSince = (lines) => opened(lines.filter((l) => l.t >= from));
  let open = await awaited(since, due + ON_TIME_S + 30, openedSince, state.ring ? 1 : 10);
  if (!open) {
    // still idle: what holds it, and then on, to the time it is missed
    record('not started: the job', why() || 'none');
    record('not started: the alarms', alarms());
    record('not started: Doze', sh('dumpsys deviceidle'));
    say(`${n} ${name}: not started ${ON_TIME_S + 30} s after ${clock(due)}; waiting on, ${held()}`);
    open = await awaited(since, at + MISS_S + ON_TIME_S, openedSince);
  }
  // the ring's second, before anything is read of the run: a run is seconds, and a read of the phone takes some of them
  const second = open && state.ring && !state.shade && kind !== 'real' ? await ringPhone() : null;
  const atOpen = open ? memory() : null;
  if (open) {
    record('as the run opened: the job', why() || 'none');
    record('as the run opened: the alarm', alarm(PKG)?.text ?? 'none');
  } else {
    const woken = phoneNow();
    sh('dumpsys deviceidle unforce; dumpsys battery reset; input keyevent KEYCODE_WAKEUP');
    open = await awaited(since, woken + 120, openedSince);
    record('woken', open ? `started ${Math.round(open.t - woken)} s after` : 'not started in 2 min of it either');
  }
  row.rang = logged(since).filter((l) => l.tag === 'Daily' && l.text === 'due').map((l) => clock(l.t)).join(', ');
  if (open) {
    const late = open.t - at;
    if (second) record('a second ring, the run held', arrival(second));
    if (state.shade) {
      record('as the shade is pulled down: services', sh(`dumpsys activity services ${PKG}`).trim());
      shade(`${file}.png`);
    }
    Object.assign(row, {
      started: open.t, late: `${Math.round(late)} s`,
      verdict: late > MISS_S + ON_TIME_S ? 'MISSED' : open.t - due > ON_TIME_S ? 'LATE' : 'on time',
    }, await follow(since, open, kind));
    if (kind === 'real' && row.done) standInMs = Math.max(standInMs, row.seconds * 1000);
    if (state.ring) row.heldBy = logged(first.sent).some((l) => l.text.includes('refused')) ? 'the job' : 'the service';
    if (state.ring && !state.shade) {
      const wrongs = [];
      // one run for the rings until now, in deep Doze to its answer, its notice gone with it
      const runs = logged(first.sent).filter(isOpen).length;
      const deep = readBack().deep;
      const left = standing();
      record('once the run answered: notifications standing', left || 'none');
      if (second && !(second.posted < row.ended)) wrongs.push(`the second ring not seen while the run was held (${arrival(second)})`);
      if (runs !== 1) wrongs.push(`${runs} runs, not one`);
      if (deep !== 'IDLE') wrongs.push(`deep Doze left before the answer (${deep})`);
      if (left) wrongs.push('a notice left standing once the run had answered');
      await force(state);
      const third = await ringPhone();
      await sleep(20);
      const more = logged(third.sent).filter(isOpen).length;
      if (!third.posted) wrongs.push('the ring after the answer not seen');
      if (more) wrongs.push('a run for the ring after the answer');
      record('a ring after the answer', `${arrival(third)}, runs since: ${more}\n${standing()}`);
      shade(`${file}-answered.png`);
      if (second) row.ring += `; again, run held: ${arrival(second)}`;
      row.ring += `; runs opened ${runs}, deep=${deep} at the answer; after the answer: ${arrival(third)}, runs opened ${more}`;
      if (wrongs.length) Object.assign(row, { verdict: 'FAILED', finished: `no: ${wrongs.join('; ')}`, done: false });
    }
  } else {
    Object.assign(row, { verdict: 'MISSED', finished: 'no' });
  }
  const atEnd = memory();
  const peak = Math.max(atOpen?.peak ?? 0, atEnd?.peak ?? 0);
  row.memory = peak ? `${peak} MB (swapped ${atEnd?.swap ?? atOpen.swap} MB)` : 'process gone';
  row.bucket = `${before.bucket} → ${bucketNow()}`;
  const ended = exits(at - 5);
  row.exits = ended.map((e) => e.short).join(', ') || 'none';
  record('processes ended since the ring', ended.map((e) => e.text).join('\n') || 'none');
  record('after: bucket, memory', `${row.bucket}; ${row.memory}`);
  keep();
  say(`${n} ${name}: ${row.verdict}, started ${clock(row.started)} (${row.late ?? '-'} late), network ${row.network ?? '-'}, finished ${row.finished}, ${row.memory}`);
}

// ── the run ──
let restore = () => {};
function tidy() {
  sh('dumpsys deviceidle unforce; dumpsys battery reset; settings put global low_power 0; input keyevent KEYCODE_WAKEUP');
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
  push('open.sh');
  const first = JSON.parse(readDay() || '{}');
  if (first.minute == null || first.on === false) throw new Broken("the section's daily run is off, or has no time: predict once first");
  // the run's own time of day, as it was, when this is over
  restore = () => record(`UPDATE storage SET value=json_set(value,'\\$.minute',${first.minute}) WHERE key='app:daily'`);
  say(`${PKG} ${sh(`dumpsys package ${PKG} | grep -m1 -o 'versionCode=[0-9]*'`).trim()}, Android ${sh('getprop ro.build.version.release').trim()}`);
  say(`the phone's limits on a job: ${sh("dumpsys jobscheduler | grep -E 'runtime_min_ej_guarantee_ms|runtime_min_guarantee_ms|runtime_free_quota_max_limit|qc_ej_limit_active'").trim().replace(/\s+/g, ' ')}`);
  say(`its memory limiter: ${sh('am memory-limiter status 2>&1').trim().replace(/\s+/g, ' ')}`);
  for (const [i, name] of plan.entries()) await start(name, i + 1, whole.includes(i + 1) ? 'real' : 'stand-in');
  const bad = rows.filter((r) => r.verdict !== 'on time' || !r.done || !r.online);
  say(`${rows.length} starts, ${bad.length} failed${bad.length ? `: ${[...new Set(bad.map((r) => r.state))].join(', ')}` : ''}. The table: ${join(OUT, 'table.md')}`);
  process.exitCode = bad.length ? 1 : 0;
} catch (err) {
  say(`THE TEST ITSELF FAILED: ${err instanceof Broken ? err.message : err.stack}`);
  process.exitCode = 2;
} finally {
  tidy();
}
