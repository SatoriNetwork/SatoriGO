// Home, in each state the site's ui/home.js has, and each of its controls calling the action it calls there.
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { AccessibilityInfo, Animated, LayoutAnimation, StyleSheet } from 'react-native';
import { emit } from '../traffic.js';
import { NEED_ALIAS_GAS } from '../neuron/base.js';
import { state } from '../parts/state.js';
import { LIGHT } from '../parts/style.js';
import { GLOW_MS } from '../parts/glow.js';
import Home from './Home.js';

const NOW = 1_800_000_000;
const channel = (text, o = {}) => ({ state: 'idle', tone: 'idle', text, ...o });
const health = (o = {}) => ({
  status: 'ok', tone: 'idle', title: 'Predicted', line: 'Up to date · next in 11 h', action: null, days: [], reasons: [], feed: [], notices: [],
  channels: { network: channel('8 sent just now'), contract: channel('Not staked'), relays: channel('No streams') }, ...o,
});
const base = (o = {}) => ({ ...state.base, signer: true, round: 7, error: '', wallet: { eth: null, satori: null, staked: null }, claimable: { total: null }, ...o });
const day = (date, o = {}) => ({ date, code: 'full', network: 'ok', contract: 'ok', ran: true, today: false, ...o });
const actions = () => ({
  pollNow: jest.fn(), act: jest.fn(), dismissAdvice: jest.fn(), openDay: jest.fn(), toggleChip: jest.fn(), walletAction: jest.fn(), preloadNow: jest.fn(),
});
const clean = {
  screen: 'home', cached: null, lastCard: undefined, now: NOW, hero: null, health: health(), baseBusy: '', baseDid: '', baseError: '', baseResult: '',
  dayOpen: '', day: null, chipOpen: '', central: { polling: false }, engine: null,
};
beforeEach(() => Object.assign(state, clean, { base: base() }));

const draw = async (a = actions()) => {
  await render(<Home a={a} />);
  return a;
};
const set = (o) => act(async () => { Object.assign(state, o); });
const press = (id) => fireEvent.press(screen.getByTestId(id));
const words = (id) => screen.getByTestId(id);
const flat = (id) => StyleSheet.flatten(screen.getByTestId(id).props.style);

describe('the health', () => {
  test('its title and line, in its state’s colour', async () => {
    await draw();
    expect(words('health-title')).toHaveTextContent('Predicted', { exact: true });
    expect(words('health-line')).toHaveTextContent('Up to date · next in 11 h', { exact: true });
    expect(flat('health')).toMatchObject({ backgroundColor: LIGHT.skySoft });
    expect(screen.queryByTestId('health-check-in')).toBeNull();
    expect(screen.queryByTestId('ring-turning')).toBeNull();
  });

  test('the step it is on, paced, with the ring turning', async () => {
    state.hero = { key: 'poll', working: true, status: 'idle', tone: 'working', title: 'Predicting', line: 'Fetching today’s observations…' };
    await draw();
    expect(words('health-title')).toHaveTextContent('Predicting', { exact: true });
    expect(words('health-line')).toHaveTextContent('Fetching today’s observations…', { exact: true });
    expect(screen.getByTestId('ring-turning', { includeHiddenElements: true })).toBeTruthy();
    expect(screen.getByTestId('health').props.accessibilityState).toEqual({ busy: true });
  });

  test('Check in now, when the health asks: the poll, off while one runs', async () => {
    state.health = health({ title: 'Was asleep', checkIn: true });
    const a = await draw();
    expect(screen.getByText('Check in\nnow', { normalizer: (x) => x })).toBeTruthy(); // two lines, as the site's
    await press('health-check-in');
    expect(a.pollNow).toHaveBeenCalledTimes(1);
    await set({ central: { polling: true } });
    await press('health-check-in');
    expect(a.pollNow).toHaveBeenCalledTimes(1);
  });

  test('a change of tone eases its colours over, from the tone before', async () => {
    const timing = jest.spyOn(Animated, 'timing');
    await draw();
    const eased = () => timing.mock.calls.filter(([, o]) => o.toValue === 1 && o.duration === 300).length;
    expect(eased()).toBe(0);
    await set({ hero: { key: 'poll', working: true, status: 'idle', tone: 'working', title: 'Predicting', line: 'Fetching today’s observations…' } });
    expect(eased()).toBe(1);
    await set({ hero: { key: 'poll', working: true, status: 'warn', tone: 'warn', title: 'Predicting', line: 'Fetching today’s observations…' } });
    expect(eased()).toBe(2);
    timing.mockRestore();
  });

  test('its quiet notices, each with its age', async () => {
    state.health = health({ notices: [{ what: 'address', text: 'The Satori Service address changed', at: NOW - 7200 }] });
    await draw();
    expect(words('notice-line')).toHaveTextContent('The Satori Service address changed · 2 h ago', { exact: true });
  });

  test('nothing known yet: Starting, chips with a dash', async () => {
    state.health = null;
    await draw();
    expect(words('health-title')).toHaveTextContent('Starting', { exact: true });
    for (const id of ['network', 'contract', 'relays']) expect(words(`chip-text-${id}`)).toHaveTextContent('–', { exact: true });
  });
});

