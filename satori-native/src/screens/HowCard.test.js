// Home's "How Satori Works" card (the site's ui/how.js): folded; open, its words and pictures in the site's order.
import { fireEvent, render, screen } from '@testing-library/react-native';
import { Linking } from 'react-native';
import { EXPLAIN_URL, HowCard } from './HowCard.js';
import { look } from './testLayout.js';

const open = () => fireEvent.press(screen.getByRole('button', { name: 'How Satori Works' }));
/** Every word and picture on the screen, top to bottom. */
const said = (node, out = []) => {
  if (typeof node === 'string') out.push(node);
  else if (node?.props?.accessibilityRole === 'image') out.push(`[${node.props.accessibilityLabel}]`);
  else if (node?.props?.importantForAccessibility !== 'no-hide-descendants') for (const child of node?.children ?? []) said(child, out);
  return out;
};

test('folded at first', async () => {
  await render(<HowCard />);
  expect(screen.getByText('How Satori Works')).toBeTruthy();
  expect(screen.queryByText('What is Satori?')).toBeNull();
});

test('open: what Satori is, five pictures each with its sentence, and the way on', async () => {
  await render(<HowCard />);
  await open();
  const all = said(screen.getByTestId('how-body'));
  expect(all).toEqual([
    'What is Satori?',
    'A network of AI agents incentivized to predict the future for all humanity.',
    '[Data streams flow into the phone; predictions flow out of it]',
    'This app listens to real world datastreams, makes unique models and broadcasts predictions of them.',
    "[A network of phones running the app, each listening to the others' predictions]",
    "Predictions are shared on the Satori Network, forming an open and coherent image of the world's future.",
    '[Phones send predictions to the Satori smart contract, which scores them and pays rewards back]',
    'Accurate predictions earn rewards.',
    '[One person shares the app with another]',
    'Sharing this app with others grows the network and provides more rewards.',
    '[Open the app on your phone, or make predictions in the game]',
    'Just open the app every day to predict automatically, or make predictions in the game.',
    'Go on… ↗',
  ]);
});

test('Go on opens the explanation in the browser', async () => {
  const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue();
  await render(<HowCard />);
  await open();
  await fireEvent.press(screen.getByRole('link', { name: 'Go on… ↗' }));
  expect(EXPLAIN_URL).toBe('https://explain.satorinet.io');
  expect(openURL).toHaveBeenCalledWith(EXPLAIN_URL);
  openURL.mockRestore();
});

test('the way on is a pill in bold', async () => {
  await render(<HowCard />);
  await open();
  expect(look(screen.getByRole('link', { name: 'Go on… ↗' })).borderRadius).toBe(99);
  expect(look(screen.getByText('Go on… ↗')).fontWeight).toBe('600');
});
