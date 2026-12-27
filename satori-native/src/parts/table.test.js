import { fireEvent, render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';
import { ListRow, StackRow, Table } from './table.js';

const columns = [{ label: 'Stream', flex: 2 }, { label: 'Latest', right: true }];

test('a table has its column names and its rows', async () => {
  await render(<Table columns={columns} rows={[{ key: 'a', cells: ['Gold', '2,400'] }]} />);
  for (const word of ['Stream', 'Latest', 'Gold', '2,400']) expect(screen.getByText(word)).toBeTruthy();
});

test('a row that opens says so, and shows what is under it only when open', async () => {
  const press = jest.fn();
  const row = (open) => [{ key: 'a', cells: ['Gold', '1'], open, onPress: press, below: <Text>detail</Text> }];
  await render(<Table columns={columns} rows={row(false)} />);
  expect(screen.queryByText('detail')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { expanded: false }));
  expect(press).toHaveBeenCalled();
  await render(<Table columns={columns} rows={row(true)} />);
  expect(screen.getByText('detail')).toBeTruthy();
});

test('a stacked row names each of its cells', async () => {
  await render(<StackRow title="Rain" corner={<Text>Predict</Text>} cells={[{ label: 'Latest', value: '3' }, { label: 'Relays', value: '2 relays' }]} />);
  for (const word of ['Rain', 'Predict', 'Latest', '3', 'Relays', '2 relays']) expect(screen.getByText(word)).toBeTruthy();
});

test('a list row has its name, its line and its button', async () => {
  await render(<ListRow title="Rain" sub="by a station" right={<Text>Subscribe</Text>} />);
  for (const word of ['Rain', 'by a station', 'Subscribe']) expect(screen.getByText(word)).toBeTruthy();
});
