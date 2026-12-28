// The Dev Fee page (the site's ui/devfee.js and ui/devfeetree.js, and what its e2e devfee spec looks at), for
// test/fake-satori.js's splitters (A 60 % C, 40 % B; C and B 50/50), each control calling the action it calls there.
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { DECLINED } from '../chain/index.js';
import { createChain } from '../chain/index.js';
import { DEFAULTS } from '../chain/config.js';
import { devFeeOf } from '../neuron/devfee.js';
import { publicKey, evmAddress } from '../keys/keys.js';
import { state } from '../parts/state.js';
import { LIGHT } from '../parts/style.js';
import { fakeSatori, E18, SPLIT_A, SPLIT_B, SPLIT_C } from '../../test/fake-satori.js';
import DevFee from './DevFee.js';

jest.mock('../platform/globals', () => require('../platform/store.js')); // its URL polyfill is Node's own URL here

const V = evmAddress(publicKey(Uint8Array.from({ length: 32 }, () => 0x22))).toLowerCase();
const NEW = `0x${'ab'.repeat(20)}`;
const read = async (arrange) => {
  const f = fakeSatori();
  arrange(f.s);
  return devFeeOf(createChain({ config: DEFAULTS, transport: f.rpc.transport, pollingInterval: 1 }), V);
};

// a payee of C: 100 SATORI in A (C's 60 % -> 30 for the wallet) and 10 in C (5 for it)
const asPayee = (s) => {
  s.splitters[SPLIT_C].slots[0].payee = V;
  s.balance[SPLIT_A] = 100n * E18;
  s.balance[SPLIT_C] = 10n * E18;
};
const asPayeeAndAuthority = (s) => { asPayee(s); s.splitters[SPLIT_B].authority = V; };
let payee;
let authority;
beforeAll(async () => {
  payee = await read(asPayee);
  authority = await read(asPayeeAndAuthority);
});

const fresh = () => ({ shown: true, tree: null, error: '', did: '', result: '', txs: [], actionError: '', proposal: null });
beforeEach(() => Object.assign(state, { devFee: fresh(), devFeeBusy: '', devFeeGiveUp: '', base: { ...state.base, explorer: '' } }));

const actions = () => Object.fromEntries(['devFee', 'devFeeCheck', 'devFeeRefresh'].map((k) => [k, jest.fn()]));
const draw = async (tree = payee) => {
  state.devFee.tree = tree;
  const a = actions();
  await render(<DevFee a={a} />);
  return a;
};
const set = (values) => act(async () => { Object.assign(state.devFee, values); });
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
const off = (name, within_ = screen) => within_.getByRole('button', { name }).props.accessibilityState.disabled;
const type = (label, value, within_ = screen) => fireEvent.changeText(within_.getByLabelText(label), value);
const go = (label, within_ = screen) => fireEvent(within_.getByLabelText(label), 'submitEditing'); // the keyboard's Go
const slot = () => within(byId('devfee-slot'));

test('the head, then the tree not read yet; Refresh, and a read that did not come', async () => {
  const a = await draw(null);
  inOrder(['Dev Fee', 'Refresh', "A share of every round goes to the dev fee's splitters, set in the Satori token for good. Each slot's share in them never changes, and nothing arrives on its own: it waits in its splitter until it is claimed.", 'Reading the splitters…']);
  expect(all('devfee-read-error')).toHaveLength(0);
  expect(all('devfee-tree')).toHaveLength(0);
  await press('Refresh');
  expect(a.devFeeRefresh).toHaveBeenCalled();
  await set({ error: 'timeout' });
  expect(byId('devfee-read-error')).toHaveTextContent('The chain did not answer: timeout', { exact: true });
  await act(async () => { state.devFeeBusy = `claim:${SPLIT_C}`; });
  expect(screen.getByRole('button', { name: 'Refresh' }).props.accessibilityState.disabled).toBe(true);
});

