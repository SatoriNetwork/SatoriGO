// The frame whole, with a stand-in for the app.
jest.mock('../app.js', () => ({ app: () => { throw new Error('the real app has no place in a test'); } }));
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { BackHandler, DeviceEventEmitter, Dimensions, NativeModules, ScrollView, StyleSheet, Text, View } from 'react-native';
import Root from './Root.js';
import { createActions } from '../actions.js';
import { Fold } from '../parts/kit.js';
import { createStart } from './start.js';
import { PAGES } from './pages.js';
import { Section, useDark, useFold } from './frame.js';
import { state } from '../parts/state.js';
import { DARK, LIGHT } from '../parts/style.js';

let press; // Android's Back, as React Native hands it on
jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_, handler) => {
  press = handler;
  return { remove: () => {} };
});

const fresh = JSON.stringify(state);
let app;
beforeEach(() => {
  Object.assign(state, { lastCard: undefined, cached: null, section: '' }, JSON.parse(fresh));
  NativeModules.SatoriFrame = { wallet: jest.fn() };
  const actions = {
    go(where) {
      const [tab, ...id] = where.split('/');
      state.tab = tab;
      if (tab === 'models') state.modelOpen = id.join('/');
    },
    closeModel: () => { state.modelOpen = ''; },
    openStream: (id) => { state.streamOpen = id; },
    share: jest.fn(),
    setAside: jest.fn(),
    dismissNotice: () => { state.noticeDismissed = true; },
  };
  app = { actions, start: jest.fn(async () => { state.screen = 'home'; }) };
  for (const page of PAGES) page.screen = () => () => null;
});

const open = (props) => render(<Root section={createStart(() => app)} {...props} />);
const tap = (id) => fireEvent.press(screen.getByTestId(id));
const back = async () => {
  let taken;
  await act(() => { taken = press(); });
  return taken;
};
const has = (id) => !!screen.queryByTestId(id);
const give = (id, Screen) => { PAGES.find((p) => p.id === id).screen = () => Screen; };

test('the section starts the app once, and shows Home under its header, over its bar', async () => {
  await open({ top: 24, edge: 16 });
  expect(app.start).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId('page-home')).toBeTruthy();
  for (const id of ['brand', 'tab-game', 'tab-home', 'tab-menu', 'tab-app-wallet']) expect(has(id)).toBe(true);
  expect(screen.getByTestId('header').props.style).toMatchObject({ paddingTop: 24 });
  expect(screen.getByTestId('bar').props.style).toMatchObject({ paddingBottom: 16 });
});

test('the bar and the menu open the pages, the menu listing those for this person', async () => {
  await open();
  await tap('tab-menu');
  expect(has('tab-settings')).toBe(true);
  expect(has('tab-admin')).toBe(false);
  await act(() => { state.admin.shown = true; });
  expect(has('tab-admin')).toBe(true);
  await tap('tab-streams');
  expect(state.tab).toBe('streams');
  expect(has('tab-menu-list')).toBe(false);
  expect(screen.getByTestId('page-streams')).toBeTruthy();
  await tap('tab-game');
  expect(state.tab).toBe('game');
});

test('the menu is as the site\'s: the page on is bold, and it ends where the Menu button does', async () => {
  await open();
  await tap('tab-menu');
  await tap('tab-streams');
  await tap('tab-menu');
  const words = (id, label) => within(screen.getByTestId(id)).getByText(label);
  expect(words('tab-streams', 'Streams')).toHaveStyle({ fontWeight: '600' });
  expect(words('tab-settings', 'Settings')).not.toHaveStyle({ fontWeight: '600' });
  // Menu is the third of the bar's four: its right edge is one quarter of the bar's row in from the row's end.
  expect(screen.getByTestId('tab-menu-list')).toHaveStyle({ marginRight: '25%' });
  // It ends 8 above the button, which starts under the bar's edge and its padding.
  const bar = StyleSheet.flatten(screen.getByTestId('bar').props.style);
  expect(screen.getByTestId('tab-menu-list')).toHaveStyle({ marginBottom: 8 - bar.borderTopWidth - bar.paddingTop });
});

test('the menu closes on a tap outside it, and on Back', async () => {
  await open();
  await tap('tab-menu');
  await tap('menu-away');
  expect(has('tab-menu-list')).toBe(false);
  await tap('tab-menu');
  expect(await back()).toBe(true);
  expect(has('tab-menu-list')).toBe(false);
});

test('the Wallet button goes back to the wallet', async () => {
  await open();
  await tap('tab-app-wallet');
  expect(NativeModules.SatoriFrame.wallet).toHaveBeenCalled();
});

