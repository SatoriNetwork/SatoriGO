import { render, screen } from '@testing-library/react-native';
import { NativeModules } from 'react-native';
import { Proof, proofTask } from './proof';

beforeEach(() => {
  NativeModules.SatoriProof = { line: jest.fn().mockResolvedValue('Kotlin answers from a test') };
});

test('the screen shows the line Kotlin gives', async () => {
  await render(<Proof />);
  expect(await screen.findByText('Kotlin answers from a test')).toBeTruthy();
});

test('the task with no screen logs the line', async () => {
  const log = jest.spyOn(console, 'log').mockImplementation(() => {});
  await proofTask();
  expect(log).toHaveBeenCalledWith('SatoriProof: the task ran on not Hermes; Kotlin answers from a test');
  log.mockRestore();
});
