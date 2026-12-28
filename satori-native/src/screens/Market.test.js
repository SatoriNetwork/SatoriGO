// The Market page (the site's ui/market.js marketTab), in each state the site has, each control calling the action it
// calls there. Buying a stream is not here (it opens a payment channel from the wallet): a channel already bought keeps
// its row.
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { state } from '../parts/state.js';
import { LIGHT } from '../parts/style.js';
import Market from './Market.js';
import { look, sideBySide } from './testLayout.js';

const PUB = `02${'ab'.repeat(32)}`;
const SHORT = `${PUB.slice(0, 8)}…${PUB.slice(-4)}`;
const PAYOUT = '0x1111111111111111111111111111111111112222';
const actions = () => Object.fromEntries(['sell', 'unsell', 'stop', 'setGrace', 'setPayout', 'takeBack'].map((k) => [k, jest.fn()]));
const market = (o = {}) => ({ selling: [], bought: [], error: null, ...o });
const sub = (o = {}) => ({ uuid: 'u1', stream: 'btc', name: 'BTC price', provider: PUB, predict: true, ...o });
const buyer = (o = {}) => ({ channel: 'c1', pubkey: PUB, paid: '0.5', settled: '0.2', payout: PAYOUT, toWallet: false, grace: 86400, closing: false, ...o });
const sale = (o = {}) => ({ stream: 'btc_pred', price: '0.001', buyers: [], ...o });
const bought = (o = {}) => ({ channel: 'c9', pubkey: PUB, stream: 'eth', name: 'ETH price', price: '0.002', status: 'open', left: '0.1', deposit: '0.2', refundable: '0', grace: 172800, closeAt: null, ...o });
const nostr = (o = {}) => ({ ...state.nostr, subscriptions: [], market: market(), ...o });
beforeEach(() => Object.assign(state, { base: { ...state.base, signer: true }, marketBusy: '', marketError: '', nostr: nostr() }));

const draw = async (a = actions()) => {
  await render(<Market a={a} />);
  return a;
};
const set = (o) => act(async () => { Object.assign(state, o); });
const press = (name) => fireEvent.press(screen.getByRole('button', { name }));
const off = (name) => screen.getByRole('button', { name }).props.accessibilityState.disabled;
const type = (label, value) => fireEvent.changeText(screen.getByLabelText(label), value);
const said = (node = screen.toJSON(), out = []) => {
  if (typeof node === 'string') out.push(node);
  else if (Array.isArray(node)) for (const n of node) said(n, out);
  else for (const child of node?.children ?? []) said(child, out);
  return out.join('');
};
const PRICE = 'Price per value of btc_pred, in SATORI (empty: 0.00001)';

test('what it is, the totals, and nothing to sell yet', async () => {
  await draw();
  expect(screen.getByText('Market')).toBeTruthy();
  expect(screen.getByText('The Satori marketplace allows agents to make instantaneous microtransactions in order to buy and sell data streams.')).toBeTruthy();
  expect(screen.getByTestId('market-totals')).toHaveTextContent('0 SATORI earned0 collected0 selling');
  expect(screen.getByText('Predict a stream on the Streams tab, then sell its predictions here.')).toBeTruthy();
  expect(screen.queryByTestId('market-bought')).toBeNull();
  expect(screen.queryByTestId('market-error')).toBeNull();
  expect(said()).not.toContain('Find streams for sale');
});

test('the error is the action’s, else the last read’s', async () => {
  await draw();
  await set({ nostr: nostr({ market: market({ error: 'The chain did not answer' }) }) });
  expect(screen.getByTestId('market-error')).toHaveTextContent('The chain did not answer', { exact: true });
  await set({ marketError: 'Unlock the wallet first' });
  expect(screen.getByTestId('market-error')).toHaveTextContent('Unlock the wallet first', { exact: true });
});

test('a predicted stream is free: Sell, at the price typed or none', async () => {
  state.nostr = nostr({ subscriptions: [sub(), sub({ uuid: 'u2', stream: 'skip', predict: false })] });
  const a = await draw();
  expect(screen.getByText('Predictions for BTC price')).toBeTruthy();
  expect(screen.getByTestId('sell-state')).toHaveTextContent('Free', { exact: true });
  expect(screen.getAllByTestId('selling-row')).toHaveLength(1);
  expect(screen.queryByText('Predict a stream on the Streams tab, then sell its predictions here.')).toBeNull();
  expect(screen.getByLabelText(PRICE).props.placeholder).toBe('0.00001');
  await press('Sell');
  expect(a.sell).toHaveBeenLastCalledWith('btc_pred', { price: '' });
  await type(PRICE, '0.5');
  await press('Sell');
  expect(a.sell).toHaveBeenLastCalledWith('btc_pred', { price: '0.5' });
  expect(screen.getByLabelText(PRICE).props.value).toBe('');
});

