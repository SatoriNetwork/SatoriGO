// The Satori section's main paths, pressed by script on a phone or emulator with its network on. See satori-native/README.md.
//
//   MAIN_PATHS_WORDS_FILE=<file> node scripts/main-paths/run.mjs <apk> <package> [out-folder]
//
// ADB= and INSTALL= say how adb and the install are run where `adb` and `adb install -r` are not it. It removes the app
// of that package first. One line a row, PASS or FAIL with what it read, and a picture each; exit 1 when a row failed.
// It changes no setting of the phone, unless MAIN_PATHS_DUE=1 asks for the last row. MAIN_PATHS_PIN=<pin> opens a lock
// screen that comes up in a run and answers the app when it asks for the phone's lock; the phone is locked at the end.
// MAIN_PATHS_FORK=<url> runs the paths that sign instead of rows 3 on, against a local fork of Base: see sign.mjs.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { adbBytes, key, picture, root, screen, scroll, sh, sleep, tap } from './phone.mjs';
import { needles, walletOf } from './secrets.mjs';
import { PASSWORD, signRows } from './sign.mjs';
import { UNREAD } from '../../src/keys/said.js';

const [apk, PKG, folder = 'main-paths-out'] = process.argv.slice(2);
const words = (process.env.MAIN_PATHS_WORDS ?? (process.env.MAIN_PATHS_WORDS_FILE
  ? readFileSync(process.env.MAIN_PATHS_WORDS_FILE, 'utf8') : '')).trim().split(/\s+/).join(' ');
if (!apk || !PKG || words.split(' ').length < 12) {
  console.error('usage: MAIN_PATHS_WORDS_FILE=<file> node scripts/main-paths/run.mjs <apk> <package> [out-folder]');
  process.exit(2);
}
const OUT = resolve(folder);
mkdirSync(OUT, { recursive: true });
const JOB = 7303; // daily/DailyPhone.kt's
const PIN = process.env.MAIN_PATHS_PIN; // of the phone's lock screen, where it has one: from here alone, written nowhere
// The day's run that predicts needs a run day that began after the last prediction: the first is made in one time zone
// and the run asked for in another, 23 h 45 min ahead of it, so the run day began 15 minutes after the first one did.
// That changes the whole phone's time zone, so it is done only where asked, on a phone that is this script's own.
const DUE = process.env.MAIN_PATHS_DUE === '1';
const FORK = process.env.MAIN_PATHS_FORK;
const [ZONE_FIRST, ZONE_DUE] = ['Pacific/Honolulu', 'Pacific/Chatham'];
const BAD = /unreachable|couldn't reach|can't reach|not registered|disconnected|no relay connected/i;
const FAILED_IDS = ['try-again', 'failed-why'];

const started = Date.now();
const wallet = walletOf(words);
let failures = 0;
const stamp = () => `${Math.round((Date.now() - started) / 1000)}s`;
function keep(name, ns, { shot = true } = {}) {
  writeFileSync(join(OUT, `${name}.txt`), ns.map((n) => `${n.x},${n.y} ${n.web ? 'web ' : ''}${JSON.stringify(n.cls.includes('EditText') && n.text ? '(a field)' : n.text)} ${n.id}`).join('\n'));
  const png = shot && picture();
  const got = !!png && png.subarray(1, 4).toString() === 'PNG'; // a screen that shows a secret refuses capture
  if (got) writeFileSync(join(OUT, `${name}.png`), png);
  return got;
}

let blocked; // why the rest cannot be tried
const systemUi = () => sh('pidof com.android.systemui').trim();
let firstSystemUi;
let waited = []; // the words of the "isn't responding" dialog, once for each tap of its Wait in the row now running
/** One row: `body` returns what it read, or throws it. A picture of where it ended is kept either way. */
async function row(name, title, body, { needed = false } = {}) {
  let line;
  waited = [];
  if (blocked) {
    failures++;
    line = `FAIL ${title}: not reached: ${blocked}`;
    console.log(line);
    writeFileSync(join(OUT, 'rows.txt'), `${line}\n`, { flag: 'a' });
    return;
  }
  try {
    line = `PASS ${title}: ${await body()}`;
  } catch (err) {
    failures++;
    line = `FAIL ${title}: ${err.message}`;
    if (needed) blocked = `row ${title.split(' ')[0]} failed`;
  }
  try {
    const ns = await look();
    // with the recovery phrase on the screen, no picture; nor of another app
    const shot = ns.length > 0 && !ns.some((n) => n.cls.includes('EditText') && n.text.split(' ').length > 6);
    if (!keep(name, ns, { shot })) line += ` (no picture: ${ns.length ? 'the screen refuses it' : 'the app is not in front'})`;
  } catch (err) {
    line += ` (no picture: ${err.message})`;
  }
  line += ` [at ${stamp()}]`;
  // a freeze the row got past: PASS or FAIL stays by what it read
  if (waited.length) line += ` (Wait tapped ${waited.length} ${waited.length > 1 ? 'times' : 'time'}: ${[...new Set(waited)].join(' | ')})`;
  console.log(line);
  writeFileSync(join(OUT, 'rows.txt'), `${line}\n`, { flag: 'a' });
  // the phone's own screen code restarted: what a row reads after it says nothing of the app
  if (systemUi() !== firstSystemUi) blocked = "the phone's SystemUI restarted";
}

