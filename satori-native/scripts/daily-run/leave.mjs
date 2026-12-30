// Is the day's run booked however the person leaves? Each case opens the app, leaves it the way a person does, and
// asks of the phone: is the job there, what is it set for, and what does the day's record say the next start is.
// See satori-native/README.md.
//
//   PIN=<the app's lock> node scripts/daily-run/leave.mjs [out-folder]
//
// ADB= says how adb is run where `adb` is not it. The phone: an emulator (root by su), 720x1600, on UTC, with the app on
// it and Satori on for its accounts. Runs send real predictions.
//   CASES=due-home-done,...   which cases (default: all): <due|first>-<home|swipe|tab>-<done|going|loading>
//     due: a day already due as the app is opened; first: the first prediction ever (no record, no database)
//     done: left once the run finished; going: while it goes; loading (first): while the section still loads
//   LOADING_S=1   how long after the Satori tab is tapped a `loading` case leaves
// A swipe is a fling on the app's card in the recents screen. In the middle of a run the emulator takes none, and adb then
// asks the system for the same removal (leave.sh): such a row says so.
// The app's files are copied aside first and put back at the end, a `first` case deleting them.
// Exit 1 when a case is wrong; 2 when the test could not do what it says.
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createDaily } from '../../src/neuron/daily.js';
import { root, sh, sleep } from '../main-paths/phone.mjs';

const PKG = 'com.satori.wallet.test';
const DATA = `/data/data/${PKG}`;
const STORE = `${DATA}/files/satori-device.db`; // db/device.js: what the day's run keeps is app:daily there
const JOB = 7303; // daily/DailyPhone.kt's
const ASIDE = '/data/local/tmp/leave-aside.tar'; // there for as long as the phone's files are not the ones it holds
const ON_PHONE = '/data/local/tmp/leave.sh';
const OUT = resolve(process.argv[2] ?? 'leave-out');
const PIN = process.env.PIN;
const LOADING_S = Number(process.env.LOADING_S ?? 1);

class Broken extends Error {} // the test could not do what it says: no verdict on the app

const ALL = ['due', 'first'].flatMap((state) => ['home', 'swipe', 'tab'].flatMap((leave) => (
  ['done', 'going', ...(state === 'first' ? ['loading'] : [])].map((when) => `${state}-${leave}-${when}`))));
const cases = process.env.CASES?.split(',') ?? ALL;
const unknown = cases.filter((c) => !ALL.includes(c));
if (unknown.length) throw new Error(`no case ${unknown}: ${ALL}`);
if (!PIN) throw new Error("PIN=<the app's lock> opens the app");
mkdirSync(OUT, { recursive: true });
const say = (line) => {
  console.log(line);
  appendFileSync(join(OUT, 'log.txt'), `${line}\n`);
};

function phoneNow() {
  // a loaded machine leaves adb unanswered for a moment: asked three times before the phone is taken for gone
  for (let i = 0; i < 3; i++) {
    const t = Number(sh('date +%s').trim());
    if (t) return t;
    spawnSync('sleep', ['20']);
  }
  throw new Broken('the phone does not answer adb');
}
const clock = (s) => (s == null ? 'none' : new Date(s * 1000).toISOString().slice(8, 19).replace('T', ' '));

let uid;
const record = () => sh(`su ${uid} sqlite3 ${STORE} "SELECT value FROM storage WHERE key='app:daily'"`).trim();

/** The record's next start (unix s, or null), by the app's own rule. */
async function nextOf(text, now) {
  const kept = text ? JSON.parse(text) : undefined;
  const daily = createDaily({ store: { get: async () => kept }, wallets: async () => [{}], now: () => now });
  return (await daily.status()).next;
}

