// This is the phone app, always, and the daily job runs: where the site has a browser's sentence, the app's is said.
import { state } from './state.js';
import { runsText } from './settings.js';

// The job predicts with the app closed: "works while it's open" is not the whole truth. Switched off, it is; unread
// yet, it is on, as from the start.
test('how Satori runs, as Settings and the first screen say it, with the daily job', () => {
  const RUNS = "Satori predicts on its own while it's open, and once a day with the app closed.";
  state.daily = null;
  expect(runsText()).toBe(RUNS);
  state.daily = { on: true };
  expect(runsText()).toBe(RUNS);
  state.daily = { on: false };
  expect(runsText()).toBe("Satori works while it's open. Leave it open and it predicts on its own.");
  state.daily = null;
});
