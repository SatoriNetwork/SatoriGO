import { goBack } from './back.js';

const press = (where, open = []) => {
  const state = { tab: 'home', menuOpen: false, modelOpen: '', streamOpen: '', ...where };
  const did = [];
  const a = { go: (w) => did.push(`go ${w}`), closeModel: () => did.push('closeModel'), openStream: (id) => did.push(`openStream '${id}'`) };
  return { taken: goBack(open, state, a), did, state };
};

test('at Home with nothing open, Back is the wallet\'s', () => {
  expect(press({})).toMatchObject({ taken: false, did: [] });
});

test('from any other page Back returns to Home', () => {
  expect(press({ tab: 'settings' })).toMatchObject({ taken: true, did: ['go home'] });
});

test('an open model, or stream, closes before its page is left', () => {
  expect(press({ tab: 'models', modelOpen: 'central:x' }).did).toEqual(['closeModel']);
  expect(press({ tab: 'streams', streamOpen: 'u1' }).did).toEqual(["openStream ''"]);
  // One left open on another page has no say.
  expect(press({ tab: 'wallet', modelOpen: 'central:x', streamOpen: 'u1' }).did).toEqual(['go home']);
});

test('the menu closes first, and what a page has open before that, the latest first', () => {
  const menu = press({ tab: 'models', modelOpen: 'm', menuOpen: true });
  expect(menu).toMatchObject({ taken: true, did: [] });
  expect(menu.state.menuOpen).toBe(false);
  const closed = [];
  const both = press({ menuOpen: true }, [() => closed.push('list'), () => closed.push('question')]);
  expect(closed).toEqual(['question']);
  expect(both.state.menuOpen).toBe(true);
});
