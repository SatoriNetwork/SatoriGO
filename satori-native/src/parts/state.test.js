// The logic writes plain properties of the state, as on the site (where ArrowJS sees them): a screen that shows the
// state is drawn again for each way it writes.
import { act, render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';
import { state, useAppState } from './state.js';
import { subscribe } from './reactive.js';

let draws = 0;
function Screen({ show }) {
  useAppState();
  draws += 1;
  return <Text testID="shown">{JSON.stringify(show(state))}</Text>;
}
const shows = () => JSON.parse(screen.getByTestId('shown').props.children);

/** Draw `show`, write, and give what is shown before and after. */
async function redraws(show, write) {
  await render(<Screen show={show} />);
  const before = shows();
  await act(async () => { write(); });
  return [before, shows()];
}

test('the fields are the site\'s, from the start', () => {
  expect(state).toMatchObject({ screen: 'loading', tab: 'home', theme: 'system', modelSort: 'quality', systemDark: false,
    installDismissed: false, nextStepDismissed: null, game: { screen: 'play', picks: {} }, base: { alias: { address: '' } } });
});

test('a property written', async () => {
  expect(await redraws((s) => s.tab, () => { state.tab = 'wallet'; })).toEqual(['home', 'wallet']);
});

test('a property written by its name (state[slot])', async () => {
  const slot = 'settingsError';
  expect(await redraws((s) => s[slot], () => { state[slot] = 'no'; })).toEqual(['', 'no']);
});

test('a count stepped', async () => {
  expect(await redraws((s) => s.modelsRev, () => { state.modelsRev++; })).toEqual([0, 1]);
});

test('several at once (Object.assign), drawn once', async () => {
  await render(<Screen show={(s) => [s.screen, s.fatal]} />);
  draws = 0;
  await act(async () => { Object.assign(state, { screen: 'fatal', fatal: 'broke' }); });
  expect(shows()).toEqual(['fatal', 'broke']);
  expect(draws).toBe(1);
});

test('a field of an object in the state (state.devFee.actionError)', async () => {
  expect(await redraws((s) => s.devFee.actionError, () => { state.devFee.actionError = 'x'; })).toEqual(['', 'x']);
});

test("Object.assign into one (state.devFee, state.scan)", async () => {
  expect(await redraws((s) => [s.scan.open, s.scan.note], () => { Object.assign(state.scan, { open: true, note: 'point' }); }))
    .toEqual([[false, ''], [true, 'point']]);
});

test('by two names (state[slot].error)', async () => {
  const slot = 'reward';
  expect(await redraws((s) => s[slot].error ?? '', () => { state[slot].error = 'late'; })).toEqual(['', 'late']);
});

test('an object put in whole, then a field of it', async () => {
  await render(<Screen show={(s) => s.devFee.proposal} />);
  await act(async () => { state.devFee.proposal = { splitter: 's' }; });
  expect(shows()).toEqual({ splitter: 's' });
  await act(async () => { state.devFee.proposal.error = 'e'; });
  expect(shows()).toEqual({ splitter: 's', error: 'e' });
  await act(async () => { state.devFee.proposal = null; });
  expect(shows()).toBe(null);
});

test('an object spread into a new one, again and again (state.game, state.base)', async () => {
  await render(<Screen show={(s) => [s.game.picks, s.base.alias.eth]} />);
  for (const id of [1, 2, 3]) {
    await act(async () => { state.game = { ...state.game, picks: { ...state.game.picks, [id]: 1 } }; });
    await act(async () => { state.base = { ...state.base, play: 'auto' }; });
  }
  expect(shows()).toEqual([{ 1: 1, 2: 1, 3: 1 }, null]);
  await act(async () => { state.base.alias.eth = '0.1'; });
  expect(shows()[1]).toBe('0.1');
  expect(state.base.alias).toBe(state.base.alias); // one name for one object
});

test('a reference kept from a read (const g = state.safe)', async () => {
  const safe = state.safe;
  expect(await redraws((s) => s.safe.ask, () => { safe.ask = 'card'; })).toEqual(['', 'card']);
});

test('a list: pushed, spliced, sorted, an item and its field written, cut short', async () => {
  await render(<Screen show={(s) => s.streams} />);
  await act(async () => { state.streams = [{ n: 2 }]; });
  await act(async () => { state.streams.push({ n: 1 }); });
  expect(shows()).toEqual([{ n: 2 }, { n: 1 }]);
  await act(async () => { state.streams.sort((a, b) => a.n - b.n); });
  expect(shows()).toEqual([{ n: 1 }, { n: 2 }]);
  await act(async () => { state.streams[0].n = 5; });
  expect(shows()).toEqual([{ n: 5 }, { n: 2 }]);
  await act(async () => { state.streams.splice(0, 1); });
  expect(shows()).toEqual([{ n: 2 }]);
  await act(async () => { state.streams.length = 0; });
  expect(shows()).toEqual([]);
});

test('a key removed', async () => {
  state.sparks = { a: [1] };
  expect(await redraws((s) => s.sparks, () => { delete state.sparks.a; })).toEqual([{ a: [1] }, {}]);
});

test('a list put back as it was (orderWallets, failed)', async () => {
  const before = state.wallets;
  state.wallets = { active: 2, wallets: [] };
  expect(await redraws((s) => s.wallets.active, () => { state.wallets = before; })).toEqual([2, 1]);
});

test('the same value again changes nothing; a Map is handed out as it is', () => {
  let told = 0;
  const stop = subscribe(() => { told += 1; });
  state.tab = state.tab; // eslint-disable-line no-self-assign
  expect(told).toBe(0);
  const map = new Map([[1, 2]]);
  state.day = map;
  expect(state.day.get(1)).toBe(2);
  state.day = null;
  stop();
  state.tab = 'home';
  state.tab = 'game';
  expect(told).toBe(2);
});