describe('the last visit, while the app opens', () => {
  const cached = () => ({
    screen: 'loading', health: null, cached: { at: Date.now() - 3 * 3600_000, health: { status: 'ok', title: 'Predicted', days: [day('2026-12-26')] },
      base: { wallet: { satori: '12.5', eth: null, staked: 'none' }, claimable: { total: null } } },
  });

  test('is painted as it was, said to be old, its ring waiting, its buttons resting', async () => {
    Object.assign(state, cached());
    const a = await draw();
    expect(words('health-title')).toHaveTextContent('Predicted', { exact: true });
    expect(words('health-line')).toHaveTextContent('Opening…', { exact: true });
    expect(words('health-stale')).toHaveTextContent('From your last visit, 3 h ago', { exact: true });
    expect(words('home-satori')).toHaveTextContent('12.5 SATORI', { exact: true });
    await press('home-stake');
    await press('claim');
    await press('day-2026-12-26');
    await press('chip-network');
    expect(a.walletAction).not.toHaveBeenCalled();
    expect(a.openDay).not.toHaveBeenCalled();
    expect(a.toggleChip).not.toHaveBeenCalled();
  });
});

describe('the action card', () => {
  const card = { id: 'stake', text: 'Stake with this app to earn on the Satori contract.', button: 'Stake', do: 'stake' };
  const withCard = (o = {}) => health({ action: card, reasons: [{ id: 'stake', status: 'advice' }], ...o });

  test('is not there without one', async () => {
    await draw();
    expect(screen.queryByTestId('action')).toBeNull();
  });

  test('its one button acts on it, and says what it is doing', async () => {
    state.health = withCard();
    const a = await draw();
    expect(words('action-text')).toHaveTextContent(card.text, { exact: true });
    await press('action-button');
    expect(a.act).toHaveBeenCalledWith(card);
    expect(screen.queryByTestId('action-dismiss')).toBeNull();
    await set({ baseBusy: 'stake' });
    expect(screen.getByRole('button', { name: 'Staking…', disabled: true })).toBeTruthy();
    await set({ baseBusy: 'link', health: withCard({ action: { ...card, do: 'relink', button: 'Link this wallet' } }) });
    expect(screen.getByRole('button', { name: 'Linking…' })).toBeTruthy();
  });

  test('one that can be put away', async () => {
    state.health = health({ action: { id: 'next-step', text: 'Next', button: 'Go', do: 'go', dismiss: 'Not now' } });
    const a = await draw();
    await press('action-dismiss');
    expect(a.dismissAdvice).toHaveBeenCalledWith('next-step');
  });

  test('a warning takes its colour on its edge', async () => {
    state.health = withCard({ reasons: [{ id: 'stake', status: 'warn' }] });
    await draw();
    expect(flat('action')).toMatchObject({ borderLeftColor: LIGHT.warn });
  });

  test('why staking or linking did not work, with Preload now while the gas is why', async () => {
    state.health = withCard();
    const a = await draw();
    await set({ baseDid: 'stake', baseError: NEED_ALIAS_GAS });
    // said by the card and by the wallet tile under it
    expect(screen.getAllByText(NEED_ALIAS_GAS)).toHaveLength(2);
    await fireEvent.press(screen.getAllByRole('button', { name: 'Preload now' })[0]);
    expect(a.preloadNow).toHaveBeenCalled();
  });

  test('the last visit’s card holds its place, resting, until Base answers', async () => {
    Object.assign(state, { lastCard: card, base: base({ round: null }) });
    const a = await draw();
    expect(words('action-text')).toHaveTextContent(card.text, { exact: true });
    await press('action-button');
    expect(a.act).not.toHaveBeenCalled();
    await set({ base: base() }); // answered: the live card, here none
    expect(screen.queryByTestId('action')).toBeNull();
  });

  test('a live warning does not wait for Base', async () => {
    const warn = { id: 'failing', text: 'Sending failed', button: 'Try again', do: 'poll' };
    Object.assign(state, { lastCard: card, base: base({ round: null }), health: health({ action: warn, reasons: [{ id: 'failing', status: 'bad' }] }) });
    await draw();
    expect(words('action-text')).toHaveTextContent('Sending failed', { exact: true });
  });
});

