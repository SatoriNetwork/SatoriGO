// The Safe page (the site's ui/safe.js, and what its e2e safe spec looks at), for test/fake-satori.js's Safe (3 of 5)
// with the wallet an owner, each control calling the action it calls there.
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { DECLINED } from '../chain/index.js';
import { createChain } from '../chain/index.js';
import { DEFAULTS } from '../chain/config.js';
import { publicKey, evmAddress } from '../keys/keys.js';
import { SAFE_KEYS, safesOf } from '../neuron/safe.js';
import { state } from '../parts/state.js';
import { fakeSatori } from '../../test/fake-satori.js';
import Safe from './Safe.js';

jest.mock('../platform/globals', () => require('../platform/store.js')); // its URL polyfill is Node's own URL here

const V = evmAddress(publicKey(Uint8Array.from({ length: 32 }, () => 0x22)));
const NEW = `0x${'ab'.repeat(20)}`;
const OTHER = `0x${'ac'.repeat(20)}`;
const HASH = `0x${'12'.repeat(32)}`;
const read = async (arrange = () => {}) => {
  const f = fakeSatori();
  f.s.safe.owners.splice(0, 1, V);
  arrange(f.s);
  const { safes } = await safesOf(createChain({ config: DEFAULTS, transport: f.rpc.transport, pollingInterval: 1 }), V);
  return safes.map((x) => ({ ...x, pending: [] }));
};
const waiting = (o) => ({ safeTxHash: HASH, nonce: 0n, confirmations: [{}], description: 'Freeze the transfer hook, for good', signedByMe: false, enough: false, next: true, ...o });

let safes;
beforeAll(async () => { safes = await read(); });

const fresh = () => ({ safes, error: '', did: '', result: '', txs: [], actionError: '', ask: '' });
beforeEach(() => Object.assign(state, { safe: fresh(), safeBusy: '', base: { ...state.base, explorer: '' } }));

const draw = async (read_ = safes) => {
  state.safe.safes = read_;
  const a = Object.fromEntries(['safe', 'safeAsk', 'safeWaiting', 'safeRefresh'].map((k) => [k, jest.fn()]));
  await render(<Safe a={a} />);
  return a;
};
const set = (values) => act(async () => { Object.assign(state.safe, values); });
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
const press = (name, within_ = screen) => fireEvent.press(within_.getByRole('button', { name }));
const type = (label, value, within_ = screen) => fireEvent.changeText(within_.getByLabelText(label), value);
const go = (label, within_ = screen) => fireEvent(within_.getByLabelText(label), 'submitEditing'); // the keyboard's Go
const action = (key, id) => SAFE_KEYS.find((k) => k.id === key).actions.find((x) => x.id === id);
const card = (key, id) => within(byId(`safe-card-${key}-${id}`));
// a card's title is its fold's summary: press it to open the card
const open = async (key, id) => {
  await fireEvent.press(card(key, id).getAllByRole('button', { name: action(key, id).title })[0]);
  return card(key, id);
};

test('the head: the Safe and how many must sign; Refresh, and a read that did not come', async () => {
  const a = await draw();
  inOrder(['Safe', 'Refresh', "This wallet is an owner of the Safe that holds the token's keys. A change here is proposed to the Safe with your signature; it runs once enough owners sign, and any of them executes it. Proposals made here show in Safe's own app (app.safe.global), and the other way round.",
    'Safe', 'Signatures needed', '3 of 5 owners', 'Waiting', 'Nothing is waiting for signatures.', 'Root authority']);
  expect(byId('safe-address')).toHaveTextContent(/^0x[0-9a-fA-F]{4}…[0-9a-fA-F]{4}$/);
  await press('Refresh');
  expect(a.safeRefresh).toHaveBeenCalled();
  expect(all('safe-read-error')).toHaveLength(0);
  await set({ error: 'timeout' });
  expect(byId('safe-read-error')).toHaveTextContent('Could not read the Safe: timeout', { exact: true });
});

