import { render, screen } from '@testing-library/react-native';
import { T } from './text.js';

const words = (id) => screen.getByTestId(id).props.children;

// A stream's or a pool's name is a stranger's: with line breaks or a run of spaces in it, it could lay out lines that
// look like the app's own. A browser folds them into one space, so the site never shows them; React Native draws them.
test('line breaks and runs of spaces in words fold into one space, as in a browser', async () => {
  const name = 'BTC\n\nWarning:\r\nyour keys\u2028are at risk        visit example.com';
  const folded = 'BTC Warning: your keys are at risk visit example.com';
  await render(<>
    <T testID="whole">{name}</T>
    <T testID="among" small><T bold>{name}</T>{name}</T>
  </>);
  expect(words('whole')).toBe(folded);
  const [inner, after] = words('among');
  expect(inner.props.children).toBe(name); // the inner words fold where they are drawn
  expect(after).toBe(folded);
  expect(screen.queryByText(/\n/, { normalizer: (s) => s })).toBeNull();
});

test('words that mean their line breaks keep them, as the site\'s pre-line', async () => {
  await render(<T testID="lines" pre>{'Sent: 1 game.\nStream 1: up'}</T>);
  expect(words('lines')).toBe('Sent: 1 game.\nStream 1: up');
});
