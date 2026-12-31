// What the phone holds of the day's run (daily/DailyPhone.kt), for run.mjs, leave.mjs and the main paths' script, and
// their files put there.
import { readFileSync } from 'node:fs';
import { sh } from '../main-paths/phone.mjs';

export const JOB = 7303; // daily/DailyPhone.kt's, what holds a run
const RING = 'com.satori.wallet.daily.RING';

/** A script of this folder's, as /data/local/tmp/<name> on the phone. */
export const push = (name) => sh(`echo ${readFileSync(new URL(name, import.meta.url)).toString('base64')} | base64 -d > /data/local/tmp/${name}`);

const span = (text = '') => {
  const unit = { d: 86400, h: 3600, m: 60, s: 1, ms: 0.001 };
  return [...text.matchAll(/(\d+)(ms|d|h|m|s)/g)].reduce((sum, [, n, u]) => sum + n * unit[u], 0);
};

/** `cmd jobscheduler`'s word on the job: `unknown` where there is none. */
export const jobState = (pkg) => sh(`cmd jobscheduler get-job-state ${pkg} ${JOB} 2>&1`).trim().replace(/\s+/g, ' ');
/** The scheduler's words on the job, '' where there is none. */
export const jobBlock = (pkg) => sh(`dumpsys jobscheduler ${pkg}`).split(/\n(?= *JOB #)/)
  .find((b) => new RegExp(`JOB #\\S+/${JOB}:`).test(b)) ?? '';

/**
 * The alarm, job or no job: null, or { state: 'alarm', at: unix s it is set for, window: the seconds after it Android
 * may still ring, exact: an exact one that rings while idle, held: Android's policies that hold it later than asked,
 * text: dumpsys's own words }.
 */
export function alarm(pkg) {
  const lines = sh('dumpsys alarm').split('\n');
  // a pending alarm's lines: `... Alarm{… origWhen <ms or date> … <package>}`, then its tag
  const i = lines.findIndex((l, n) => l.includes(` ${pkg}}`) && /Alarm\{/.test(l) && (lines[n + 1] ?? '').includes(RING));
  if (i < 0) return null;
  const next = lines.findIndex((l, n) => n > i && /Alarm\{/.test(l));
  const block = lines.slice(i, next < 0 ? i + 8 : Math.min(next, i + 8));
  const words = block.join(' ');
  const when = words.match(/origWhen[= ](\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d+)?|\d{12,})/)?.[1];
  const window = words.match(/ window=\+?([\ddhms]+)/)?.[1];
  const at = !when ? null : /^\d+$/.test(when) ? Number(when) / 1000 : Date.parse(`${when.replace(' ', 'T')}Z`) / 1000;
  // FLAG_ALLOW_WHILE_IDLE is 4; the while-idle flag of an inexact alarm is another
  const exact = window === '0' && /exactAllowReason=/.test(words) && (Number(words.match(/ flags=(0x\w+)/)?.[1]) & 4) !== 0;
  // from now, when each policy lets it ring; `--` where one has no say
  const lets = Object.fromEntries([...words.matchAll(/(requester|app_standby|device_idle|battery_saver)=(-?)\+?([\ddhms]+|--)/g)]
    .map(([, name, minus, time]) => [name, time === '--' ? -Infinity : (minus ? -1 : 1) * span(time)]));
  const held = Object.keys(lets).filter((name) => lets[name] > lets.requester + 1).map((name) => `${name} +${Math.round(lets[name])} s`);
  return { state: 'alarm', at: at && Math.round(at), window: window === undefined ? null : Math.round(span(window)), exact, held, text: block.join('\n') };
}

/** What is booked: the job that holds a run, `{ state }`, or else the alarm; null for neither. */
export function booked(pkg) {
  const state = jobState(pkg);
  return /unknown|Could not find/.test(state) ? alarm(pkg) : { state: `job ${state}` };
}
