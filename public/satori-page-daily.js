// What the Android app puts into a Satori page for the site's daily run, in which
// every wallet of the site's predicts once a day: the word that this app starts
// the run, and how the app asks for it. The page in the Satori tab has it, and so
// has the page the app loads out of sight when a day's run is due.
//
// Put into the page as it starts, before anything of the site's runs. The app
// calls satoriGoAsk(run); the answer goes by `satoriGoJobPort`, an object only
// the app's native side hears, apart from the wallet's. It holds no wallet state
// and asks nothing of the person.
(() => {
  'use strict';
  const port = window.satoriGoJobPort;
  if (!port || window !== window.top) return;
  window.satoriGoDaily = true;

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  // The site's calls are there once its own script has run.
  const calls = async () => {
    for (let i = 0; !window.satori; i += 1) {
      if (i === 120) throw new Error('no site');
      await wait(500);
    }
    return window.satori;
  };

  // run: start the day's run (the site runs one at a time, however often it is
  // asked) and say how it went. Else only say when the next would start. Of the
  // site's status that time alone leaves the page: no address, no name.
  const answer = async (run) => {
    const say = (message) => port.postMessage(JSON.stringify(message));
    try {
      const satori = await calls();
      let ran;
      if (run) {
        const r = await satori.runDaily();
        ran = { ran: !!r.ran, why: r.why, wallets: r.wallets?.length, left: r.left };
      }
      let status = await satori.status();
      // A page just set up has no time of day until its first prediction is sent,
      // which may still be on its way as the tab is left: waited for (5 minutes),
      // or nothing might ever start the run.
      for (let i = 0; !run && i < 20 && status.screen === 'home' && status.daily?.on && status.daily.minute == null; i += 1) {
        await wait(15000);
        status = await satori.status();
      }
      say({ ...ran, next: status.daily?.next ?? null });
    } catch {
      // A status not read says nothing: it is not "no next start".
      if (run) say({ failed: true });
    }
  };

  // One answer to a question, however often it is put while it is being answered.
  const going = {};
  window.satoriGoAsk = (run) => (going[run] ??= answer(run).finally(() => delete going[run]));
})();
