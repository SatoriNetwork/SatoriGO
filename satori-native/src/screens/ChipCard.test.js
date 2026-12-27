// Home's chip cards (the site's ui/contract.js): the Satori Service, the Satori contract and the Satori Network, each its
// picture, its words and its checks with their fixes.
jest.mock('../central/index.js', () => ({ SERVICE_STAKE: 250 }), { virtual: true });
jest.mock('../neuron/base.js', () => ({ NEED_ALIAS_GAS: 'Before you can stake with this app, you must preload some gas.' }), { virtual: true });
jest.mock('../neuron/play.js', () => require('../parts/testStandIns.js').play, { virtual: true });

import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { state } from '../parts/state.js';
import { LIGHT } from '../parts/style.js';
import { ChipCard } from './ChipCard.js';

const atStart = Object.fromEntries(['chipOpen', 'central', 'nostr', 'base', 'contractQr', 'copied', 'baseBusy', 'baseDid', 'baseError', 'screen']
  .map((k) => [k, JSON.stringify(state[k])]));
afterEach(() => act(async () => { for (const [k, v] of Object.entries(atStart)) state[k] = JSON.parse(v); }));

const set = (values) => act(async () => { Object.assign(state, values); });
const actions = () => ({ pollNow: jest.fn(), setServicePaused: jest.fn(), go: jest.fn(), setPlay: jest.fn(), walletAction: jest.fn(), copy: jest.fn(), toggleContractQr: jest.fn() });
const show = async (values) => {
  const a = actions();
  Object.assign(state, { screen: 'home', ...values });
  await render(<ChipCard a={a} />);
  return a;
};
const press = (name) => fireEvent.press(screen.getByRole('button', { name }));
const arrowOn = (key) => StyleSheet.flatten(screen.getByTestId(`${key}-arrow-line`).props.style).backgroundColor === LIGHT.sky;
const ids = () => screen.getByTestId('chip-checks').children.map((c) => c.props.testID);

const nowS = () => Date.now() / 1000;
const central = (more) => ({ registration: { ok: true }, lastSubmit: { at: nowS() - 120, successful: 3 }, paused: false, polling: false, ...more });

test('no chip open: nothing', async () => {
  await show({ chipOpen: '' });
  expect(screen.toJSON()).toBeNull();
});

test('the Service: from this app, sent today, what it is for, its checks and the pause', async () => {
  const a = await show({ chipOpen: 'network', central: central() });
  expect(screen.getByTestId('network-card')).toBeTruthy();
  for (const words of ['This app', 'Sent today', 'Satori Service']) expect(screen.getByText(words)).toBeTruthy();
  expect(arrowOn('network')).toBe(true);
  expect(screen.getByText("The app reads each data stream's latest values from the network, predicts the next ones with its own models, and sends the predictions back. Doing so costs no gas: those predictions are scored off-chain, and a wallet holding 250 SATORI or more on Base is rewarded on-chain for them. With less, stake with a pool (Service › Pool) to share its rewards.")).toBeTruthy();
  expect(ids()).toEqual(['chip-check-register', 'chip-check-sent']);
  expect(screen.getByText('Sent 3 predictions 2 min ago.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Poll now' })).toBeNull();
  await press('Pause predictions to the Satori Service');
  expect(a.setServicePaused).toHaveBeenCalledWith(true);
});

test('the Service paused: the arrow says so, and the button resumes', async () => {
  const a = await show({ chipOpen: 'network', central: central({ paused: true }) });
  expect(screen.getByText('Paused')).toBeTruthy();
  expect(arrowOn('network')).toBe(false);
  await press('Resume predictions to the Satori Service');
  expect(a.setServicePaused).toHaveBeenCalledWith(false);
});

test('the Service with a failed send: Poll now, and Polling while it runs', async () => {
  const a = await show({ chipOpen: 'network', central: central({ lastSubmit: { at: nowS(), successful: 0, error: 'timeout' } }) });
  expect(screen.getByText('Nothing sent lately')).toBeTruthy();
  expect(screen.getByText('The last send failed: timeout.')).toBeTruthy();
  await press('Poll now');
  expect(a.pollNow).toHaveBeenCalledTimes(1);
  await set({ central: central({ lastSubmit: { at: nowS(), successful: 0, error: 'timeout' }, polling: true }) });
  expect(screen.getByRole('button', { name: 'Polling…', disabled: true })).toBeTruthy();
});

const relay = (s) => ({ url: 'wss://r', state: s });
const nostr = (more) => ({ relays: [relay('open'), relay('closed')], watching: { streams: 4 }, subscriptions: [], ...more });

test('the Network: connected, its words, its checks, and the way to Streams', async () => {
  const a = await show({ chipOpen: 'relays', nostr: nostr() });
  for (const words of ['Connected', 'Satori Network', 'Connected to 1 of 2 relays.', "The Satori Network carries prediction streams from anyone. This app watches them and scores each one against no change, and it publishes its own predictions for the streams you subscribe to. It's free."]) expect(screen.getByText(words)).toBeTruthy();
  expect(arrowOn('relays')).toBe(true);
  expect(ids()).toEqual(['chip-check-connected', 'chip-check-watching', 'chip-check-own', 'chip-check-publishing']);
  await press('Streams');
  expect(a.go).toHaveBeenCalledWith('streams');
});