test('a key each for what the Safe holds: what it is, its values, then its cards, folded', async () => {
  await draw();
  expect(all(/^safe-key-/).length).toBe(4);
  const held = SAFE_KEYS.filter((k) => safes[0].keys[k.id]);
  expect(held.map((k) => k.id)).toEqual(['root', 'upgrade', 'freeze', 'loader']);
  inOrder(held.flatMap((k) => [k.name, k.intro, ...k.facts(safes[0].keys[k.id]).flat(),
    ...k.actions.filter((x) => !x.show || x.show(safes[0].keys[k.id])).map((x) => x.title)]));
  expect(all('safe-propose')).toHaveLength(0);
});

test('a freeze done, or loading closed: no card for it', async () => {
  await draw(await read((s) => { s.frozen.hook = true; }));
  expect(all('safe-card-freeze-hook')).toHaveLength(0);
  expect(all('safe-card-freeze-controller')).toHaveLength(1);
});

test('the waiting ones: what each does and who signed; Sign for one not signed, Execute when it may run', async () => {
  const a = await draw();
  await set({ safes: [{ ...safes[0], pending: [waiting({ signedByMe: true, enough: true, confirmations: [{}, {}, {}] }),
    waiting({ safeTxHash: OTHER, nonce: 1n, next: false, description: 'Upgrade Hub to 0xabab…abab' })] }] });
  inOrder(['Freeze the transfer hook, for good', 'Transaction 0 · 3 of 3 signed, you too', 'Execute', 'Upgrade Hub to 0xabab…abab', 'Transaction 1 · 1 of 3 signed', 'Sign',
    'Signing is free. Execute sends the transaction from this wallet (it pays the gas) once enough owners signed; they run in order.']);
  expect(page()).not.toContain('Nothing is waiting');
  const rows = all('safe-tx').map((r) => within(r));
  expect(rows[0].queryByRole('button', { name: 'Sign' })).toBeNull();
  expect(rows[1].queryByRole('button', { name: 'Execute' })).toBeNull();
  await press('Execute', rows[0]);
  expect(a.safeWaiting).toHaveBeenLastCalledWith('execute', HASH);
  await press('Sign', rows[1]);
  expect(a.safeWaiting).toHaveBeenLastCalledWith('sign', OTHER);
  await set({ did: 'waiting', actionError: DECLINED });
  expect(within(byId('safe-waiting')).getByTestId('safe-error')).toHaveTextContent(DECLINED, { exact: true });
  await act(async () => { state.safeBusy = `sign:${OTHER}`; });
  expect(screen.getByRole('button', { name: 'Sign' }).props.accessibilityState.disabled).toBe(true);
});

test('the next to run but short of signatures has no Execute', async () => {
  await draw();
  await set({ safes: [{ ...safes[0], pending: [waiting({ next: true, enough: false })] }] });
  expect(screen.queryByRole('button', { name: 'Execute' })).toBeNull();
});

test('an authority appointed: typed twice', async () => {
  const a = await draw();
  const c = await open('root', 'upgrade');
  expect(c.getByTestId('safe-now-upgrade')).toHaveTextContent(action('root', 'upgrade').now(safes[0].keys.root), { exact: true });
  expect(c.getByLabelText('New upgrade authority (empty: no one)').props.placeholder).toBe('New upgrade authority (empty: no one)');
  await type('New upgrade authority (empty: no one)', NEW, c);
  await type('The same again', OTHER, c);
  await press('Propose', c);
  expect(a.safe).toHaveBeenLastCalledWith('root', 'upgrade', NEW, OTHER);
});

test('an upgrade: the contract picked goes before the address, both times', async () => {
  const a = await draw();
  const c = await open('upgrade', 'upgrade');
  expect(c.getByRole('button', { name: 'Rewards' }).props.accessibilityState.selected).toBe(true);
  await press('Propose', c);
  expect(a.safe).toHaveBeenLastCalledWith('upgrade', 'upgrade', 'rewards', 'rewards ');
  await press('Hub', c);
  await type('New implementation (0x…)', NEW, c);
  await type('The same again', NEW, c);
  await press('Propose', c);
  expect(a.safe).toHaveBeenLastCalledWith('upgrade', 'upgrade', `hub ${NEW}`, `hub ${NEW}`);
});

