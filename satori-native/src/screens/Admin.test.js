// The Admin page (the site's ui/admin.js, and what its e2e admin spec looks at), for test/fake-satori.js's admin and
// levers, each control calling the action it calls there.
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { DECLINED } from '../chain/index.js';
import { createChain } from '../chain/index.js';
import { DEFAULTS } from '../chain/config.js';
import { adminState } from '../neuron/admin.js';
import { state } from '../parts/state.js';
import { fakeSatori } from '../../test/fake-satori.js';
import Admin from './Admin.js';

jest.mock('../platform/globals', () => require('../platform/store.js')); // its URL polyfill is Node's own URL here

const NEW = `0x${'ab'.repeat(20)}`;
const read = async (arrange = () => {}) => {
  const f = fakeSatori();
  f.s.streams[2] = { game: 2, named: false, cadence: 1440, history: [], name: 'btc' };
  arrange(f.s);
  return adminState(createChain({ config: DEFAULTS, transport: f.rpc.transport, pollingInterval: 1 }));
};

let levers;
beforeAll(async () => { levers = await read(); });

const fresh = () => ({ shown: true, address: '0xa', levers: null, error: '', did: '', result: '', txs: [], actionError: '' });
beforeEach(() => Object.assign(state, { admin: fresh(), adminBusy: '', base: { ...state.base, explorer: '' } }));

const draw = async (read_ = levers) => {
  state.admin.levers = read_;
  const a = { admin: jest.fn(), adminRefresh: jest.fn() };
  await render(<Admin a={a} />);
  return a;
};
const set = (values) => act(async () => { Object.assign(state.admin, values); });
const byId = (id) => screen.getByTestId(id);
const all = (id) => screen.queryAllByTestId(id);
const said = (node, out = []) => {
  if (typeof node === 'string') out.push(node);
  else if (Array.isArray(node)) for (const n of node) said(n, out);
  else for (const child of node?.children ?? []) said(child, out);
  return out.join('');
};
const page = () => said(screen.toJSON());
// each found after the one before it: short words are on the page more than once
const inOrder = (words) => {
  const text = page();
  let from = 0;
  for (const w of words) {
    const at = text.indexOf(w, from);
    expect(at < 0 ? w : '').toBe('');
    from = at + w.length;
  }
};
const card = (id) => within(byId(id));
const press = (name, within_ = screen) => fireEvent.press(within_.getByRole('button', { name }));
const off = (name, within_ = screen) => within_.getByRole('button', { name }).props.accessibilityState.disabled;
const type = (label, value, within_ = screen) => fireEvent.changeText(within_.getByLabelText(label), value);
const go = (label, within_ = screen) => fireEvent(within_.getByLabelText(label), 'submitEditing'); // the keyboard's Go

test('the head, then the contracts not read yet; Refresh, and a read that did not come', async () => {
  const a = await draw(null);
  inOrder(['Admin', 'Refresh', "This wallet is the Satori contract's admin. Each change here is a transaction from it, which the contracts take from no one else.", 'Reading the contracts…']);
  expect(all('admin-read-error')).toHaveLength(0);
  expect(all('admin-capabilities')).toHaveLength(0);
  expect(all('admin-transfer')).toHaveLength(0);
  await press('Refresh');
  expect(a.adminRefresh).toHaveBeenCalled();
  await set({ error: 'timeout' });
  expect(byId('admin-read-error')).toHaveTextContent('The chain did not answer: timeout', { exact: true });
  await act(async () => { state.adminBusy = 'relayer'; });
  expect(screen.getByRole('button', { name: 'Refresh' }).props.accessibilityState.disabled).toBe(true);
});

test('a card per lever, in the site’s order and words', async () => {
  await draw();
  expect(page()).not.toContain('Reading the contracts…');
  inOrder(['Capabilities', 'What everyone may do. Off means only the admin may: the admin can always do all of them.',
    'Create streams', 'Anyone may create a data stream (and its game).', 'Vote', 'Anyone may burn SATORI to vote for games.', 'Save',
    'Games', 'A game earns nothing until it is approved (the default game always is). Disapproving one stops it earning; its voters keep their weight and can move it to another game. Either way can be undone.',
    'stream 1 · game 1', 'Always approved', 'btc', 'stream 2 · game 2', 'Not approved', 'Approve',
    'Official relayer', 'Now', 'None', "The one relayer that may be paid out of a person's unclaimed rewards after they predict. Anyone can still relay; this only decides who can be paid that way.", 'Save',
    'Registration fee', 'Now', '0.001 SATORI', 'SATORI burned to register a community stream or game adapter. Raise it before switching those capabilities on: each registration takes one of a limited number of ids.',
    'Off-chain reporter', 'Now', 'Off', "The one key that may add off-chain predictions to the default stream's count, so it doesn't fall as predictors are paid off-chain.",
    'Register an official adapter', 'Hand the admin to another address']);
  expect(all('admin-cap')).toHaveLength(8);
  expect(all('admin-game')).toHaveLength(2);
});