test('the Wallet button leaves no menu open behind it, as the site\'s', async () => {
  await open();
  await tap('tab-menu');
  await tap('tab-app-wallet');
  expect(has('tab-menu-list')).toBe(false);
});

test('a page gets the app\'s actions, and keeps what was typed in it when left', async () => {
  let drawn = 0;
  const Screen = ({ a }) => {
    const { useState } = require('react');
    const [n] = useState(() => ++drawn);
    return <Text testID="in-wallet" onPress={() => a.go('models')}>{`drawn ${n}`}</Text>;
  };
  give('wallet', Screen);
  await open();
  await act(() => app.actions.go('wallet'));
  await tap('in-wallet');
  expect(state.tab).toBe('models');
  await act(() => app.actions.go('wallet'));
  expect(screen.getByText('drawn 1')).toBeTruthy();
});

// Android leaves text that has not changed at its old size when the phone's display size changes under the screen.
test('a new display size draws the screen anew, and Back still knows where it was', async () => {
  let drawn = 0;
  give('wallet', () => {
    const { useState } = require('react');
    const [n] = useState(() => ++drawn);
    return <Text>{`drawn ${n}`}</Text>;
  });
  await open();
  await act(() => app.actions.go('wallet'));
  const was = Dimensions.get('window');
  await act(() => Dimensions.set({ window: { ...was, scale: was.scale + 1 }, screen: { ...was, scale: was.scale + 1 } }));
  expect(screen.getByText('drawn 2')).toBeTruthy();
  await back();
  expect(state.tab).toBe('home');
  await act(() => Dimensions.set({ window: was, screen: was }));
});

// On a small phone a bar over the keyboard takes the room of the box typed in and its button.
test('the bar is gone while the keyboard is up, over a screen drawn anew too, and back when it goes down', async () => {
  const keyboard = (event) => act(() => { DeviceEventEmitter.emit(event, { endCoordinates: { height: 300 } }); });
  await open({ edge: 16 });
  await keyboard('keyboardDidShow');
  expect(has('bar')).toBe(false);
  expect(has('page-home')).toBe(true);
  const was = Dimensions.get('window');
  await act(() => Dimensions.set({ window: { ...was, scale: was.scale + 1 }, screen: { ...was, scale: was.scale + 1 } }));
  expect(has('bar')).toBe(false);
  await keyboard('keyboardDidHide');
  expect(screen.getByTestId('bar').props.style).toMatchObject({ paddingBottom: 16 });
  await act(() => Dimensions.set({ window: was, screen: was }));
});

// With a hardware keyboard Android says the keyboard is shown and draws none: its height is then nothing, or less than
// nothing by the room of the phone's own bar.
test('a keyboard shown with no height takes no room, so the bar stays', async () => {
  const shown = (height) => act(() => { DeviceEventEmitter.emit('keyboardDidShow', { endCoordinates: { height } }); });
  await open();
  for (const height of [0, -48]) {
    await shown(height);
    expect(has('bar')).toBe(true);
  }
  await shown(300);
  expect(has('bar')).toBe(false);
  await shown(0);
  expect(has('bar')).toBe(true);
});

// The activity can be made anew with the JavaScript going on (the phone's font size changed): the new view is never
// told of a keyboard that went down before it.
test('a section made anew has its bar, though the keyboard went down unheard', async () => {
  const was = await open();
  await act(() => { DeviceEventEmitter.emit('keyboardDidShow', { endCoordinates: { height: 300 } }); });
  await was.unmount();
  await open();
  expect(has('bar')).toBe(true);
});

test('a page is asked for only when first opened', async () => {
  const asked = jest.fn(() => () => null);
  PAGES.find((p) => p.id === 'market').screen = asked;
  await open();
  expect(asked).not.toHaveBeenCalled();
  await act(() => app.actions.go('market'));
  expect(asked).toHaveBeenCalled();
});

test('Back returns along the pages been to, and at the first is the wallet\'s', async () => {
  await open();
  await act(() => app.actions.go('wallet'));
  await act(() => app.actions.go('models/m'));
  expect(await back()).toBe(true);
  expect(state.tab).toBe('wallet');
  expect(await back()).toBe(true);
  expect(state.tab).toBe('home');
  expect(await back()).toBe(false);
});

test('a page comes up from its top, whoever went there, and Back leaves it where it was', async () => {
  await open();
  await act(() => app.actions.go('market'));
  await act(() => app.actions.go('wallet'));
  ScrollView.prototype.scrollTo.mockClear();
  await act(() => app.actions.go('market'));
  expect(ScrollView.prototype.scrollTo.mock.calls).toEqual([[{ y: 0, animated: false }]]);
  ScrollView.prototype.scrollTo.mockClear();
  await back();
  expect(state.tab).toBe('wallet');
  expect(ScrollView.prototype.scrollTo).not.toHaveBeenCalled();
});