// ── reading the screen ──
// the two controls of the phone's own prompt, by which the app asks for its lock before a wallet with no password opens
const PROMPT = ['button_use_credential', 'lockPassword'];
const ours = (ns) => ns.filter((n) => n.app === PKG || n.app === 'android' || /permissioncontroller/.test(n.app) || PROMPT.includes(n.id));
let refused = 0; // unlocks that left the phone locked: a wrong PIN is not typed for ever
/** The PIN typed at the lock screen, in one call of the shell: it sleeps again within seconds. */
function unlock() {
  if (!PIN) throw new Error("the phone's lock screen is up: MAIN_PATHS_PIN=<pin> opens it");
  if (refused >= 3) throw new Error('the lock screen did not open for MAIN_PATHS_PIN, three times');
  sh(`input keyevent 224; wm dismiss-keyguard; sleep 2; input text ${PIN}; input keyevent 66`);
}
/**
 * The nodes of the app and of the phone's own dialogs, and no other app's: nothing of another one is read, tapped or
 * swiped, even where the app under test dies and leaves one in front. A lock screen that came up is opened, and the app
 * brought to the front over whatever was under it.
 */
async function look() {
  let ns = await screen();
  if (ns) return ours(ns);
  unlock();
  await sleep(3);
  ns = await screen();
  if (!ns) {
    refused++;
    return [];
  }
  if (ns.some((n) => n.app === PKG)) return ours(ns);
  openApp();
  await sleep(3);
  return ours((await screen()) ?? []);
}
async function swipe(way, times) {
  if (!(await look()).some((n) => n.app === PKG)) throw new Error('the app is not in front');
  scroll(way, times);
}
const own = (ns) => ns.filter((n) => !n.web && n.h > 5); // the section's, not the wallet drawn behind it
const byId = (ns, id) => own(ns).find((n) => n.id === id);
const byText = (ns, text) => ns.filter((n) => n.h > 5 && n.text === text).sort((a, b) => b.y - a.y)[0]; // the lowest
const holds = (ns, text) => ns.find((n) => n.h > 5 && n.text.includes(text));
const sectionUp = (ns) => !!byId(ns, 'tab-app-wallet');
const walletUp = (ns) => !sectionUp(ns) && !!byText(ns, 'Satori Network') && !!byText(ns, 'Settings');
const textsOf = (ns) => own(ns).map((n) => n.text).filter(Boolean);
/** The section's texts inside `box`, the highest first. By place: React Native does not nest them under its node. */
const inside = (ns, box) => own(ns).filter((n) => n.text && n !== box && n.y >= box.top && n.y <= box.bottom)
  .sort((a, b) => a.y - b.y || a.x - b.x);

async function until(what, find, seconds = 90) {
  const end = Date.now() + seconds * 1000;
  let ns;
  do {
    ns = await look();
    const hit = find(ns);
    if (hit) return hit === true ? ns : hit;
    const frozen = holds(ns, "isn't responding");
    const wait = frozen && byText(ns, 'Wait');
    if (wait) {
      tap(wait);
      waited.push(frozen.text);
    }
    await sleep(1);
  } while (Date.now() < end);
  // the section's own words where it has any: the wallet is drawn behind it and comes first in the dump
  const read = textsOf(ns).length ? textsOf(ns) : ns.map((n) => n.text).filter(Boolean);
  throw new Error(`not on screen after ${seconds} s: ${what}; it reads: ${read.slice(0, 12).join(' | ') || '(the app is not in front)'}`);
}
async function press(what, find, seconds) {
  const node = await until(what, find, seconds);
  tap(node);
  await sleep(1);
}
/** Scrolls down from where it is until `find` sees something, or the page stops moving. */
async function scrollTo(what, find, tries = 12) {
  let last = '';
  for (let i = 0; i < tries; i++) {
    const ns = await look();
    const hit = find(ns);
    if (hit) return hit;
    const now = JSON.stringify(ns.map((n) => [n.y, n.text]));
    if (now === last) break;
    last = now;
    await swipe(1);
    await sleep(1);
  }
  throw new Error(`not found by scrolling: ${what}`);
}
async function toTop() {
  await swipe(-1, 6);
  await sleep(1);
}
function notFailed(ns) {
  const bad = own(ns).find((n) => FAILED_IDS.includes(n.id) || /stopped last time|could not be shown|could not start/i.test(n.text));
  if (bad) throw new Error(`a failed screen: ${textsOf(ns).slice(0, 8).join(' | ')}`);
}

