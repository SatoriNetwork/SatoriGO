// What the Android app adds to its Satori page besides the wallet
// (satori-page-relay.js and inpage-evm.js): the app's light or dark, and the
// site's own calls asking to connect this wallet, at two times:
//  - on the site's first Setup, with nobody yet. A no leaves Setup with all
//    its ways in, and is not asked again by itself;
//  - when the site's wallet is this phone's and the app gives the page no
//    account any more (disconnected in the app's Settings). A yes for another
//    account takes the site to it: its wallet of that account, else one more.
// The person's yes is on the wallet's own screen.
//
// Put into the page as it starts, before anything of the site's runs.
(() => {
  'use strict';
  const ASKED = 'satorigo-app-asked';
  // Kept while the site goes to the Setup of an account the person has just given.
  const MOVING = 'satorigo-app-moving';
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
    const moving = localStorage.getItem(MOVING);
    if (!moving && localStorage.getItem(ASKED)) return;
    const { wallets } = await window.satori.wallets();
    if (moving ? wallets.find((w) => w.active)?.address : wallets.some((w) => w.address)) return;
    try {
      await window.satori.connectWallets();
      await window.satori.connect('io.satorinet.go');
    } catch (err) {
      // A person's no (EIP-1193 4001) alone is remembered. A wallet that cannot
      // connect, a lost port or a failure of the site's is asked again.
      if (err?.code !== 4001) return;
      if (!moving) localStorage.setItem(ASKED, '1');
    }
    localStorage.removeItem(MOVING);
  };

  const same = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
  let asking = false;
  const again = async () => {
    if (asking) return;
    asking = true;
    try {
      const site = await window.satori.status();
      // The one wallet this web view has is the phone's: a relay's, a wallet app elsewhere, is not it.
      if (site.screen !== 'home' || site.walletKind !== 'connected' || site.connected.relay) return;
      const phone = window.__satoriGoEvmProvider;
      if ((await phone.request({ method: 'eth_accounts' })).length) return;
      const [account] = await phone.request({ method: 'eth_requestAccounts' });
      if (same(account, site.wallet)) return;
      const { wallets } = await window.satori.wallets();
      const to = wallets.find((w) => same(w.address, account)) ?? wallets.find((w) => !w.address);
      if (!to?.address) localStorage.setItem(MOVING, '1');
      // Either call loads the page anew with that wallet.
      await (to ? window.satori.switchWallet(to.id) : window.satori.addWallet());
    } catch {
      // Their no, or a wallet open that cannot connect: asked again at the app's
      // next word (below), or the next time the page is loaded.
    } finally {
      asking = false;
    }
  };

  // The app's word that the page holds no account.
  window.addEventListener('message', ({ source, data }) => {
    if (source !== window || data?.source !== 'satorigo-evm-content' || data.event !== 'accountsChanged') return;
    if (!data.data?.length && window.satori) void again();
  });

  // The site says which screen it is on in body's data-screen.
  const watch = () => {
    const body = document.body;
    const seen = new Set();
    const look = () => {
      const screen = body.dataset.screen;
      if (seen.has(screen) || !window.satori) return;
      seen.add(screen);
      if (screen === 'setup') void connect();
      if (screen === 'home') {
        localStorage.removeItem(MOVING);
        void again();
      }
    };
    new MutationObserver(look).observe(body, { attributes: true, attributeFilter: ['data-screen'] });
    look();
  };
  if (document.body) watch();
  else document.addEventListener('DOMContentLoaded', watch);
})();
