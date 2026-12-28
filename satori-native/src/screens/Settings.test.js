// The Settings page (the site's ui/settings.js settingsTab), in each state the site has, each control calling the action
// it calls there. No Appearance: the section wears the wallet's theme.
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Linking, StyleSheet } from 'react-native';
import { BLOCKED_NOTE } from '../parts/format.js';
import { state } from '../parts/state.js';
import { LIGHT } from '../parts/style.js';
import { ScrollContext } from '../shell/frame.js';
import Settings from './Settings.js';
import { look, sideBySide } from './testLayout.js';

const WALLET = '0x1111111111111111111111111111111111111111';
const PUB = 'ab'.repeat(32);
const actions = () => Object.fromEntries(['setDaily', 'copy', 'saveRelays', 'saveBase'].map((k) => [k, jest.fn()]));
const nostr = (o = {}) => ({ ...state.nostr, pubkey: PUB, npub: 'npub1x', relays: [], userRelays: [], centralWrite: false, ...o });
const base = (o = {}) => ({ ...state.base, rpcSetting: '', maxFeeSetting: null, ...o });
const clean = () => ({ tab: 'settings', section: '', wallet: WALLET, copied: '', storage: null, version: '', daily: null, keysFrom: 'wallet', relaysError: '', baseRpcError: '',
  wallets: { active: 1, wallets: [{ id: 1, address: WALLET, name: 'Main', active: true }] }, nostr: nostr(), base: base() });
beforeEach(() => Object.assign(state, clean()));

const draw = async (a = actions()) => {
  await render(<Settings a={a} />);
  return a;
};
const set = (o) => act(async () => { Object.assign(state, o); });
const byId = (id) => screen.getByTestId(id);
const press = (name) => fireEvent.press(screen.getByRole('button', { name }));
const type = (label, value) => fireEvent.changeText(screen.getByLabelText(label), value);
const value = (label) => screen.getByLabelText(label).props.value;
const said = (node = screen.toJSON(), out = []) => {
  if (typeof node === 'string') out.push(node);
  else if (Array.isArray(node)) for (const n of node) said(n, out);
  else for (const child of node?.children ?? []) said(child, out);
  return out.join('');
};
const RELAYS = 'Your relays (Nostr; one per line, ws:// or wss://)';
const WRITE = "Publish to the Satori Service's relays";
const advanced = () => press(/Advanced/);

test('its cards in the site’s order, with no Appearance', async () => {
  await draw();
  const all = said();
  const at = ['This device', 'Backup', 'Keys', 'Help', 'Advanced'].map((w) => all.indexOf(w));
  expect(at).not.toContain(-1);
  expect([...at].sort((x, y) => x - y)).toEqual(at);
  expect(all).not.toContain('Appearance');
  expect(screen.queryByRole('button', { name: 'Dark' })).toBeNull();
});

test('this device: how it runs, the daily row, and what is known of storage and version', async () => {
  const a = await draw();
  expect(byId('runs-while-open')).toHaveTextContent("Satori predicts on its own while it's open, and once a day with the app closed.", { exact: true });
  expect(byId('daily')).toBeTruthy();
  expect(screen.queryByTestId('storage')).toBeNull();
  expect(screen.queryByTestId('version')).toBeNull();
  await set({ daily: { on: true, minute: 545, time: '09:05', due: false, next: 0, running: false, last: null }, version: 'android-1.2', storage: { persisted: true } });
  expect(byId('version')).toHaveTextContent('Version android-1.2', { exact: true });
  expect(byId('storage')).toHaveTextContent('Storage: kept', { exact: true });
  await fireEvent.press(byId('daily-off'));
  expect(a.setDaily).toHaveBeenCalledWith(false);
});

