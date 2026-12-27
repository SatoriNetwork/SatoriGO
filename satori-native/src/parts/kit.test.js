import { fireEvent, render, screen } from '@testing-library/react-native';
import { StyleSheet, Text } from 'react-native';
import { Badge, Button, Card, Checks, Field, Fold, Notice, Segmented, Tile } from './kit.js';
import { DarkContext, HEADING_FONT } from '../shell/frame.js';
import { Heading } from './text.js';
import { DARK, LIGHT } from './style.js';

const dark = ({ children }) => <DarkContext.Provider value>{children}</DarkContext.Provider>;
const flat = (node) => StyleSheet.flatten(node.props.style);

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

test('a button that needs fields is off while one of them is empty', async () => {
  const press = jest.fn();
  const { rerender } = await render(<Button label="Save" onPress={press} needs={['0x1', '']} />);
  expect(screen.getByRole('button', { name: 'Save' }).props.accessibilityState.disabled).toBe(true);
  await fireEvent.press(screen.getByRole('button', { name: 'Save' }));
  expect(press).not.toHaveBeenCalled();
  await rerender(<Button label="Save" onPress={press} needs={['0x1', 'Ranges']} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Save' }));
  expect(press).toHaveBeenCalledTimes(1);
  await rerender(<Button label="Save" onPress={press} needs={['0x1']} disabled />);
  expect(screen.getByRole('button', { name: 'Save' }).props.accessibilityState.disabled).toBe(true);
});

test('a primary button is the accent, in light and in dark', async () => {
  await render(<Button label="Claim" kind="primary" />);
  expect(flat(screen.getByRole('button'))).toMatchObject({ backgroundColor: LIGHT.accent });
  await render(<Button label="Claim" kind="primary" />, { wrapper: dark });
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

test('the segmented control marks the chosen one and says which was tapped', async () => {
  const change = jest.fn();
  await render(<Segmented value="dark" onChange={change} options={[{ value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]} />);
  expect(screen.getByRole('button', { name: 'Dark', selected: true })).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Light' }));
  expect(change).toHaveBeenCalledWith('light');
});

test('a choice may carry its count', async () => {
  await render(<Segmented value="all" onChange={() => {}} options={[{ value: 'all', label: 'All', n: 12 }]} />);
  expect(screen.getByRole('button', { name: /All\s+12/ })).toBeTruthy();
});

test('a fold opens and shuts, and tells', async () => {
  const toggle = jest.fn();
  await render(<Fold kind="card" summary="Service Streams" muted="· 3" onToggle={toggle}><Text>inside</Text></Fold>);
  expect(screen.queryByText('inside')).toBeNull();
  expect(screen.getByTestId('chevron-down', { includeHiddenElements: true })).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { expanded: false }));
  expect(screen.getByText('inside')).toBeTruthy();
  expect(toggle).toHaveBeenLastCalledWith(true);
  await fireEvent.press(screen.getByRole('button', { expanded: true }));
  expect(screen.queryByText('inside')).toBeNull();
  expect(toggle).toHaveBeenLastCalledWith(false);
});

test('a fold held open from outside stays as told', async () => {
  const toggle = jest.fn();
  await render(<Fold summary="Details" open={false} onToggle={toggle}><Text>inside</Text></Fold>);
  await fireEvent.press(screen.getByRole('button'));
  expect(toggle).toHaveBeenCalledWith(true);
  expect(screen.queryByText('inside')).toBeNull();
});

test('a notice says its line and does its action', async () => {
  const press = jest.fn();
  await render(<Notice action={{ label: 'Dismiss', onPress: press }}>Recovered the database</Notice>);
  expect(screen.getByText('Recovered the database')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Dismiss' }));
  expect(press).toHaveBeenCalled();
});

test('a badge says its word in its colour', async () => {
  await render(<Badge kind="warn">Late</Badge>);
  expect(flat(screen.getByText('Late')).color).toBe(LIGHT.warn);
});

test('a checklist has each line, its mark and its fix', async () => {
  await render(<Checks items={[{ id: 'poll', state: 'bad', text: 'Not polled', fix: <Button label="Poll now" /> }, { id: 'gas', state: 'ok', text: 'Gas is there' }, { id: 'x', state: 'wait', text: 'Waiting' }]} />);
  expect(screen.getByText('Not polled')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Poll now' })).toBeTruthy();
  for (const icon of ['icon-cross', 'icon-check', 'icon-clock']) expect(screen.getByTestId(icon)).toBeTruthy();
  expect(screen.getByTestId('chip-check-gas')).toBeTruthy();
});

test('a field is found by its label and takes typing', async () => {
  const change = jest.fn();
  await render(<Field label="Pool address" value="" onChangeText={change} />);
  await fireEvent.changeText(screen.getByLabelText('Pool address'), '0xabc');
  expect(change).toHaveBeenCalledWith('0xabc');
});

test("a card's heading takes the logo's face, as the site's h2; a small one does not", async () => {
  await render(<><Card title="Big one"><Text>x</Text></Card><Heading level={3}>Small one</Heading></>);
  expect(StyleSheet.flatten(screen.getByText('Big one').props.style).fontFamily).toBe(HEADING_FONT.fontFamily);
  expect(StyleSheet.flatten(screen.getByText('Small one').props.style).fontFamily).toBeUndefined();
});
