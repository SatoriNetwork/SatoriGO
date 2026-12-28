// The Satori Contract page (the site's ui/pages.js contractTab and the cards it takes), in each state the site has, each
// control calling the action it calls there.
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Linking, StyleSheet } from 'react-native';
import { state } from '../parts/state.js';
import { LIGHT } from '../parts/style.js';
import Contract from './Contract.js';

const ALIAS = '0xAbC0000000000000000000000000000000001234';
const HASH = `0x${'ab'.repeat(32)}`;
const short = (h) => `${h.slice(0, 6)}…${h.slice(-4)}`;
const actions = () => ({ setPlay: jest.fn(), go: jest.fn(), copy: jest.fn() });
const base = (o = {}) => ({
  ...state.base, config: 'central', round: 7, play: 'auto', explorer: null, lastBatch: null, lastCheck: null, nextCheck: null, checking: false,
  pendingReferrer: null, inviteLink: '', ...o,
  alias: { address: ALIAS, eth: null, batchesLeft: null, lowEth: false, noGas: false, ...o.alias },
  wallet: { address: '0xW', eth: null, satori: '2', staked: 'alias', referral: null, lowEth: false, ...o.wallet },
});
beforeEach(() => Object.assign(state, { copied: '', contractAlias: ALIAS, work: {}, base: base() }));

const draw = async (a = actions()) => {
  await render(<Contract a={a} />);
  return a;
};
const set = (o) => act(async () => { Object.assign(state, o); });
const press = (name) => fireEvent.press(screen.getByRole('button', { name }));
const byId = (id) => screen.getByTestId(id);
const said = (node = screen.toJSON(), out = []) => {
  if (typeof node === 'string') out.push(node);
  else if (Array.isArray(node)) for (const n of node) said(n, out);
  else for (const child of node?.children ?? []) said(child, out);
  return out;
};

test('its cards in the site’s order', async () => {
  await draw();
  const all = said().join('\n');
  const at = ['Satori contract\n', 'Satori contract predictions', 'Game\n', 'Daily batch', 'Alias', 'Referral'].map((w) => all.indexOf(w));
  expect(at).not.toContain(-1);
  expect([...at].sort((x, y) => x - y)).toEqual(at);
});

test('how it is going, in words only', async () => {
  state.base = base({ wallet: { staked: 'none', satori: '0' } });
  await draw();
  expect(byId('page-check-satori')).toHaveTextContent(/Must have at least 1 SATORI in your wallet to participate/);
  expect(screen.queryByRole('button', { name: 'Stake with this app' })).toBeNull();
});

test('who predicts: Automatic or By hand, off until read', async () => {
  const a = await draw();
  expect(screen.getByText('Automatic: the app sends its predictions each day. To play the Game tab yourself, choose By hand.')).toBeTruthy();
  expect(byId('play-setting-auto').props.accessibilityState.selected).toBe(true);
  await press('By hand');
  expect(a.setPlay).toHaveBeenLastCalledWith('manual');
  await set({ base: base({ play: 'manual' }) });
  expect(screen.getByText("By hand: you play in the Game tab, and the app doesn't send its own daily predictions. Everything else carries on.")).toBeTruthy();
  await press('Automatic');
  expect(a.setPlay).toHaveBeenLastCalledWith('auto');
  await set({ base: base({ play: null }) });
  await press('By hand');
  expect(a.setPlay).toHaveBeenCalledTimes(2);
});

test('the Game', async () => {
  const a = await draw();
  await press('Open the Game');
  expect(a.go).toHaveBeenCalledWith('game');
});

test('with no signer and not staked with the app, nothing says it predicts or sends a person to play by hand', async () => {
  const why = "Not staked: staking can't be done in the app yet. The app sends no predictions to the Satori contract.";
  state.base = base({ signer: false, wallet: { staked: 'none' } });
  const a = await draw();
  for (const play of ['auto', 'manual']) {
    await set({ base: base({ play, signer: false, wallet: { staked: 'none' } }) });
    expect(screen.getByText(why)).toBeTruthy();
    expect(said().join(' ')).not.toMatch(/choose By hand|you play in the Game tab|yourself/);
    expect(screen.getByText("The Satori contract's games are in the Game tab.")).toBeTruthy();
    expect(screen.queryByText(/Each day the app sends its predictions/)).toBeNull(); // the Daily batch card's too
    expect(byId('base-check')).toHaveTextContent(/^Not staked · /); // its facts stay
  }
  await press('Open the Game');
  expect(a.go).toHaveBeenCalledWith('game');
  await set({ base: base({ signer: false }) }); // staked with the app: it predicts, signer or not
  expect(screen.getByText('Automatic: the app sends its predictions each day. To play the Game tab yourself, choose By hand.')).toBeTruthy();
  expect(screen.getByText(/^Each day the app sends its predictions/)).toBeTruthy();
  await set({ base: base({ signer: false, wallet: { staked: null } }) }); // unread is not "not staked"
  expect(screen.getByText(/^Each day the app sends its predictions/)).toBeTruthy();
  await set({ base: base({ signer: undefined }) });
});

