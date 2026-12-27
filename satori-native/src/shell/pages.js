// The section's pages, one line each, in the order of the site's menu: the id (state.tab), the name, the screen
// (asked for when the page is first opened; null until it is built) and, for a page only some people see, whether
// to list it, from the state, as the site decides it.
/* global require */ // Metro's, for a screen asked for when first opened
const role = (id) => (state) => !!state.roles.of?.[id]?.held;
const roleScreen = (id) => () => require('../screens/Roles.js').default[id];

export const PAGES = [
  ['game', 'Game', () => require('../screens/Game.js').default],
  ['home', 'Home', () => require('../screens/Home.js').default],
  ['service', 'Satori Service', () => require('../screens/Service.js').default],
  ['contract', 'Satori Contract', () => require('../screens/Contract.js').default],
  ['streams', 'Streams', () => require('../screens/Streams.js').default],
  ['models', 'Models', () => require('../screens/Models.js').default],
  ['market', 'Market', () => require('../screens/Market.js').default],
  ['wallet', 'Wallet', () => require('../screens/Wallet.js').default],
  ['devfee', 'Dev Fee', () => require('../screens/DevFee.js').default, (state) => !!state.devFee.shown],
  ['admin', 'Admin', () => require('../screens/Admin.js').default, (state) => !!state.admin.shown],
  ['split', 'Emission Split', roleScreen('split'), role('split')],
  ['schedule', 'Emission Schedule', roleScreen('schedule'), role('schedule')],
  ['publisher', 'Root Publisher', roleScreen('publisher'), role('publisher')],
  ['appoint', 'Appoint', roleScreen('appoint'), role('appoint')],
  ['wiring', 'Wiring', roleScreen('wiring'), role('wiring')],
  ['safe', 'Safe', () => require('../screens/Safe.js').default, (state) => !!state.safe.safes?.length],
  ['settings', 'Settings', () => require('../screens/Settings.js').default],
].map(([id, label, screen, listed]) => ({ id, label, screen, listed }));

export const isListed = (page, state) => !page.listed || page.listed(state);

// With no account on there is nothing to show but the way to turn one on: the screen for that, as a page's.
export const FIRST = () => require('../screens/FirstAccount.js').default;