test('backup: it is the wallet’s, said so as to be true of every account, and no key is shown', async () => {
  await draw();
  // an account made from a private key has no words, and no sentence here says it has
  expect(screen.getByText("Back up the wallet in the wallet's Settings: its recovery phrase or private key.")).toBeTruthy();
  expect(said()).not.toMatch(/24 words|[Ww]allet words|wallet's words/);
  expect(byId('keys-note')).toHaveTextContent('The alias and the Nostr key are derived from your wallet: no need to back them up.', { exact: true });
  expect(screen.queryByRole('button', { name: /key/i })).toBeNull();
});

test('keys: the wallet’s address and name, the Nostr pubkey, each with Copy', async () => {
  const a = await draw();
  expect(byId('wallet')).toHaveTextContent(WALLET, { exact: true });
  expect(byId('wallet-name-under')).toHaveTextContent('Main', { exact: true });
  expect(byId('nostr-pubkey')).toHaveTextContent(PUB, { exact: true });
  expect(screen.getByText("Signs the app's Nostr events on its own. Sealed by the phone.")).toBeTruthy();
  const copies = screen.getAllByRole('button', { name: 'Copy' });
  for (const b of copies) await fireEvent.press(b);
  expect(a.copy.mock.calls).toEqual([['wallet', WALLET], ['nostr-pubkey', PUB]]);
});

test('help: Discord, a lost phone, and leaving', async () => {
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValue();
  await draw();
  await fireEvent.press(screen.getByRole('link', { name: "Satori's Discord" }));
  expect(open).toHaveBeenCalledWith('https://discord.gg/va6FK77R3F');
  // a wallet may have no password, the phone's lock alone before it
  expect(byId('help-lost')).toHaveTextContent("behind the phone's lock, and your password if you set one, but whoever can open the app there can spend from it", { exact: false });
  expect(said()).not.toContain('What stays.');
  await press('Leaving Satori');
  for (const lead of ['Stop.', 'Off this device.', 'What stays.']) expect(said()).toContain(lead);
  expect(said()).toContain("First save the wallet's recovery phrase or private key, in the wallet's Settings.");
  expect(said()).not.toMatch(/wallet's words|[Ww]ithout the words/);
  expect(said()).toContain('turn Satori off for each account in the wallet: Settings, then Satori');
});

test('the relays, each with its state', async () => {
  state.nostr = nostr({ relays: [{ url: 'wss://one', state: 'open', write: true, for: 'btc' }, { url: 'ws://two', state: 'blocked', write: true }] });
  await draw();
  await advanced();
  expect(screen.getAllByTestId('relay')).toHaveLength(2);
  expect(screen.getAllByTestId('relay-state')[0]).toHaveTextContent('Connected');
  expect(byId('relay-for')).toHaveTextContent('for btc', { exact: true });
  expect(byId('relays-blocked')).toHaveTextContent(BLOCKED_NOTE, { exact: true });
});

test('Save relays sends what is typed and ticked, and shows what is stored', async () => {
  state.nostr = nostr({ userRelays: ['wss://mine'], centralWrite: true });
  const a = actions();
  a.saveRelays.mockImplementation(async () => { state.nostr = nostr({ userRelays: ['wss://mine'], centralWrite: false }); });
  await draw(a);
  await advanced();
  expect(value(RELAYS)).toBe('wss://mine');
  expect(screen.getByLabelText(WRITE).props.value).toBe(true);
  await type(RELAYS, 'wss://mine\n\n');
  await fireEvent(screen.getByLabelText(WRITE), 'valueChange', false);
  await press('Save relays');
  expect(a.saveRelays).toHaveBeenCalledWith({ relays: 'wss://mine\n\n', centralWrite: false });
  expect(value(RELAYS)).toBe('wss://mine');
});

test('a failed save keeps what was typed and says why', async () => {
  const a = actions();
  a.saveRelays.mockImplementation(async () => { state.relaysError = 'Not a relay'; });
  a.saveBase.mockImplementation(async () => { state.baseRpcError = 'Not a URL'; });
  await draw(a);
  await advanced();
  await type(RELAYS, 'nonsense');
  await press('Save relays');
  expect(value(RELAYS)).toBe('nonsense');
  expect(byId('relays-error')).toHaveTextContent('Not a relay', { exact: true });
  await type('Base RPC', 'nope');
  await press('Save Base settings');
  expect(value('Base RPC')).toBe('nope');
  expect(byId('base-rpc-error')).toHaveTextContent('Not a URL', { exact: true });
});

test('Base: what is stored, saved by name, and filled again on each visit', async () => {
  state.base = base({ rpcSetting: 'https://rpc', maxFeeSetting: 3 });
  const a = await draw();
  await advanced();
  expect(value('Base RPC')).toBe('https://rpc');
  expect(value('Max fee (gwei)')).toBe('3');
  await type('Base RPC', '');
  await type('Max fee (gwei)', '5');
  await press('Save Base settings');
  expect(a.saveBase).toHaveBeenCalledWith({ rpc: '', maxFee: '5' });
  await type('Max fee (gwei)', '9');
  await set({ tab: 'home' });
  await set({ tab: 'settings' });
  expect(value('Max fee (gwei)')).toBe('3');
});

test('asked for Relays or Base, as Home’s Open Settings asks, Advanced is open there', async () => {
  for (const asked of ['relays', 'base']) {
    state.section = asked;
    const scroll = jest.fn();
    const view = await render(<ScrollContext.Provider value={scroll}><Settings a={actions()} /></ScrollContext.Provider>);
    expect(screen.getByLabelText(RELAYS)).toBeTruthy();
    expect(screen.getByLabelText('Base RPC')).toBeTruthy();
    expect(scroll).toHaveBeenCalled();
    expect(state.section).toBe('');
    await view.unmount();
  }
});

test('the keyboard’s Go in Max fee saves the Base settings, as Enter does on the website', async () => {
  const a = await draw();
  await advanced();
  await type('Max fee (gwei)', '5');
  await fireEvent(screen.getByLabelText('Max fee (gwei)'), 'submitEditing');
  expect(a.saveBase).toHaveBeenCalledWith({ rpc: '', maxFee: '5' });
});

test('a relay’s state is under its address, as on the website at a phone’s width', async () => {
  state.nostr = nostr({ relays: [{ url: 'wss://one.test', state: 'open', write: true }] });
  await draw();
  await advanced();
  expect(sideBySide(screen.getByText('wss://one.test'), screen.getByTestId('relay-state'))).toBe(false);
});

test('this device’s two sentences are apart; help says password, as the wallet does; a switch’s thumb is the section’s', async () => {
  state.storage = { persisted: true };
  await draw();
  const top = (id) => StyleSheet.flatten(byId(id).props.style).marginTop;
  expect(top('storage')).toBeCloseTo(5.6);
  expect(top('runs-while-open')).toBeCloseTo(13.6);
  expect(screen.getByText(/ever ask for your words or your password\./)).toBeTruthy();
  expect(screen.queryByText(/passphrase/)).toBeNull();
  await advanced();
  const thumb = () => screen.getByLabelText(WRITE).props.thumbTintColor;
  await fireEvent(screen.getByLabelText(WRITE), 'valueChange', true);
  expect(thumb()).toBe(LIGHT.onAccent);
  await fireEvent(screen.getByLabelText(WRITE), 'valueChange', false);
  expect(thumb()).toBe(LIGHT.muted);
});

test('as on the website: a line between the keys and above each of Advanced’s two parts, the relays box three lines tall, the Discord link underlined', async () => {
  state.nostr = nostr({ relays: [{ url: 'wss://relay.example', state: 'open', write: true }] });
  await draw();
  const above = (node) => {
    let at = node;
    while (at && !look(at).borderTopWidth) at = at.parent;
    return at;
  };
  expect(above(screen.getByText('Nostr'))).toBeTruthy();
  expect(look(screen.getByText('Satori\'s Discord')).textDecorationLine).toBe('underline');
  await advanced();
  const [relays, base] = [above(screen.getByText('Satori Network')), above(screen.getByText('Base'))];
  expect(relays).toBeTruthy();
  expect(base).toBeTruthy();
  expect(base).not.toBe(relays);
  expect(look(screen.getByLabelText(RELAYS)).minHeight).toBeGreaterThanOrEqual(86);
});

test('what the Base settings reach is not said to be the wallet\'s Send, which they don\'t', async () => {
  state.section = 'base';
  await draw();
  expect(screen.getByText("How the app reaches Base: the Satori contract's daily batch, Stake, Claim and the Market's channels.")).toBeTruthy();
  expect(screen.getByText('Above it the daily batch waits for the next check, and Stake and Claim say so.', { exact: false })).toBeTruthy();
});
