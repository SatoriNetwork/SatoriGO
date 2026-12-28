// The Satori Service page (the site's ui/pages.js serviceTab and the cards it takes), in each state the site has, each
// control calling the action it calls there.
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { state } from '../parts/state.js';
import { LIGHT, MONO } from '../parts/style.js';
import * as Format from '../parts/format.js';
import Service from './Service.js';
import { look, sideBySide } from './testLayout.js';


const ALIAS = '0xAbC0000000000000000000000000000000001234';
const POOL = '0x1111111111111111111111111111111111112222';
const short = (h) => `${h.slice(0, 6)}…${h.slice(-4)}`;
const actions = () => Object.fromEntries(['setServicePaused', 'pollNow', 'openStream', 'saveReward', 'clearReward', 'readReward',
  'stakeWithPool', 'unstakeFromPool', 'readPool', 'leaveWorkerPool', 'saveCentral', 'copy'].map((k) => [k, jest.fn()]));
const central = (o = {}) => ({ url: 'https://central.test', registration: null, lastPoll: null, nextPoll: null, polling: false, lastSubmit: null, pending: 0, paused: false, ...o });
const pool = (o = {}) => ({ address: null, name: null, commission: null, isPool: false, open: [], worker: null, workerError: null, at: null, error: null, reading: false, ...o });
const clean = () => ({
  screen: 'home', copied: '', serviceAlias: ALIAS, centralDefault: 'https://default.test', settingsError: '', central: central(),
  streams: [], sparks: {}, streamOpen: '', streamPreds: [], reward: { address: null, at: null, error: null, reading: false },
  rewardBusy: '', rewardLine: '', rewardDone: '', rewardError: '', pool: pool(), poolBusy: '', poolDone: '', poolError: '', workerPoolError: '',
});
beforeEach(() => Object.assign(state, clean()));

const draw = async (a = actions()) => {
  await render(<Service a={a} />);
  return a;
};
const set = (o) => act(async () => { Object.assign(state, o); });
const press = (name) => fireEvent.press(screen.getByRole('button', { name }));
const byId = (id) => screen.getByTestId(id);
const off = (name) => screen.getByRole('button', { name }).props.accessibilityState.disabled;
const type = (label, value) => fireEvent.changeText(screen.getByLabelText(label), value);
/** Every word on the screen, in order. */
const said = (node = screen.toJSON(), out = []) => {
  if (typeof node === 'string') out.push(node);
  else if (Array.isArray(node)) for (const n of node) said(n, out);
  else for (const child of node?.children ?? []) said(child, out);
  return out;
};

test('its cards in the site’s order', async () => {
  await draw();
  const all = said().join('\n');
  const at = ['Satori Service\n', 'Satori Service predictions', 'Service Streams', 'Reward address', 'Pool\n', 'Worker', 'Alias', 'Satori Service address']
    .map((w) => all.indexOf(w));
  expect(at).not.toContain(-1);
  expect([...at].sort((x, y) => x - y)).toEqual(at);
});

