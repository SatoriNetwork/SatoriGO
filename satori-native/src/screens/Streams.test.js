// The Streams page (the site's ui/streams.js streamsTab): its four folds, in each state the site has, each control calling
// the action it calls there.
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { LayoutAnimation } from 'react-native';
import { parseEther } from 'viem';
import { DEFAULTS } from '../chain/config.js';
import { fmtWhen, sparkPath } from '../parts/format.js';
import { state } from '../parts/state.js';
import { LIGHT } from '../parts/style.js';
import * as Table from '../parts/table.js';
import * as ModelMark from './ModelMark.js';
import Streams from './Streams.js';
import { look, sideBySide } from './testLayout.js';

const ME = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const actions = () => Object.fromEntries(['loadVotes', 'openVote', 'voteTyped', 'vote', 'discover', 'search', 'predictStream', 'go',
  'setPredict', 'subscribe', 'openRecord'].map((k) => [k, jest.fn()]));
const nostr = (o = {}) => ({ ...state.nostr, subscriptions: [], watching: { streams: 0, sources: 0, found: 0, left: 0, at: null, error: null }, ...o });
const votes = (o = {}) => ({ loading: false, loaded: 0, error: '', balance: null, burned: null, streams: [], ...o });
beforeEach(() => Object.assign(state, {
  base: { ...state.base, signer: true }, baseBusy: '', votes: votes(), voteOpen: 0, voteLine: '', voteDone: '', voteError: '', catalog: [], catalogQuery: '', catalogCounts: null,
  discovering: false, subscribing: '', networkLine: '', networkError: '', nostr: nostr(), records: [], watchLine: '',
  recordOpen: '', recordDetail: null, recordError: '', recordsAll: false,
}));

const draw = async (a = actions()) => {
  await render(<Streams a={a} />);
  return a;
};
const set = (o) => act(async () => { Object.assign(state, o); });
const press = (name) => fireEvent.press(screen.getByRole('button', { name }));
const byId = (id) => screen.getByTestId(id);
const fold = (start) => press(new RegExp(`^${start}`));

test('its four folds, in the site’s order, shut', async () => {
  await draw();
  expect(screen.getAllByRole('button').map((b) => b.props.accessibilityState.expanded)).toEqual([false, false, false, false]);
  expect(screen.getByText('Contract Streams · open to read')).toBeTruthy();
  expect(screen.getByText("Network Streams · search the relays' streams")).toBeTruthy();
  expect(screen.getByText('Published Network Streams · none yet')).toBeTruthy();
  expect(screen.getByText('Prediction Streams · none yet')).toBeTruthy();
});