test('Home\'s card lands on the section it names, inside a shut fold too', async () => {
  // The card's own action, from actions.js. Its `go` is app.js's as far as the frame sees it: the page and the part.
  app.actions.act = createActions({ go: (tab, section = '') => Object.assign(state, { tab, section }) }).act;
  give('settings', () => {
    const advanced = useFold('relays', 'base');
    return (
      <Fold {...advanced} summary="Advanced">
        <Section id="base"><Text>Base RPC</Text></Section>
      </Fold>
    );
  });
  View.prototype.measureLayout.mockImplementation((_, found) => found(0, 420));
  await open();
  ScrollView.prototype.scrollTo.mockClear();
  await act(() => app.actions.act({ do: 'go', tab: 'settings', section: 'base' }));
  expect(screen.getByText('Base RPC')).toBeTruthy();
  // The page from its top first, then down to the section.
  expect(ScrollView.prototype.scrollTo.mock.calls).toEqual([[{ y: 0, animated: false }], [{ y: 420, animated: false }]]);
  View.prototype.measureLayout.mockReset();
});

test('a page that breaks fails alone, and can be tried again', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  let broken = true;
  give('home', () => {
    if (broken) throw new Error('no such thing');
    return <Text>Home drawn</Text>;
  });
  await open();
  expect(screen.getByText('no such thing')).toBeTruthy();
  expect(has('tab-app-wallet')).toBe(true);
  broken = false;
  await tap('try-again');
  expect(screen.getByText('Home drawn')).toBeTruthy();
  console.error.mockRestore();
});

test('a start that fails says so, keeps the way to the wallet, and is tried again', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  app.start.mockImplementationOnce(async () => { throw new Error('no engine'); });
  await open();
  expect(screen.getByText('no engine')).toBeTruthy();
  expect(has('tab-app-wallet')).toBe(true);
  await tap('try-again');
  expect(app.start).toHaveBeenCalledTimes(2);
  expect(screen.getByTestId('page-home')).toBeTruthy();
  console.error.mockRestore();
});

test('before Home the bar holds the Wallet button alone', async () => {
  app.start = jest.fn();
  await open();
  expect(screen.getByText('Opening…')).toBeTruthy();
  expect(has('tab-app-wallet')).toBe(true);
  expect(has('tab-home')).toBe(false);
  expect(has('page-home')).toBe(false);
});

test('the app\'s own failure is said, with a way to try again', async () => {
  app.start = jest.fn(() => { Object.assign(state, { screen: 'fatal', fatal: 'The app did not start: no keys' }); });
  await open();
  expect(screen.getByText('The app did not start: no keys')).toBeTruthy();
  await tap('try-again');
  expect(app.start).toHaveBeenCalledTimes(2);
});

test('a database that will not open can be set aside', async () => {
  app.start = jest.fn(() => { Object.assign(state, { screen: 'damaged', fatal: 'bad file' }); });
  await open();
  await tap('set-aside');
  expect(app.actions.setAside).toHaveBeenCalled();
});

test('with no account on, it says where one is turned on', async () => {
  app.start = jest.fn(() => { state.screen = 'setup'; });
  await open();
  expect(screen.getByText(/Settings, then Satori/)).toBeTruthy();
});

test('dark is the wallet\'s, for the pages and for the frame around them', async () => {
  const seen = [];
  give('home', () => {
    seen.push(useDark());
    return null;
  });
  const ink = () => StyleSheet.flatten(screen.getByText('app').props.style).color;
  const section = createStart(() => app);
  const drawn = await render(<Root section={section} dark />);
  expect(seen.at(-1)).toBe(true);
  expect(ink()).toBe(DARK.muted);
  await drawn.rerender(<Root section={section} dark={false} />);
  expect(seen.at(-1)).toBe(false);
  expect(ink()).toBe(LIGHT.muted);
  expect(screen.queryByTestId('theme-toggle')).toBeNull();
});

test('the header names the account in use, and its name opens the Wallet page', async () => {
  await open();
  await act(() => { state.wallets = { active: 1, wallets: [{ id: 1, active: true, name: 'Savings', address: '0xabc' }] }; });
  await tap('app-wallet');
  expect(state.tab).toBe('wallet');
  expect(screen.getByText('Savings')).toBeTruthy();
});

test('Share is there with an invite link, and says what it earns', async () => {
  await open();
  expect(has('share')).toBe(false);
  await act(() => { state.base.inviteLink = 'https://x.example/?ref=1'; });
  await tap('share');
  expect(app.actions.share).toHaveBeenCalled();
  await act(() => { state.shareSaid = true; });
  expect(screen.getByTestId('share-said')).toBeTruthy();
});