test('a payee: how it splits, then its share, the redirect of its branch, and nothing of an authority', async () => {
  await draw();
  expect(page()).not.toContain('Reading the splitters…');
  inOrder(['How it splits', "Each splitter's share on its line; under each address, the SATORI it has not claimed yet. You are in green.",
    'Your share', 'Splitter', 'Splitter 0x52b7…d2ed', 'Share', '50% of this splitter · 30% of the whole dev fee', 'Claimable', '35 SATORI', 'Claim',
    '30 SATORI of it is still in the top splitter: Claim moves it down to yours first (two transactions).',
    'Your share is fixed for good. It waits in the splitter until it is claimed, and it is always paid to you, whoever claims it.',
    'Who can trigger your payout', 'Move your slot to another address', 'Redirect Splitter 0x52b7…d2ed']);
  expect(all('devfee-tree-box')).toHaveLength(2);
  expect(all('devfee-tree-member')).toHaveLength(2);
  expect(said(all('devfee-tree-member')[0])).toBe('You35 SATORI');
  expect(all('devfee-tree-word').map((w) => said(w))).toEqual(['vote', 'move']);
  expect(all('devfee-tree-pct').map((w) => said(w))).toEqual(['60%', '50%', '50%']);
  expect(within(byId('devfee-tree-legend')).getByText(/Move your slot: hand your 50% of Splitter 0x52b7…d2ed/)).toBeTruthy();
  expect(all('devfee-authority')).toHaveLength(0);
});

test('the picture: its lines drawn once it has a width, the wallet’s two in their own colour, hidden from a screen reader', async () => {
  await draw();
  await fireEvent(byId('devfee-tree-picture'), 'layout', { nativeEvent: { layout: { width: 320, height: 0 } } });
  const hidden = { includeHiddenElements: true };
  expect(screen.queryAllByTestId('devfee-line', hidden).length).toBeGreaterThan(0);
  expect(screen.queryAllByTestId('devfee-line-mine', hidden).length).toBeGreaterThan(0);
  expect(screen.queryByTestId('devfee-line')).toBeNull();
});

test('Claim asks by the card; its refusal shows there, the logic’s own; nothing to claim, no button', async () => {
  const a = await draw();
  await press('Claim', slot());
  expect(a.devFee).toHaveBeenLastCalledWith(`devfee-slot-${SPLIT_C}`, 'claim', payee.mine[0].node);
  await set({ did: `devfee-slot-${SPLIT_C}`, actionError: DECLINED });
  expect(slot().getByTestId('devfee-error')).toHaveTextContent(DECLINED, { exact: true });
  expect(all('devfee-error')).toHaveLength(1);
  await set({ actionError: '', result: 'Claimed 35 SATORI.', txs: [{ hash: `0x${'12'.repeat(32)}`, label: 'Claimed' }] });
  expect(slot().getByTestId('devfee-result')).toHaveTextContent('Claimed 35 SATORI.', { exact: true });
  expect(slot().getByText(/^Claimed 0x1212…1212$/)).toBeTruthy();
  await act(async () => { state.devFeeBusy = `claim:${payee.mine[0].node}`; });
  expect(screen.getByRole('button', { name: 'Claiming…' }).props.accessibilityState.disabled).toBe(true);
  await act(async () => { state.devFeeBusy = ''; });
  await set({ tree: await read((s) => { s.splitters[SPLIT_C].slots[0].payee = V; }) });
  expect(slot().getByTestId('devfee-claimable')).toHaveTextContent('0 SATORI', { exact: true });
  expect(screen.queryByRole('button', { name: 'Claim' })).toBeNull();
  expect(all('devfee-waiting')).toHaveLength(0);
});

test('who can trigger the payout: an address saved, or empty for anyone; once named, the fold says who', async () => {
  const a = await draw();
  await press('Who can trigger your payout');
  expect(screen.getByText('By default anyone can, which is harmless: the SATORI always goes to you. Naming an address means only it (and you) can. You can change it any time; moving your slot clears it.')).toBeTruthy();
  await press('Save');
  expect(a.devFee).toHaveBeenLastCalledWith(`devfee-slot-${SPLIT_C}`, 'trigger', payee.mine[0].node, '');
  await type('The address allowed to trigger it (empty: anyone)', NEW);
  expect(screen.getByLabelText('The address allowed to trigger it (empty: anyone)').props.placeholder).toBe('0x… (empty: anyone)');
  await press('Save');
  expect(a.devFee).toHaveBeenLastCalledWith(`devfee-slot-${SPLIT_C}`, 'trigger', payee.mine[0].node, NEW);
  await set({ tree: await read((s) => { asPayee(s); s.splitters[SPLIT_C].trigger[0] = NEW; }) });
  expect(screen.getByRole('button', { name: /Only 0x[abAB]{4}…[abAB]{4} can trigger your payout/ })).toBeTruthy();
});

