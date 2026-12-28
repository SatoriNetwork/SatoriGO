// pictures.mjs run whole, with a stand-in for adb that keeps what it was asked and answers as the picture screen does.
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PAGES } from './pages.js';

jest.setTimeout(60_000);

// `am start` says which page and theme; `logcat -d` then answers for it, unless the page is one told to fail.
const ADB = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(args) + '\\n');
const said = args.join(' ');
const at = process.env.FAKE_LOG + '.on';
if (said === 'shell wm size' || said === 'shell wm density') {
  const [what, own, set] = said.endsWith('size') ? ['size', '720x1600', process.env.FAKE_SIZE] : ['density', '280', process.env.FAKE_DENSITY];
  console.log('Physical ' + what + ': ' + own + (set ? '\\nOverride ' + what + ': ' + set : ''));
} else if (said.includes('am start')) {
  fs.writeFileSync(at, /--es page (\\S+)/.exec(said)[1] + ' ' + (said.includes('--ez dark true') ? 'dark' : 'light'));
} else if (said.includes('logcat -d')) {
  const [page, theme] = fs.readFileSync(at, 'utf8').split(' ');
  if (page === process.env.FAKE_DEAD) console.log('E AndroidRuntime: FATAL EXCEPTION: main');
  // what SatoriReact logs when React Native ends on a crash: heard only where its tag is asked for
  else if (page === process.env.FAKE_CRASHED) console.log(said.includes('Satori:E') ? 'E Satori  : the section crashed' : '');
  else {
    if (page === process.env.FAKE_BROKEN) console.log("E ReactNativeJS: '[satori]', [Error: no such thing]");
    console.log('I ReactNativeJS: satori-picture ready ' + page + ' ' + theme);
  }
} else if (said.includes('screencap')) {
  process.stdout.write(Buffer.from([0x89, 0x50, 0x4e, 0x47, 1]));
}
`;

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pictures-'));
  writeFileSync(join(dir, 'adb'), ADB);
  chmodSync(join(dir, 'adb'), 0o755);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const run = (args, env = {}, script = join(__dirname, 'pictures.mjs')) => {
  const log = join(dir, 'asked');
  writeFileSync(log, '');
  const done = spawnSync('node', [script, join(dir, 'out'), ...args], {
    encoding: 'utf8', env: { ...process.env, ADB: join(dir, 'adb'), FAKE_LOG: log, PICTURE_WAIT_S: '1', ...env },
  });
  return { ...done, asked: readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).join(' ')) };
};
const saved = (theme) => readdirSync(join(dir, 'out', theme)).sort();
const all = PAGES.map((p) => `${p.id}.png`).sort();

test('every page of the list is opened and saved, dark and light', () => {
  expect(run([]).status).toBe(0);
  expect(saved('dark')).toEqual(all);
  expect(saved('light')).toEqual(all);
  expect(readFileSync(join(dir, 'out', 'dark', 'home.png'))[0]).toBe(0x89);
});

test('a page added to the list is pictured with no change to the script, its screen never asked for', () => {
  copyFileSync(join(__dirname, 'pictures.mjs'), join(dir, 'pictures.mjs'));
  writeFileSync(join(dir, 'pages.js'), "export const PAGES = [{ id: 'new', screen: () => require('../screens/New.js').default }];\n");
  expect(run([], {}, join(dir, 'pictures.mjs')).status).toBe(0);
  expect(saved('light')).toEqual(['new.png']);
});

test('the screen is made tall enough for a whole page at the width of a phone (411 dp)', () => {
  const { asked } = run(['home'], { FAKE_DENSITY: '105' });
  const at = (words) => asked.findIndex((l) => l === words);
  const open = asked.findIndex((l) => l.includes('am start'));
  for (const set of ['shell wm size 720x4800', 'shell wm density 280']) {
    expect(at(set)).toBeGreaterThanOrEqual(0);
    expect(at(set)).toBeLessThan(open);
  }
});

test('the size and the density are put back as they were found, another\'s own included', () => {
  const last = (env) => run(['home'], env).asked.slice(-2);
  expect(last({})).toEqual(['shell wm size reset', 'shell wm density reset']);
  expect(last({ FAKE_SIZE: '1080x2400', FAKE_DENSITY: '105' })).toEqual(['shell wm size 1080x2400', 'shell wm density 105']);
});

test('only the pages named are pictured, and one that is no page is refused before the phone is touched', () => {
  expect(run(['home', 'wallet']).status).toBe(0);
  expect(saved('dark')).toEqual(['home.png', 'wallet.png']);
  const wrong = run(['nowhere']);
  expect(wrong.status).toBe(2);
  expect(wrong.stderr).toContain('no page nowhere');
  expect(wrong.asked).toEqual([]);
});

test('a page that does not come up, or breaks, is said and fails the run; the others are still pictured', () => {
  const dead = run(['home', 'wallet'], { FAKE_DEAD: 'home' });
  expect(dead.status).toBe(1);
  expect(dead.stdout).toContain('dark home: not drawn');
  expect(dead.stdout).toContain('FATAL EXCEPTION');
  expect(saved('dark')).toEqual(['home.png', 'wallet.png']); // what was on the screen is kept, to be looked at
  const broken = run(['wallet'], { FAKE_BROKEN: 'wallet' });
  expect(broken.status).toBe(1);
  expect(broken.stdout).toContain('dark wallet: broken');
  expect(broken.stdout).toContain('no such thing');
});

test('a crash React Native ends on is said at once, with what the phone logged of it', () => {
  const crashed = run(['wallet'], { FAKE_CRASHED: 'wallet' });
  expect(crashed.status).toBe(1);
  expect(crashed.stdout).toContain('dark wallet: not drawn\n');
  expect(crashed.stdout).toContain('the section crashed');
});

test('a phone that refuses a command ends the run, its screen put back', () => {
  writeFileSync(join(dir, 'adb'), `#!/bin/sh\necho "$@" >> "$FAKE_LOG.refused"\ncase "$*" in *"am start"*) echo "no such activity" >&2; exit 1;; esac\n`);
  const done = run(['home']);
  expect(done.status).toBe(1);
  expect(done.stderr).toContain('no such activity');
  expect(readFileSync(join(dir, 'asked.refused'), 'utf8')).toMatch(/wm size reset\nshell wm density reset\n$/);
});
