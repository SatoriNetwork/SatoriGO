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

  // The site's calls are there once its own script has run.
  const calls = async () => {
    for (let i = 0; !window.satori; i += 1) {
      if (i === 120) throw new Error('no site');
      await new Promise((r) => setTimeout(r, 500));
    }
    return window.satori;
  };

  // run: start the day's run (the site runs one at a time, however often it is
  // asked) and say how it went. Else only say when the next would start. Of the
  // site's status that time alone leaves the page: no address, no name.
  window.satoriGoAsk = async (run) => {
    const say = (message) => port.postMessage(JSON.stringify(message));
    try {
      const satori = await calls();
      let ran;
      if (run) {
        const r = await satori.runDaily();
        ran = { ran: !!r.ran, why: r.why, wallets: r.wallets?.length, left: r.left };
      }
      const { daily } = await satori.status();
      say({ ...ran, next: daily?.next ?? null });
    } catch {
      // A status not read says nothing: it is not "no next start".
      if (run) say({ failed: true });
    }
  };
})();
