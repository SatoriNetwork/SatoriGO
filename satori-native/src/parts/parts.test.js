import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { Fact, IdRow, Mark, PreloadNow, ServicePause } from './parts.js';
import { state } from './state.js';
import { DarkContext } from '../shell/frame.js';
import { DARK, LIGHT } from './style.js';

const dark = ({ children }) => <DarkContext.Provider value>{children}</DarkContext.Provider>;

test('a fact is its label and value', async () => {
  await render(<Fact label="In 12 h" test="t1">42</Fact>);
  expect(screen.getByText('In 12 h')).toBeTruthy();
  expect(screen.getByText('42')).toBe(screen.getByTestId('t1'));
});

test('an identifier copies through the actions, and says Copied while the state does', async () => {
  const a = { copy: jest.fn() };
  await render(<IdRow kind="Alias" test="alias" value="0x1234" a={a} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Copy' }));
  expect(a.copy).toHaveBeenCalledWith('alias', '0x1234');
  await act(async () => { state.copied = 'alias'; });
  expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy();
  await act(async () => { state.copied = ''; });
});

test('the pause button says what it will do, and is off away from Home', async () => {
  const a = { setServicePaused: jest.fn() };
  state.screen = 'loading';
  await render(<ServicePause a={a} test="pause" />);
  expect(screen.getByRole('button', { name: 'Pause predictions to the Satori Service', disabled: true })).toBeTruthy();
  await act(async () => { state.screen = 'home'; });
  await fireEvent.press(screen.getByRole('button', { name: 'Pause predictions to the Satori Service' }));
  expect(a.setServicePaused).toHaveBeenLastCalledWith(true);
  await act(async () => { state.central.paused = true; });
  await fireEvent.press(screen.getByRole('button', { name: 'Resume predictions to the Satori Service' }));
  expect(a.setServicePaused).toHaveBeenLastCalledWith(false);
  await act(async () => { state.central.paused = false; });
});

test('Preload now shows only while the gas is the error', async () => {
  const a = { preloadNow: jest.fn() };
  await render(<PreloadNow a={a} />);
  expect(screen.queryByRole('button')).toBeNull();
  await act(async () => { state.baseError = 'Before you can stake with this app, you must preload some gas.'; });
  await fireEvent.press(screen.getByRole('button', { name: 'Preload now' }));
  expect(a.preloadNow).toHaveBeenCalled();
  await act(async () => { state.baseError = ''; });
});

test('a mark takes its state’s colour, in light and dark, and an off one has no icon', async () => {
  const back = (id) => StyleSheet.flatten(screen.getByTestId(id).props.style).backgroundColor;
  await render(<Mark s="bad" />);
  expect(back('mark-bad')).toBe(LIGHT.bad);
  expect(screen.getByTestId('icon-cross')).toBeTruthy();
  await render(<Mark tone="off" />, { wrapper: dark });
  expect(back('mark-off')).toBe(DARK.idle);
  expect(screen.queryByTestId(/^icon-/)).toBeNull();
});

test('an identifier’s value has lines as close as its size asks', async () => {
  await render(<IdRow kind="Alias" test="alias" value="0x1234" a={{ copy: jest.fn() }} />);
  expect(StyleSheet.flatten(screen.getByText('0x1234').props.style)).toMatchObject({ fontSize: 13.6, lineHeight: 20 });
});