test('Move your slot: both fields before anything is asked', async () => {
  const a = await draw();
  await press('Move your slot to another address');
  inOrder(["This can't be undone from this wallet.", 'The new address takes the slot and every payment from now on, and only it can move the slot again. What you already claimed stays yours.', 'Move my slot']);
  const move = within(byId('devfee-move'));
  expect(move.getByLabelText('New address').props.placeholder).toBe('New address: 0x…');
  expect(move.getByLabelText('The same address again').props.placeholder).toBe('The same address again');
  await type('New address', NEW, move);
  expect(off('Move my slot', move)).toBe(true);
  await type('The same address again', NEW, move);
  expect(off('Move my slot', move)).toBe(false);
  await press('Move my slot', move);
  expect(a.devFee).toHaveBeenLastCalledWith(`devfee-slot-${SPLIT_C}`, 'moveSlot', payee.mine[0].node, NEW, NEW);
});

test('Redirect: check an address, the tally, agree or take back, and carry it out once enough agreed', async () => {
  const a = await draw();
  const branch = payee.mine[0].node;
  const card = `devfee-redirect-${SPLIT_C}`;
  await press(/^Redirect Splitter 0x52b7…d2ed/);
  inOrder(["This moves everyone's income, not just yours.", 'Every future payment the top splitter makes to this one goes to the new address instead. What is already in this splitter stays claimable, at the same shares.',
    "It needs 90% of this splitter's shares to agree. Then anyone can carry it out.", 'Check']);
  expect(all('devfee-tally')).toHaveLength(0);
  expect(off('Check')).toBe(true);
  expect(screen.getByLabelText('Redirect it to').props.placeholder).toBe('Redirect it to: 0x…');
  await type('Redirect it to', NEW);
  expect(off('Check')).toBe(false);
  await press('Check');
  expect(a.devFeeCheck).toHaveBeenLastCalledWith(branch, NEW);
  const proposal = { splitter: branch, to: NEW, agreedBps: 0n, thresholdBps: 9000n, cleared: false, iAgreed: false };
  await set({ proposal });
  expect(byId('devfee-tally')).toHaveTextContent(/0% agree of 90% needed\. Not enough yet\. You have not agreed\./);
  expect(all('devfee-redirect-do')).toHaveLength(0);
  await press('Agree to this');
  expect(a.devFee).toHaveBeenLastCalledWith(card, 'vote', branch, NEW);
  await set({ proposal: { ...proposal, agreedBps: 5000n, iAgreed: true } });
  expect(byId('devfee-tally')).toHaveTextContent(/50% agree of 90% needed\. Not enough yet\. You have agreed\./);
  await press('Take back my agreement');
  expect(a.devFee).toHaveBeenLastCalledWith(card, 'unvote', branch, NEW);
  await set({ proposal: { ...proposal, agreedBps: 10000n, iAgreed: true, cleared: true } });
  expect(byId('devfee-tally')).toHaveTextContent(/100% agree of 90% needed\. Enough: anyone can carry it out now\./);
  const out = within(byId('devfee-redirect-do'));
  expect(off('Redirect it', out)).toBe(true);
  await type('Carry it out to', NEW, out);
  await type('The same address again', NEW, out);
  await press('Redirect it', out);
  expect(a.devFee).toHaveBeenLastCalledWith(card, 'redirect', branch, NEW, NEW);
  await set({ proposal: { splitter: branch, error: 'That is not a valid address.' } });
  expect(byId('devfee-tally')).toHaveTextContent('That is not a valid address.', { exact: true });
  expect(screen.queryByRole('button', { name: 'Agree to this' })).toBeNull();
  await set({ proposal: { ...proposal, splitter: SPLIT_B } });
  expect(all('devfee-tally')).toHaveLength(0);
});

test('an authority: redirect alone, offer, and give up, which asks first', async () => {
  const a = await draw(authority);
  const node = authority.nodes.find((n) => n.isAuthority).address;
  const card = `devfee-authority-${SPLIT_B}`;
  const own = () => within(byId('devfee-authority'));
  inOrder(['Authority of Splitter 0xc082…F5f7', "The authority can redirect this splitter on its own: every future payment the top splitter makes to it goes elsewhere. That is its only power: it can't change anyone's share or claim anyone's SATORI.",
    'Redirect it alone', 'Offer it to another address', 'Give it up', "For good: then only its payees' agreement can redirect it.", 'Give up the authority']);
  expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
  const alone = within(byId('devfee-authority-redirect'));
  expect(off('Redirect it', alone)).toBe(true);
  await type('New address', NEW, alone);
  await type('The same address again', NEW, alone);
  await press('Redirect it', alone);
  expect(a.devFee).toHaveBeenLastCalledWith(card, 'redirect', node, NEW, NEW);
  const offer = within(byId('devfee-offer'));
  expect(off('Offer', offer)).toBe(true);
  await type('Offer it to', NEW, offer);
  await type('The same address again', `0x${'ac'.repeat(20)}`, offer);
  await press('Offer', offer);
  expect(a.devFee).toHaveBeenLastCalledWith(card, 'offer', node, NEW, `0x${'ac'.repeat(20)}`);
  await set({ did: card, actionError: 'The two addresses do not match.' });
  expect(own().getByTestId('devfee-error')).toHaveTextContent('The two addresses do not match.', { exact: true });
  await press('Give up the authority');
  expect(state.devFeeGiveUp).toBe(node);
  expect(screen.getByText("Give up this splitter's authority for good? No one can take it again.")).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Give up the authority' })).toBeNull();
  await press('Cancel');
  expect(state.devFeeGiveUp).toBe('');
  await press('Give up the authority');
  await press('Give it up');
  expect(state.devFeeGiveUp).toBe('');
  expect(a.devFee).toHaveBeenLastCalledWith(card, 'giveUp', node);
});