test('a card that asks first: its button, then the question, Propose or Cancel', async () => {
  const a = await draw();
  const c = await open('upgrade', 'renounce');
  expect(c.queryByTestId('safe-propose')).toBeNull();
  await fireEvent.press(c.getByTestId('safe-ask'));
  expect(a.safeAsk).toHaveBeenLastCalledWith('upgrade:renounce');
  await set({ ask: 'upgrade:renounce' });
  expect(card('upgrade', 'renounce').getByText('Give up upgrades for this contract for good? Its code can never change again. The other owners sign it too before it runs.')).toBeTruthy();
  expect(card('upgrade', 'renounce').queryByTestId('safe-ask')).toBeNull();
  expect(card('upgrade', 'renounce').queryByLabelText('Contract')).toBeNull(); // the contract is picked, not typed
  await press('Voting', card('upgrade', 'renounce'));
  await press('Propose', card('upgrade', 'renounce'));
  expect(a.safe).toHaveBeenLastCalledWith('upgrade', 'renounce', 'voting', undefined);
  await press('Cancel', card('upgrade', 'renounce'));
  expect(a.safeAsk).toHaveBeenLastCalledWith('');
});

test('one with nothing to type, and an airdrop batch a line a row', async () => {
  const a = await draw();
  await set({ ask: 'freeze:hook' });
  await open('freeze', 'hook');
  await press('Propose', card('freeze', 'hook'));
  expect(a.safe).toHaveBeenLastCalledWith('freeze', 'hook', '', undefined);
  const load = await open('loader', 'load');
  const field = load.getByLabelText('One row a line: address, SATORI');
  expect(field.props.multiline).toBe(true);
  await fireEvent.changeText(field, `${NEW}, 5\n${OTHER}, 6`);
  await press('Propose', load);
  expect(a.safe).toHaveBeenLastCalledWith('loader', 'load', `${NEW}, 5\n${OTHER}, 6`, undefined);
});

test('what a proposal did shows in its own card; busy, nothing is proposed', async () => {
  await draw();
  await open('root', 'offer');
  await set({ did: 'root:offer', result: "Proposed as the Safe's transaction 0, with your signature. It waits for the other owners, under Waiting." });
  expect(card('root', 'offer').getByTestId('safe-result')).toHaveTextContent(/^Proposed as the Safe's transaction 0/);
  expect(all('safe-result')).toHaveLength(1);
  await set({ result: '', actionError: DECLINED });
  expect(card('root', 'offer').getByTestId('safe-error')).toHaveTextContent(DECLINED, { exact: true });
  await act(async () => { state.safeBusy = 'root:offer'; });
  expect(card('root', 'offer').getByRole('button', { name: 'Propose' }).props.accessibilityState.disabled).toBe(true);
});

test('the keyboard’s Go proposes what is typed as Propose does, not while busy; in an airdrop batch it is a new line', async () => {
  const a = await draw();
  await open('root', 'offer');
  const label = 'Offer it to (empty: cancel an offer)';
  await type(label, NEW, card('root', 'offer'));
  await type('The same again', NEW, card('root', 'offer'));
  await act(async () => { state.safeBusy = 'root:offer'; });
  await go('The same again', card('root', 'offer'));
  expect(a.safe).not.toHaveBeenCalled();
  await act(async () => { state.safeBusy = ''; });
  await go('The same again', card('root', 'offer'));
  expect(a.safe).toHaveBeenLastCalledWith('root', 'offer', NEW, NEW);
  a.safe.mockClear();
  await go(label, card('root', 'offer'));
  expect(a.safe).toHaveBeenLastCalledWith('root', 'offer', NEW, NEW);
  const load = await open('loader', 'load');
  expect(load.getByLabelText('One row a line: address, SATORI').props.onSubmitEditing).toBeUndefined();
});
