import { fireEvent, render, screen } from '@testing-library/react-native';
import { StyleSheet, Text } from 'react-native';
import { Button, Card, Tile } from './kit.js';
import { DARK, LIGHT } from './style.js';

const scheme = require('react-native/Libraries/Utilities/useColorScheme').default;
const flat = (node) => StyleSheet.flatten(node.props.style);
afterEach(() => scheme.mockReturnValue('light'));

test('a button shows its words and does its press', async () => {
  const press = jest.fn();
  await render(<Button label="Save" onPress={press} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Save' }));
  expect(press).toHaveBeenCalledTimes(1);
});

test('a disabled button says so and does nothing', async () => {
  const press = jest.fn();
  await render(<Button label="Save" onPress={press} disabled />);
  await fireEvent.press(screen.getByRole('button', { name: 'Save' }));
  expect(press).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Save', disabled: true })).toBeTruthy();
});

test('a primary button is the accent, in light and in dark', async () => {
  await render(<Button label="Claim" kind="primary" />);
  expect(flat(screen.getByRole('button'))).toMatchObject({ backgroundColor: LIGHT.accent });
  scheme.mockReturnValue('dark');
  await render(<Button label="Claim" kind="primary" />);
  expect(flat(screen.getByRole('button'))).toMatchObject({ backgroundColor: DARK.accent });
});

test('a card has its heading, what is across from it and what is in it', async () => {
  await render(<Card title="Pool" right={<Button label="Refresh" />}><Text>No pool</Text></Card>);
  expect(screen.getByRole('header', { name: 'Pool' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Refresh' })).toBeTruthy();
  expect(screen.getByText('No pool')).toBeTruthy();
});

test('a tile has its title and its aside', async () => {
  await render(<Tile title="Days" aside="12 of 14 full days"><Text>strip</Text></Tile>);
  expect(screen.getByText('Days')).toBeTruthy();
  expect(screen.getByText('12 of 14 full days')).toBeTruthy();
  expect(screen.getByText('strip')).toBeTruthy();
});
