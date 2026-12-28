// The Models page (the site's ui/models.js, and what its e2e models and retrain specs look at), in each state the site
// has, each control calling the action it calls there. The words and numbers are parts/drill.js's, which has its own.
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { fmtWhen } from '../parts/format.js';
import { box } from '../parts/models.js';
import { sparkPath } from '../parts/format.js';
import { state } from '../parts/state.js';
import { LIGHT } from '../parts/style.js';
import { createFrame, FrameContext, ShownContext } from '../shell/frame.js';
import * as ModelMark from './ModelMark.js';
import Models from './Models.js';
import { look } from './testLayout.js';

const NOW = 1_790_000_000;
const H = 3600;
const actions = () => Object.fromEntries(['openModel', 'closeModel', 'retrainModel', 'setModelView'].map((k) => [k, jest.fn()]));

/** A model as models() gives it. */
const model = (name, { mark = 'better', ratio = 0.9, kind = 'bvar', to = ['network'], others = [], as = null, value = 110 } = {}) => ({
  id: `central:u-${name}`, source: 'central', name, kind, trained: NOW - 120, inputs: [{ stream: `u-${name}`, name }],
  quality: { mark, ratio, error: 0.01 },
  outputs: [{
    stream: `u-${name}`, name, as, latest: { value: 100, ts: NOW - 600 }, direction: 'up',
    forecast: { t1: 105, value, step: 12 * H, horizon: 24 * H, at: NOW - 120 },
    influence: [{ stream: `u-${name}`, name, share: 0.6 }, ...others.map((o) => ({ stream: `u-${o}`, name: o, share: 0.2 }))],
    destinations: to.map((t) => ({ to: t, status: 'accepted', when: NOW - 60, ref: null })),
  }],
});

const history = (n = 30) => Array.from({ length: n }, (_, i) => ({ ts: NOW - (n - i) * H, value: 100 + (i % 5) }));
/** A model as model(id) gives it. */
const detail = (o = {}) => {
  const m = model('bitcoin', { others: ['eth'], to: ['network', 'contract'] });
  return {
    id: m.id, source: 'central', name: 'bitcoin', kind: 'bvar', inputs: m.inputs, quality: m.quality,
    model: { kind: 'bvar', rows: 600, tests: 20, coef: null, trained: NOW - 120, quality: m.quality, step: 12 * H, horizon: 24 * H,
      weight: 1, lambda1: 0.5, lambda2: 0.25, generation: 12, accepted: 3, retrain: null },
    outputs: [{
      ...m.outputs[0], history: history(), outcomes: [{ actual: 100, predicted: 101 }, { actual: 102, predicted: 101 }],
      destinations: [
        { to: 'network', status: 'accepted', when: NOW - 60, ref: null },
        { to: 'contract', status: 'sent', when: NOW - 60, ref: { round: 7, direction: 'up', tx: `0x${'ab'.repeat(32)}` } },
      ],
    }],
    retrain: { available: true, why: null, running: false, waiting: null, after: null, tried: 0, best: null, result: null },
    ...o,
  };
};

const clean = () => ({
  screen: 'home', now: NOW, modelsRev: 0, modelSort: 'quality', sortOpen: false, modelTo: ['network', 'contract', 'relays'],
  modelOpen: '', modelRev: 0, modelOutput: 0, modelError: '', modelWidth: 320, modelHover: null, engineWork: null, retrainRev: 0,
  retrainError: '', central: { lastPoll: null, nextPoll: NOW + 11 * H, paused: false }, base: { explorer: 'https://scan.test' },
});
beforeEach(() => {
  Object.assign(state, clean());
  Object.assign(box, { list: [], detail: null, retrains: {} });
});