// ── the phone's own facts ──
const now = () => Number(sh('date +%s').trim());
let appUid;
const uid = () => appUid ??= sh(`cmd package list packages -U ${PKG}`).match(new RegExp(`package:${PKG.replaceAll('.', '\\.')} uid:(\\d+)`))?.[1];
const pid = () => sh(`pidof ${PKG}`).trim();
let began; // the phone's second this run began: the log is read from there, and never cleared
/** The app's own log lines since `from`: another app's build of the same code logs under the same tags. */
const log = (args, from = began) => sh(`logcat -d -t ${from}.000 --uid=${uid()} ${args}`);
const dailyLines = (from) => log('-v threadtime -s Daily:I', from).split('\n').filter((l) => / Daily\s*:/.test(l));
const say = (lines) => lines.map((l) => l.replace(/^\d\d-\d\d (\d\d:\d\d:\d\d)\.\d+ .*?: /, '$1 ')).join('; ');

/** Job 7303 as dumpsys has it: its lines of when and on what, or null. */
function job() {
  const block = sh(`dumpsys jobscheduler ${PKG}`).split(/\n(?= *JOB #)/).find((b) => new RegExp(`JOB #\\S+/${JOB}:`).test(b) && b.includes(PKG));
  if (!block) return null;
  return block.split('\n').filter((l) => /JOB #|Minimum latency|Run time:|Required constraints|Unsatisfied constraints|Ready:/.test(l)).map((l) => l.trim());
}
/** '+23h59m55s123ms' → milliseconds. */
export const span = (text) => [...text.matchAll(/(\d+)(ms|d|h|m|s)/g)]
  .reduce((sum, [, n, unit]) => sum + Number(n) * { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1000, ms: 1 }[unit], 0);

const openApp = () => {
  const main = sh(`cmd package resolve-activity --brief ${PKG}`).trim().split('\n').at(-1);
  sh(`input keyevent 224; wm dismiss-keyguard; am start -n ${main}`);
};
function needRoot() {
  if (!root('id').includes('uid=0')) throw new Error('this phone gives no root (su): not tried');
}

// ── the rows ──
async function setUp() {
  if (DUE) sh(`settings put global auto_time_zone 0; cmd alarm set-timezone ${ZONE_FIRST}`);
  adbBytes(['uninstall', PKG], { mayFail: true });
  const install = process.env.INSTALL?.split(' ');
  adbBytes(install ? [apk] : ['install', '-r', apk], install ? { command: install } : {});
  began = now();
  openApp();

  await press('Import recovery phrase', (ns) => byText(ns, 'Import recovery phrase') ?? holds(ns, 'Import recovery phrase'), 180);
  const network = await until('the network button', (ns) => byText(ns, 'EVR Evrmore'));
  tap(network);
  await sleep(2);
  // the long list has a search box under the button; its rows further down are drawn clipped, where no tap reaches
  const search = await until('the network search', (ns) => ns.filter((n) => n.cls.includes('EditText') && n.y > network.y).sort((a, b) => a.y - b.y)[0]);
  tap(search);
  await sleep(1);
  sh('input text Base');
  await sleep(2);
  await press('the Base row', (ns) => ns.find((n) => n.h > 5 && n.y > search.y && n.text === 'Base Base'));
  await until('Base chosen', (ns) => !!byText(ns, 'Base Base') && !byText(ns, 'EVR Evrmore'), 20);
  const hideKeyboard = async () => {
    if (!sh('dumpsys input_method | grep mInputShown').includes('mInputShown=true')) return;
    const title = (await look()).find((n) => n.text === 'Import wallet' && !n.cls.includes('Button') && n.h > 5);
    if (title) tap(title);
    await sleep(1);
  };
  await hideKeyboard();
  const field = await scrollTo('the phrase field', (ns) => {
    const fields = ns.filter((n) => n.cls.includes('EditText') && n.h > 5);
    return fields.length > 1 && fields.sort((a, b) => b.h - a.h)[0];
  });
  tap(field);
  await sleep(1);
  adbBytes(['shell', `input text '${words.replaceAll(' ', '%s')}'`], { mayFail: true });
  await sleep(2);
  await hideKeyboard();
  // the signing paths need a lock to come down: there, a password
  if (FORK) {
    const small = (ns) => ns.filter((n) => n.cls.includes('EditText') && n.h > 20 && n.h < 120).sort((a, b) => a.y - b.y);
    await scrollTo('the two password fields', (ns) => small(ns).length >= 2);
    for (const i of [-2, -1]) {
      tap(small(await look()).at(i));
      await sleep(1);
      sh(`input text ${PASSWORD}`);
      await sleep(1);
      await hideKeyboard();
    }
  }
  for (const label of FORK ? [] : ['without a password', 'I understand the risk']) {
    tap(await scrollTo(label, (ns) => holds(ns, label)));
    await sleep(1);
  }
  tap(await scrollTo('the Import wallet button', (ns) => ns.filter((n) => n.text === 'Import wallet' && n.cls.includes('Button') && n.h > 20).at(-1)));
  await until('the wallet after the import', (ns) => {
    if (walletUp(ns)) return true;
    const offer = byText(ns, 'Not now') ?? byText(ns, 'Allow'); // an app password, notifications
    if (offer) tap(offer);
    return false;
  }, 180);
  const short = wallet.address.slice(0, 6);
  const shown = holds(await look(), short);
  return `installed, imported on Base, the wallet is up${shown ? ` (${shown.text})` : ''}`;
}

let turnedOn; // the seconds between which the link was signed
async function turnOn() {
  await press('the Satori tab', (ns) => byText(ns, 'Satori Network') ?? byText(ns, 'Satori'));
  const ns = await until('the sheet', (n) => !!holds(n, 'Turn Satori on for this account?'));
  keep('2-sheet', ns);
  const yes = await until('Turn on', (n) => byText(n, 'Turn on'));
  const pressed = now();
  tap(yes);
  const up = await until('the section', sectionUp);
  turnedOn = { pressed, from: pressed - 2, to: now() + 2 };
  await until('its Home', (n) => !!byId(n, 'page-home'), 60);
  const at = await look();
  notFailed(at);
  const bar = ['tab-game', 'tab-home', 'tab-menu', 'tab-app-wallet'].filter((id) => byId(at, id));
  if (bar.length !== 4) throw new Error(`the section's bar reads ${bar.join(' ')}`);
  return `the sheet asked, Turn on, the section's Home; its bar ${bar.join(' ')}; ${up.length} nodes read`;
}

let firstSent; // the device's second at which the first predictions went out
/** The section's own log lines that begin with `what`, each as { at (unix s), block } with the object printed after it. */
function said(what) {
  const lines = log('-v epoch -s ReactNativeJS').split('\n');
  return lines.flatMap((line, i) => {
    if (!line.includes(what)) return [];
    const at = Number(line.trim().split(/\s+/)[0]);
    const block = lines.slice(i, i + 40).filter((l) => Number(l.trim().split(/\s+/)[0]) === at).join('\n');
    return [{ at, block }];
  });
}

async function connected() {
  const badSeen = new Set();
  const note = (ns) => textsOf(ns).forEach((t) => BAD.test(t) && badSeen.add(t));
  const seen = (pattern) => (ns) => {
    note(ns);
    return own(ns).find((n) => pattern.test(n.text));
  };
  const since = () => Math.round(now() - turnedOn.pressed);
  const read = [];
  const missing = [];
  /** A chip's card, scrolled to its checks and watched until each of `checks` reads so. */
  async function card(chip, anyCheck, checks) {
    await toTop();
    await press(chip, (ns) => byId(ns, chip));
    await scrollTo(chip, seen(anyCheck), 8).catch((err) => missing.push(err.message));
    for (const [what, pattern, seconds] of checks) {
      try {
        const hit = await until(what, seen(pattern), seconds);
        read.push(`'${hit.text}' (read ${since()} s after Turn on)`);
      } catch {
        missing.push(what);
      }
    }
    await toTop();
    await press(chip, (ns) => byId(ns, chip)); // shut again
  }
  note(await look());
  await card('chip-relays', /relay/i, [['relays connected', /^Connected to \d+ of \d+ relays?\.$/, 120]]);
  await card('chip-network', /Regist/, [['registered', /^Registered with the Satori Service\.$/, 120], ['predictions sent', /^Sent \d+ predictions /, 180]]);
  const home = await look();
  note(home);
  const chips = own(home).filter((n) => n.id.startsWith('chip-text-')).map((n) => `${n.id.slice(10)} '${n.text}'`);
  const registered = said("'[satori] central register'").find((l) => /ok: true/.test(l.block));
  const sent = said("'[satori] central cycle'").find((l) => /successful: [1-9]/.test(l.block));
  if (sent) firstSent = sent.at;
  const timed = `by its log: registered ${registered ? `${Math.round(registered.at - turnedOn.pressed)} s` : 'never'}, first predictions sent ${sent ? `${Math.round(sent.at - turnedOn.pressed)} s` : 'never'} after Turn on`;
  const all = `${timed}; ${read.join('; ')}; chips ${chips.join(', ')}`;
  writeFileSync(join(OUT, '3-logcat.txt'), log('-v threadtime -s ReactNativeJS'));
  if (missing.length || badSeen.size) {
    throw new Error(`${missing.length ? `not read: ${missing.join(', ')}; ` : ''}${badSeen.size ? `reads: ${[...badSeen].join(' | ')}; ` : ''}${all}`);
  }
  return all;
}

async function firstPredictions() {
  const cycles = said("'[satori] central cycle'").map((l) => l.block.match(/total_submitted: \d+,?|successful: \d+|failed: \d+/g)?.join(' ') ?? 'no submit');
  if (!firstSent) throw new Error(`nothing sent: the day has no time yet; the log's cycles: ${cycles.join(' / ') || 'none'}`);
  return `the section's log: ${cycles.join(' / ')}`;
}

/** The section on the screen: by the tab where an earlier row left the wallet there. */
async function inSection() {
  const ns = await look();
  if (!sectionUp(ns)) await press('the Satori tab', (n) => byText(n, 'Satori Network'), 30);
  await until('the section', sectionUp, 30);
}

/** Back to the wallet by `leave`, then the tab again: how long until the section is there, with no sheet. */
async function outAndBack(how, leave) {
  await leave();
  await until(`the wallet after ${how}`, walletUp, 30);
  await press('the Satori tab', (ns) => byText(ns, 'Satori Network'));
  let looks = 0;
  await until(`the section again after ${how}`, (ns) => {
    looks++;
    if (holds(ns, 'Turn Satori on for this account?')) throw new Error(`the sheet asked again after ${how}`);
    return sectionUp(ns);
  }, 30);
  return `${how}: the wallet, the tab: the section at ${looks === 1 ? 'the first look' : `look ${looks}`}, no sheet`;
}

async function pages() {
  const read = [];
  const wrong = [];
  const step = async (what, body) => {
    try {
      read.push(await body());
    } catch (err) {
      wrong.push(`${what}: ${err.message}`);
    }
  };
  await inSection();
  // at the root: the section as it was opened, no page been to
  await step('Back at the root', () => outAndBack('Back at Home', () => key(4)));

  const openMenu = async () => {
    await press('Menu', (ns) => byId(ns, 'tab-menu'));
    return until('the Menu', (ns) => byId(ns, 'tab-menu-list') && ns);
  };
  let listed = [];
  await step('Back closes the Menu', async () => {
    listed = (await openMenu()).filter((n) => !n.web && n.under.includes('tab-menu-list') && /^tab-[a-z]+$/.test(n.id)).map((n) => n.id.slice(4));
    keep('4-menu', await look());
    key(4);
    await until('the Menu gone, the section there', (ns) => !byId(ns, 'tab-menu-list') && sectionUp(ns), 10);
    return `Menu (${listed.join(' ')}) closed by Back`;
  });

  const open = async (id) => {
    if (id === 'game' || id === 'home') await press(id, (ns) => byId(ns, `tab-${id}`));
    else {
      await openMenu();
      await press(id, (ns) => byId(ns, `tab-${id}`));
    }
    await until(`page-${id}`, (ns) => !!byId(ns, `page-${id}`), 30);
    await sleep(2);
    const ns = await look();
    keep(`4-page-${id}`, ns);
    notFailed(ns);
    const [heading] = inside(ns, byId(ns, `page-${id}`) ?? { top: 0, bottom: 0 });
    if (!heading) throw new Error('nothing on the page');
    return `${id} '${heading.text.slice(0, 40)}'`;
  };
  for (const id of ['game', 'home', ...listed]) await step(id, () => open(id));

  await step("a stream's detail, and Back from it", async () => {
    await open('home'); // the page before, for Back
    await open('service');
    const fold = await scrollTo('Service Streams', (ns) => own(ns).find((n) => n.text.startsWith('Service Streams ·')));
    tap(fold);
    await sleep(2);
    const list = await scrollTo('a stream', (ns) => own(ns).find((n) => n.id === 'stream') && ns);
    const first = list.find((n) => n.id === 'stream');
    const [name] = inside(list, first);
    if (!name) throw new Error('a stream row with no name');
    tap(name);
    const detail = await scrollTo('the detail', (ns) => byId(ns, 'stream-detail') && ns, 4);
    keep('4-stream-detail', detail);
    notFailed(detail);
    // Back never shuts a stream's detail, as on the website: it goes to the page before
    key(4);
    await until('Home, the page before, after Back', (ns) => !!byId(ns, 'page-home'), 15);
    return `stream '${name.text.slice(0, 30)}' detail open, Back to Home, the page before`;
  });

  await step('the Wallet button', () => outAndBack('the Wallet button', () => press('Wallet', (ns) => byId(ns, 'tab-app-wallet'))));
  await step("the log", async () => {
    const lines = log('-v time').split('\n');
    writeFileSync(join(OUT, '4-logcat.txt'), lines.join('\n'));
    const bad = lines.filter((l) => /FATAL EXCEPTION|Fatal signal|^\S+ \S+ E\/ReactNativeJS/.test(l));
    if (bad.length) throw new Error(`${bad.length} lines: ${bad.slice(0, 5).map((l) => l.slice(0, 220)).join(' // ')}`);
    return `no FATAL and no ReactNativeJS error in ${lines.length} lines of the app`;
  });
  if (wrong.length) throw new Error(`${wrong.join(' | ')} || read: ${read.join('; ')}`);
  return read.join('; ');
}

/** Waits for the day's run that leaving may have started at once to be over. */
async function quiet(seconds = 120) {
  const end = Date.now() + seconds * 1000;
  await sleep(20);
  while (Date.now() < end) {
    const lines = dailyLines();
    const runs = lines.filter((l) => l.includes(`job ${JOB} started`)).length;
    const over = lines.filter((l) => l.includes(`job ${JOB} ended`)).length;
    if (runs === over) return lines;
    await sleep(5);
  }
  return dailyLines();
}

async function leftByHome() {
  await inSection();
  key(3);
  const lines = await quiet();
  const found = job();
  if (!found) throw new Error(`no job ${JOB} of the app pending; the Daily's lines: ${say(lines) || 'none'}`);
  const when = found.join(' ').match(/(?:earliest=|Minimum latency: )\+?([0-9dhms]+)/)?.[1];
  if (!when) throw new Error(`job ${JOB} with no time: ${found.join(' | ')}`);
  const at = new Date(now() * 1000 + span(when)).toISOString().slice(0, 16).replace('T', ' ');
  return `job ${JOB} pending, earliest in ${when.replace(/\d+ms$/, '')} (about ${at} UTC); ${found.slice(1).join(' | ')}; Daily: ${say(lines.slice(-4))}`;
}

/** The task removed and the process gone: not by force-stop, which takes an app's jobs with it. */
async function close() {
  const before = pid();
  key(3);
  const task = sh('am stack list').split('\n').find((l) => l.includes(`${PKG}/`))?.match(/taskId=(\d+)/)?.[1];
  if (task) sh(`am stack remove ${task}`);
  await sleep(3);
  if (pid()) sh(`am kill ${PKG}`);
  await sleep(2);
  if (pid()) throw new Error(`the process is still there (pid ${pid()}) after its task was removed and am kill`);
  return `task ${task ?? 'none'} removed, process ${before || 'none'} gone`;
}

/** The app closed, job 7303 forced: the Daily's lines of the run. */
async function jobRun(name) {
  const closed = await close();
  sh(`am set-standby-bucket ${PKG} active`);
  const from = now();
  const forced = sh(`cmd jobscheduler run -f ${PKG} ${JOB}`).trim();
  if (!forced.startsWith('Running job')) throw new Error(`${closed}; the job could not be forced: ${forced || 'no answer'}`);
  // Daily cuts a run off itself at 8 minutes: that line, like an answer, is followed at once by the job's end
  const end = Date.now() + 540_000;
  const over = (l) => l.includes(`job ${JOB} ended`) || l.includes(`job ${JOB} stopped by Android`);
  while (Date.now() < end && !dailyLines(from).some(over)) await sleep(3);
  await sleep(3); // the next run's line comes after the job's end
  const lines = dailyLines(from);
  const rn = log('-v time', from);
  writeFileSync(join(OUT, `${name}-logcat.txt`), rn);
  const has = (p) => lines.some((l) => p.test(l));
  const missing = [['job started', /job 7303 started/], ['task started', /task started, run=true/], ['answer', /answered: /],
    ['job ended', /job 7303 ended/], ['next run time', /next run in \d+ min/]].filter(([, p]) => !has(p)).map(([w]) => w);
  const cut = has(/cut off|to be run again|stopped by Android|could not be had|run failed/);
  const said = `${closed}; ${forced}; new pid ${pid() || 'gone again'}; ${say(lines)}`;
  if (missing.length || cut || /FATAL EXCEPTION|Fatal signal/.test(rn)) {
    throw new Error(`${missing.length ? `not logged: ${missing.join(', ')}; ` : ''}${cut ? 'cut; ' : ''}${said}`);
  }
  return { said, lines, rn };
}

async function secrets() {
  if (!turnedOn) throw new Error('Satori was never turned on');
  needRoot();
  const list = await needles(wallet, turnedOn);
  const names = root(`find /data/data/${PKG}/files -type f`).trim().split('\n');
  const databases = names.filter((n) => n.endsWith('.db')).map((n) => n.split('/').at(-1));
  if (!databases.some((n) => n.startsWith(`satori-0x`)) || !databases.includes('satori-device.db')) {
    throw new Error(`the section's databases are not there: ${databases.join(' ') || 'none'}`);
  }
  const whole = adbBytes(['exec-out', `su 0 tar -c -C /data/data/${PKG}/files . 2>/dev/null`]);
  // the address is in the database: a search that finds it reads the files' own bytes
  const control = whole.includes(Buffer.from(wallet.address)) || whole.includes(Buffer.from(wallet.aliasAddress));
  const found = [...new Set(list.filter(([, bytes]) => whole.includes(bytes)).map(([name]) => name))];
  if (!control) throw new Error('neither address of the account is in the files: nothing shows the search can see them');
  if (found.length) throw new Error(`FOUND: ${found.join(', ')}`);
  return `${names.length} files, ${whole.length} bytes (${databases.join(' ')}): none of ${list.length} forms of the two secrets, the link's signature (signed ${turnedOn.from} to ${turnedOn.to}) or the wallet's key; an address of the account is found`;
}

/** A new process, in front: past the wallet's offer of a password, it opens by the phone's own lock where there is one. */
async function walletOpened() {
  let typed = false;
  await until('the wallet of the new process', (ns) => {
    if (walletUp(ns)) return true;
    const next = byText(ns, 'Not now') ?? byId(ns, 'button_use_credential');
    if (next) tap(next);
    else if (byId(ns, 'lockPassword') && !typed) {
      if (!PIN) throw new Error("the app asks for the phone's lock: MAIN_PATHS_PIN=<pin> answers it");
      sh(`input text ${PIN}; input keyevent 66`);
      typed = true;
    }
    return false;
  }, 120);
}

/** The account's sealed Satori keys spoiled as root: what the section says, and that the copy put back is enough. */
async function spoiledKeys() {
  if (!turnedOn) throw new Error('Satori was never turned on');
  needRoot();
  const data = `/data/data/${PKG}`;
  // an entry's file is named by the account's address, as hex (BlobFiles.kt)
  const entry = `${data}/files/satori-keys/${Buffer.from(wallet.address.toLowerCase()).toString('hex')}`;
  const kept = `${data}/main-paths.kept`;
  const same = () => root(`cmp -s ${entry} ${kept} && echo same`).includes('same');
  // written into the file that is there, so its owner and label stay
  const putBack = () => root(`cat ${kept} > ${entry}`);
  // the screen of a section that could not start says them after words of its own
  const unread = (text) => text.endsWith(UNREAD);
  const saysUnread = (what) => until(`${what}: ${UNREAD.slice(0, 50)}`, (ns) => own(ns).some((n) => unread(n.text)) && ns, 60);
  // a process that has opened the section has read the entry, and a day's run may be going: force-stop ends both
  sh(`am force-stop ${PKG}`);
  root(`cp ${entry} ${kept}`);
  if (!same()) throw new Error(`no sealed entry to copy aside: ${entry}`);
  try {
    root(`head -c $(stat -c %s ${entry}) /dev/urandom > ${entry}`);
    if (same()) throw new Error('the entry could not be spoiled');
    openApp();
    await walletOpened();
    await press('the Satori tab', (ns) => byText(ns, 'Satori Network'));
    const failed = await saysUnread('the section');
    keep('8-unread', failed);
    const title = textsOf(failed).find((t) => !unread(t) && /could not|can't/i.test(t));
    await press('Wallet', (ns) => byId(ns, 'tab-app-wallet'));
    await until('the wallet after the Wallet button', walletUp, 30);
    await press('the Satori tab', (ns) => byText(ns, 'Satori Network'));
    await saysUnread('the section again');
    putBack();
    if (!same()) throw new Error('the copy was not put back');
    await press('Try again', (ns) => byId(ns, 'try-again'));
    await until('its Home after Try again', (ns) => !!byId(ns, 'page-home'), 60);
    notFailed(await look());
    return `the entry spoiled: '${title}' with the UNREAD words; Wallet went to the wallet, the tab said them again; the copy put back, Try again: Home`;
  } finally {
    putBack();
    if (same()) root(`rm ${kept}`);
    else console.log(`     (the entry was NOT put back: its copy stays at ${kept})`);
  }
}

/** Waits for observations the account has not predicted on (they come at :00 and :10) and for the other zone's run day. */
async function due() {
  if (!firstSent) throw new Error('no first prediction: nothing to be due after');
  const hour = Math.floor(firstSent / 3600) * 3600;
  const next = [600, 3600, 4200].map((s) => hour + s).find((t) => t > firstSent);
  const at = Math.max(firstSent + 17 * 60, next + 90);
  const wait = Math.max(0, at - now());
  console.log(`     (waiting ${Math.round(wait / 60)} min for new observations and a new run day in ${ZONE_DUE})`);
  await sleep(wait);
  sh(`cmd alarm set-timezone ${ZONE_DUE}`);
  const { said, lines, rn } = await jobRun('9');
  const sent = [...rn.matchAll(/successful: (\d+)/g)].map((m) => Number(m[1]));
  if (!lines.some((l) => /answered: ran=true .*left=0/.test(l)) || !sent.some((n) => n > 0)) {
    throw new Error(`sent ${sent.join(', ') || 'nothing'}; ${said}`);
  }
  return `sent ${sent.join(', ')} by the run; ${said}`;
}

const zone = DUE && sh('getprop persist.sys.timezone').trim();
const auto = DUE && sh('settings get global auto_time_zone').trim();
writeFileSync(join(OUT, 'rows.txt'), `${PKG} ${apk.split('/').at(-1)} account ${wallet.address} started ${new Date(started).toISOString()}\n`);
console.log(`account ${wallet.address}, out ${OUT}`);
try {
  firstSystemUi = systemUi();
  await row('1-setup', '1 install and the wallet', setUp, { needed: true });
  await row('2-turn-on', '2 the tab, the sheet, the section', turnOn, { needed: true });
  if (FORK) {
    await signRows({ row, until, press, look, scrollTo, keep, tap, key, sh, adbBytes, sleep, own, byId, byText, holds,
      sectionUp, walletUp, textsOf, wallet }, FORK);
  } else {
    await row('3-connected', '3 registered and connected', connected);
    await row('3b-sent', '3b the first predictions', firstPredictions);
    await row('4-pages', '4 pages, Menu, Back, Wallet, log', pages);
    await row('5-home', '5 left by Home, the job', leftByHome);
    await row('6-job', "6 the day's run, app closed", async () => (await jobRun('6')).said);
    await row('7-secrets', '7 no secret in the files', secrets);
    await row('8-spoiled', "8 the account's keys spoiled, then put back", spoiledKeys);
    if (DUE) await row('9-due', '9 a run that is due predicts', due);
  }
} finally {
  if (DUE) sh(`cmd alarm set-timezone ${zone}; settings put global auto_time_zone ${auto === 'null' ? 1 : auto}`);
  if (PIN) key(223); // to sleep, which locks it
}
console.log(`${failures ? `${failures} rows FAILED` : 'every row passed'} in ${stamp()}`);
process.exit(failures ? 1 : 0);
