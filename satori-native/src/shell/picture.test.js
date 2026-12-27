// The picture screen: one page of the section at a time, on a stand-in for the app, for shots.sh to photograph.
jest.mock('../platform/store.js', () => {
  globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  return {};
}, { virtual: true });
jest.mock('../app.js', () => ({ app: () => { throw new Error('the real app has no place on the picture screen'); } }), { virtual: true });
jest.mock('../util.js', () => require('../parts/testStandIns.js').util, { virtual: true });
jest.mock('../neuron/health.js', () => require('../parts/testStandIns.js').health, { virtual: true });
jest.mock('../nostr/satori.js', () => require('../parts/testStandIns.js').satori, { virtual: true });
jest.mock('../chain/streamOrientation.js', () => require('../parts/testStandIns.js').orientation, { virtual: true });

import { act, render, screen } from '@testing-library/react-native';
import { NativeModules, Text } from 'react-native';
import { PAGES } from './pages.js';
import { Picture } from './picture.js';
import { state } from '../parts/state.js';
import { DARK, LIGHT } from '../parts/style.js';

jest.setTimeout(60_000);

const fresh = JSON.stringify(state);
const screens = PAGES.map((p) => p.screen);
let said;
beforeEach(() => {
  Object.assign(state, { lastCard: undefined, cached: null }, JSON.parse(fresh));
  for (const page of PAGES) page.screen = () => () => null;
  NativeModules.SatoriFrame = undefined; // the picture screen needs none
  said = jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
  said.mockRestore();
});
afterAll(() => PAGES.forEach((p, i) => { p.screen = screens[i]; }));

const give = (id, Screen) => { PAGES.find((p) => p.id === id).screen = () => Screen; };
const settle = () => act(async () => { await jest.advanceTimersByTimeAsync(5000); });
const lines = () => said.mock.calls.map((c) => c.join(' ')).filter((l) => l.startsWith('satori-picture'));

test('every page of the list can be pictured, the ones only some people are listed too, and each says it is drawn', async () => {
  for (const page of PAGES) {
    said.mockClear();
    const drawn = await render(<Picture page={page.id} />);
    await settle();
    expect(screen.getByTestId(`page-${page.id}`)).toBeTruthy();
    expect(lines()).toEqual([`satori-picture ready ${page.id} light`]);
    await drawn.unmount();
    Object.assign(state, JSON.parse(fresh));
  }
});

test('the page is drawn dark or light as asked, and the line says which', async () => {
  const seen = [];
  give('home', () => {
    const { useColors } = require('../parts/style.js');
    seen.push(useColors().bg);
    return null;
  });
  await render(<Picture page="home" dark />);
  await settle();
  expect(seen.at(-1)).toBe(DARK.bg);
  expect(lines()).toEqual(['satori-picture ready home dark']);
  await screen.rerender(<Picture page="home" />);
  await settle();
  expect(seen.at(-1)).toBe(LIGHT.bg);
});

test('what a page does with the app does nothing, whatever it calls, and go moves', async () => {
  let a;
  give('home', (props) => {
    a = props.a;
    return <Text>home</Text>;
  });
  await render(<Picture page="home" />);
  await settle();
  expect(() => { a.anActionNobodyListed(1); a.pollNow(); a.openStream('x'); }).not.toThrow();
  await expect(Promise.resolve(a.copy('x'))).resolves.toBeUndefined();
  await act(async () => a.go('models'));
  expect(state.tab).toBe('models');
});

test('it holds only made-up names and addresses', async () => {
  await render(<Picture page="home" />);
  await settle();
  expect(state.wallets.wallets).toHaveLength(1);
  const addresses = [state.alias, state.serviceAlias, state.contractAlias, state.wallet, state.wallets.wallets[0].address];
  for (const value of addresses) expect(value).toMatch(/^0x(.)\1{39}$/);
});

test('an unknown page is said, not photographed as another', async () => {
  await render(<Picture page="nowhere" />);
  await settle();
  expect(lines()).toEqual(['satori-picture error nowhere no such page']);
});

test('a page that breaks says so', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  give('home', () => { throw new Error('no such thing'); });
  await render(<Picture page="home" />);
  await settle();
  expect(screen.getByText('no such thing')).toBeTruthy();
  expect(lines()).toEqual(['satori-picture ready home light']);
  console.error.mockRestore();
});
