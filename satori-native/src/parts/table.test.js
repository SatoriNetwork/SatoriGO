import { render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';
import { StackRow } from './table.js';

test('a stacked row names each of its cells', async () => {
  await render(<StackRow title="Rain" corner={<Text>Predict</Text>} cells={[{ label: 'Latest', value: '3' }, { label: 'Relays', value: '2 relays' }]} />);
  for (const word of ['Rain', 'Predict', 'Latest', '3', 'Relays', '2 relays']) expect(screen.getByText(word)).toBeTruthy();
});