test('a sale that failed keeps what was typed; buttons rest while one runs', async () => {
  state.nostr = nostr({ subscriptions: [sub()] });
  const a = actions();
  a.sell.mockImplementation(async () => { state.marketError = 'No'; });
  await draw(a);
  await type(PRICE, '7');
  await press('Sell');
  expect(screen.getByLabelText(PRICE).props.value).toBe('7');
  await set({ marketBusy: 'sell:btc_pred' });
  expect(screen.getByRole('button', { name: '…' }).props.accessibilityState.disabled).toBe(true);
});

test('selling: its price, no buyers yet, Make free', async () => {
  state.nostr = nostr({ subscriptions: [sub()], market: market({ selling: [sale()] }) });
  const a = await draw();
  expect(screen.getByTestId('sell-state')).not.toHaveTextContent('Free');
  expect(screen.getByText('No buyers yet')).toBeTruthy();
  expect(screen.getByTestId('market-totals')).toHaveTextContent('1 selling', { exact: false });
  await press('Make free');
  expect(a.unsell).toHaveBeenCalledWith('btc_pred');
});

test('a buyer, earnings, and their channel’s payout and grace', async () => {
  state.nostr = nostr({ subscriptions: [sub()], market: market({ selling: [sale({ buyers: [buyer(), buyer({ channel: 'c2', paid: '1', settled: '0', closing: true })] })] }) });
  const a = await draw();
  expect(screen.getByTestId('market-totals')).toHaveTextContent('1.5 SATORI earned0.2 collected', { exact: false });
  expect(screen.getAllByTestId('buyer')).toHaveLength(1);
  expect(screen.getByTestId('buyer-text')).toHaveTextContent('0.5 SATORI paid · into 0x1111…2222', { exact: true });
  expect(said()).toContain(SHORT);
  expect(screen.queryByLabelText('Address its payments go to')).toBeNull();
  await press(/Channel details/);
  expect(off('Set')).toBe(true);
  await type('Address its payments go to', PAYOUT);
  expect(off('Set')).toBe(false);
  await press('Set');
  expect(a.setPayout).toHaveBeenCalledWith('c1', { payout: PAYOUT });
  expect(screen.getByLabelText('Address its payments go to').props.value).toBe('');
  expect(off('Set')).toBe(true);
  expect(screen.getByText('Grace period 1 day')).toBeTruthy();
  expect(screen.getByLabelText('Grace period, in days').props.value).toBe('1');
  await type('Grace period, in days', '');
  expect(off('Set days')).toBe(true);
  await type('Grace period, in days', '3');
  expect(off('Set days')).toBe(false);
  await press('Set days');
  expect(a.setGrace).toHaveBeenCalledWith('c1', { days: '3' });
  expect(screen.getByText(/How long a stopped buyer waits before taking back what is left\./)).toBeTruthy();
  await set({ marketBusy: 'payout:c1' });
  expect(screen.getByRole('button', { name: '…' })).toBeTruthy();
});

test('a channel already bought: Stop while open', async () => {
  state.nostr = nostr({ market: market({ bought: [bought({ refundable: '0.1' })] }) }); // what is unspent: not yet to take back
  const a = await draw();
  expect(screen.getByTestId('market-totals')).toHaveTextContent('1 buying', { exact: false });
  expect(screen.getByTestId('bought-left')).toHaveTextContent('0.1 of 0.2 SATORI left', { exact: true });
  expect(said()).toContain(`${SHORT} · 0.002 SATORI each`);
  await press('Stop');
  expect(a.stop).toHaveBeenCalledWith(PUB, 'eth');
  expect(screen.queryByRole('button', { name: 'Take back' })).toBeNull();
  await press(/Channel details/);
  expect(screen.queryByLabelText('Address its payments go to')).toBeNull();
  await set({ marketBusy: `stop:${PUB}:eth` });
  expect(off('…')).toBe(true);
});

test('a stopped one with something left: Take back, to the wallet or an address', async () => {
  state.nostr = nostr({ market: market({ bought: [bought({ status: 'stopped', refundable: '0.05' })] }) });
  const a = await draw();
  expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
  await press('Take back');
  expect(a.takeBack).toHaveBeenLastCalledWith('c9', { amount: '0.05', to: '' });
  await type('SATORI to take back from eth', '');
  expect(off('Take back')).toBe(true);
  await type('SATORI to take back from eth', '0.01');
  expect(off('Take back')).toBe(false);
  await type('Address to send it to (the wallet if empty)', PAYOUT);
  await press('Take back');
  expect(a.takeBack).toHaveBeenLastCalledWith('c9', { amount: '0.01', to: PAYOUT });
});

