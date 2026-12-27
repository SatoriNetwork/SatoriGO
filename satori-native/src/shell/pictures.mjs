// Saves a picture of every page of the section (pages.js), dark and light, on an emulator that has the picture build:
//
//   node src/shell/pictures.mjs <folder> [page ...]      -> <folder>/dark/<page>.png, <folder>/light/<page>.png
//
// ADB names the adb to use (default: adb). While it runs the screen is made a phone's width and tall enough for a whole page; then it is as it was.
// A page that is not drawn, or throws as it is drawn, is said, and the run then fails.
/* global process */
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PAGES } from './pages.js';

const PICTURE_APP = 'com.satori.wallet.pictures';
const SCREEN = `${PICTURE_APP}/com.satori.wallet.satorinative.PictureActivity`;
const SIZE = process.env.PICTURE_SIZE ?? '720x4800'; // the emulator's width, tall enough for a whole page
const DENSITY = '280'; // at which that width is a phone's, 411 dp
const WAIT_S = Number(process.env.PICTURE_WAIT_S ?? 60);
const [adbName, ...adbArgs] = (process.env.ADB ?? 'adb').split(' ');

function adb(...args) {
  const done = spawnSync(adbName, [...adbArgs, ...args], { maxBuffer: 64 * 1024 * 1024 });
  if (done.error || done.status !== 0) throw new Error(`adb ${args.join(' ')}: ${done.error?.message ?? String(done.stderr).trim()}`);
  return done.stdout;
}
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Opens one page anew. → null once it says it is drawn, else what the phone's log says went wrong. */
function open(page, theme) {
  adb('logcat', '-c');
  adb('shell', 'input', 'keyevent', '224'); // the screen may have gone to sleep
  adb('shell', 'am', 'start', '-S', '-n', SCREEN, '--es', 'page', page, '--ez', 'dark', String(theme === 'dark'));
  const ready = `satori-picture ready ${page} ${theme}`;
  const until = Date.now() + WAIT_S * 1000;
  for (;;) {
    const log = String(adb('logcat', '-d', '-s', 'ReactNativeJS:*', 'AndroidRuntime:E'));
    const broke = log.split('\n').filter((line) => /\[satori\]|FATAL EXCEPTION|satori-picture error/.test(line));
    if (log.includes(ready) || broke.length) {
      const why = broke.length ? log.slice(log.indexOf(broke[0])).slice(0, 1500) : '';
      return broke.length ? `${log.includes(ready) ? 'broken' : 'not drawn'}\n${why}` : null;
    }
    if (Date.now() >= until) return `not drawn in ${WAIT_S} s\n${log.slice(-1500)}`;
    sleep(500);
  }
}

const [folder, ...named] = process.argv.slice(2);
const unknown = named.filter((id) => !PAGES.some((page) => page.id === id));
if (!folder || unknown.length) {
  console.error(folder ? `no page ${unknown.join(', ')} in pages.js` : 'usage: pictures.mjs <folder> [page ...]');
  process.exit(2);
}
const pages = named.length ? named : PAGES.map((page) => page.id);
// What the screen was told before this run (another may have set its own there), to tell it again after.
const found = ['size', 'density'].map((what) => [what, /Override \w+: (\S+)/.exec(String(adb('shell', 'wm', what)))?.[1] ?? 'reset']);
let failed = 0;
try {
  adb('shell', 'wm', 'size', SIZE);
  adb('shell', 'wm', 'density', DENSITY);
  for (const theme of ['dark', 'light']) {
    mkdirSync(join(resolve(folder), theme), { recursive: true });
    for (const page of pages) {
      const why = open(page, theme);
      const file = join(resolve(folder), theme, `${page}.png`);
      writeFileSync(file, adb('exec-out', 'screencap', '-p'));
      console.log(why ? `${theme} ${page}: ${why}` : file);
      if (why) failed++;
    }
  }
} finally {
  adb('shell', 'am', 'force-stop', PICTURE_APP);
  for (const [what, was] of found) adb('shell', 'wm', what, was);
}
process.exit(failed ? 1 : 0);
