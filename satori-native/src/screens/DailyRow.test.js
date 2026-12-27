// The daily run's row in Settings (the site's ui/settings.js dailyRow), in each state it has, and its switch.
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { fmtWhen } from '../parts/format.js';
import { state } from '../parts/state.js';
import { DailyRow } from './DailyRow.js';

const ONE = '0x1111111111111111111111111111111111111111';
const TWO = '0x2222222222222222222222222222222222222222';
const AT = 1_800_000_000;
const status = (o = {}) => ({ on: true, minute: 545, time: '09:05', due: false, next: 0, running: false, last: null, ...o });
const wallets = { active: 1, wallets: [{ id: 1, address: ONE, name: 'Main' }, { id: 2, address: TWO, name: null }] };
beforeEach(() => Object.assign(state, { daily: status(), wallets }));

const draw = async (a = { setDaily: jest.fn() }) => {
  await render(<DailyRow a={a} />);
  return a;
};
const set = (o) => act(async () => { Object.assign(state, o); });
const button = (id) => screen.getByTestId(id);
const pressed = () => ['daily-off', 'daily-on'].map((id) => button(id).props.accessibilityState.selected);

test('its name, what it does and when it ran, On pressed', async () => {
  await draw();
  expect(screen.getByText('Daily predictions')).toBeTruthy();
  expect(screen.getByTestId('daily-text')).toHaveTextContent('Satori predicts once a day at about 09:05 for every wallet here, with the app closed.', { exact: true });
  expect(screen.getByTestId('daily-when')).toHaveTextContent('Not run yet', { exact: true });
  expect(pressed()).toEqual([false, true]);
  expect(screen.queryByTestId('daily-wallets')).toBeNull();
});

test('before the first prediction; off', async () => {
  state.daily = status({ minute: null, time: null });
  await draw();
  expect(screen.getByTestId('daily-text')).toHaveTextContent('Satori predicts once a day for every wallet here, with the app closed. Your first prediction sets the time.', { exact: true });
  await set({ daily: status({ on: false }) });
  expect(screen.getByTestId('daily-text')).toHaveTextContent("Off: Satori predicts only while it's open.", { exact: true });
  expect(pressed()).toEqual([true, false]);
});

test('not read yet: no words, the switch off limits', async () => {
  state.daily = null;
  const a = await draw();
  expect(screen.getByTestId('daily-text')).toHaveTextContent('', { exact: true });
  expect(screen.getByTestId('daily-when')).toHaveTextContent('', { exact: true });
  expect(pressed()).toEqual([false, false]);
  await fireEvent.press(button('daily-on'));
  await fireEvent.press(button('daily-off'));
  expect(a.setDaily).not.toHaveBeenCalled();
});

test('Off and On call setDaily with what was chosen', async () => {
  const a = await draw();
  await fireEvent.press(button('daily-off'));
  expect(a.setDaily).toHaveBeenLastCalledWith(false);
  await fireEvent.press(button('daily-on'));
  expect(a.setDaily).toHaveBeenLastCalledWith(true);
});

test('running, over the last run; then what it did, a wallet a block', async () => {
  state.daily = status({ running: true, last: { at: AT, wallets: [] } });
  await draw();
  expect(screen.getByTestId('daily-when')).toHaveTextContent(`Running now… · last run ${fmtWhen(AT)}`, { exact: true });
  await set({ daily: status({ last: { at: AT, wallets: [
    { id: 1, address: ONE, done: true, offchain: { state: 'sent', count: 3 }, game: { state: 'played' } },
    { id: 2, address: TWO, done: true, offchain: { state: 'not', why: 'paused', retry: true } },
    { id: 3, address: ONE, done: true, offchain: { state: 'sent', count: 1 } },
  ] } }) });
  expect(screen.getByTestId('daily-when')).toHaveTextContent(`Last run ${fmtWhen(AT)}`, { exact: true });
  const blocks = screen.getByTestId('daily-wallets').children;
  expect(blocks).toHaveLength(2);
  expect(blocks[0]).toHaveTextContent('MainSatori Service: sent 3 predictionsSatori contract: already sent this round', { exact: true });
  expect(blocks[1]).toHaveTextContent('0x2222…2222Satori Service: not sent: paused · will try again', { exact: true });
});
