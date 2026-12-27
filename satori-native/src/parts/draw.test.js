import { render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import qrcode from 'qrcode-generator';
import { Picture, Qr, Spark } from './draw.js';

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

test('a QR code is the true code of its text, black on white', async () => {
  const address = '0x52908400098527886E0F7030069857D2E4169EE7';
  await render(<Qr text={address} size={180} />);
  const want = qrcode(0, 'M');
  want.addData(address);
  want.make();
  const n = want.getModuleCount();
  const box = StyleSheet.flatten(screen.getByRole('image', { name: `QR code of ${address}` }).props.style);
  const cell = box.width / (n + 4);
  const dark = Array.from({ length: n }, () => Array(n).fill(false));
  for (const run of screen.getAllByTestId('qr-run')) {
    const s = StyleSheet.flatten(run.props.style);
    expect(s.backgroundColor).toBe('#000000');
    const row = Math.round(s.top / cell) - 2;
    const from = Math.round(s.left / cell) - 2;
    for (let i = 0; i < Math.round(s.width / cell); i++) dark[row][from + i] = true;
  }
  expect(box.backgroundColor).toBe('#ffffff');
  expect(dark).toEqual(dark.map((_, r) => dark.map((__, col) => want.isDark(r, col))));
});

test('a picture is found by what it shows', async () => {
  await render(<Picture name="app" label="Data streams flow into the phone" />);
  expect(screen.getByRole('image', { name: 'Data streams flow into the phone' })).toBeTruthy();
});
