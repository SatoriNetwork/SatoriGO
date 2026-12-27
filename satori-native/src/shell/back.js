// What Android's Back does in the section: the first of these that applies. `open` closes what the page has open,
// the latest last; `state` is where the person is (parts/state.js) and `a` the app's actions. False: none applies,
// and the press is the wallet's, which leaves the section.
export function goBack(open, state, a) {
  if (open.length) open[open.length - 1]();
  else if (state.menuOpen) state.menuOpen = false;
  else if (state.tab === 'models' && state.modelOpen) a.closeModel();
  else if (state.tab === 'streams' && state.streamOpen) a.openStream('');
  else if (state.tab !== 'home') a.go('home');
  else return false;
  return true;
}
