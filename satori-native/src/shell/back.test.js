import { createTrail, goBack, placeOf } from './back.js';

const at = (where) => ({ tab: 'home', menuOpen: false, modelOpen: '', streamOpen: '', roles: {}, devFee: {}, admin: {}, safe: {}, ...where });

/** A section whose actions write the state, and a trail told of each page as the frame tells it. */
function section(where) {
  const state = at(where);
  const trail = createTrail();
  const see = () => trail.on(placeOf(state));
  const a = {
    go(w) {
      const [tab, ...id] = w.split('/');
      state.tab = tab;
      if (tab === 'models') state.modelOpen = id.join('/');
      see();
    },
    openModel: (id) => a.go(`models/${id}`),
    closeModel() { state.modelOpen = ''; see(); },
    openStream(id) { state.streamOpen = id; },
  };
  see();
  return { state, a, back: (open = []) => goBack(open, trail, state, a), place: () => placeOf(state) };
}

test('at the first page, with nothing open, Back is the wallet\'s', () => {
  expect(section().back()).toBe(false);
});

test('Back returns along the pages been to, and at the first one leaves', () => {
  const s = section();
  for (const tab of ['streams', 'market', 'home', 'settings']) s.a.go(tab);
  for (const before of ['home', 'market', 'streams', 'home']) {
    expect(s.back()).toBe(true);
    expect(s.place()).toBe(before);
  }
  expect(s.back()).toBe(false);
});

test('a page asked for while on it is one visit', () => {
  const s = section();
  s.a.go('wallet');
  s.a.go('wallet');
  s.back();
  expect(s.place()).toBe('home');
  expect(s.back()).toBe(false);
});

test('a model is a page of its own: Back returns to it, and from it to where it was opened', () => {
  const s = section();
  s.a.openModel('central:x');
  s.a.go('wallet');
  s.back();
  expect(s.place()).toBe('models/central:x');
  s.back();
  expect(s.place()).toBe('home');
});

test('a model shut by its own button leaves no page of its own behind', () => {
  const s = section();
  s.a.go('models');
  s.a.openModel('m');
  s.a.closeModel();
  s.back();
  expect(s.place()).toBe('home');
  expect(s.back()).toBe(false);
  // Opened from elsewhere, its list takes its place: Back is then where it was opened from.
  s.a.openModel('m');
  s.a.closeModel();
  expect(s.place()).toBe('models');
  s.back();
  expect(s.place()).toBe('home');
});

test('a model the section opens on closes to its list before Back leaves', () => {
  const s = section({ tab: 'models', modelOpen: 'm' });
  expect(s.back()).toBe(true);
  expect(s.place()).toBe('models');
  expect(s.back()).toBe(false);
});

test('a stream\'s detail left open on Satori Service is no step of Back: from Streams it goes to the page before', () => {
  const s = section();
  s.a.go('service');
  s.a.openStream('u1');
  s.a.go('streams');
  expect(s.back()).toBe(true);
  expect([s.place(), s.state.streamOpen]).toEqual(['service', 'u1']);
  s.back();
  expect(s.place()).toBe('home');
});

test('a page no longer listed for this person is passed over', () => {
  const s = section({ admin: { shown: true } });
  s.a.go('admin');
  s.a.go('wallet');
  s.state.admin.shown = false;
  s.back();
  expect(s.place()).toBe('home');
});

test('the menu is on top: it closes first, then what a page has open, the latest first', () => {
  const s = section();
  s.a.go('models');
  s.state.menuOpen = true;
  const closed = [];
  const open = [() => closed.push('list'), () => closed.push('question')];
  expect(s.back(open)).toBe(true);
  expect([s.state.menuOpen, closed]).toEqual([false, []]);
  expect(s.back(open)).toBe(true);
  expect([closed, s.place()]).toEqual([['question'], 'models']);
});