describe('the daily batch', () => {
  test('nothing read yet', async () => {
    await draw();
    expect(byId('base-alias')).toHaveTextContent('–');
    expect(byId('base-last-batch')).toHaveTextContent('None yet');
  });

  test('its gas, in the error colour when low while staked with this app', async () => {
    state.base = base({ alias: { eth: '0.001', batchesLeft: 2, lowEth: true } });
    await draw();
    expect(byId('base-alias')).toHaveTextContent(/about 2 daily batches: low, send it a little Base ETH for the Satori contract's daily batch$/);
    expect(StyleSheet.flatten(byId('base-alias-words').props.style).color).toBe(LIGHT.bad);
    await set({ base: base({ alias: { eth: '0.001', batchesLeft: 2, lowEth: true }, wallet: { staked: 'none' } }) });
    expect(byId('base-alias')).not.toHaveTextContent(/low, send it/);
  });

  test('the check: waiting on a stake, running with its step', async () => {
    state.base = base({ wallet: { staked: 'none' } });
    await draw();
    expect(byId('base-check')).toHaveTextContent(/^Waits until you stake · /);
    await set({ base: base({ checking: true }) });
    expect(byId('base-check')).toHaveTextContent('Checking…');
    await set({ base: base({ signer: false, wallet: { staked: 'none' } }) });
    expect(byId('base-check')).toHaveTextContent(/^Not staked · /);
  });

  test('the last batch’s transaction, linked when there is an explorer', async () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue();
    state.base = base({ lastBatch: { hash: HASH, round: 7, at: 1_800_000_000, games: [{ gameId: 3, streamId: 1, direction: 1 }] } });
    await draw();
    expect(screen.queryByRole('link')).toBeNull();
    expect(byId('base-last-batch')).toHaveTextContent(/Round 7 · .*game 3/);
    expect(byId('base-last-batch')).toHaveTextContent(new RegExp(short(HASH)));
    await set({ base: base({ lastBatch: { hash: HASH, round: 7, at: 1_800_000_000, games: [{ gameId: 3, streamId: 1, direction: 1 }] }, explorer: 'https://scan.test' }) });
    await fireEvent.press(screen.getByRole('link', { name: short(HASH) }));
    expect(open).toHaveBeenCalledWith(`https://scan.test/tx/${HASH}`);
    open.mockRestore();
  });
});

test('the alias, with Copy and no word of its secret', async () => {
  const a = await draw();
  expect(byId('alias')).toHaveTextContent(ALIAS);
  expect(screen.getByText("This app's own alias.")).toBeTruthy();
  expect(said().join(' ')).not.toMatch(/private key/i);
  await press('Copy');
  expect(a.copy).toHaveBeenCalledWith('alias', ALIAS);
});

test('the referral: none, pending or registered, and the invite link with what it earns', async () => {
  const a = await draw();
  expect(byId('base-referral')).toHaveTextContent('None');
  expect(screen.queryByTestId('base-invite')).toBeNull();
  await set({ base: base({ pendingReferrer: ALIAS }) });
  expect(byId('base-referral')).toHaveTextContent(`Invited by ${short(ALIAS)}, registered when you stake`);
  await set({ base: base({ wallet: { referral: ALIAS }, inviteLink: 'https://x.test/?ref=1' }) });
  expect(byId('base-referral')).toHaveTextContent(short(ALIAS));
  expect(byId('base-invite')).toHaveTextContent('https://x.test/?ref=1');
  expect(screen.getByText(/you earn 5% of what the Satori contract pays them/)).toBeTruthy();
  await fireEvent.press(screen.getAllByRole('button', { name: 'Copy' }).at(-1));
  expect(a.copy).toHaveBeenLastCalledWith('base-invite', 'https://x.test/?ref=1');
});

test('the words under a card’s title stand as far from it as the site’s paragraphs', async () => {
  await draw();
  for (const words of [/games yourself in the Game tab/, /^Each day the app sends its predictions/]) {
    expect(StyleSheet.flatten(screen.getByText(words).props.style).marginTop).toBeCloseTo(5.6);
  }
});