const draw = async (a = actions()) => {
  await render(<Models a={a} />);
  return a;
};
const set = (o) => act(async () => { Object.assign(state, o); });
const press = (name) => fireEvent.press(screen.getByRole('button', { name }));
const byId = (id) => screen.getByTestId(id);
/** Every word under a node, in order. */
const said = (node = screen.toJSON(), out = []) => {
  if (typeof node === 'string') out.push(node);
  else if (Array.isArray(node)) for (const n of node) said(n, out);
  else for (const child of node?.children ?? []) said(child, out);
  return out;
};
const words = (node) => said(node).join('');
// the chart is one picture to a screen reader: its parts are asked for as hidden ones
const DRAWN = { includeHiddenElements: true };
const drawn = (id) => screen.queryAllByTestId(id, DRAWN);
const names = () => screen.queryAllByTestId('model-name').map((n) => words(n));
const measure = (width) => act(async () => { fireEvent(byId('model-chart'), 'layout', { nativeEvent: { layout: { width, height: 160 } } }); });

describe('the list', () => {
  const three = () => [
    model('gold', { mark: 'worse', ratio: 1.2, to: ['network'], others: ['eth'] }),
    model('bitcoin', { mark: 'better', ratio: 0.86, to: ['network', 'contract'] }),
    model('rain', { mark: 'tie', ratio: 1, kind: 'bar1', to: ['relays'], as: 'rain_pred' }),
  ];

  test('a tick, or the same models read again, draws no row anew; a changed one is drawn', async () => {
    box.list = three();
    await draw();
    const drawnRows = jest.spyOn(ModelMark, 'MarkPill'); // once for each row drawn
    await act(async () => { state.now += 30; });
    box.list = three();
    await act(async () => { state.modelsRev += 1; });
    expect(drawnRows).not.toHaveBeenCalled();
    box.list = [model('gold', { value: 222 }), ...three().slice(1)];
    await act(async () => { state.modelsRev += 1; });
    expect(drawnRows).toHaveBeenCalledTimes(1);
    expect(screen.getByText('222')).toBeTruthy();
    drawnRows.mockRestore();
  });

  test('the engine resting: how many models of each kind, and how good against no change', async () => {
    box.list = three();
    await draw();
    expect(words(byId('engine-title'))).toBe('Resting');
    expect(words(byId('engine-line'))).toBe('Trained 2 min ago · next run in 11 h');
    expect(words(byId('engine-kinds'))).toBe('3 models · 2 bvar · 1 bar1');
    expect(words(byId('engine-quality'))).toBe('1 better1 same as no change1 worse');
    expect(screen.getAllByTestId(/^quality-bar-/).map((n) => n.props.testID)).toEqual(['quality-bar-better', 'quality-bar-tie', 'quality-bar-worse']);
    expect(byId('mark-idle')).toBeTruthy();
  });

  test('working, needing a look, and with no models', async () => {
    await draw();
    expect(words(byId('engine-title'))).toBe('No models yet');
    expect(words(byId('engine-kinds'))).toBe('No models yet');
    expect(screen.queryByText('Against no change')).toBeNull();
    expect(words(byId('models-empty'))).toBe('No models yet: the first poll builds one for each stream the Satori Service serves.');
    await set({ engineWork: { line: 'Fetching today\'s observations…', critical: false } });
    expect(words(byId('engine-title'))).toBe('Working');
    expect(words(byId('engine-line'))).toBe('Fetching today\'s observations…');
    expect(byId('mark-working')).toBeTruthy();
    await set({ engineWork: null, central: { lastPoll: { local: true, error: 'the database is full' }, nextPoll: null } });
    expect(words(byId('engine-title'))).toBe('Needs a look');
    expect(words(byId('engine-line'))).toBe('The last run failed: the database is full');
  });

  test('each row: its mark, name, what it publishes, kind, inputs, now and forecast, where it goes', async () => {
    box.list = three();
    await draw();
    expect(names()).toEqual(['bitcoin', 'rain', 'gold']); // by quality
    const [bitcoin, rain, gold] = screen.getAllByTestId('model-row');
    expect(words(bitcoin)).toContain('14% better');
    expect(words(rain)).toContain('publishes rain_pred');
    expect(words(rain)).toContain('Same'); // the phone's short word for a tie
    expect(words(rain)).not.toContain('Same as no change');
    expect(words(rain)).toContain('bar1');
    expect(words(rain)).not.toContain('reads');
    expect(words(gold)).toContain('reads+eth');
    expect(words(gold)).toContain('Now 100');
    expect(words(gold)).toContain('in 24 h 110 ↑');
    expect(screen.getAllByTestId('model-to').map((n) => words(n))).toEqual(['ServiceContract', 'Network', 'Service']);
    expect(screen.queryByTestId('models-empty')).toBeNull();
  });

  test('a long input name keeps to one line in its chip, as on the website', async () => {
    box.list = [model('gold', { others: ['rain '.repeat(40)] })];
    await draw();
    expect(screen.getByText(/^\+rain/).props.numberOfLines).toBe(1);
  });

  test('a tap on a row opens its model', async () => {
    box.list = three();
    const a = await draw();
    const rows = screen.getAllByTestId('model-row');
    await fireEvent.press(rows[0]);
    expect(a.openModel).toHaveBeenCalledWith('central:u-bitcoin');
    await fireEvent.press(rows[2]);
    expect(a.openModel).toHaveBeenLastCalledWith('central:u-gold');
  });

  test('the filters show where predictions go, and ask the action for a change', async () => {
    box.list = three();
    const a = await draw();
    for (const name of ['Service', 'Contract', 'Network']) {
      expect(screen.getByRole('button', { name }).props.accessibilityState.selected).toBe(true);
    }
    await press('Contract');
    expect(a.setModelView).toHaveBeenLastCalledWith({ to: 'contract' });
    await set({ modelTo: ['relays'] });
    expect(names()).toEqual(['rain']);
    expect(screen.getByRole('button', { name: 'Service' }).props.accessibilityState.selected).toBe(false);
    await set({ modelTo: ['contract'] });
    expect(names()).toEqual(['bitcoin']);
    box.list = [model('gold')];
    await set({ modelsRev: 1 });
    expect(words(byId('models-empty'))).toBe('No model sends its predictions there yet.');
  });

  test('the sort menu: the current choice checked, a choice asks and closes it', async () => {
    box.list = three();
    const a = await draw();
    expect(words(byId('models-sort'))).toBe('Sort: Quality');
    expect(screen.queryByTestId('models-sort-menu')).toBeNull();
    await fireEvent.press(byId('models-sort'));
    expect(byId('models-sort').props.accessibilityState.expanded).toBe(true);
    expect(screen.getAllByRole('menuitem').map((n) => words(n))).toEqual(['Quality', 'Name']);
    expect(within(byId('models-sort-quality')).getByTestId('icon-check')).toBeTruthy();
    expect(byId('models-sort-quality').props.accessibilityState.checked).toBe(true);
    expect(byId('models-sort-name').props.accessibilityState.checked).toBe(false);
    await fireEvent.press(byId('models-sort-name'));
    expect(a.setModelView).toHaveBeenLastCalledWith({ sort: 'name' });
    expect(screen.queryByTestId('models-sort-menu')).toBeNull();
    await set({ modelSort: 'name' });
    expect(words(byId('models-sort'))).toBe('Sort: Name');
    expect(names()).toEqual(['bitcoin', 'gold', 'rain']);
  });

  test('a tap elsewhere, Back and leaving the page close the sort menu', async () => {
    box.list = three();
    const frame = createFrame();
    const view = (shown) => (
      <FrameContext.Provider value={frame}><ShownContext.Provider value={shown}><Models a={actions()} /></ShownContext.Provider></FrameContext.Provider>
    );
    const r = await render(view(true));
    await fireEvent.press(byId('models-sort'));
    await fireEvent.press(byId('sort-away'));
    expect(state.sortOpen).toBe(false);
    await fireEvent.press(byId('models-sort'));
    await act(async () => { expect(frame.back(state, actions())).toBe(true); });
    expect(state.sortOpen).toBe(false);
    await fireEvent.press(byId('models-sort'));
    await act(async () => { await r.rerender(view(false)); });
    expect(state.sortOpen).toBe(false);
  });
});

