import { isListed, PAGES } from './pages.js';

const listed = (state) => PAGES.filter((page) => isListed(page, state)).map((page) => page.id);
const forAll = ['game', 'home', 'service', 'contract', 'streams', 'models', 'market', 'wallet', 'settings'];

test('the pages are the site\'s, in its menu\'s order, some listed for their people alone', () => {
  expect(listed({ devFee: {}, admin: {}, roles: {}, safe: {} })).toEqual(forAll);
  const all = { devFee: { shown: true }, admin: { shown: true }, safe: { safes: ['x'] },
    roles: { of: Object.fromEntries(['split', 'schedule', 'publisher', 'appoint', 'wiring'].map((r) => [r, { held: true }])) } };
  expect(listed(all)).toEqual(['game', 'home', 'service', 'contract', 'streams', 'models', 'market', 'wallet',
    'devfee', 'admin', 'split', 'schedule', 'publisher', 'appoint', 'wiring', 'safe', 'settings']);
});

test('every screen a line names can be had', () => {
  for (const page of PAGES) if (page.screen) expect(typeof page.screen()).toBe('function');
});
