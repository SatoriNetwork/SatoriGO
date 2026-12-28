// The special keys' pages (the site's ui/roles.js, and what its e2e roles spec looks at), for test/fake-satori.js's
// keys held by one wallet: a page for each of ROLES, each control calling the action it calls there.
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { DECLINED } from '../chain/index.js';
import { createChain } from '../chain/index.js';
import { DEFAULTS } from '../chain/config.js';
import { publicKey, evmAddress } from '../keys/keys.js';
import { ROLES, rolesOf } from '../neuron/roles.js';
import { state } from '../parts/state.js';
import { fakeSatori } from '../../test/fake-satori.js';
import PAGES, { RolePage } from './Roles.js';

jest.mock('../platform/globals', () => require('../platform/store.js')); // its URL polyfill is Node's own URL here

const V = evmAddress(publicKey(Uint8Array.from({ length: 32 }, () => 0x22))).toLowerCase();
const NEW = `0x${'ab'.repeat(20)}`;
const OTHER = `0x${'ac'.repeat(20)}`;
const read = async (arrange = () => {}) => {
  const f = fakeSatori();
  Object.assign(f.s, { appoint: V, wiring: V, publisher: V, splitSet: V, scheduleSet: V });
  arrange(f.s);
  return rolesOf(createChain({ config: DEFAULTS, transport: f.rpc.transport, pollingInterval: 1 }), V);
};

let held;
beforeAll(async () => { held = await read(); });

const fresh = () => ({ of: held, error: '', did: '', result: '', txs: [], actionError: '', ask: '' });
beforeEach(() => Object.assign(state, { roles: fresh(), rolesBusy: '', base: { ...state.base, explorer: '' } }));

const actions = () => Object.fromEntries(['role', 'roleAsk', 'rolesRefresh'].map((k) => [k, jest.fn()]));
const draw = async (id, of = held) => {
  state.roles.of = of;
  const a = actions();
  const Page = PAGES[id];
  await render(<Page a={a} />);
  return a;
};
const set = (values) => act(async () => { Object.assign(state.roles, values); });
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
const card = (id) => within(byId(`role-card-${id}`));
const press = (name, within_ = screen) => fireEvent.press(within_.getByRole('button', { name }));
const type = (label, value, within_ = screen) => fireEvent.changeText(within_.getByLabelText(label), value);
const go = (label, within_ = screen) => fireEvent(within_.getByLabelText(label), 'submitEditing'); // the keyboard's Go
const open = (title) => press(title);
const role = (id) => ROLES.find((r) => r.id === id);

test('a page for every one of ROLES, by its id', () => expect(Object.keys(PAGES)).toEqual(ROLES.map((r) => r.id)));

test.each(ROLES.map((r) => [r.id, r]))('%s: its name, Refresh, what it is, its values, then its cards in their order', async (id, r) => {
  const a = await draw(id);
  const shown = r.actions.filter((x) => (x.show ? x.show(held[id].values, held[id]) : held[id].isHolder));
  inOrder([r.label, 'Refresh', r.intro, ...r.facts(held[id].values).flat(), ...shown.map((x) => x.title)]);
  expect(all('role-fact')).toHaveLength(r.facts(held[id].values).length);
  expect(screen.queryAllByTestId(/^role-card-/)).toHaveLength(shown.length);
  for (const x of shown.filter((y) => !y.folded)) {
    if (x.now) expect(card(x.id).getByTestId(`role-now-${x.id}`)).toHaveTextContent(x.now(held[id].values), { exact: true });
    expect(card(x.id).getByText(x.text)).toBeTruthy();
  }
  await press('Refresh');
  expect(a.rolesRefresh).toHaveBeenCalled();
});

test('a field and Save: what is typed, and what is typed again for the ones typed twice', async () => {
  const a = await draw('split');
  const share = card('share');
  expect(share.getByLabelText('Percent off-chain (0 to below 100)').props.placeholder).toBe('Percent off-chain (0 to below 100)');
  await type('Percent off-chain (0 to below 100)', '40', share);
  await press('Save', share);
  expect(a.role).toHaveBeenLastCalledWith('split', 'share', '40', undefined);
  expect(screen.queryByLabelText('The same again')).toBeNull(); // the other is folded
  await open(role('split').actions[1].title);
  const hand = card('hand');
  await type('New holder (empty: the admin)', NEW, hand);
  await type('The same again', OTHER, hand);
  await press('Save', hand);
  expect(a.role).toHaveBeenLastCalledWith('split', 'hand', NEW, OTHER);
});

