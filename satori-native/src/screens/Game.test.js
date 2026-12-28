// The Game, in each state the site's ui/game.js has, with its swipes, and each control calling the action it calls there.
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Animated, Linking, StyleSheet } from 'react-native';
import { DOWN, UP } from '../chain/index.js';
import { SATORI_DAILY_URL } from '../chain/config.js';
import { state } from '../parts/state.js';
import { LIGHT } from '../parts/style.js';
import Game from './Game.js';

const NOW = 1_800_000_000;
const stream = (streamId, o = {}) => ({ streamId, gameId: 100 + streamId, name: `Stream ${streamId}`, weight: '1', blocked: null,
  history: [{ value: '10' }, { value: '30' }, { value: '20' }, { value: '40' }], streak: { streak: 3, bar: 5 }, ...o });
const QUEUE = [stream(1), stream(2, { streak: { streak: 6, bar: 5 } }), stream(3, { streak: null })];
const game = (o = {}) => ({ loading: false, loaded: 1, error: '', rest: false, claimAmount: 0, streams: QUEUE, queue: QUEUE, split: 3,
  favorites: [], favs: 0, index: 0, picks: {}, screen: 'play', move: '', sending: false, sendError: '', sent: null, ...o });
const base = (o = {}) => ({ ...state.base, play: 'manual', wallet: { satori: 120.5, eth: 0.01, staked: 'alias' }, claimable: { total: null }, ...o });
beforeEach(() => {
  Object.assign(state, { now: NOW, game: game(), base: base(), baseBusy: '', baseDid: '', baseError: '', baseResult: '', gameScrub: null });
});
afterEach(() => jest.useRealTimers());

const actions = () => ({
  loadGame: jest.fn(), gamePick: jest.fn(), gameNext: jest.fn(), gameBack: jest.fn(), gameSubmitNow: jest.fn(), gameSend: jest.fn(),
  gameRest: jest.fn(), gameStar: jest.fn(), gameClaim: jest.fn(), setPlay: jest.fn(), go: jest.fn(),
});
const draw = async (a = actions()) => {
  await render(<Game a={a} />);
  return a;
};
const set = (o) => act(async () => { Object.assign(state, o); });
const setGame = (o) => set({ game: { ...state.game, ...o } });
const get = (id) => screen.getByTestId(id);
const press = (id) => fireEvent.press(get(id));
const flat = (id) => StyleSheet.flatten(get(id).props.style);
const none = (id) => expect(screen.queryByTestId(id)).toBeNull();

const ev = (x, y, t) => ({ nativeEvent: { pageX: 200 + x, pageY: 300 + y, timestamp: 1000 + t } });
/** A finger down on `id`, through [x, y, ms] points, then lifted. */
async function swipe(id, points) {
  const el = get(id);
  await act(async () => {
    el.props.onStartShouldSetResponderCapture(ev(0, 0, 0));
    let held = false;
    for (const [x, y, t] of points) {
      if (!held && el.props.onMoveShouldSetResponderCapture(ev(x, y, t))) held = el.props.onResponderGrant(ev(x, y, t));
      if (held) el.props.onResponderMove(ev(x, y, t));
    }
    if (held) el.props.onResponderRelease(ev(...points.at(-1)));
  });
}
const LEFT = [[-40, 0, 100], [-90, 0, 200]];
const RIGHT = [[40, 0, 100], [90, 0, 200]];