describe('the drill-in', () => {
  const open = async (d = detail(), o = {}) => {
    box.detail = d;
    Object.assign(state, { modelOpen: 'central:u-bitcoin', ...o });
    return draw();
  };

  test('the way back is a bold link in the accent colour', async () => {
    await open();
    expect(look(screen.getByText('← Models'))).toMatchObject({ color: LIGHT.accent, fontWeight: '600' });
  });

  test('a forecast is bold, and its chart’s key has a line for each word', async () => {
    await open();
    expect(look(byId('model-output-forecast')).fontWeight).toBe('600');
    expect(byId('key-actual')).toBeTruthy();
    expect(byId('key-predicted')).toBeTruthy();
  });

  test('opening, then no such model', async () => {
    Object.assign(state, { modelOpen: 'central:u-bitcoin' });
    const a = await draw();
    expect(screen.getByText('Opening the model…')).toBeTruthy();
    expect(screen.queryByTestId('model-title')).toBeNull();
    expect(screen.queryByTestId('engine')).toBeNull(); // the list is not on the screen
    await press('← Models');
    expect(a.closeModel).toHaveBeenCalled();
    await set({ modelError: 'No such model: central:u-bitcoin. It may not have predicted yet.', modelRev: 1 });
    expect(screen.queryByText('Opening the model…')).toBeNull();
    expect(words(byId('model-error'))).toBe('No such model: central:u-bitcoin. It may not have predicted yet.');
  });

  test('the header: name, quality, what it is and where from', async () => {
    await open();
    expect(words(byId('model-title'))).toBe('bitcoin');
    expect(words(byId('model-quality'))).toBe('10% better');
    expect(byId('model-quality').props.accessibilityLabel).toBe('vs no change: 10% less error than no change');
    expect(words(byId('model-kind-label'))).not.toBe('');
    expect(screen.getByText('Satori Service stream')).toBeTruthy();
  });

  test('In, the Model and Out in that order', async () => {
    await open();
    const all = said().join('\n');
    const at = ['\nIn\n', '\nModel\n', '\nOut\n'].map((w) => all.indexOf(w));
    expect(at).not.toContain(-1);
    expect([...at].sort((x, y) => x - y)).toEqual(at);
    expect(screen.getAllByTestId('model-input').map((n) => words(n))).toEqual(['bitcoin (itself)60%', 'eth20%']);
    expect(screen.queryByText('It reads only this stream.')).toBeNull();
    const lines = screen.getAllByTestId('model-line').map((n) => words(n));
    expect(lines).toContain('Predicts 24 h ahead in 12 h steps');
    expect(lines).toContain('Learned from 600 steps of history (12 h each)');
  });

  test('the Details fold holds the facts', async () => {
    await open();
    expect(screen.queryByText('λ1, λ2')).toBeNull();
    await press('Details');
    expect(screen.getByText('λ1, λ2')).toBeTruthy();
    expect(screen.getByText('0.5, 0.25')).toBeTruthy();
    expect(screen.getByText('Mutations tried, kept')).toBeTruthy();
  });

  test('several outputs: In shows the one chosen', async () => {
    const d = detail();
    const second = { ...d.outputs[0], stream: 'u-silver', name: 'silver', influence: [{ stream: 'u-silver', name: 'silver', share: 1 }] };
    await open({ ...d, outputs: [d.outputs[0], second] });
    expect(screen.getAllByTestId('model-output')).toHaveLength(2);
    await press('silver');
    expect(state.modelOutput).toBe(1);
    expect(screen.getAllByTestId('model-input').map((n) => words(n))).toEqual(['silver (itself)100%']);
    expect(screen.getByText('It reads only this stream.')).toBeTruthy();
  });

  test('an output: its latest, forecast, chart, how it did and where it goes', async () => {
    await open();
    const out = byId('model-output');
    expect(words(out)).toContain('bitcoin');
    expect(words(out)).toContain(`Latest 100 · ${fmtWhen(NOW - 600)}`);
    expect(words(byId('model-output-forecast'))).toBe('In 12 h 105 · in 24 h 110 ↑');
    await measure(320);
    expect(drawn('chart-history')).toHaveLength(1); // one path, however long
    expect(drawn('chart-history')[0].props.d.match(/L/g)).toHaveLength(29); // 30 points, no gap
    expect(drawn('chart-ahead')[0].props.strokeDasharray).toBeTruthy();
    expect(drawn('model-endpoint')).toHaveLength(1);
    expect(drawn('chart-now')).toHaveLength(1);
    expect(drawn('model-ahead').map((n) => words(n))).toEqual(['12 h', '24 h']);
    expect(screen.getAllByText('110', DRAWN).length).toBe(2); // the endpoint's value, and the range's top
    expect(screen.getByText('+24 h', DRAWN)).toBeTruthy();
    expect(words(byId('model-readout'))).toBe(`Forecast for ${fmtWhen(NOW - 120 + 24 * H)} · 110`);
    expect(words(byId('model-outcomes'))).toContain('How it did');
    expect(words(byId('model-outcomes'))).toContain('the last 2 outcomes, from 100 to 102; each forecast made 24 h before');
    const two = screen.getByLabelText(/what this model forecast/);
    await act(async () => { fireEvent(two, 'layout', { nativeEvent: { layout: { width: 300, height: 96 } } }); });
    const lines = two.queryAll((n) => !!n.props.d).map((n) => [n.props.d, !!n.props.strokeDasharray]);
    expect(lines).toEqual([[sparkPath([100, 102], 300, 96, [100, 102]), false], [sparkPath([101, 101], 300, 96, [100, 102]), true]]);
    const [service, contract] = screen.getAllByTestId('model-destination').map((n) => words(n));
    expect(service).toBe(`ServiceAccepted ${fmtWhen(NOW - 60)}`);
    expect(contract).toBe('ContractRound 7 · UP · tx 0xabab…abab');
  });

  test('a finger on the chart reads the point under it, lifted it reads the forecast again', async () => {
    await open();
    await measure(320);
    const touch = (locationX) => ({ nativeEvent: { locationX } });
    await fireEvent(byId('model-chart'), 'responderGrant', touch(0));
    expect(state.modelHover).toEqual({ out: 0, i: 0 });
    expect(words(byId('model-readout'))).toBe(`${fmtWhen(NOW - 30 * H)} · 100`);
    expect(drawn('chart-cross')).toHaveLength(1);
    expect(drawn('chart-hot')).toHaveLength(1);
    await fireEvent(byId('model-chart'), 'responderMove', touch(320));
    expect(words(byId('model-readout'))).toBe(`Forecast for ${fmtWhen(NOW - 120 + 24 * H)} · 110`);
    await fireEvent(byId('model-chart'), 'responderRelease', touch(320));
    expect(state.modelHover).toBeNull();
    expect(drawn('chart-hot')).toHaveLength(0);
  });

  test('a finger going sideways keeps the chart, so the page does not scroll off with the scrub', async () => {
    await open(detail());
    await measure(320);
    const at = (pageX, pageY) => ({ nativeEvent: { pageX, pageY, locationX: pageX } });
    const across = () => byId('model-chart-across');
    await fireEvent(across(), 'startShouldSetResponderCapture', at(100, 100));
    expect(await fireEvent(across(), 'moveShouldSetResponderCapture', at(103, 130))).toBe(false); // up or down: the page's
    expect(await fireEvent(across(), 'moveShouldSetResponderCapture', at(120, 104))).toBe(true);
    let blocks;
    await act(async () => { blocks = across().props.onResponderGrant(at(0, 104)); });
    expect(blocks).toBe(true);
    expect(words(byId('model-readout'))).toBe(`${fmtWhen(NOW - 30 * H)} · 100`);
    await fireEvent(across(), 'responderRelease', at(0, 104));
    expect(words(byId('model-readout'))).toBe(`Forecast for ${fmtWhen(NOW - 120 + 24 * H)} · 110`);
  });

  test('no history yet: no chart line, the latest said', async () => {
    const d = detail();
    await open({ ...d, outputs: [{ ...d.outputs[0], history: [], outcomes: [] }] });
    await measure(320);
    expect(drawn('model-endpoint')).toHaveLength(0);
    expect(words(byId('model-readout'))).toBe(`Latest ${fmtWhen(NOW - 600)}`);
    expect(words(byId('model-outcomes-note'))).toBe('It shows once two of its forecasts have come due (0 so far): each is for 24 h after it was made.');
  });

  test('outcomes not read (the contract\'s): no How it did', async () => {
    const d = detail();
    await open({ ...d, source: 'base', outputs: [{ ...d.outputs[0], outcomes: null }] });
    expect(screen.queryByText('How it did')).toBeNull();
  });

  test('a contract prediction that was sent links to the explorer', async () => {
    const { Linking } = require('react-native');
    const opened = jest.spyOn(Linking, 'openURL').mockResolvedValue();
    await open();
    await fireEvent.press(screen.getByRole('link', { name: 'Round 7 · UP · tx 0xabab…abab' }));
    expect(opened).toHaveBeenCalledWith(`https://scan.test/tx/0x${'ab'.repeat(32)}`);
    opened.mockRestore();
  });

  test('Retrain asks; while it runs the button stops it and the line counts', async () => {
    const d = detail();
    const a = await open(d);
    await press('Retrain');
    expect(a.retrainModel).toHaveBeenLastCalledWith('retrain');
    expect(screen.queryByTestId('model-retrain-line')).toBeNull();
    box.retrains = { 'u-bitcoin': { running: true, waiting: null, tried: 40, best: 0.9, result: null } };
    await set({ retrainRev: 1 });
    expect(words(byId('model-retrain-line'))).toContain('Retraining · tried 40 · best so far 10% better');
    expect(byId('mark-working')).toBeTruthy();
    await press('Stop');
    expect(a.retrainModel).toHaveBeenLastCalledWith('stop');
    box.retrains = { 'u-bitcoin': { running: false, result: { at: NOW, outcome: 'found', kept: 'new', ratio: 0.8, was: 0.9, tried: 50 } } };
    await set({ retrainRev: 2 });
    expect(words(byId('model-retrain-line'))).toBe('Found one: 20% better. Used from the next prediction.');
    expect(screen.getByRole('button', { name: 'Retrain' })).toBeTruthy();
  });

  test('why Retrain could not start', async () => {
    await open(detail(), { retrainError: 'The database is busy.' });
    expect(words(byId('model-retrain-line'))).toBe('The database is busy.');
  });

  test('no Retrain for a model that is not the Service\'s, and why', async () => {
    await open(detail({ source: 'base', retrain: { available: false, why: 'source' } }));
    expect(screen.queryByRole('button', { name: 'Retrain' })).toBeNull();
    expect(words(byId('model-retrain-note'))).toBe('Retrain is for Satori Service models for now: this one reads only its own stream.');
  });
});

test('the status card: Resting in the health’s colour, the line under it in the text’s own; Sort has the site’s icon', async () => {
  box.list = [model('bitcoin')];
  await draw();
  const look = (id) => StyleSheet.flatten(byId(id).props.style);
  expect(words(byId('engine-title'))).toBe('Resting');
  expect(look('engine-title').color).toBe(LIGHT.skyInk);
  expect(look('engine-line').color).toBe(LIGHT.text);
  expect(within(byId('models-sort')).getByTestId('icon-sort')).toBeTruthy();
});
