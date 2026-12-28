import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { useState } from 'react';
import { NativeModules, StyleSheet, Text } from 'react-native';
import { Badge, Button, Card, Checks, CodeBlock, Field, Fold, Notice, Segmented, Tile } from './kit.js';
import { DarkContext, HEADING_FONT, ScrollContext, Section } from '../shell/frame.js';
import { state } from './state.js';
import { Alert, Note } from './parts.js';
import { Heading, P, T } from './text.js';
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

test('shut, a fold keeps what was typed in it, as the site’s <details> does', async () => {
  const Form = () => { // as a screen's form: what is typed is its own state
    const [rpc, setRpc] = useState('');
    return <Field label="Base RPC" value={rpc} onChangeText={setRpc} />;
  };
  await render(<Fold summary="Advanced"><Form /></Fold>);
  const toggle = () => fireEvent.press(screen.getByRole('button'));
  await toggle();
  await fireEvent.changeText(screen.getByLabelText('Base RPC'), 'https://typed.test');
  await toggle();
  expect(screen.queryByLabelText('Base RPC')).toBeNull();
  await toggle();
  expect(screen.getByLabelText('Base RPC').props.value).toBe('https://typed.test');
});

test('a section in a shut fold is scrolled to once the fold is open, not before', async () => {
  const scroll = jest.fn();
  const fold = (open) => (
    <ScrollContext.Provider value={scroll}><Fold summary="Advanced" open={open}><Section id="base"><Text>inside</Text></Section></Fold></ScrollContext.Provider>
  );
  const { rerender } = await render(fold(true));
  await rerender(fold(false));
  await act(async () => { state.section = 'base'; });
  expect(scroll).not.toHaveBeenCalled();
  await rerender(fold(true));
  expect(scroll).toHaveBeenCalledTimes(1);
});

test('a notice says its line', async () => {
  await render(<Notice>Recovered the database</Notice>);
  expect(screen.getByText('Recovered the database')).toBeTruthy();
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

test('mono words have lines as close as their size asks', async () => {
  await render(<><CodeBlock>0xabc</CodeBlock><T mono>0xdef</T></>);
  expect(flat(screen.getByText('0xabc'))).toMatchObject({ fontSize: 12.8, lineHeight: 19 });
  expect(flat(screen.getByText('0xdef'))).toMatchObject({ fontSize: 14.4, lineHeight: 22 });
});

// The keyboard's touches are not the section's: the wallet's idle lock would fire on someone typing.
test('typing in a field is told to the app as use', async () => {
  NativeModules.SatoriFrame = { touched: jest.fn() };
  const typed = jest.fn();
  await render(<Field label="Base RPC" value="" onChangeText={typed} />);
  await fireEvent.changeText(screen.getByLabelText('Base RPC'), 'h');
  expect(NativeModules.SatoriFrame.touched).toHaveBeenCalledTimes(1);
  expect(typed).toHaveBeenCalledWith('h');
});

// The site's <p> keeps its own font size under itself, inside a card's padding too.
test.each([
  ['a paragraph', <P>words</P>, 16],
  ['a small one', <P muted small>words</P>, 13.6],
  ['a note', <Note>words</Note>, 13.6],
  ['an alert', <Alert>words</Alert>, 13.6],
])('a card that ends in %s leaves the room under it that the site does', async (what, last, room) => {
  await render(<Card testID="c" title="Title">{last}{null}{false}</Card>);
  expect(flat(screen.getByTestId('c')).paddingBottom).toBe(14 + room);
});

test('a card that ends in anything else keeps its own padding', async () => {
  await render(<Card testID="c" title="Title"><P>words</P><Button label="Save" /></Card>);
  expect(flat(screen.getByTestId('c')).paddingBottom ?? 14).toBe(14);
});