describe('Contract Streams', () => {
  const game = { streamId: 1, gameId: 4, name: 'ETH price', latest: '250000', display: { decimals: 2, unit: 'USD' }, approved: true, isDefault: false, votes: '0', share: 0 };
  const read = (o = {}) => votes({ loaded: 1, balance: '12.5', burned: '3', streams: [game, { ...game, streamId: 2, name: 'Default', isDefault: true }], ...o });
  const unapproved = { ...game, streamId: 3, gameId: 5, name: 'Gold price', approved: false };

  test('opening it reads them; reading, then how many games', async () => {
    const a = await draw();
    await fold('Contract Streams');
    expect(a.loadVotes).toHaveBeenCalledTimes(1);
    expect(byId('votes-status')).toHaveTextContent(/Reading the Satori contract's streams…/);
    await set({ votes: read() });
    expect(screen.getByText('Contract Streams · 1 game')).toBeTruthy();
    expect(byId('votes-status')).toHaveTextContent("Each round's SATORI is split across these games by their votes. 3 SATORI voted in all.");
    await set({ votes: read({ burned: '0' }) });
    expect(byId('votes-status')).toHaveTextContent(/No votes yet\.$/);
  });

  test('with no signer, or none read yet, no stream offers a Vote', async () => {
    Object.assign(state, { base: { ...state.base, signer: false }, votes: read() });
    await draw();
    await fold('Contract Streams');
    expect(screen.getByText('ETH price')).toBeTruthy();
    expect(screen.queryByTestId('vote-open')).toBeNull();
    await set({ base: { ...state.base, signer: undefined } });
    expect(screen.queryByTestId('vote-open')).toBeNull();
    await set({ base: { ...state.base, signer: true } });
    expect(screen.getByTestId('vote-open')).toBeTruthy();
  });

  test('a chain that did not answer, with Try again', async () => {
    state.votes = votes({ error: 'timeout' });
    const a = await draw();
    await fold('Contract Streams');
    expect(screen.getByText('The chain did not answer: timeout')).toBeTruthy();
    await press('Try again');
    expect(a.loadVotes).toHaveBeenCalledTimes(2);
  });

  test('the streams stand clear of the line about their votes', async () => {
    state.votes = votes({ loaded: true });
    await draw();
    await fold('Contract Streams');
    expect(look(byId('votes-status').parent).marginBottom).toBeGreaterThan(0);
  });

  test('each stream with its latest value; Vote only for a game open for votes', async () => {
    state.votes = read({ streams: [...read().streams, unapproved] });
    const a = await draw();
    await fold('Contract Streams');
    expect(screen.getAllByTestId('vote-stream')).toHaveLength(3);
    expect(screen.getAllByTestId('vote-latest')[0]).toHaveTextContent('2,500.00 USD');
    expect(screen.getAllByRole('button', { name: 'Vote' })).toHaveLength(1);
    expect(screen.queryByTestId('vote-panel')).toBeNull();
    await press('Vote');
    expect(a.openVote).toHaveBeenLastCalledWith(1);
  });

  test('the composer: what a vote does, the amount, Burn and vote, Cancel', async () => {
    state.votes = read();
    state.voteOpen = 1;
    const a = await draw();
    await fold('Contract Streams');
    expect(byId('vote-balance')).toHaveTextContent('Balance: 12.5 SATORI');
    expect(byId('vote-burn')).toHaveTextContent("Voting burns this SATORI for good: it is destroyed and can't be taken back.");
    expect(screen.getByLabelText('SATORI to burn').props.value).toBe('');
    expect(screen.getByRole('button', { name: 'Burn and vote' }).props.accessibilityState.disabled).toBe(true);
    await fireEvent.changeText(screen.getByLabelText('SATORI to burn'), '2');
    expect(a.voteTyped).toHaveBeenCalled();
    await press('Burn and vote');
    expect(a.vote).toHaveBeenCalledWith(1, { amount: '2' });
    await press('Cancel');
    expect(a.openVote).toHaveBeenLastCalledWith(0);
    await press('Vote');
    expect(a.openVote).toHaveBeenLastCalledWith(0);
  });

  test('one line: the step, what it did, or why not; while voting the buttons are off', async () => {
    state.votes = read();
    state.voteOpen = 1;
    state.baseBusy = 'vote';
    state.voteLine = 'Burning…';
    const a = await draw();
    await fold('Contract Streams');
    expect(byId('vote-status')).toHaveTextContent('Burning…');
    await fireEvent.changeText(screen.getByLabelText('SATORI to burn'), '2'); // filled: only the vote under way holds it off
    expect(screen.getByRole('button', { name: 'Voting…' }).props.accessibilityState.disabled).toBe(true);
    await press('Voting…');
    await press('Cancel');
    await press('Vote');
    expect(a.vote).not.toHaveBeenCalled();
    expect(a.openVote).not.toHaveBeenCalled();
    await set({ baseBusy: '', voteLine: '', voteDone: 'Voted: 2 SATORI burned for ETH price.' });
    expect(byId('vote-status')).toHaveTextContent('Voted: 2 SATORI burned for ETH price.');
    await set({ voteDone: '', voteError: 'Not enough' });
    expect(byId('vote-status')).toHaveTextContent('Not enough');
    await set({ voteError: '' });
    expect(screen.queryByTestId('vote-status')).toBeNull();
  });

  test('the keyboard’s Go in the amount is Burn and vote, as Enter is on the website; not with none', async () => {
    state.votes = read();
    state.voteOpen = 1;
    const a = await draw();
    await fold('Contract Streams');
    const go = () => fireEvent(screen.getByLabelText('SATORI to burn'), 'submitEditing');
    await go();
    expect(a.vote).not.toHaveBeenCalled();
    await fireEvent.changeText(screen.getByLabelText('SATORI to burn'), '2');
    await go();
    expect(a.vote).toHaveBeenCalledWith(1, { amount: '2' });
  });

  test('a tap on Vote goes into the amount; burned, the amount is cleared; refused, it is kept', async () => {
    state.votes = read();
    state.voteOpen = 1;
    const a = await draw();
    await fold('Contract Streams');
    const amount = () => screen.getByLabelText('SATORI to burn');
    expect(amount().props.autoFocus).toBe(true);
    a.vote.mockImplementation(async () => { state.voteError = 'Not enough'; });
    await fireEvent.changeText(amount(), '2');
    await press('Burn and vote');
    expect(amount().props.value).toBe('2');
    a.vote.mockImplementation(async () => { Object.assign(state, { voteError: '', voteDone: 'Voted: 2 SATORI burned for ETH price.' }); });
    await press('Burn and vote');
    expect(amount().props.value).toBe(''); // a second tap burns nothing
    expect(screen.getByRole('button', { name: 'Burn and vote' }).props.accessibilityState.disabled).toBe(true);
  });

  test('the composer and its line ease open and shut', async () => {
    const eased = jest.spyOn(LayoutAnimation, 'configureNext').mockImplementation(() => {});
    state.votes = read();
    await draw();
    await fold('Contract Streams');
    expect(eased).not.toHaveBeenCalled();
    await set({ voteOpen: 1 });
    expect(eased).toHaveBeenCalledTimes(1);
    await set({ voteLine: 'Burning…' });
    expect(eased).toHaveBeenCalledTimes(2);
    await set({ voteOpen: 0 });
    expect(eased).toHaveBeenCalledTimes(3);
    eased.mockRestore();
  });
});

describe('Network Streams', () => {
  const s = (o = {}) => ({ pubkey: OTHER, stream_name: 'btc', name: 'Bitcoin', description: 'The price', tags: [], cadence_seconds: 3600, price_per_obs: 0, ...o });
  const open = () => fold('Network Streams');

  test('opening it asks the relays once, when nothing is read yet', async () => {
    const a = await draw();
    await open();
    expect(a.discover).toHaveBeenCalledTimes(1);
    expect(byId('catalog-summary')).toHaveTextContent('Discover the streams the relays announce.');
    await press('Discover');
    expect(a.discover).toHaveBeenCalledTimes(2);
  });

  test('not asked again with a catalog, or while discovering', async () => {
    state.discovering = true;
    const a = await draw();
    await open();
    expect(a.discover).not.toHaveBeenCalled();
    expect(byId('catalog-summary')).toHaveTextContent('Asking the relays…');
    await press('Discovering…');
    expect(a.discover).not.toHaveBeenCalled();
  });

  test('typing searches; the keyboard’s Search and Refresh discover', async () => {
    state.catalog = [s()];
    const a = await draw();
    await open();
    const box = screen.getByLabelText('Search streams');
    expect(box.props.placeholder).toBe('Search: bitcoin, weather, …');
    await fireEvent.changeText(box, 'bit');
    expect(state.catalogQuery).toBe('bit');
    expect(a.search).toHaveBeenCalledTimes(1);
    await fireEvent(box, 'submitEditing');
    await press('Refresh');
    expect(a.discover).toHaveBeenCalledTimes(2);
  });

  test('the summary line, in each of the site’s words', async () => {
    state.catalog = [s()];
    await draw();
    await open();
    expect(screen.getByText('Network Streams · 1')).toBeTruthy();
    expect(byId('catalog-summary')).toHaveTextContent('1 streams (0 prediction streams hidden) · 1 match');
    await set({ catalogCounts: { announced: 90, hidden: 4, matching: 70, whole: true, query: '' } });
    expect(screen.getByText('Network Streams · 90')).toBeTruthy();
    expect(byId('catalog-summary')).toHaveTextContent('90 announced, not checked (4 prediction streams hidden) · 70 match, the first 50 checked and shown');
    await set({ catalogCounts: { announced: 9, hidden: 0, matching: 9, whole: false, query: '' } });
    expect(screen.getByText('Network Streams · the newest 1')).toBeTruthy();
    expect(byId('catalog-summary')).toHaveTextContent('The newest 1 streams announced, checked and shown · a search finds more');
    await set({ catalogQuery: 'bit' });
    expect(byId('catalog-summary')).toHaveTextContent('Searching the relays…');
    await set({ catalogCounts: { announced: 9, hidden: 0, matching: 1, whole: false, query: 'bit' } });
    expect(byId('catalog-summary')).toHaveTextContent('The newest 1 streams matching, checked and shown · the search stopped there');
    await set({ networkLine: 'Subscribing…', networkError: 'no relay' });
    expect(byId('catalog-summary')).toHaveTextContent('Subscribing…');
    expect(byId('network-error')).toHaveTextContent('no relay');
  });

  test('a long name is cut at two lines and its words at one, as on the website, the first row clear of the count', async () => {
    state.catalog = [s()];
    await draw();
    await open();
    expect(screen.getByTestId('catalog-title').props.numberOfLines).toBe(2);
    expect(screen.getByText('The price').props.numberOfLines).toBe(1);
    expect(look(byId('catalog-summary')).marginBottom).toBeGreaterThan(0);
  });

  test('a row: Predict, or Stop predicting; a gated one is off', async () => {
    state.catalog = [s(), s({ stream_name: 'gold', name: 'Gold', encrypted: true }), s({ stream_name: 'x', name: 'Hidden', pred: true })];
    const a = await draw();
    await open();
    expect(screen.getAllByTestId('catalog-row')).toHaveLength(2);
    expect(screen.getByText(/paid or gated \(later\)/)).toBeTruthy();
    const [btc, gold] = screen.getAllByTestId('catalog-action');
    await fireEvent.press(btc);
    expect(a.predictStream).toHaveBeenLastCalledWith(OTHER, 'btc', true);
    await fireEvent.press(gold);
    expect(a.predictStream).toHaveBeenCalledTimes(1);
    await set({ nostr: nostr({ subscriptions: [{ uuid: 'u', provider: OTHER, stream: 'btc', predict: true }] }) });
    await press('Stop predicting');
    expect(a.predictStream).toHaveBeenLastCalledWith(OTHER, 'btc', false);
    await set({ subscribing: `${OTHER}:btc` });
    expect(screen.getByRole('button', { name: '…' })).toBeTruthy();
  });

  test('one sold on the Satori contract shows its price, with no button: buying is left out', async () => {
    const market = { chain: DEFAULTS.chainId, contract: DEFAULTS.channels, token: DEFAULTS.token, payee: `0x${'1'.repeat(40)}` };
    state.catalog = [s({ price_per_obs: Number(parseEther('0.00001') / 10_000_000_000n), metadata: { market }, pred: true })];
    await draw();
    await open();
    expect(byId('catalog-price')).toHaveTextContent(/SATORI each/);
    expect(screen.queryByRole('button', { name: 'On the Market' })).toBeNull();
    expect(screen.queryByTestId('catalog-action')).toBeNull();
  });
});

test('the search field and its button are one line', async () => {
  await draw();
  await fold('Network Streams');
  expect(sideBySide(screen.getByLabelText('Search streams'), screen.getByRole('button', { name: 'Discover' }))).toBe(true);
});

describe('Published Network Streams', () => {
  const sub = { uuid: 'u', provider: OTHER, stream: 'btc', name: 'Bitcoin', predict: true,
    observation: { value: 101.5, ts: 1_800_000_000, seq: 3 }, prediction: { value: 102, seq: 7, relays: 2, stream: 'btc_pred', model: 'last' } };
  const open = () => fold('Published Network Streams');

  test('none yet', async () => {
    await draw();
    await open();
    expect(screen.getByText('Not yet publishing any streams to the relays.')).toBeTruthy();
  });

  test('a tick, or the same subscriptions read again, draws no row anew; a changed one is drawn', async () => {
    state.nostr = nostr({ subscriptions: [sub, { ...sub, uuid: 'v', stream: 'eth', name: 'Ether' }] });
    await draw();
    await open();
    const drawnRows = jest.spyOn(Table, 'StackRow');
    await set({ now: state.now + 30 });
    await set({ nostr: nostr({ subscriptions: [{ ...sub }, { ...sub, uuid: 'v', stream: 'eth', name: 'Ether' }] }) });
    expect(drawnRows).not.toHaveBeenCalled();
    await set({ nostr: nostr({ subscriptions: [{ ...sub, prediction: { ...sub.prediction, value: 103 } }, { ...sub, uuid: 'v', stream: 'eth', name: 'Ether' }] }) });
    expect(drawnRows).toHaveBeenCalledTimes(1);
    expect(screen.getByText('103')).toBeTruthy();
    drawnRows.mockRestore();
  });

  test('a row’s buttons sit across from its name, and our prediction is in the accent colour', async () => {
    state.nostr = nostr({ subscriptions: [sub] });
    await draw();
    await open();
    expect(sideBySide(screen.getByText('Bitcoin'), screen.getByRole('button', { name: 'Unsubscribe' }))).toBe(true);
    expect(look(screen.getByText('102')).color).toBe(LIGHT.accent);
    // the name stands level with the first button, not between the two once they wrap
    expect(look(screen.getByText('Bitcoin')).paddingTop).toBeGreaterThan(0);
  });

  test('each row’s facts, Stop predicting and Unsubscribe', async () => {
    state.nostr = nostr({ subscriptions: [sub] });
    const a = await draw();
    expect(screen.getByText('Published Network Streams · 1')).toBeTruthy();
    await open();
    expect(byId('sub')).toHaveTextContent(/Bitcoin/);
    expect(byId('sub')).toHaveTextContent(/101\.5/);
    expect(byId('sub')).toHaveTextContent(/102/);
    expect(byId('sub')).toHaveTextContent(/2 relays/);
    expect(byId('sub')).toHaveTextContent(`Observed${fmtWhen(sub.observation.ts)}`, { exact: false });
    await press('Stop predicting');
    expect(a.setPredict).toHaveBeenLastCalledWith(OTHER, 'btc', false);
    await press('Unsubscribe');
    expect(a.subscribe).toHaveBeenLastCalledWith(OTHER, 'btc', false);
    await set({ nostr: nostr({ subscriptions: [{ ...sub, predict: false, prediction: null }] }) });
    expect(byId('sub')).toHaveTextContent(/–/);
    await press('Predict');
    expect(a.setPredict).toHaveBeenLastCalledWith(OTHER, 'btc', true);
    await set({ subscribing: 'x' });
    await press('Unsubscribe');
    expect(a.subscribe).toHaveBeenCalledTimes(1);
  });
});

describe('Prediction Streams', () => {
  const rec = (i, o = {}) => ({ pubkey: ME, stream: `s${i}_pred`, source: { pubkey: OTHER, stream: `s${i}`, name: `Source ${i}`, announced: true },
    mark: null, markText: 'Not scored', scored: 0, cadence_seconds: 3600, mine: i === 0, sameAuthor: false, ...o });
  const open = () => fold('Prediction Streams');

  test('the status line: finding, and the step while it scans', async () => {
    await draw();
    await open();
    expect(byId('records-status')).toHaveTextContent('Finding prediction streams…');
    await set({ watchLine: 'Reading the relays…' });
    expect(byId('records-status')).toHaveTextContent('Reading the relays…');
    expect(byId('records-spin')).toBeTruthy();
  });

  test('a tick, or the same records read again, draws no row anew; a changed one is drawn', async () => {
    state.records = [rec(0), rec(1), rec(2)];
    await draw();
    await open();
    const drawnRows = jest.spyOn(ModelMark, 'markColor'); // once for each row drawn, by its pill
    await set({ now: state.now + 30 });
    await set({ records: [rec(0), rec(1), rec(2)] });
    expect(drawnRows).not.toHaveBeenCalled();
    await set({ records: [rec(0), rec(1, { mark: 'better', markText: '12% better', scored: 9 }), rec(2)] });
    expect(drawnRows).toHaveBeenCalledTimes(1);
    expect(screen.getByText('12% better')).toBeTruthy();
    drawnRows.mockRestore();
  });

  test('groups by source, a row opens its record', async () => {
    state.records = [rec(0), rec(1, { source: { pubkey: OTHER, stream: 's1', name: 'Source 1', announced: false }, sameAuthor: true })];
    const a = await draw();
    expect(screen.getByText('Prediction Streams · 2')).toBeTruthy();
    await open();
    expect(screen.getAllByTestId('record-source')).toHaveLength(2);
    expect(screen.getByText('not announced')).toBeTruthy();
    expect(screen.getByText('predicts its own stream')).toBeTruthy();
    await press(/^you/);
    expect(a.openRecord).toHaveBeenLastCalledWith(`${ME}:s0_pred`);
    await set({ recordOpen: `${ME}:s0_pred` });
    expect(byId('record-detail')).toHaveTextContent(/Reading its record…/);
    await set({ recordError: 'gone' });
    expect(byId('record-detail')).toHaveTextContent(/gone/);
    await press(/^you/);
    expect(a.openRecord).toHaveBeenLastCalledWith('');
    a.openRecord.mockClear(); // the row's own press said '' just above
    await press('Close');
    expect(a.openRecord).toHaveBeenCalledWith('');
  });

  test('a row is set in under its source, with a chevron, its cadence beside the rest', async () => {
    state.records = [rec(0)];
    await draw();
    await open();
    const row = screen.getByTestId('record');
    expect(look(row)).toMatchObject({ marginLeft: 10, borderTopWidth: 1 });
    expect(look(screen.getByTestId('record-source'))).toMatchObject({ borderTopWidth: 1 });
    expect(within(row).getByTestId('chevron-down', { includeHiddenElements: true })).toBeTruthy();
    expect(look(within(row).getByText('1 h')).flex).toBeUndefined();
  });

  test('an open record is boxed', async () => {
    state.records = [rec(0)];
    state.recordOpen = `${ME}:s0_pred`;
    await draw();
    await open();
    expect(look(byId('record-detail'))).toMatchObject({ backgroundColor: LIGHT.bg, borderRadius: 12, padding: 12 });
  });

  test('an open record: its words, chart and note', async () => {
    state.records = [rec(0)];
    state.recordOpen = `${ME}:s0_pred`;
    state.recordDetail = { ...rec(0), since: 1_800_000_000, pairs: [{ actual: 1, predicted: 2 }, { actual: 3, predicted: 2 }], direction: { right: 1, total: 2 } };
    await draw();
    await open();
    expect(byId('record-detail')).toHaveTextContent(/Predictions for Source 0/);
    expect(byId('record-detail')).toHaveTextContent(/Right way 1 of 2/);
    expect(byId('record-source-line')).toHaveTextContent(/^Source: Source 0/);
    const two = screen.getByLabelText('The last 2 outcomes and what was predicted for each, from 1 to 3');
    await act(async () => { fireEvent(two, 'layout', { nativeEvent: { layout: { width: 300, height: 96 } } }); });
    const lines = two.queryAll((n) => !!n.props.d).map((n) => [n.props.d, !!n.props.strokeDasharray]);
    expect(lines).toEqual([[sparkPath([1, 3], 300, 96, [1, 3]), false], [sparkPath([2, 2], 300, 96, [1, 3]), true]]);
    expect(screen.getByText('Actual')).toBeTruthy();
    expect(screen.getByText('Predicted')).toBeTruthy();
    expect(byId('key-predicted')).toBeTruthy();
    expect(byId('record-note')).toHaveTextContent(/Seen by this app since/);
  });

  test('the first 25 rows, then Show all', async () => {
    state.records = Array.from({ length: 27 }, (_, i) => rec(i));
    await draw();
    await open();
    expect(screen.getAllByTestId('record')).toHaveLength(25);
    await press('Show all 27');
    expect(screen.getAllByTestId('record')).toHaveLength(27);
    expect(screen.queryByRole('button', { name: 'Show all 27' })).toBeNull();
  });
});