test('the capabilities: switches as the chain has them; Save sends the whole set ticked', async () => {
  const a = await draw();
  const caps = () => card('admin-capabilities');
  const on = () => caps().getAllByRole('switch').map((s) => s.props.value);
  expect(on()).toEqual([true, true, false, false, false, true, false, true]);
  await fireEvent(caps().getByRole('switch', { name: 'Name a claimer' }), 'valueChange', true);
  await fireEvent(caps().getByRole('switch', { name: 'Create streams' }), 'valueChange', false);
  expect(on()).toEqual([false, true, false, false, false, true, true, true]);
  await press('Save', caps());
  expect(a.admin).toHaveBeenLastCalledWith('admin-capabilities', 'capabilities', [[1, 5, 6, 7]]);
  await act(async () => { state.adminBusy = 'capabilities'; });
  expect(off('Save', caps())).toBe(true);
});

test('a capability that changes on the chain resets its own row alone; what was ticked in the others stays', async () => {
  await draw();
  const sw = (name) => card('admin-capabilities').getByRole('switch', { name });
  const on = () => card('admin-capabilities').getAllByRole('switch').map((s) => s.props.value);
  await fireEvent(sw('Name a claimer'), 'valueChange', true);
  await fireEvent(sw('Create streams'), 'valueChange', false);
  // once read again, 'Author games' (bit 1) and 'Vote' (bit 7) are off on the chain
  await set({ levers: await read((s) => { s.caps = 0x21n; }) });
  expect(on()).toEqual([false, false, false, false, false, true, true, false]);
  await fireEvent(sw('Author games'), 'valueChange', true);
  await set({ levers: await read((s) => { s.caps = 0x21n; }) }); // read again, nothing changed: every tick stays
  expect(on()).toEqual([false, true, false, false, false, true, true, false]);
  await set({ levers }); // bits 1 and 7 on again: as the chain has them, the others as ticked
  expect(on()).toEqual([false, true, false, false, false, true, true, true]);
  await set({ levers: await read((s) => { s.caps = 0x21n; }) }); // and off again: an old tick does not come back
  expect(on()).toEqual([false, false, false, false, false, true, true, false]);
});

test('a game is approved or disapproved; the default one has no button', async () => {
  const a = await draw();
  const games = () => screen.getAllByTestId('admin-game').map((g) => within(g));
  expect(games()[0].queryByRole('button')).toBeNull();
  await press('Approve', games()[1]);
  expect(a.admin).toHaveBeenLastCalledWith('admin-games', 'game', [2, true]);
  await set({ levers: await read((s) => { s.approved[2] = true; }) });
  expect(games()[1].getByText('Approved')).toBeTruthy();
  await press('Disapprove', games()[1]);
  expect(a.admin).toHaveBeenLastCalledWith('admin-games', 'game', [2, false]);
  await act(async () => { state.adminBusy = 'game'; });
  expect(games()[1].getByRole('button', { name: 'Disapprove' }).props.accessibilityState.disabled).toBe(true);
});

test('the relayer, the fee and the reporter: what each is now, a field, Save', async () => {
  const a = await draw();
  for (const [id, label, op] of [['admin-relayer', 'Relayer address (empty: none)', 'relayer'],
    ['admin-fee', 'SATORI per registration', 'registrationFee'], ['admin-reporter', 'Reporter address (empty: off)', 'reporter']]) {
    const c = card(id);
    expect(c.getByLabelText(label).props.placeholder).toBe(label);
    await press('Save', c);
    expect(a.admin).toHaveBeenLastCalledWith(id, op, ['']);
    await type(label, NEW, c);
    await press('Save', c);
    expect(a.admin).toHaveBeenLastCalledWith(id, op, [NEW]);
  }
  await set({ levers: await read((s) => { s.relayer = NEW; s.regFee = 25n * 10n ** 17n; s.reporter = NEW; }) });
  expect(byId('admin-relayer-now')).toHaveTextContent(/^0x[abAB]{4}…[abAB]{4}$/);
  expect(byId('admin-fee-now')).toHaveTextContent('2.5 SATORI', { exact: true });
  expect(byId('admin-reporter-now')).toHaveTextContent(/^0x[abAB]{4}…[abAB]{4}$/);
});