/** The job as the phone holds it: null, or { state, at: the time it is set for }. */
function job() {
  const state = sh(`cmd jobscheduler get-job-state ${PKG} ${JOB} 2>&1`).trim().replace(/\s+/g, ' ');
  if (/unknown|Could not find/.test(state)) return null;
  const block = sh(`dumpsys jobscheduler ${PKG}`).split(/\n(?= *JOB #)/).find((b) => new RegExp(`JOB #\\S+/${JOB}:`).test(b)) ?? '';
  const [, sign, time] = block.match(/Run time: earliest=([+-]?)([\ddhms]+)/) ?? [];
  const unit = { d: 86400, h: 3600, m: 60, s: 1, ms: 0.001 };
  const after = [...(time ?? '').matchAll(/(\d+)(ms|d|h|m|s)/g)].reduce((sum, [, n, u]) => sum + n * unit[u], 0);
  return { state, at: time === undefined ? null : Math.round(phoneNow() + (sign === '-' ? -after : after)) };
}
const running = (j) => !!j && /active/.test(j.state);

/** The phone once what the leaving started is over: the job, the record and its next. */
async function settled(left, atLeast) {
  let text = null;
  let changed = left;
  for (;;) {
    const [now, held, read] = [phoneNow(), job(), record()];
    if (read !== text) [text, changed] = [read, now];
    const next = await nextOf(text, now);
    const due = next != null && next <= now + 30;
    const quiet = now - left >= atLeast && now - changed >= 15 && !running(held);
    // due with no job: nothing will run it. Due with one: it is given the time to run.
    if ((quiet && (!due || (!held && now - left >= 45) || now - left >= 150)) || now - left >= 300) return { now, held, text, next, due };
    await sleep(5);
  }
}

function verdict({ now, held, next, due }) {
  if (next == null) return held ? 'WRONG: a job with no run to come' : 'ok';
  if (!held) return 'WRONG: no job';
  if (running(held)) return 'WRONG: still running';
  if (due) return held.at <= now + 60 ? 'ok' : 'WRONG: due, set for later';
  return Math.abs(held.at - next) <= 90 ? 'ok' : 'WRONG: set for another time';
}

const rows = [];
function write(row) {
  rows.push(row);
  const head = '| case | as it was left | job | set for | the record\'s next | verdict |\n|---|---|---|---|---|---|';
  writeFileSync(join(OUT, 'table.md'), `${head}\n${rows.map((r) => `| ${[r.name, r.was, r.job, r.at, r.next, r.verdict].join(' | ')} |`).join('\n')}\n`);
  say(`${row.name.padEnd(20)} job ${row.job}, set for ${row.at}; record's next ${row.next} (left ${row.was}) -> ${row.verdict}`);
}

async function run(name) {
  const [state, leave, when] = name.split('-');
  const out = sh(`su 0 sh ${ON_PHONE} ${uid} ${state} ${leave} ${when} ${PIN} ${LOADING_S} 2>&1`);
  writeFileSync(join(OUT, `${name}.log`), out);
  if (!/^(LEFT \d|MISSED )/m.test(out)) phoneNow(); // a phone that is gone ends the test, not one case after another
  const left = Number(out.match(/^LEFT (\d+)/m)?.[1]);
  if (!left) return write({ name, was: '-', job: '-', at: '-', next: '-', verdict: `not tried: ${out.match(/^MISSED (.*)/m)?.[1] ?? out.trim().slice(-200)}` });
  if (/^SWIPED tasks=[1-9]/m.test(out)) return write({ name, was: '-', job: '-', at: '-', next: '-', verdict: 'not tried: the app was not swiped away' });
  const [, minute, day, , remaining] = out.match(/^LEAVING \d+ minute=(\S*) day=(\S*) run=(\S*) left=(\S*)/m);
  const today = sh('date +%F').trim();
  const was = minute === '' ? 'before a first prediction' : day === today && remaining === '0' ? 'run finished' : 'run going';
  if ((when === 'going' && was !== 'run going') || (when === 'loading' && was === 'run finished')) {
    return write({ name, was, job: '-', at: '-', next: '-', verdict: 'not tried: the moment had passed' });
  }
  // a section left as it loads is still on its way to the first prediction, which comes well after the leaving
  const then = await settled(left, when === 'loading' ? 90 : 20);
  appendFileSync(join(OUT, `${name}.log`), `\n== record\n${then.text}\n== log\n${sh("logcat -d -v time -s Daily:I ReactNativeJS:W AndroidRuntime:E | grep -v '^---' | cut -c1-230 | tail -80")}`);
  write({
    name,
    was: /^SWIPED tasks=0 via=removeTask/m.test(out) ? `${was}, its task removed by adb` : was,
    job: then.held ? then.held.state : 'none',
    at: clock(then.held?.at),
    next: then.due ? `${clock(then.next)} (due)` : clock(then.next),
    verdict: verdict(then),
  });
}

// ── the app's files, aside and back ──
const sums = () => root(`cd ${DATA} && find files shared_prefs -type f | sort | xargs sha256sum`);
function putBack() {
  const aside = root(`if [ -s ${ASIDE} ]; then echo there; else echo none; fi`).trim();
  if (aside === 'none') return true;
  if (aside !== 'there') return false; // no answer: the phone is gone
  const done = root(`am force-stop ${PKG} && tar -tf ${ASIDE} >/dev/null && cd ${DATA} && rm -rf files shared_prefs && tar -xpf ${ASIDE} && restorecon -RF ${DATA} && echo back`);
  return done.includes('back');
}
function drop() {
  root(`rm -f ${ASIDE}`);
}

let kept = null;
let stayOn = null;
function tidy() {
  if (kept === null) return;
  if (putBack() && sums() === kept) {
    drop();
    say(`the app's files are back as they were (${kept.trim().split('\n').length} files)`);
  } else {
    say(`THE APP'S FILES ARE NOT AS THEY WERE: the copy is ${ASIDE} on the phone`);
    process.exitCode = 2;
  }
  kept = null;
  if (stayOn) sh(`settings put global stay_on_while_plugged_in ${stayOn}`);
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
  if (sh('getprop persist.sys.timezone').trim() !== 'Etc/UTC') throw new Broken('the phone is not on UTC');
  process.env.TZ = 'UTC'; // the record's rule reckons the day by this process's clock: the phone's
  uid = sh(`cmd package list packages -U ${PKG}`).match(/uid:(\d+)/)?.[1];
  if (!uid) throw new Broken(`${PKG} is not on the phone`);
  if (!putBack()) throw new Broken(`an earlier run's copy ${ASIDE} could not be put back`);
  drop();
  root(`am force-stop ${PKG}`);
  const before = sums();
  if (!root(`cd ${DATA} && tar -cpf ${ASIDE} files shared_prefs && echo copied`).includes('copied')) throw new Broken("the app's files could not be copied aside");
  kept = before;
  stayOn = sh('settings get global stay_on_while_plugged_in').trim();
  sh('svc power stayon true; dumpsys deviceidle unforce; dumpsys battery reset');
  sh(`echo ${readFileSync(new URL('leave.sh', import.meta.url)).toString('base64')} | base64 -d > ${ON_PHONE}`);
  say(`${PKG} ${sh(`dumpsys package ${PKG} | grep -m1 -o 'versionCode=[0-9]*'`).trim()}, Android ${sh('getprop ro.build.version.release').trim()}`);
  for (const name of cases) await run(name);
  const wrong = rows.filter((r) => r.verdict !== 'ok');
  say(`${rows.length} cases, ${rows.length - wrong.length} ok, ${wrong.length} not. The table: ${join(OUT, 'table.md')}`);
  process.exitCode = wrong.length ? 1 : 0;
} catch (err) {
  say(`THE TEST ITSELF FAILED: ${err instanceof Broken ? err.message : err.stack}`);
  process.exitCode = 2;
} finally {
  tidy();
}
