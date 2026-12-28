// The phone the main paths are pressed on, over adb: its screen's words (uiautomator's dump), taps, keys, pictures, log.
import { spawnSync } from 'node:child_process';

const [adbName, ...adbArgs] = (process.env.ADB ?? 'adb').split(' ');

export const sleep = (s) => new Promise((done) => setTimeout(done, s * 1000));

/** adb's standard output, as bytes. Throws with what it said when it fails, unless `mayFail`. */
export function adbBytes(args, { mayFail = false, command = [adbName, ...adbArgs] } = {}) {
  const [name, ...first] = command;
  const done = spawnSync(name, [...first, ...args], { maxBuffer: 256 * 1024 * 1024, timeout: 600_000 });
  if (!mayFail && (done.error || done.status !== 0)) {
    throw new Error(`${name} ${args.join(' ').slice(0, 80)}: ${done.error?.message ?? String(done.stderr).trim().slice(-300)}`);
  }
  return done.stdout ?? Buffer.alloc(0);
}
export const adb = (...args) => String(adbBytes(args));
/** A line for the phone's shell. Its exit code is not read: what it prints is. */
export const sh = (line) => String(adbBytes(['shell', line], { mayFail: true })).replace(/\r/g, '');
/** The same as root, by the `su` an emulator's image has: adb is not restarted. `line` holds no single quote. */
export const root = (line) => sh(`su 0 sh -c '${line}'`);

const ENTITIES = { '&apos;': "'", '&quot;': '"', '&lt;': '<', '&gt;': '>', '&#10;': ' ', '&amp;': '&' };
const plain = (text = '') => text.replace(/&(apos|quot|lt|gt|amp|#10);/g, (e) => ENTITIES[e]);

/**
 * uiautomator's XML as a list of nodes: { text, app (its package), id, cls, x, y, h, top, bottom, web, under }. `web`: inside a WebView
 * (the wallet, which stays drawn behind the section); `under`: the ids of the nodes it is inside.
 */
export function parseDump(xml) {
  const nodes = [];
  const stack = [];
  for (const [tag] of xml.matchAll(/<node\b[^>]*>|<\/node>/g)) {
    if (tag === '</node>') {
      stack.pop();
      continue;
    }
    const at = Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
    const [x1, y1, x2, y2] = (at.bounds ?? '[0,0][0,0]').match(/-?\d+/g).map(Number);
    const parent = stack.at(-1);
    const node = {
      text: plain(at.text || at['content-desc']),
      app: at.package,
      id: (at['resource-id'] ?? '').split('/').at(-1),
      cls: at.class ?? '',
      x: (x1 + x2) >> 1, y: (y1 + y2) >> 1, h: y2 - y1, top: y1, bottom: y2,
      web: !!parent?.web || at.class === 'android.webkit.WebView',
      under: parent ? [...parent.under, parent.id].filter(Boolean) : [],
    };
    nodes.push(node);
    if (!tag.endsWith('/>')) stack.push(node);
  }
  return nodes;
}

/**
 * The screen's nodes, or null where the lock screen is up (a dump of it only hangs). A screen that never rests (a turning
 * ring) is asked for again. The wake before each look also keeps the screen from sleeping through a long wait, with no
 * setting of the phone changed. The lock is read from the activity manager: `dumpsys window` has a line that stays true.
 */
export async function screen() {
  for (let i = 0; i < 6; i++) {
    const xml = sh('input keyevent 224; if dumpsys activity activities | grep -q mKeyguardShowing=true; then echo LOCKED; else uiautomator dump /sdcard/main-paths.xml >/dev/null 2>&1; cat /sdcard/main-paths.xml 2>/dev/null; rm -f /sdcard/main-paths.xml; fi');
    if (xml.startsWith('LOCKED')) return null;
    if (xml.includes('<node')) return parseDump(xml);
    await sleep(1);
  }
  throw new Error('the screen could not be read (uiautomator dump)');
}

export const tap = (node) => sh(`input keyevent 224; input tap ${node.x} ${node.y}`);
export const key = (code) => sh(`input keyevent ${code}`);

export function size() {
  const [, w, h] = [...sh('wm size').matchAll(/(\d+)x(\d+)/g)].at(-1);
  return { w: Number(w), h: Number(h) };
}
/** Scrolls the page `times` swipes: down the page with 1, back up with -1. */
export function scroll(way, times = 1, { w, h } = size()) {
  const [from, to] = way > 0 ? [0.75, 0.3] : [0.3, 0.75];
  const swipe = `input swipe ${w >> 1} ${Math.round(h * from)} ${w >> 1} ${Math.round(h * to)} 300`;
  sh(Array(times).fill(swipe).join('; '));
}

export const picture = () => adbBytes(['exec-out', 'screencap', '-p']);