test('with no signer, or none read yet, no Set, Set days or Take back is offered, and where they stood it says why', async () => {
  const why = "This can't be done in the app yet.";
  Object.assign(state, { base: { ...state.base, signer: false }, nostr: nostr({ subscriptions: [sub()],
    market: market({ selling: [sale({ buyers: [buyer()] })], bought: [bought({ status: 'stopped', refundable: '0.05' })] }) }) });
  await draw();
  for (const fold of screen.getAllByRole('button', { name: /Channel details/ })) await fireEvent.press(fold);
  const offered = () => ['Set', 'Set days', 'Take back'].map((name) => screen.queryAllByRole('button', { name }).length);
  expect(offered()).toEqual([0, 0, 0]);
  expect(screen.queryByLabelText('Grace period, in days')).toBeNull();
  expect(screen.getAllByText('Grace period 1 day')).toHaveLength(1);
  expect(screen.getAllByText(why)).toHaveLength(3); // the Take back's place, and in each channel's details
  await set({ base: { ...state.base, signer: undefined } });
  expect(offered()).toEqual([0, 0, 0]);
  expect(screen.queryByText(why)).toBeNull();
  await set({ base: { ...state.base, signer: true } });
  expect(offered()).toEqual([1, 2, 1]);
});

test('the keyboard’s Go sends each of the page’s forms; not while its button is off', async () => {
  state.nostr = nostr({ subscriptions: [sub(), sub({ uuid: 'u2', stream: 'sold' })],
    market: market({ selling: [sale({ stream: 'sold_pred', buyers: [buyer()] })], bought: [bought({ status: 'stopped', refundable: '0.05' })] }) });
  const a = await draw();
  const go = (label) => fireEvent(screen.getByLabelText(label), 'submitEditing');
  await set({ marketBusy: 'stop:x' });
  await go(PRICE);
  expect(a.sell).not.toHaveBeenCalled();
  await set({ marketBusy: '' });
  await go(PRICE);
  expect(a.sell).toHaveBeenCalledWith('btc_pred', { price: '' });
  await go('Address to send it to (the wallet if empty)');
  expect(a.takeBack).toHaveBeenCalledWith('c9', { amount: '0.05', to: '' });
  for (const fold of screen.getAllByRole('button', { name: /Channel details/ })) await fireEvent.press(fold);
  await go('Address its payments go to');
  expect(a.setPayout).not.toHaveBeenCalled();
  await type('Address its payments go to', PAYOUT);
  await go('Address its payments go to');
  expect(a.setPayout).toHaveBeenCalledWith('c1', { payout: PAYOUT });
  await fireEvent(screen.getAllByLabelText('Grace period, in days')[0], 'submitEditing');
  expect(a.setGrace).toHaveBeenCalledWith('c1', { days: '1' });
});

test('laid out as on the website: a total’s number larger than its muted label; Make free and Stop on the left; a bought stream on one line', async () => {
  state.nostr = nostr({ subscriptions: [sub()], market: market({ selling: [sale()], bought: [bought()] }) });
  await draw();
  const label = screen.getByText('1 selling');
  const number = within(label).getByText('1');
  expect(look(label).color).toBe(LIGHT.muted);
  expect(look(number).color).toBe(LIGHT.text);
  expect(look(number).fontSize).toBeGreaterThan(look(label).fontSize);
  for (const name of ['Make free', 'Stop']) expect(look(screen.getByRole('button', { name })).alignSelf).toBe('flex-start');
  // its own text: in one run with the price, an Arabic or Hebrew name pulls the price into its own order
  const meta = screen.getByText(`${SHORT} · 0.002 SATORI each`);
  expect(sideBySide(screen.getByText('ETH price'), meta)).toBe(true);
});

test('the price to sell at is a narrow field, as on the website', async () => {
  state.nostr = nostr({ subscriptions: [sub()] });
  await draw();
  let box = screen.getByLabelText(PRICE);
  while (look(box).width === undefined && box.parent) box = box.parent;
  expect(look(box).width).toBe(120);
});

test('a channel’s fields lie as on the website: the words, a narrow field and the button on one line', async () => {
  state.nostr = nostr({ market: market({ bought: [bought()] }) });
  await draw();
  await press(/Channel details/);
  const field = screen.getByLabelText('Grace period, in days');
  const words = screen.getByText(/^Grace period/);
  expect(sideBySide(words, field)).toBe(true);
  expect(sideBySide(field, screen.getByRole('button', { name: 'Set days' }))).toBe(true);
  let box = field;
  while (look(box).width === undefined && box.parent) box = box.parent;
  expect(look(box).width).toBe(120);
});
