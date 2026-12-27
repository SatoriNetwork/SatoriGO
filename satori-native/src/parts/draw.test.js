import { render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { Spark } from './draw.js';

const bars = () => screen.getByTestId('spark').children.map((b) => StyleSheet.flatten(b.props.style).height);

test('a trend line follows its values', async () => {
  await render(<Spark values={[1, 2, 3]} />);
  expect(bars()).toEqual([2, 10, 18]);
});

test('under two values it is an empty room of the same size', async () => {
  await render(<Spark values={[1]} />);
  expect(screen.getByTestId('spark').children).toHaveLength(0);
});

test('many values are thinned, the last kept', async () => {
  await render(<Spark values={Array.from({ length: 100 }, (_, i) => i)} />);
  expect(bars().length).toBeLessThanOrEqual(25);
  expect(bars().at(-1)).toBe(18);
});