describe('the last 14 days', () => {
  const dates = Array.from({ length: 16 }, (_, i) => `2026-12-${String(i + 10).padStart(2, '0')}`);

  test('a cell a day, the last 14 of them, with the count of full ones', async () => {
    state.health = health({ days: dates.map((d, i) => day(d, i === 2 ? { code: 'before', network: null, contract: null } : {})) });
    await draw();
    expect(screen.getAllByTestId(/^day-2026-12-\d\d$/)).toHaveLength(14);
    expect(screen.queryByTestId('day-2026-12-11')).toBeNull();
    expect(screen.getByText('13 of 13 full days')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Dec 12: Before this app', disabled: true })).toBeTruthy();
  });

  test('its two halves: the Service above, the contract below, and its name says both', async () => {
    state.health = health({ days: [day('2026-12-27', { code: 'part', network: 'ok', contract: 'error', today: true })] });
    await draw();
    expect(screen.getByRole('button', { name: 'Dec 27 (today): Part of the day. Satori Service: predicted; Satori contract: errors only' })).toBeTruthy();
    expect(flat('day-2026-12-27-service')).toMatchObject({ backgroundColor: LIGHT.sky });
    expect(flat('day-2026-12-27-contract')).toMatchObject({ backgroundColor: LIGHT.bad });
  });

  test('a day that ran with nothing due says so', async () => {
    state.health = health({ days: [day('2026-12-27', { code: 'closed', ran: true, network: 'none', contract: 'none' })] });
    await draw();
    expect(screen.getByRole('button', { name: 'Dec 27: Nothing due. Satori Service: nothing; Satori contract: nothing' })).toBeTruthy();
  });

  test('a press opens a day; what was sent that day', async () => {
    state.health = health({ days: [day('2026-12-27')] });
    const a = await draw();
    await press('day-2026-12-27');
    expect(a.openDay).toHaveBeenCalledWith('2026-12-27');
    expect(screen.queryByTestId('day-body')).toBeNull();
    const at = new Date('2026-12-27T09:00:00').getTime() / 1000;
    const nine = new Date(at * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    await set({ dayOpen: '2026-12-27', day: { date: '2026-12-27', open: true,
      network: { sent: 3, first: at, last: at, marks: { better: 2, tie: 0, worse: 1 } },
      contract: { batches: [{ at, games: 1, calls: [{ streamId: 1, direction: 'up', result: 'right' }, { streamId: 2, named: true, direction: 'down' }] }] } } });
    expect(screen.getByText('Sunday, Dec 27')).toBeTruthy();
    expect(words('day-network')).toHaveTextContent(`Sent 3 predictions, at ${nine}. Against no change: 2 better, 0 the same, 1 worse.`, { exact: true });
    expect(words('day-contract').props.children).toBe(`Sent at ${nine}: 1 game.\nStream 1: up, right\nSentiment stream 2: down, not scored yet`);
    expect(screen.queryByText('The app wasn’t open this day.')).toBeNull();
  });

  test('a day with nothing: not sent, why, and that the app was not open', async () => {
    Object.assign(state, { dayOpen: '2026-12-20', day: { date: '2026-12-20', open: false, network: { sent: 0 }, contract: { batches: [], skipped: 'No gas. Add some.: x' } } });
    await draw();
    expect(words('day-network')).toHaveTextContent('No predictions sent.', { exact: true });
    expect(words('day-contract')).toHaveTextContent('Not sent: No gas. Add some.', { exact: true });
    expect(screen.getByText('The app wasn’t open this day.')).toBeTruthy();
    await set({ day: { ...state.day, contract: { batches: [] } } });
    expect(words('day-contract')).toHaveTextContent('Not sent.', { exact: true });
  });

  test('a day that could not be read says so', async () => {
    Object.assign(state, { dayOpen: '2026-12-20', day: { date: '2026-12-20', error: 'This day could not be read: locked' } });
    await draw();
    expect(screen.getByText('This day could not be read: locked')).toBeTruthy();
  });
});

describe('the three connections', () => {
  test('each with its name, its words and its state; a press opens its card', async () => {
    state.health = health({ channels: { network: channel('Sending failed', { state: 'bad', tone: 'bad' }), contract: channel('Not staked'), relays: channel('No streams') } });
    const a = await draw();
    for (const name of ['Service', 'Contract', 'Network']) expect(screen.getByText(name)).toBeTruthy();
    expect(words('chip-text-network')).toHaveTextContent('Sending failed', { exact: true });
    expect(flat('chip-mark-network')).toMatchObject({ backgroundColor: LIGHT.bad });
    for (const id of ['network', 'contract', 'relays']) {
      await press(`chip-${id}`);
      expect(a.toggleChip).toHaveBeenLastCalledWith(id);
    }
    expect(screen.queryByTestId('contract-arrow')).toBeNull();
    await set({ chipOpen: 'contract' });
    expect(screen.getByTestId('chip-contract').props.accessibilityState).toMatchObject({ expanded: true });
    expect(screen.getByTestId('contract-arrow')).toBeTruthy(); // its card, under the chips
  });

  // On a narrow phone a column is narrower than its name: the site's runs on into the chip's side room, uncut, and its
  // words under it keep 14 for the arrow (style.css, .chan).
  test('a chip’s name is never cut to fit its column, and its words leave the arrow the room the site’s do', async () => {
    await draw();
    for (const name of ['Service', 'Contract', 'Network']) expect(StyleSheet.flatten(screen.getByText(name).props.style).flexShrink ?? 0).toBe(0);
    for (const id of ['network', 'contract', 'relays']) {
      const room = StyleSheet.flatten(screen.getByTestId(`chip-arrow-${id}`, { includeHiddenElements: true }).props.style);
      const arrow = StyleSheet.flatten(screen.getAllByTestId('chevron-down', { includeHiddenElements: true })[0].props.style);
      expect(arrow.width + 2 * arrow.marginHorizontal + room.marginLeft + room.marginRight).toBe(14);
    }
  });

  test('a chip’s card eases open and shut, and not with less motion asked for', async () => {
    const eases = jest.spyOn(LayoutAnimation, 'configureNext');
    const { unmount } = await render(<Home a={actions()} />);
    eases.mockClear();
    await set({ chipOpen: 'relays' });
    expect(eases).toHaveBeenCalledTimes(1);
    await set({ chipOpen: '' });
    expect(eases).toHaveBeenCalledTimes(2);
    await unmount();
    const reduced = jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
    await draw();
    eases.mockClear();
    await set({ chipOpen: 'relays' });
    expect(eases).not.toHaveBeenCalled();
    reduced.mockRestore();
    eases.mockRestore();
  });

  test('glows while its channel has traffic, and stops after', async () => {
    jest.useFakeTimers();
    try {
      await draw();
      expect(screen.queryByTestId('chip-live')).toBeNull();
      await act(async () => {
        emit('base');
        jest.advanceTimersByTime(50);
      });
      expect(screen.getAllByTestId('chip-live')).toHaveLength(1);
      await act(async () => { jest.advanceTimersByTime(5000); });
      expect(screen.queryByTestId('chip-live')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  test('no glow timer is left once Home is off the screen', async () => {
    jest.useFakeTimers();
    const timers = jest.spyOn(globalThis, 'setTimeout');
    const cleared = jest.spyOn(globalThis, 'clearTimeout');
    try {
      const { unmount } = await render(<Home a={actions()} />);
      await act(async () => {
        emit('base');
        jest.advanceTimersByTime(50);
      });
      const hold = timers.mock.results[timers.mock.calls.findIndex(([, ms]) => ms === GLOW_MS)].value;
      await unmount();
      expect(cleared).toHaveBeenCalledWith(hold);
    } finally {
      jest.restoreAllMocks();
      jest.useRealTimers();
    }
  });
});

describe('the wallet and the claimable rewards', () => {
  test('nothing known: dashes, no Stake, not Staked', async () => {
    await draw();
    expect(words('home-satori')).toHaveTextContent('– SATORI', { exact: true });
    expect(words('home-wallet')).toHaveTextContent('–', { exact: true });
    expect(words('claimable-amount')).toHaveTextContent('– SATORI', { exact: true });
    expect(screen.queryByTestId('home-stake')).toBeNull();
    expect(screen.queryByTestId('home-staked')).toBeNull();
    expect(screen.queryByTestId('claimable-parts')).toBeNull();
  });

  test('SATORI not staked: Stake stakes it, saying so while it does, then how it went', async () => {
    state.base = base({ wallet: { satori: '120', eth: '0.002', staked: 'none' } });
    const a = await draw();
    expect(words('home-satori')).toHaveTextContent('120 SATORI', { exact: true });
    expect(words('home-wallet')).toHaveTextContent('0.002 ETH', { exact: true });
    await press('home-stake');
    expect(a.walletAction).toHaveBeenCalledWith('home-stake', 'baseDelegate');
    await set({ baseBusy: 'stake' });
    expect(screen.getByRole('button', { name: 'Staking…', disabled: true })).toBeTruthy();
    await set({ baseBusy: '', baseDid: 'stake', baseResult: 'Staked.' });
    expect(words('home-stake-result')).toHaveTextContent('Staked.', { exact: true });
  });

  test('with no signer, or none read yet, no Stake is offered', async () => {
    const holding = (signer, staked) => base({ signer, wallet: { satori: '120', eth: '0.002', staked } });
    state.base = holding(false, 'none');
    await draw();
    expect(screen.queryByTestId('home-stake')).toBeNull();
    await set({ base: holding(false, 'other') });
    expect(screen.queryByTestId('home-stake')).toBeNull();
    await set({ base: holding(undefined, 'none') });
    expect(screen.queryByTestId('home-stake')).toBeNull();
  });

  test('staked here says so; none to stake shows no button', async () => {
    state.base = base({ wallet: { satori: '120', eth: null, staked: 'alias' } });
    await draw();
    expect(words('home-staked')).toHaveTextContent('Staked', { exact: true });
    expect(screen.queryByTestId('home-stake')).toBeNull();
    await set({ base: base({ wallet: { satori: '0', eth: null, staked: 'none' } }) });
    expect(screen.queryByTestId('home-stake')).toBeNull();
    expect(screen.queryByTestId('home-staked')).toBeNull();
  });

  test('the total and its parts above nothing; Claim claims, then how it went', async () => {
    state.base = base({ claimable: { total: '8.62', rewards: '5', drop: '3.62', airdrop: '0' } });
    const a = await draw();
    expect(words('claimable-amount')).toHaveTextContent('8.62 SATORI', { exact: true });
    expect(words('claimable-parts')).toHaveTextContent('5 rewards · 3.62 from the Satori Service', { exact: true });
    await press('claim');
    expect(a.walletAction).toHaveBeenCalledWith('claim', 'baseClaim');
    await set({ baseBusy: 'claim' });
    expect(screen.getByRole('button', { name: 'Claiming…', disabled: true })).toBeTruthy();
    await set({ baseBusy: '', baseDid: 'claim', baseError: 'Unlock the wallet first' });
    expect(words('claim-result')).toHaveTextContent('Unlock the wallet first', { exact: true });
    expect(screen.queryByTestId('home-stake-result')).toBeNull();
  });
});

test('How Satori Works is on it, folded', async () => {
  await draw();
  expect(screen.getByRole('button', { name: 'How Satori Works' })).toBeTruthy();
});

test('the activity, folded: its rows with their marks and ages', async () => {
  state.health = health({ feed: [{ level: 'ok', text: 'Caught up: sent 8 predictions', at: NOW - 120 }, { level: 'idle', text: 'Satori was closed', at: NOW - 90000 }] });
  await draw();
  expect(screen.queryByTestId('feed-item')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Activity' }));
  expect(screen.getAllByTestId('feed-item')).toHaveLength(2);
  expect(screen.getByText('Caught up: sent 8 predictions')).toBeTruthy();
  expect(screen.getByText('2 min ago')).toBeTruthy();
  expect(screen.getByText('1 d ago')).toBeTruthy();
  await set({ health: health() });
  expect(screen.getByText('Nothing yet.')).toBeTruthy();
});