test('an authority offered to the wallet is accepted; one already offered on says to whom', async () => {
  const a = await draw(await read((s) => { s.splitters[SPLIT_B].authority = `0x${'cd'.repeat(20)}`; s.splitters[SPLIT_B].pending = V; }));
  expect(screen.getByText(/^0x[cdCD]{4}…[cdCD]{4} offered this wallet the authority\. It moves when you accept\.$/)).toBeTruthy();
  expect(screen.queryByText('Redirect it alone')).toBeNull();
  await press('Accept');
  expect(a.devFee).toHaveBeenLastCalledWith(`devfee-authority-${SPLIT_B}`, 'accept', expect.stringMatching(/^0xc082/i));
  await set({ tree: await read((s) => { s.splitters[SPLIT_B].authority = V; s.splitters[SPLIT_B].pending = NEW; }) });
  expect(screen.getByText(/^Offered to 0x[abAB]{4}…[abAB]{4}; a new offer replaces it\.$/)).toBeTruthy();
});

test('the splitters of the fixture, as the site’s: the top is A', () => expect(payee.top.toLowerCase()).toBe(SPLIT_A));

test('the keyboard’s Go sends a form as its button does: not while busy, nor before an address is typed twice', async () => {
  const a = await draw();
  const branch = payee.mine[0].node;
  await press('Who can trigger your payout');
  await act(async () => { state.devFeeBusy = 'claim'; });
  await go('The address allowed to trigger it (empty: anyone)');
  expect(a.devFee).not.toHaveBeenCalled();
  await act(async () => { state.devFeeBusy = ''; });
  await go('The address allowed to trigger it (empty: anyone)');
  expect(a.devFee).toHaveBeenLastCalledWith(`devfee-slot-${SPLIT_C}`, 'trigger', branch, '');
  await press(/^Redirect Splitter 0x52b7…d2ed/);
  await go('Redirect it to');
  expect(a.devFeeCheck).not.toHaveBeenCalled();
  await type('Redirect it to', NEW);
  await go('Redirect it to');
  expect(a.devFeeCheck).toHaveBeenLastCalledWith(branch, NEW);
  await press('Move your slot to another address');
  const move = within(byId('devfee-move'));
  a.devFee.mockClear();
  await type('New address', NEW, move);
  await go('New address', move);
  expect(a.devFee).not.toHaveBeenCalled();
  await type('The same address again', NEW, move);
  await act(async () => { state.devFeeBusy = 'claim'; });
  await go('The same address again', move);
  expect(a.devFee).not.toHaveBeenCalled();
  await act(async () => { state.devFeeBusy = ''; });
  await go('The same address again', move);
  expect(a.devFee).toHaveBeenLastCalledWith(`devfee-slot-${SPLIT_C}`, 'moveSlot', branch, NEW, NEW);
});

test('the picture’s splitters are filled as the site’s: the others blue, this wallet’s to speak for green', async () => {
  await draw(authority);
  const looks = all('devfee-tree-box').map((n) => StyleSheet.flatten(n.props.style)).map((s) => [s.backgroundColor, s.borderColor]);
  expect(looks).toContainEqual([LIGHT.accentSoft, LIGHT.accent]);
  expect(looks).toContainEqual([LIGHT.okSoft, LIGHT.ok]);
});

test('an address and the same again are parted by the form’s gap alone', async () => {
  await draw(authority);
  for (const input of screen.getAllByLabelText('The same address again')) {
    expect(StyleSheet.flatten(input.parent.props.style).marginTop).toBe(0);
  }
});