test('an adapter: its kind, its contract and its name, both filled', async () => {
  const a = await draw();
  await press('Register an official adapter');
  const c = card('admin-adapter');
  expect(c.getByRole('button', { name: 'Stream adapter' }).props.accessibilityState.selected).toBe(true);
  await press('Game adapter', c);
  expect(c.getByLabelText('Its contract address').props.placeholder).toBe('Its contract address: 0x…');
  expect(off('Register', c)).toBe(true);
  await type('Its contract address', NEW, c);
  expect(off('Register', c)).toBe(true);
  await type('Its name', 'Ranges', c);
  expect(off('Register', c)).toBe(false);
  await press('Register', c);
  expect(a.admin).toHaveBeenLastCalledWith('admin-adapter', 'registerAdapter', ['game', NEW, 'Ranges']);
});

test('handing the admin on: both fields before anything is asked', async () => {
  const a = await draw();
  await press('Hand the admin to another address');
  inOrder(["This happens at once, and this wallet can't take it back.", "The new address holds every lever on this page; the token's appoint authority can still replace the admin.", 'Hand it on']);
  const c = card('admin-transfer');
  expect(c.getByLabelText('New admin').props.placeholder).toBe('New admin: 0x…');
  expect(off('Hand it on', c)).toBe(true);
  await type('New admin', NEW, c);
  expect(off('Hand it on', c)).toBe(true);
  await type('The same address again', `0x${'ac'.repeat(20)}`, c);
  expect(off('Hand it on', c)).toBe(false);
  await press('Hand it on', c);
  expect(a.admin).toHaveBeenLastCalledWith('admin-transfer', 'transfer', [NEW], `0x${'ac'.repeat(20)}`);
  await act(async () => { state.adminBusy = 'transfer'; });
  expect(off('Hand it on', c)).toBe(true);
});

test('what an action did shows in its own card, the logic’s refusal as it says it', async () => {
  await draw();
  await set({ did: 'admin-fee', actionError: DECLINED });
  expect(card('admin-fee').getByTestId('admin-error')).toHaveTextContent(DECLINED, { exact: true });
  expect(all('admin-error')).toHaveLength(1);
  await set({ did: 'admin-games', actionError: '', result: '"btc" is approved: it can earn now.', txs: [{ hash: `0x${'12'.repeat(32)}`, label: 'Approved' }] });
  expect(card('admin-games').getByTestId('admin-result')).toHaveTextContent('"btc" is approved: it can earn now.', { exact: true });
  expect(card('admin-games').getByText(/^Approved 0x1212…1212$/)).toBeTruthy();
  expect(all('admin-result')).toHaveLength(1);
});

test('the keyboard’s Go sends a form as its button does: not while busy, nor with a needed field empty', async () => {
  const a = await draw();
  const fee = 'SATORI per registration';
  await type(fee, '3', card('admin-fee'));
  await act(async () => { state.adminBusy = 'game'; });
  await go(fee, card('admin-fee'));
  expect(a.admin).not.toHaveBeenCalled();
  await act(async () => { state.adminBusy = ''; });
  await go(fee, card('admin-fee'));
  expect(a.admin).toHaveBeenLastCalledWith('admin-fee', 'registrationFee', ['3']);
  a.admin.mockClear();
  await press('Register an official adapter');
  await type('Its contract address', NEW, card('admin-adapter'));
  await go('Its contract address', card('admin-adapter'));
  expect(a.admin).not.toHaveBeenCalled();
  await type('Its name', 'Ranges', card('admin-adapter'));
  await go('Its name', card('admin-adapter'));
  expect(a.admin).toHaveBeenLastCalledWith('admin-adapter', 'registerAdapter', ['stream', NEW, 'Ranges']);
  a.admin.mockClear();
  await press('Hand the admin to another address');
  await type('New admin', NEW, card('admin-transfer'));
  await go('New admin', card('admin-transfer'));
  expect(a.admin).not.toHaveBeenCalled();
  await type('The same address again', NEW, card('admin-transfer'));
  await go('The same address again', card('admin-transfer'));
  expect(a.admin).toHaveBeenLastCalledWith('admin-transfer', 'transfer', [NEW], NEW);
});