describe('the states', () => {
  test('reading the games', async () => {
    state.game = game({ loaded: 0, loading: true });
    await draw();
    expect(screen.getByText('Reading the games…')).toBeTruthy();
    none('game-play');
  });

  test('the chain did not answer, with Try again', async () => {
    state.game = game({ loaded: 0, error: 'timeout' });
    const a = await draw();
    expect(screen.getByText('The chain did not answer: timeout')).toBeTruthy();
    await fireEvent.press(screen.getByText('Try again'));
    expect(a.loadGame).toHaveBeenCalledTimes(1);
  });

  test('nothing to play, with why and Check again', async () => {
    state.game = game({ streams: [], queue: [] });
    const a = await draw();
    expect(get('game-nothing')).toHaveTextContent(/No games on the Satori contract yet\./);
    await press('game-again');
    expect(a.loadGame).toHaveBeenCalledTimes(1);
    await setGame({ streams: [stream(1, { blocked: 'StaleValue' })] });
    expect(get('game-nothing')).toHaveTextContent(/Unable to predict right now\. Come back later\./);
    await setGame({ streams: [stream(1, { blocked: 'Delegated' })] });
    await act(() => { state.base = { ...state.base, signer: false }; });
    expect(get('game-nothing')).toHaveTextContent(/Unstaking can't be done in the app yet\./);
    await act(() => { state.base = { ...state.base, signer: undefined }; });
  });

  test('the app plays for you: the game behind is inert, Play by hand and Keep automatic', async () => {
    state.base = base({ play: 'auto' });
    const a = await draw();
    expect(screen.getByText('The app plays for you')).toBeTruthy();
    expect(screen.getByText('Each day it sends predictions to the Satori contract. Would you like to turn off automatic predictions and play the game yourself?')).toBeTruthy();
    const board = screen.getByTestId('game-board', { includeHiddenElements: true });
    expect(board.props.pointerEvents).toBe('none');
    expect(StyleSheet.flatten(board.props.style).opacity).toBe(0.4);
    await fireEvent.press(screen.getByTestId('game-up', { includeHiddenElements: true }));
    expect(a.gamePick).not.toHaveBeenCalled();
    await press('play-manual');
    expect(a.setPlay).toHaveBeenCalledWith('manual');
    await press('play-keep');
    expect(a.go).toHaveBeenCalledWith('home');
  });

  test('with no signer and not staked with the app, the card does not say the app plays for you; its buttons stay', async () => {
    const unstaked = (staked) => base({ play: 'auto', signer: false, wallet: { satori: 120.5, staked } });
    state.base = unstaked('none');
    await draw();
    expect(screen.queryByText('The app plays for you')).toBeNull();
    expect(screen.getByText("The app can't play for you yet")).toBeTruthy();
    expect(screen.getByText("Not staked: staking can't be done in the app yet. The app sends no predictions to the Satori contract.")).toBeTruthy();
    expect(get('play-manual')).toBeTruthy();
    expect(get('play-keep')).toBeTruthy();
    await set({ base: unstaked('other') });
    expect(screen.getByText("Your wallet is staked with another address, and staking can't be done in the app yet. The app sends no predictions to the Satori contract.")).toBeTruthy();
    await set({ base: unstaked('alias') });
    expect(screen.getByText('The app plays for you')).toBeTruthy();
    await set({ base: base({ signer: undefined }) });
  });

  test('its grey eases away when it is yours to play', async () => {
    state.base = base({ play: 'auto' });
    await draw();
    const timing = jest.spyOn(Animated, 'timing');
    await set({ base: base({ play: 'manual' }) });
    expect(timing.mock.calls.filter(([, o]) => o.toValue === 1 && o.duration === 300)).toHaveLength(1);
    timing.mockRestore();
  });

  test('how it plays not read yet: inert, no card', async () => {
    state.base = base({ play: null });
    await draw();
    expect(screen.getByTestId('game-board', { includeHiddenElements: true }).props.pointerEvents).toBe('none');
    none('play-switch');
  });
});

describe('play', () => {
  test('the balance, the streak, the stream’s name and latest value, and the two buttons', async () => {
    const a = await draw();
    expect(get('game-balance')).toHaveTextContent('Balance:120.5', { exact: true });
    expect(get('game-streak')).toHaveTextContent('3', { exact: true });
    expect(flat('game-streak').color).toBe(LIGHT.streakShort);
    expect(screen.getByTestId('game-streak-dots', { includeHiddenElements: true }).children).toHaveLength(3);
    expect(get('game-name')).toHaveTextContent('Stream 1', { exact: true });
    expect(get('game-latest')).toHaveTextContent('40', { exact: true });
    expect(screen.queryByTestId('game-need')).toBeNull();
    await press('game-down');
    expect(a.gamePick).toHaveBeenLastCalledWith(DOWN);
    await press('game-up');
    expect(a.gamePick).toHaveBeenLastCalledWith(UP);
  });

  test('a streak past the turning point is green; a stream with none shows no streak', async () => {
    state.game = game({ index: 1 });
    await draw();
    expect(flat('game-streak').color).toBe(LIGHT.ok);
    await setGame({ index: 2 });
    none('game-streak');
  });

  test('what was pressed stays outlined', async () => {
    state.game = game({ picks: { 1: UP } });
    await draw();
    expect(get('game-up').props.accessibilityState.selected).toBe(true);
    expect(get('game-down').props.accessibilityState.selected).toBe(false);
  });

  test('the star: unstarred, then starred', async () => {
    const a = await draw();
    expect(screen.getByLabelText('Star')).toBeTruthy();
    await press('game-star');
    expect(a.gameStar).toHaveBeenCalledWith(1);
    await setGame({ favorites: [1] });
    expect(screen.getByLabelText('Unstar')).toBeTruthy();
  });

  test('what Submit lacks, when playing by hand', async () => {
    state.base = base({ config: {}, wallet: { satori: 0, lowEth: true, staked: 'none' } });
    await draw();
    expect(get('game-need')).toHaveTextContent('Must have at least 1 SATORI in your wallet to participate. Your wallet needs a little Base ETH to send predictions.', { exact: true });
  });

  test('claim: its figure and CLAIM while there is some', async () => {
    state.base = base({ claimable: { total: 2.5 } });
    const a = await draw();
    expect(get('game-claimable')).toHaveTextContent('2.5', { exact: true });
    expect(get('game-claim')).toHaveTextContent('CLAIM', { exact: true });
    await press('game-claim');
    expect(a.gameClaim).toHaveBeenCalledTimes(1);
    await set({ baseBusy: 'claim' });
    expect(get('game-claim')).toHaveTextContent('CLAIMING…', { exact: true });
    await press('game-claim');
    expect(a.gameClaim).toHaveBeenCalledTimes(1);
  });

  test('claimed: it stays, saying so; new rewards can be claimed again', async () => {
    state.base = base({ claimable: { total: 0 } });
    state.game = game({ claimAmount: 2.5 });
    Object.assign(state, { baseDid: 'claim', baseResult: 'Claimed', baseError: '' });
    await draw();
    expect(get('game-claim')).toHaveTextContent('CLAIMED', { exact: true });
    expect(get('game-claim').props.accessibilityState.disabled).toBe(true);
    await set({ base: base({ claimable: { total: 1 } }) });
    expect(get('game-claim')).toHaveTextContent('CLAIM', { exact: true });
    expect(get('game-claim').props.accessibilityState.disabled).toBe(false);
  });

  test('nothing to claim: no row; a claim that failed says why', async () => {
    state.base = base({ claimable: { total: 0 } });
    await draw();
    none('game-claim');
    none('game-claim-error');
    await set({ baseDid: 'claim', baseError: 'Unlock the wallet first' });
    expect(get('game-claim-error')).toHaveTextContent('Unlock the wallet first', { exact: true });
  });

  test('SUBMIT early, once every favorite is past and something is predicted', async () => {
    state.game = game({ favs: 2, index: 1, picks: { 1: UP } });
    const a = await draw();
    none('game-submit');
    await setGame({ index: 2 });
    await press('game-submit');
    expect(a.gameSubmitNow).toHaveBeenCalledTimes(1);
  });

  test('played today and put away: the buttons rest, no SUBMIT, a line says when', async () => {
    state.game = game({ rest: true, sent: { again: true, count: 1 }, picks: { 1: UP }, favs: 2, index: 2 });
    const a = await draw();
    expect(screen.getByText('Come back tomorrow to see how your predictions were scored.')).toBeTruthy();
    none('game-submit');
    expect(screen.queryByTestId('game-up')).toBeNull(); // hidden, their room kept
    await fireEvent.press(screen.getByTestId('game-up', { includeHiddenElements: true }));
    expect(a.gamePick).not.toHaveBeenCalled();
  });
});

describe('the chart', () => {
  const layout = () => act(async () => {
    fireEvent(screen.getByTestId('game-chart'), 'layout', { nativeEvent: { layout: { width: 328, height: 232 } } });
  });
  const touch = (x, t, y = 0) => ({ nativeEvent: { pageX: 14 + x, pageY: 100 + y, locationX: 14 + x, timestamp: 1000 + t } });
  const chart = (what, e) => act(async () => { get('game-chart').props[what](e); });

  test('its line, and a finger over it says that point’s value; lifted, the latest again', async () => {
    await draw();
    await layout();
    const line = screen.getByTestId('chart-line', { includeHiddenElements: true });
    expect(line.props.d.match(/L/g)).toHaveLength(3); // four points, one path
    await chart('onResponderGrant', touch(100, 0));
    expect(state.gameScrub).toMatchObject({ streamId: 1, i: 1 });
    expect(get('game-latest')).toHaveTextContent('30', { exact: true });
    expect(screen.getByTestId('chart-mark', { includeHiddenElements: true })).toBeTruthy();
    await chart('onResponderRelease', touch(100, 900));
    expect(state.gameScrub).toBeNull();
    expect(get('game-latest')).toHaveTextContent('40', { exact: true });
  });

  test('a slow finger never moves on; a flick across it does', async () => {
    const a = await draw();
    await layout();
    await chart('onResponderGrant', touch(200, 0));
    await chart('onResponderMove', touch(120, 700));
    await chart('onResponderRelease', touch(120, 710));
    expect(a.gameNext).not.toHaveBeenCalled();
    await chart('onResponderGrant', touch(200, 1000));
    await chart('onResponderMove', touch(150, 1040));
    await chart('onResponderRelease', touch(120, 1080));
    expect(a.gameNext).toHaveBeenCalledTimes(1);
    expect(get('game-chart').props.onResponderTerminationRequest()).toBe(false);
  });
});

describe('swipes', () => {
  test('left goes on, right goes back where there is something', async () => {
    jest.useFakeTimers();
    state.game = game({ index: 1 });
    const a = await draw();
    await swipe('game-play', LEFT);
    expect(a.gameNext).toHaveBeenCalledTimes(1);
    await swipe('game-play', LEFT); // while it slides, a new swipe is left alone
    expect(a.gameNext).toHaveBeenCalledTimes(1);
    await act(async () => { jest.advanceTimersByTime(600); }); // the slide over
    await swipe('game-play', RIGHT);
    expect(a.gameBack).toHaveBeenCalledTimes(1);
  });

  test('nothing to go back to on the first: neither action', async () => {
    const a = await draw();
    await swipe('game-play', RIGHT);
    expect(a.gameBack).not.toHaveBeenCalled();
    expect(a.gameNext).not.toHaveBeenCalled();
  });

  test('played today: no swipe on to the submit screen', async () => {
    state.game = game({ index: 2, rest: true, sent: { again: true, count: 1 } });
    const a = await draw();
    await swipe('game-play', LEFT);
    expect(a.gameNext).not.toHaveBeenCalled();
  });

  test('one that was left shows while it slides off, then goes', async () => {
    jest.useFakeTimers();
    await draw();
    const a = actions();
    a.gameNext.mockImplementation(() => { state.game = { ...state.game, index: 1 }; });
    await screen.rerender(<Game a={a} />);
    await swipe('game-play', LEFT);
    expect(screen.getByTestId('game-leaving', { includeHiddenElements: true })).toHaveTextContent(/Stream 1/);
    expect(get('game-name')).toHaveTextContent('Stream 2', { exact: true });
    await act(async () => { jest.advanceTimersByTime(600); });
    expect(screen.queryByTestId('game-leaving', { includeHiddenElements: true })).toBeNull();
  });
});

test('SUBMIT early slides the whole screen off, buttons and all', async () => {
  jest.useFakeTimers();
  state.game = game({ favs: 2, index: 2, picks: { 1: UP } });
  const a = actions();
  a.gameSubmitNow.mockImplementation(() => { state.game = { ...state.game, screen: 'submit' }; });
  await draw(a);
  await press('game-submit');
  expect(screen.getByTestId('game-leaving', { includeHiddenElements: true })).toHaveTextContent(/SUBMIT/);
  expect(get('game-submit-screen')).toBeTruthy();
});

describe('submit', () => {
  const at = (o = {}) => game({ screen: 'submit', index: 3, picks: { 1: UP, 3: DOWN }, ...o });

  test('Satori Daily, the calls about to be sent, and SUBMIT', async () => {
    const open = jest.spyOn(Linking, 'openURL').mockImplementation(async () => {});
    state.game = at();
    const a = await draw();
    expect(screen.getByText('For a more detailed experience of the Satori daily prediction game, use the full-featured game:')).toBeTruthy();
    await press('game-daily');
    expect(open).toHaveBeenCalledWith(SATORI_DAILY_URL);
    expect(get('game-calls')).toHaveTextContent('Stream 1Stream 3', { exact: true });
    expect(screen.getAllByLabelText(/^(up|down)$/).map((n) => n.props.accessibilityLabel)).toEqual(['up', 'down']);
    expect(screen.getByLabelText('up')).toBeTruthy();
    expect(screen.getByLabelText('down')).toBeTruthy();
    expect(screen.queryByText('No predictions yet. Swipe back to make some.')).toBeNull();
    expect(get('game-send')).toHaveTextContent('SUBMIT', { exact: true });
    await press('game-send');
    expect(a.gameSend).toHaveBeenCalledTimes(1);
    await setGame({ sending: true, sendError: 'no gas' });
    expect(get('game-send')).toHaveTextContent('SENDING…', { exact: true });
    await press('game-send');
    expect(a.gameSend).toHaveBeenCalledTimes(1);
    expect(get('game-send-error')).toHaveTextContent('no gas', { exact: true });
  });

  test('with no signer, or none read yet, SUBMIT is offered only where the app sends: staked with it', async () => {
    const of = (signer, staked) => base({ signer, wallet: { satori: 120.5, eth: 0.01, staked } });
    Object.assign(state, { game: at(), base: of(false, 'none') });
    await draw();
    none('game-send');
    expect(get('game-cannot')).toHaveTextContent("This can't be done in the app yet.", { exact: true });
    await set({ base: of(undefined, 'none') });
    none('game-send');
    none('game-cannot');
    await set({ base: of(false, null) }); // the stake not read is not "not staked": it may be with the app
    none('game-send');
    none('game-cannot');
    await set({ base: of(true, 'none') });
    expect(get('game-send')).toBeTruthy();
    await set({ base: of(false, 'alias') });
    expect(get('game-send')).toBeTruthy();
    // nor the early SUBMIT, on the screen of the calls
    await set({ base: of(false, 'none'), game: game({ favs: 2, index: 2, picks: { 1: UP } }) });
    none('game-submit');
    await set({ base: of(false, 'alias') });
    expect(get('game-submit')).toBeTruthy();
  });

  test('no calls: a line, no SUBMIT', async () => {
    state.game = at({ picks: {} });
    await draw();
    expect(screen.getByText('No predictions yet. Swipe back to make some.')).toBeTruthy();
    none('game-send');
  });

  test('a swipe right goes back', async () => {
    state.game = at();
    const a = await draw();
    await swipe('game-submit-screen', RIGHT);
    expect(a.gameBack).toHaveBeenCalledTimes(1);
  });
});

describe('sent', () => {
  const sent = (o = {}) => ({ round: 20833, at: NOW - 100, count: 2, calls: [{ streamId: 1, name: 'Stream 1', direction: UP }, { streamId: 3, name: 'Stream 3', direction: DOWN }], ...o });

  test('how many, when they are scored, when to play again, the calls, and Dismiss; no reminder here', async () => {
    state.now = 20833 * 86_400 + 86_400 - 7 * 3600 - 12 * 60;
    state.game = game({ sent: sent() });
    const a = await draw();
    expect(screen.getByText('2 Predictions submitted')).toBeTruthy();
    expect(screen.getByText('They will be scored in 24 hours.')).toBeTruthy();
    expect(get('game-again-in')).toHaveTextContent('You can predict again in 7 h 12 min.', { exact: true });
    expect(get('game-sent-calls')).toHaveTextContent('Stream 1Stream 3', { exact: true });
    expect(screen.getAllByLabelText(/^(up|down)$/).map((n) => n.props.accessibilityLabel)).toEqual(['up', 'down']);
    expect(screen.queryByText('Remind me')).toBeNull();
    await press('game-dismiss');
    expect(a.gameRest).toHaveBeenCalledTimes(1);
  });

  test('one only; dismissed and played today, the streams again', async () => {
    state.game = game({ sent: sent({ count: 1, calls: undefined }) });
    await draw();
    expect(screen.getByText('1 Prediction submitted')).toBeTruthy();
    expect(screen.getByText('It will be scored in 24 hours.')).toBeTruthy();
    none('game-sent-calls');
    await setGame({ sent: sent({ again: true }), rest: true });
    expect(get('game-play')).toBeTruthy();
  });
});

test('the app plays for you: the card stands in from the page as the site’s does, its words apart from its title', async () => {
  await draw();
  await set({ base: base({ play: 'auto' }) });
  expect(StyleSheet.flatten(get('play-switch').props.style).paddingHorizontal).toBe(16);
  expect(StyleSheet.flatten(screen.getByText(/^Each day it sends predictions/).props.style).marginTop).toBe(8);
});
