import { render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { DarkContext } from '../shell/frame.js';
import { DARK, LIGHT, toneOf } from './style.js';
import { Heading, T } from './text.js';

const dark = ({ children }) => <DarkContext.Provider value>{children}</DarkContext.Provider>;
const styleOf = (text) => StyleSheet.flatten(screen.getByText(text).props.style);

test('the words take the colours of the theme in use', async () => {
  await render(<><T>Plain</T><T muted>Quiet</T><T error>Wrong</T></>);
  expect(styleOf('Plain').color).toBe('#1c2430');
  expect(styleOf('Quiet').color).toBe('#677282');
  expect(styleOf('Wrong').color).toBe('#b42318');
});

test('in dark they are the dark ones', async () => {
  await render(<><T>Plain</T><Heading>Pool</Heading></>, { wrapper: dark });
  expect(styleOf('Plain').color).toBe('#e6e9ee');
  expect(styleOf('Pool').color).toBe('#e6e9ee');
});

test('words within words keep the colour around them', async () => {
  await render(<T error>Not <T bold>sent</T></T>);
  expect(styleOf('sent').color).toBeUndefined();
});

test('light and dark name the same colours', () => {
  expect(Object.keys(DARK).sort()).toEqual(Object.keys(LIGHT).sort());
});

test('a tone wins over a status; an off one shows a plain disc', () => {
  expect(toneOf(LIGHT, { s: 'ok' })).toMatchObject({ tone: LIGHT.ok, icon: 'check' });
  expect(toneOf(LIGHT, { s: 'ok', tone: 'idle' })).toMatchObject({ tone: LIGHT.sky, ink: LIGHT.skyInk, on: LIGHT.skyOn, icon: 'check' });
  expect(toneOf(DARK, { s: 'bad' })).toMatchObject({ tone: DARK.bad, icon: 'cross' });
  expect(toneOf(LIGHT, { tone: 'off' })).toMatchObject({ tone: LIGHT.idle, icon: '' });
  expect(toneOf(LIGHT, { s: 'idle' }).icon).toBe('');
});
