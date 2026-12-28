// The smoke's bundle: the app's own entry, then in place of the day's task one that loads every copied module in the
// phone's engine and runs one recorded day (../../test/day.js) by app().runDaily(), as the day's job does. It answers in
// one line of logcat: `SatoriSmoke: PASS day=<ms> …` or `SatoriSmoke: FAIL …`. Built by run.sh only.
import '../../index.js';
import { AppRegistry } from 'react-native';

/* global ErrorUtils */

async function smoke() {
  const failed = [];
  const note = (what) => failed.push(String(what?.stack ?? what).replace(/\s+/g, ' ').slice(0, 300));
  // a module that throws as it loads is reported here, not thrown to its caller; so is anything left uncaught
  ErrorUtils.setGlobalHandler(note);
  console.error = (...a) => note(a.map((x) => x?.stack ?? String(x)).join(' '));
  let told = '';
  try {
    if (!globalThis.HermesInternal) note('not Hermes');
    const modules = require('./modules.js').default;
    for (const [name, load] of Object.entries(modules)) {
      const before = failed.length;
      if (!load() || failed.length > before) note(`module ${name} did not load`);
    }

    const { recordedDay, GAMES, STREAMS } = require('../../test/day.js');
    const day = recordedDay();
    // React Native's own fetch is loaded first, whole: its Response and Request are set only while no other fetch stands
    void globalThis.Response;
    globalThis.fetch = day.fetch;
    globalThis.WebSocket = day.WebSocket;
    Object.assign(require('../../src/keys/vault').vault, day.vault); // before the app takes it (platform/phone)
    const { app } = require('../../src/app.js');
    const { openOpfsDb } = require('../../src/db/opfs.js');
    const { appPut } = require('../../src/platform/store.js');
    const { writeWallets } = require('../../src/wallets.js');
    await day.seed({ open: openOpfsDb, appPut, writeWallets });

    const section = app();
    const t0 = performance.now();
    const result = await section.runDaily();
    const ms = Math.round(performance.now() - t0);
    failed.push(...day.problems(result));
    told = `day=${ms}ms modules=${Object.keys(modules).length} predictions=${day.seen.sent}/${STREAMS} games=${GAMES}`;
  } catch (err) {
    note(err);
  }
  console.log(`SatoriSmoke: ${failed.length ? 'FAIL' : 'PASS'} ${told} ${failed.slice(0, 3).join(' | ')}`.trim());
}

// under the day's task's name: the smoke's job (android/SmokeJob.kt) starts it as the app's daily job starts that one
AppRegistry.registerHeadlessTask('SatoriDaily', () => smoke);