test('how it is going, in words only', async () => {
  await draw();
  expect(byId('page-check-register')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Poll now' })).toBeNull();
});

test('predictions to the Service pause and resume', async () => {
  const a = await draw();
  expect(screen.getByText('The app reads the Satori Service\'s streams, predicts them and sends the predictions back.')).toBeTruthy();
  await press('Pause predictions to the Satori Service');
  expect(a.setServicePaused).toHaveBeenLastCalledWith(true);
  await set({ central: central({ paused: true }) });
  expect(screen.getByText("Paused: the app doesn't read the Satori Service's streams, predict them or send it predictions. The Satori contract and the Satori Network carry on.")).toBeTruthy();
  await press('Resume predictions to the Satori Service');
  expect(a.setServicePaused).toHaveBeenLastCalledWith(false);
});

describe('Service Streams', () => {
  const row = { uuid: 'u1', name: 'BTC price', obs_value: 101.5, obs_ts: 1_800_000_000, t1: 102, t2: 103, model: null, status: 'sent' };
  const open = () => fireEvent.press(screen.getByRole('button', { name: /^Service Streams/ }));

  test('folded, saying none yet or how many', async () => {
    await draw();
    expect(screen.getByText('Service Streams · none yet')).toBeTruthy();
    await set({ streams: [row] });
    expect(screen.getByText('Service Streams · 1')).toBeTruthy();
    expect(screen.queryByTestId('network-line')).toBeNull();
  });

  test('open: its line, Refresh, and none yet', async () => {
    const a = await draw();
    await open();
    expect(byId('network-line')).toHaveTextContent('Registering…');
    expect(screen.getByText('Streams: none yet. They arrive with the first poll.')).toBeTruthy();
    await press('Refresh');
    expect(a.pollNow).toHaveBeenCalledTimes(1);
  });

  test('Refresh is off while one runs, and while paused', async () => {
    const a = await draw();
    await open();
    await set({ central: central({ polling: true }) });
    await press('Refreshing…');
    await set({ central: central({ paused: true }) });
    await press('Refresh');
    expect(a.pollNow).not.toHaveBeenCalled();
  });

  test('a refused wallet link is said, and a failing line is in the error colour', async () => {
    await draw();
    await open();
    await set({ central: central({ registration: { ok: true, peer_id: 'p', walletMismatch: 'other', wallet_address: '0xA', wallet: '0xB' } }) });
    expect(byId('mismatch')).toHaveTextContent(/Wallet mismatch/);
    await set({ base: { ...state.base, signer: false }, central: central({ registration: { ok: true, peer_id: 'p', walletMismatch: 'none' } }) });
    expect(byId('mismatch')).toHaveTextContent(/Turn Satori off for this account and on again/);
    await set({ central: central({ registration: { ok: false, error: 'no' } }) });
    expect(byId('network-line')).toHaveTextContent('Not registered: no');
    expect(look(byId('network-line')).color).toBe(LIGHT.bad);
    expect(screen.queryByTestId('mismatch')).toBeNull();
  });

  test('its facts under Details', async () => {
    await set({ central: central({ pending: 3, registration: { ok: true, peer_id: 'p1' } }) });
    await draw();
    await open();
    expect(screen.queryByTestId('pending')).toBeNull();
    await press('Details');
    expect(byId('registered')).toHaveTextContent('Yes · peer p1');
    expect(byId('last-poll')).toHaveTextContent('Not yet');
    expect(byId('next-poll')).toHaveTextContent('–');
    expect(byId('last-submit')).toHaveTextContent('Not yet');
    expect(byId('pending')).toHaveTextContent('3');
    expect(byId('history')).toHaveTextContent('Not yet');
  });

  test('a stream is one line, under its column names said once', async () => {
    state.streams = [row, { ...row, uuid: 'u2', name: 'Gold' }];
    await draw();
    await open();
    for (const name of ['Stream', 'Latest', 'In 24 h']) expect(screen.getByText(name)).toBeTruthy();
    expect(screen.queryByText('Observed')).toBeNull();
    const line = within(screen.getAllByTestId('stream')[0]);
    expect(sideBySide(line.getByText('BTC price'), line.getByText('101.5'))).toBe(true);
    expect(sideBySide(line.getByText('101.5'), line.getByText('Sent'))).toBe(true);
    expect(look(line.getByText('103')).color).toBe(LIGHT.accent);
    expect(line.getByTestId('chevron-down', { includeHiddenElements: true })).toBeTruthy();
  });

  // "Stream" is wider than the least its column shrinks to: on a narrow phone it runs into the gap, uncut.
  test('the first column’s name has room past its column, which the rows’ names still line up with', async () => {
    state.streams = [row];
    await draw();
    await open();
    const head = look(screen.getByText('Stream'));
    const named = look(within(screen.getByTestId('stream')).getByRole('button', { name: 'BTC price' }));
    expect(head.minWidth + head.marginRight).toBe(named.minWidth);
    expect(head.marginRight).toBeLessThan(0);
    expect(screen.getByText('Stream').props.numberOfLines).toBe(1);
  });

  test('an open stream is boxed, with a line over each prediction', async () => {
    state.streams = [row];
    state.streamOpen = 'u1';
    state.streamPreds = [{ id: 1, made_at: 1_800_000_000, model: 'last', t2: 104, status: 'pending' }];
    await draw();
    await open();
    expect(look(byId('stream-detail'))).toMatchObject({ backgroundColor: LIGHT.bg, borderRadius: 12, padding: 12 });
    expect(look(byId('stream-prediction'))).toMatchObject({ borderTopWidth: 1, justifyContent: 'space-between' });
    expect(look(screen.getByText('No model yet')).marginVertical).toBeGreaterThan(10);
  });

  test('a row opens in place, and closes', async () => {
    state.streams = [row, { ...row, uuid: 'u2', name: 'Gold', status: null, t2: null }];
    const a = await draw();
    await open();
    expect(screen.getByText('Sent')).toBeTruthy();
    expect(screen.getAllByText('101.5')).toHaveLength(2);
    await press('BTC price');
    expect(a.openStream).toHaveBeenLastCalledWith('u1');
    await set({ streamOpen: 'u1', sparks: { u1: [1, 2, 3] }, streamPreds: [{ id: 1, made_at: 1_800_000_000, model: 'last', t2: 104, status: 'pending' }] });
    expect(byId('stream-detail')).toHaveTextContent(/In 12 h/);
    expect(byId('t1')).toHaveTextContent('102', { exact: true });
    expect(byId('stream-detail')).toHaveTextContent(/No model yet/);
    expect(byId('stream-prediction')).toHaveTextContent(/in 24 h 104/);
    expect(byId('stream-prediction')).toHaveTextContent(/Pending/);
    await press('BTC price');
    expect(a.openStream).toHaveBeenLastCalledWith('');
    await press('Close');
    expect(a.openStream).toHaveBeenLastCalledWith('');
  });
});

test('the status column holds the word Pending on one line', async () => {
  state.streams = [{ uuid: 'p', name: 'Rain', obs_value: 1, t2: 2, status: 'pending' }];
  await draw();
  await fireEvent.press(screen.getByRole('button', { name: /^Service Streams/ }));
  let column = screen.getByText('Pending');
  while (look(column).width === undefined) column = column.parent;
  expect(look(column).width).toBeGreaterThanOrEqual(68); // the word at 12 bold, its padding and its edge
});

describe('the reward address', () => {
  test('being read, not set, could not be read', async () => {
    await draw();
    expect(byId('reward-none')).toHaveTextContent('Reading it from the Satori Service…');
    await set({ reward: { address: null, at: 1, error: null, reading: false } });
    expect(byId('reward-none')).toHaveTextContent('Not set · rewards go to your wallet');
    await set({ reward: { address: null, at: null, error: 'down', reading: false } });
    expect(byId('reward-none')).toHaveTextContent("Couldn't read it from the Satori Service.");
    expect(byId('reward-read-error')).toHaveTextContent('down');
  });

  test('Try again reads it, off while reading', async () => {
    state.reward = { address: null, at: null, error: 'down', reading: false };
    const a = await draw();
    await press('Try again');
    expect(a.readReward).toHaveBeenCalledTimes(1);
    await set({ reward: { address: null, at: null, error: 'down', reading: true } });
    await press('Try again');
    expect(a.readReward).toHaveBeenCalledTimes(1);
    expect(byId('reward-reading')).toBeTruthy();
  });

  test('set: short, whose it is, Copy and Clear', async () => {
    state.reward = { address: ALIAS, at: 1, error: null, reading: false, whose: 'wallet' };
    const a = await draw();
    expect(byId('reward-address')).toHaveTextContent(short(ALIAS));
    expect(screen.getByText('your wallet')).toBeTruthy();
    expect(screen.queryByTestId('reward-alias')).toBeNull();
    await fireEvent.press(byId('reward-copy'));
    expect(a.copy).toHaveBeenCalledWith('reward-address', ALIAS);
    await set({ copied: 'reward-address' });
    expect(byId('reward-copy')).toHaveTextContent('Copied');
    await press('Clear');
    expect(a.clearReward).toHaveBeenCalledTimes(1);
    await set({ reward: { address: ALIAS, at: 1, error: null, reading: false, whose: 'alias' } });
    expect(screen.getByText('your alias')).toBeTruthy();
    expect(byId('reward-alias')).toHaveTextContent(/That is this app's alias/);
  });

  test('Save sends the address typed, and clears the field only when it was saved', async () => {
    const a = actions();
    a.saveReward.mockImplementationOnce(async () => { state.rewardError = 'bad address'; });
    await draw(a);
    expect(byId('reward-save').props.accessibilityState.disabled).toBe(true);
    await type('New reward address', '0xnope');
    await fireEvent.press(byId('reward-save'));
    expect(a.saveReward).toHaveBeenLastCalledWith({ address: '0xnope' });
    expect(screen.getByLabelText('New reward address').props.value).toBe('0xnope');
    expect(byId('reward-error')).toHaveTextContent('bad address');
    await set({ rewardError: '' });
    await fireEvent.press(byId('reward-save'));
    expect(screen.getByLabelText('New reward address').props.value).toBe('');
    expect(byId('reward-save').props.accessibilityState.disabled).toBe(true);
  });

  test('saving and clearing: the step, and both buttons off', async () => {
    state.reward = { address: ALIAS, at: 1, error: null, reading: false };
    state.rewardBusy = 'save';
    state.rewardLine = 'Signing in…';
    const a = await draw();
    await type('New reward address', ALIAS); // the field filled: only the run holds Save off
    expect(off('Saving…')).toBe(true);
    expect(byId('reward-line')).toHaveTextContent('Signing in…');
    expect(byId('reward-saving')).toBeTruthy();
    await press('Saving…');
    await press('Clear');
    expect(a.clearReward).not.toHaveBeenCalled();
    await set({ rewardBusy: 'clear', rewardLine: '', rewardDone: 'Cleared.' });
    expect(screen.getByRole('button', { name: 'Clearing…' })).toBeTruthy();
    expect(byId('reward-line')).toHaveTextContent('Cleared.');
  });
});

describe('the pool', () => {
  test('being read, none, or this wallet’s', async () => {
    state.pool = pool({ reading: true });
    await draw();
    expect(byId('pool-now')).toHaveTextContent('Reading…');
    await set({ pool: pool() });
    expect(byId('pool-now')).toHaveTextContent('No pool');
    await set({ pool: pool({ at: 1, address: POOL, name: 'Lake', commission: 5 }) });
    expect(byId('pool-now')).toHaveTextContent(`Lake · ${short(POOL)} · 5% fee`);
    expect(screen.queryByTestId('pool-is-pool')).toBeNull();
    await set({ pool: pool({ isPool: true }) });
    expect(byId('pool-is-pool')).toHaveTextContent("This wallet runs a pool, so it can't stake with another.");
  });

  test('an open pool picked fills the field; Stake with pool sends it', async () => {
    state.pool = pool({ open: [{ address: POOL, name: 'Lake', commission: 5 }, { address: ALIAS, name: 'Greedy', commission: 95 }] });
    const a = await draw();
    expect(screen.queryByRole('button', { name: /Greedy/ })).toBeNull();
    expect(off('Stake with pool')).toBe(true);
    await press('Lake · 5% fee');
    expect(off('Stake with pool')).toBe(false);
    expect(screen.getByLabelText('Pool address').props.value).toBe(POOL);
    await press('Stake with pool');
    expect(a.stakeWithPool).toHaveBeenLastCalledWith({ address: POOL });
    expect(screen.getByLabelText('Pool address').props.value).toBe('');
  });

  test('Unstake only with a pool; off and renamed while busy', async () => {
    const a = await draw();
    expect(screen.queryByRole('button', { name: 'Unstake' })).toBeNull();
    await set({ pool: pool({ address: POOL }) });
    await press('Unstake');
    expect(a.unstakeFromPool).toHaveBeenCalledTimes(1);
    await type('Pool address', POOL); // filled: only a run holds Stake off
    await set({ poolBusy: 'unstake' });
    await press('Unstaking…');
    expect(a.unstakeFromPool).toHaveBeenCalledTimes(1);
    await set({ poolBusy: 'stake' });
    expect(off('Staking…')).toBe(true);
  });

  test('a failed read with Try again, and what the last action said', async () => {
    state.pool = pool({ error: 'no answer' });
    state.poolDone = 'Staked.';
    state.poolError = 'refused';
    const a = await draw();
    expect(byId('pool-read-error')).toHaveTextContent('no answer');
    await press('Try again');
    expect(a.readPool).toHaveBeenCalledTimes(1);
    expect(byId('pool-done')).toHaveTextContent('Staked.');
    expect(byId('pool-error')).toHaveTextContent('refused');
  });
});

test('the worker: reading, none, unknown, or listed with Leave pool', async () => {
  state.pool = pool({ reading: true });
  const a = await draw();
  expect(byId('worker-pool-now')).toHaveTextContent('Reading…');
  await set({ pool: pool() });
  expect(byId('worker-pool-now')).toHaveTextContent('None');
  expect(screen.queryByRole('button', { name: 'Leave pool' })).toBeNull();
  await set({ pool: pool({ workerError: 'x' }), workerPoolError: 'could not leave' });
  expect(byId('worker-pool-now')).toHaveTextContent('Unknown');
  expect(byId('worker-pool-error')).toHaveTextContent('could not leave');
  await set({ pool: pool({ worker: { name: 'Lake', address: POOL } }) });
  expect(byId('worker-pool-now')).toHaveTextContent(`Lake · ${short(POOL)}`);
  await press('Leave pool');
  expect(a.leaveWorkerPool).toHaveBeenCalledTimes(1);
  await set({ poolBusy: 'leave' });
  await press('Leaving…');
  expect(a.leaveWorkerPool).toHaveBeenCalledTimes(1);
});

test('the alias, with Copy and no word of its secret', async () => {
  const a = await draw();
  expect(byId('service-alias')).toHaveTextContent(ALIAS);
  expect(screen.getByText("This app's own alias.")).toBeTruthy();
  expect(said().join(' ')).not.toMatch(/private key/i);
  await press('Copy');
  expect(a.copy).toHaveBeenCalledWith('service-alias', ALIAS);
});

test('the Service’s address: what it is now, Save sends what is typed (empty is the default), the error', async () => {
  const a = await draw();
  expect(byId('central-url')).toHaveTextContent('https://central.test');
  expect(screen.getByLabelText('Satori Service address').props.placeholder).toBe('https://default.test');
  await fireEvent.press(byId('central-save'));
  expect(a.saveCentral).toHaveBeenLastCalledWith({ url: '' });
  await type('Satori Service address', 'https://mine.test');
  await fireEvent.press(byId('central-save'));
  expect(a.saveCentral).toHaveBeenLastCalledWith({ url: 'https://mine.test' });
  expect(screen.getByLabelText('Satori Service address').props.value).toBe('');
  await set({ settingsError: 'https only' });
  expect(byId('central-error')).toHaveTextContent('https only');
});

test('the keyboard’s Go sends a form, as Enter does on the website; not while its button is off', async () => {
  const a = await draw();
  const go = (label) => fireEvent(screen.getByLabelText(label), 'submitEditing');
  await go('New reward address');
  await go('Pool address');
  expect(a.saveReward).not.toHaveBeenCalled();
  expect(a.stakeWithPool).not.toHaveBeenCalled();
  await type('New reward address', '0xr');
  await go('New reward address');
  expect(a.saveReward).toHaveBeenCalledWith({ address: '0xr' });
  await type('Pool address', '0xp');
  await set({ poolBusy: 'leave' });
  await go('Pool address');
  expect(a.stakeWithPool).not.toHaveBeenCalled();
  await set({ poolBusy: '' });
  await go('Pool address');
  expect(a.stakeWithPool).toHaveBeenCalledWith({ address: '0xp' });
  await type('Satori Service address', 'https://mine.test');
  await go('Satori Service address');
  expect(a.saveCentral).toHaveBeenCalledWith({ url: 'https://mine.test' });
});

test('laid out as on the website: the tag beside the reward address, Copy at the row’s end; Open pools with its pools; the Service’s address in its sentence', async () => {
  state.reward = { address: ALIAS, at: 1, error: null, reading: false, whose: 'wallet' };
  state.pool = pool({ open: [{ address: POOL, name: 'Lake', commission: 5 }] });
  await draw();
  const tag = screen.getByTestId('reward-whose');
  expect(look(tag).alignSelf).toBe('center');
  expect(sideBySide(byId('reward-address'), byId('reward-copy'))).toBe(true);
  expect(look(byId('reward-value').parent).flex).toBe(1); // it takes the row, so Copy ends it
  expect(sideBySide(screen.getByText('Open pools'), screen.getByRole('button', { name: 'Lake · 5% fee' }))).toBe(true);
  expect(screen.getByText('Now: https://central.test. Empty: the default, https://default.test.')).toBeTruthy();
  expect(look(byId('central-url')).fontFamily).toBe(MONO);
});

test('the words under the reward address’s title stand as far from it as the site’s paragraph', async () => {
  await draw();
  expect(StyleSheet.flatten(screen.getByText(/^Where the Satori Service sends/).props.style).marginTop).toBeCloseTo(5.6);
});

describe('Service Streams', () => {
  const row = (i, o = {}) => ({ uuid: `u${i}`, name: `stream_${i}`, obs_value: 100 + i, t2: 200 + i, status: 'sent', model: 'bar1', ...o });

  test('a tick, or the same streams read again, draws no row anew; a changed one is drawn', async () => {
    Object.assign(state, { streams: [row(0), row(1), row(2)], streamOpen: '', sparks: {}, streamPreds: [] });
    await draw();
    await fireEvent.press(screen.getByRole('button', { name: /^Service Streams/ }));
    const numbers = jest.spyOn(Format, 'fmtNum'); // a row's two numbers, each time it is drawn
    await set({ now: state.now + 30 });
    await set({ streams: [row(0), row(1), row(2)] });
    expect(numbers).not.toHaveBeenCalled();
    await set({ streams: [row(0), row(1, { obs_value: 555 }), row(2)] });
    expect(numbers).toHaveBeenCalledTimes(2);
    expect(screen.getByText('555')).toBeTruthy();
    numbers.mockRestore();
    state.streams = [];
  });
});
