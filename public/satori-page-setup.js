// What the Android app adds to its Satori page besides the wallet
// (satori-page-relay.js and inpage-evm.js): the app's light or dark, and on
// the site's first Setup, with nobody yet, the site's own calls asking to
// connect this wallet. The person's yes is on the wallet's own screen; a no
// leaves Setup with all its ways in, and is not asked again by itself.
//
// Put into the page as it starts, before anything of the site's runs.
(() => {
  'use strict';
  const ASKED = 'satorigo-app-asked';
  const theme = window.satoriAppTheme;
  if (theme === 'light' || theme === 'dark') {
    // Where the site reads its theme before the first paint (its theme.js).
    try {
      localStorage.setItem('satori-theme', theme);
    } catch {
      // storage blocked: the phone's own theme
    }
  }

  const connect = async () => {
    if (localStorage.getItem(ASKED)) return;
    const { wallets } = await window.satori.wallets();
    if (wallets.some((w) => w.address)) return;
    try {
      await window.satori.connectWallets();
      await window.satori.connect('io.satorinet.go');
    } catch (err) {
      // A person's no (EIP-1193 4001) alone is remembered. A wallet that cannot
      // connect, a lost port or a failure of the site's is asked again.
      if (err?.code === 4001) localStorage.setItem(ASKED, '1');
    }
  };

  const watch = () => {
    const body = document.body;
    let done = false;
    const look = () => {
      if (done || body.dataset.screen !== 'setup' || !window.satori) return;
      done = true;
      observer.disconnect();
      void connect();
    };
    const observer = new MutationObserver(look);
    observer.observe(body, { attributes: true, attributeFilter: ['data-screen'] });
    look();
  };
  if (document.body) watch();
  else document.addEventListener('DOMContentLoaded', watch);
})();
