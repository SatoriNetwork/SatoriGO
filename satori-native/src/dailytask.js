// The day's job in the app: React Native's headless task 'SatoriDaily' (index.js), started by the daily job
// (daily/Daily.kt) where it asked the website's hidden page, and telling it the same words as that page's script
// (public/satori-page-daily.js), as JSON text to Kotlin's SatoriDaily.said:
//   { run: true }  → the day's run (app.js runDaily): { ran, why, wallets, left, next }, or { failed: true }
//   { run: false } → only when the next would start: { next } (unix s, or null: no job); nothing, if it cannot be read
// Of the run's record only counts leave: no address, no name.
import { app } from './app.js'; // first: it installs what the phone's engine lacks
import { state } from './parts/state.js';
import { sayDaily } from './platform/phone';

const WAIT_MS = 15_000;
const WAITS = 20; // 5 minutes, as the website's script

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createDailyTask({ app: theApp, say, sleep: wait = sleep }) {
  async function answer(run) {
    try {
      const section = theApp();
      let ran;
      if (run) {
        const r = await section.runDaily();
        ran = { ran: !!r.ran, why: r.why, wallets: r.wallets?.length, left: r.left };
      }
      let status = await section.dailyStatus();
      // A section just set up has no time of day until its first prediction is sent, which may still be on its way as
      // it is left: waited for, or nothing might ever start the run.
      for (let i = 0; !run && i < WAITS && state.screen === 'home' && status.on && status.minute == null; i++) {
        await wait(WAIT_MS);
        status = await section.dailyStatus();
      }
      await say(JSON.stringify({ ...ran, next: status.next ?? null }));
    } catch (err) {
      console.warn('[satori] daily task', err);
      // A status not read says nothing: it is not "no next start".
      if (run) await say(JSON.stringify({ failed: true }));
    }
  }
  const going = {}; // one answer to a question, however often it is put while it is being answered
  return ({ run = false } = {}) => (going[run] ??= answer(run).finally(() => delete going[run]));
}

export const dailyTask = createDailyTask({ app, say: sayDaily });
