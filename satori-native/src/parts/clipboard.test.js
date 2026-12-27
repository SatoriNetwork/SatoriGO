import { NativeModules } from 'react-native';
import { writeText } from './clipboard.js';

afterEach(() => delete NativeModules.SatoriFrame);

test('the text goes to the clipboard through the section’s own module', async () => {
  NativeModules.SatoriFrame = { copy: jest.fn(async () => null) };
  await writeText('0x1234');
  expect(NativeModules.SatoriFrame.copy).toHaveBeenCalledWith('0x1234');
});

test('without it nothing is said to be copied', async () => {
  await expect(writeText('0x1234')).rejects.toThrow();
});