test('a frozen lever says so and takes nothing', async () => {
  const a = await draw('wiring', await read((s) => { s.frozen.hook = true; }));
  const hook = card('hook');
  expect(hook.getByTestId('role-now-hook')).toHaveTextContent(/\(frozen\)$/);
  expect(hook.getByRole('button', { name: 'Frozen' }).props.accessibilityState.disabled).toBe(true);
  expect(hook.getByLabelText('New hook (empty: none)').props.editable).toBe(false);
  expect(hook.getByLabelText('The same again').props.editable).toBe(false);
  await press('Frozen', hook);
  expect(a.role).not.toHaveBeenCalled();
  expect(card('controller').getByRole('button', { name: 'Save' }).props.accessibilityState.disabled).toBe(false);
});

test('a job offered: one button to accept it, and nothing else is the wallet’s yet', async () => {
  const offered = await read((s) => { s.publisher = OTHER; s.pendingPublisher = V; });
  const a = await draw('publisher', offered);
  expect(screen.queryAllByTestId(/^role-card-/)).toHaveLength(1);
  await press('Accept the job', card('accept'));
  expect(a.role).toHaveBeenLastCalledWith('publisher', 'accept');
});

test('nothing read yet for the key: its head alone; a read that did not come', async () => {
  await draw('split', null);
  inOrder(['Emission Split', 'Refresh', role('split').intro]);
  expect(screen.queryAllByTestId(/^role-card-/)).toHaveLength(0);
  expect(all('role-read-error')).toHaveLength(0);
  await set({ error: 'timeout' });
  expect(byId('role-read-error')).toHaveTextContent('The chain did not answer: timeout', { exact: true });
});

test('what an action did shows in its own card, the logic’s refusal as it says it; busy, nothing is pressed', async () => {
  await draw('split');
  await set({ did: 'split:share', actionError: DECLINED });
  expect(card('share').getByTestId('role-error')).toHaveTextContent(DECLINED, { exact: true });
  expect(all('role-error')).toHaveLength(1);
  await set({ actionError: '', result: 'The off-chain share is 40% from the next round.', txs: [{ hash: `0x${'12'.repeat(32)}`, label: 'Off-chain share' }] });
  expect(card('share').getByTestId('role-result')).toHaveTextContent('The off-chain share is 40% from the next round.', { exact: true });
  expect(card('share').getByText(/^Off-chain share 0x1212…1212$/)).toBeTruthy();
  await act(async () => { state.rolesBusy = 'split:share'; });
  expect(screen.getByRole('button', { name: 'Refresh' }).props.accessibilityState.disabled).toBe(true);
  expect(card('share').getByRole('button', { name: 'Save' }).props.accessibilityState.disabled).toBe(true);
});

// ROLES has no such action today; the site's page draws one, and so does this.
test('a button that asks first: yes does it, Cancel stops asking', async () => {
  const asked = { ...role('split'), facts: () => [], actions: [{ id: 'end', title: 'End it', text: 'For good.', asks: 'End it for good?' }] };
  const a = actions();
  await render(<RolePage a={a} role={asked} />);
  expect(screen.queryByText('End it for good?')).toBeNull();
  await press('End it');
  expect(a.roleAsk).toHaveBeenLastCalledWith('split:end');
  await set({ ask: 'split:end' });
  expect(screen.getByText('End it for good?')).toBeTruthy();
  await press('Cancel');
  expect(a.roleAsk).toHaveBeenLastCalledWith('');
  await press('End it');
  expect(a.role).toHaveBeenLastCalledWith('split', 'end');
});

test('the keyboard’s Go sends a field as Save does, not while busy', async () => {
  const a = await draw('split');
  await type('Percent off-chain (0 to below 100)', '40', card('share'));
  await act(async () => { state.rolesBusy = 'split:share'; });
  await go('Percent off-chain (0 to below 100)', card('share'));
  expect(a.role).not.toHaveBeenCalled();
  await act(async () => { state.rolesBusy = ''; });
  await go('Percent off-chain (0 to below 100)', card('share'));
  expect(a.role).toHaveBeenLastCalledWith('split', 'share', '40', undefined);
  await open(role('split').actions[1].title);
  await type('New holder (empty: the admin)', NEW, card('hand'));
  await type('The same again', OTHER, card('hand'));
  await go('The same again', card('hand'));
  expect(a.role).toHaveBeenLastCalledWith('split', 'hand', NEW, OTHER); // the logic says they do not match
});
