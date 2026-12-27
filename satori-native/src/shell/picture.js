// The picture screen: one page of the section, on a stand-in for the app, for pictures.mjs to photograph. It starts
// nothing of the logic and holds no real account or data. Only the picture build has it (pictureEntry.js).
import '../platform/store.js'; // first, as in Root.js: the state reads this device's choices as it is made
import { useEffect, useMemo } from 'react';
import { state } from '../parts/state.js';
import { PAGES } from './pages.js';
import Root from './Root.js';
import { createStart } from './start.js';

const SETTLE_MS = 1500; // what a page does as it comes up (a glow, a change of height) is over

const address = (digit) => `0x${digit.repeat(40)}`;
const MADE_UP = {
  alias: address('1'),
  serviceAlias: address('1'), // the screens show each job's alias by its own name
  contractAlias: address('1'),
  wallet: address('2'),
  wallets: { active: 1, wallets: [{ id: 1, active: true, name: 'Sample', address: address('2') }] },
};

const nothing = () => Promise.resolve();

/** The app a page sees: `go` moves, and whatever else it asks for is there and does nothing. */
function standIn(page) {
  const moves = {
    go(where) {
      const [tab, ...model] = where.split('/');
      Object.assign(state, { tab, menuOpen: false, modelOpen: model.join('/') });
    },
  };
  return {
    actions: new Proxy(moves, { get: (known, name) => known[name] ?? nothing }),
    start: async () => { Object.assign(state, MADE_UP, { screen: 'home', tab: page, menuOpen: false }); },
  };
}

// pictures.mjs waits for this line in the phone's log.
const say = (words) => console.log(`satori-picture ${words}`);

export function Picture({ page = 'home', dark = false, top = 0, edge = 0 }) {
  const known = PAGES.some((p) => p.id === page);
  const section = useMemo(() => createStart(() => standIn(page)), [page]);
  useEffect(() => {
    if (!known) {
      say(`error ${page} no such page`);
      return undefined;
    }
    const settled = setTimeout(() => say(`ready ${page} ${dark ? 'dark' : 'light'}`), SETTLE_MS);
    return () => clearTimeout(settled);
  }, [page, dark, known]);
  return known ? <Root section={section} dark={dark} top={top} edge={edge} /> : null;
}
