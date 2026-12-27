// Android's Back in the section, and the pages been to. The site gives each page visit an entry in the browser's
// history; here the frame keeps them, read from where the state says the person is.
import { isListed, PAGES } from './pages.js';

/** Where the person is: a tab, or an open model ('models/<id>'), as `a.go` takes it. */
export const placeOf = (state) => (state.tab === 'models' && state.modelOpen ? `models/${state.modelOpen}` : state.tab);

const listed = (place, state) => {
  const page = PAGES.find((p) => p.id === place.split('/')[0]);
  return !!page && isListed(page, state);
};

export function createTrail() {
  let at;
  const past = []; // the pages before the one on the screen, the latest last
  return {
    /** The page on the screen, told at each change. */
    on(place) {
      if (place === at) return;
      // A model shut goes back to its list's own entry, or the list takes the model's place: none is added.
      if (at?.startsWith('models/') && place === 'models') {
        if (past[past.length - 1] === 'models') past.pop();
      } else if (at) past.push(at);
      at = place;
    },
    /** The page before, which is then the one on the screen: '' at the first. One no longer listed is passed over. */
    back(state) {
      let to;
      do to = past.pop();
      while (to && (to === at || !listed(to, state)));
      if (to) at = to;
      return to ?? '';
    },
  };
}

// What Back does: the first of these that applies, what is on top first. `open` closes what the page has open, the
// latest last; `trail` the pages been to; `state` is where the person is (parts/state.js) and `a` the app's actions.
// False: none applies, and the press is the wallet's, which leaves the section.
export function goBack(open, trail, state, a) {
  if (state.menuOpen) state.menuOpen = false;
  else if (open.length) open[open.length - 1]();
  else if (state.tab === 'streams' && state.streamOpen) a.openStream('');
  else {
    const to = trail.back(state);
    if (to) a.go(to);
    else if (state.tab === 'models' && state.modelOpen) a.closeModel();
    else return false;
  }
  return true;
}
