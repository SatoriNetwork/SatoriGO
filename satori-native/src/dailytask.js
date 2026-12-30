// The day's job in the app: React Native's headless task 'SatoriDaily' (index.js), started by the daily job
// (daily/Daily.kt). It makes the day's run (app.js runDaily) and tells it to Kotlin's SatoriDaily.said as JSON text:
// { ran, why, wallets, left, next }, or { failed: true }. `next` is when the next run would start (unix s, or null: no
// job); with the app open it is told there too, at each change (app.js). Of the run's record only counts leave: no
// address, no name.
import { app } from './app.js'; // first: it installs what the phone's engine lacks
import { sayDaily } from './platform/phone';

export function createDailyTask({ app: theApp, say }) {
  async function answer() {
    try {
      const section = theApp();
      const r = await section.runDaily();
      const { next } = await section.dailyStatus();
      await say(JSON.stringify({ ran: !!r.ran, why: r.why, wallets: r.wallets?.length, left: r.left, next: next ?? null }));
    } catch (err) {
      console.warn('[satori] daily task', err);
      await say(JSON.stringify({ failed: true }));
    }
  }
  let going = null; // one run and one answer, however often it is asked for while it goes
  return () => (going ??= answer().finally(() => { going = null; }));
}

export const dailyTask = createDailyTask({ app, say: sayDaily });
