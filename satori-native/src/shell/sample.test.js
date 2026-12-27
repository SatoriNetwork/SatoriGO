import { render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';

test('jest draws a React Native screen', async () => {
  await render(<Text>Satori</Text>);
  expect(screen.getByText('Satori')).toBeTruthy();
});