test('the Network with no relay: not connected', async () => {
  await show({ chipOpen: 'relays', nostr: nostr({ relays: [relay('closed')] }) });
  expect(screen.getByText('Not connected')).toBeTruthy();
  expect(arrowOn('relays')).toBe(false);
});

const base = (more) => ({
  config: {}, play: 'auto', round: 7,
  alias: { address: '0xA11A500000000000000000000000000000000001', noGas: false, lowEth: false, batchesLeft: 12 },
  wallet: { address: '0xB0B0000000000000000000000000000000000002', satori: 5, staked: 'alias' },
  lastBatch: null, ...more,
});

test('the contract, automatic: its picture, words, mode and checks', async () => {
  const a = await show({ chipOpen: 'contract', base: base() });
  for (const words of ['This app', 'Not yet today', 'Satori contract', 'Each day, predictions are sent directly to the Satori smart contract on Base. They are automatically scored on-chain and earn SATORI.']) expect(screen.getByText(words)).toBeTruthy();
  expect(arrowOn('contract')).toBe(false);
  expect(screen.getByRole('button', { name: 'Automatic', selected: true })).toBeTruthy();
  expect(ids()).toEqual(['chip-check-satori', 'chip-check-stake', 'chip-check-gas', 'chip-check-today']);
  await press('By hand');
  expect(a.setPlay).toHaveBeenCalledWith('manual');
});

test('predicted this round', async () => {
  await show({ chipOpen: 'contract', base: base({ lastBatch: { round: 7 } }) });
  expect(screen.getByText('Predicted today')).toBeTruthy();
  expect(arrowOn('contract')).toBe(true);
});

test('before the chain is read: no mode can be chosen and no checks', async () => {
  await show({ chipOpen: 'contract', base: base({ play: null, config: null }) });
  expect(screen.getByRole('button', { name: 'Automatic', disabled: true })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'By hand', disabled: true })).toBeTruthy();
  expect(ids()).toEqual([]);
});

test('not staked: Stake with this app, Staking while it runs, and why it could not', async () => {
  const unstaked = base({ wallet: { address: '0xB0B', satori: 5, staked: null } });
  const a = await show({ chipOpen: 'contract', base: unstaked });
  await press('Stake with this app');
  expect(a.walletAction).toHaveBeenCalledWith('contract', 'baseDelegate');
  await set({ baseBusy: 'stake' });
  expect(screen.getByRole('button', { name: 'Staking…', disabled: true })).toBeTruthy();
  await set({ baseBusy: '', baseDid: 'stake', baseError: 'Unlock the wallet first' });
  expect(screen.getByRole('alert')).toHaveTextContent('Unlock the wallet first');
  await set({ baseDid: 'claim' });
  expect(screen.queryByRole('alert')).toBeNull();
});

test('out of gas: the address to send to, Copy, and its QR code', async () => {
  const b = base({ alias: { address: '0xA11A500000000000000000000000000000000001', noGas: true } });
  const address = b.alias.address;
  const a = await show({ chipOpen: 'contract', base: b });
  expect(screen.getByText("Send a little Base ETH (on Base, not Ethereum) to this app's address:")).toBeTruthy();
  expect(screen.getByTestId('contract-fund-address')).toHaveTextContent(address);
  await press('Copy');
  expect(a.copy).toHaveBeenCalledWith('contract-fund', address);
  await set({ copied: 'contract-fund' });
  expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy();
  expect(screen.queryByRole('image', { name: `QR code of ${address}` })).toBeNull();
  await press('QR code');
  expect(a.toggleContractQr).toHaveBeenCalledWith(address);
  await set({ contractQr: address });
  expect(screen.getByRole('image', { name: `QR code of ${address}` })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Hide QR code' })).toBeTruthy();
});

test('by hand: from you, the wallet to fund, and the Game', async () => {
  const b = base({ play: 'manual', wallet: { address: '0xB0B0000000000000000000000000000000000002', satori: 5, staked: null, lowEth: true } });
  const a = await show({ chipOpen: 'contract', base: b });
  expect(screen.getByText('You, by hand')).toBeTruthy();
  expect(screen.getByText('Send a little Base ETH (on Base, not Ethereum) to your wallet:')).toBeTruthy();
  await press('Game');
  expect(a.go).toHaveBeenCalledWith('game');
});

test('another chip switches the card', async () => {
  await show({ chipOpen: 'network', central: central(), nostr: nostr() });
  await set({ chipOpen: 'relays' });
  expect(screen.queryByTestId('network-card')).toBeNull();
  expect(screen.getByTestId('relays-card')).toBeTruthy();
});
