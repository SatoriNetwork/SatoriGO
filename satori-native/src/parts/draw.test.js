// The drawings are the site's own shapes (src/ui and style.css), and a long series costs one path, not a view a point.
import { fireEvent, render, screen, act } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import qrcode from 'qrcode-generator';
import { sparkPath } from './format.js';
import { CheckMark, Curves, Icon, LineChart, Picture, Qr, Spark, TwoLines } from './draw.js';

/** Every drawn path under a node, and the node itself. */
const paths = (node, out = []) => {
  if (node.props?.d) out.push(node.props);
  for (const child of node.children ?? []) if (typeof child !== 'string') paths(child, out);
  return out;
};
const HIDDEN = { includeHiddenElements: true };
const drawn = (id) => paths(screen.getByTestId(id, HIDDEN)).map((p) => p.d);
const layout = (id, width, height) => act(async () => { fireEvent(screen.getByTestId(id, HIDDEN), 'layout', { nativeEvent: { layout: { width, height } } }); });

test('an icon is the site’s own drawing', async () => {
  await render(<><Icon name="check" /><Icon name="server" size={40} /><Icon name="rise" size={30} /><Icon name="newtab" /></>);
  expect(drawn('icon-check')).toEqual(['M5 12.5l4.5 4.5L19 7.5']);
  expect(drawn('icon-server')).toContain('M8 7h.01M8 17h.01');
  expect(drawn('icon-rise')).toEqual(['M6 18L18 6M9 6h9v9']);
  expect(drawn('icon-newtab')).toEqual(['M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5']);
});

test.each([['ok', 'icon-check', 'M7.5 12.5l3 3 6-6.5'], ['bad', 'icon-cross', 'M8.5 8.5l7 7M15.5 8.5l-7 7'], ['wait', 'icon-clock', 'M12 7v5l3 2']])(
  'a check’s mark, %s, is the site’s', async (state, id, d) => {
    await render(<CheckMark state={state} />);
    expect(drawn(id)).toEqual([d]);
  });

test('a trend line is the site’s path, one however long', async () => {
  const values = Array.from({ length: 400 }, (_, i) => i % 7);
  await render(<Spark values={values} />);
  expect(drawn('spark')).toEqual([sparkPath(values)]);
});

test('under two values it is an empty room of the same size', async () => {
  await render(<Spark values={[1]} />);
  expect(drawn('spark')).toEqual([]);
  expect(StyleSheet.flatten(screen.getByTestId('spark').props.style)).toMatchObject({ width: 70, height: 20 });
});

test('the Game’s line is one path inside its padding', async () => {
  const points = Array.from({ length: 400 }, (_, i) => `${(i / 399) * 100},${i % 2 ? 0 : 100}`).join(' ');
  await render(<LineChart testID="chart" points={points} />);
  await layout('chart', 328, 232);
  const [d, ...more] = drawn('chart');
  expect(more).toEqual([]);
  expect(d.startsWith('M14 216L')).toBe(true);
  expect(d.match(/L/g)).toHaveLength(399);
});

test('the Dev Fee lines are one path, their x in the picture’s width', async () => {
  await render(<Curves testID="line" d="M50 10C50 20 25 20 25 30M50 10C50 20 75 20 75 30" width={200} color="#000" thick={1.5} />);
  expect(drawn('line')).toEqual(['M100 10C100 20 50 20 50 30M100 10C100 20 150 20 150 30']);
});

test('two lines on one scale, the second dashed', async () => {
  await render(<TwoLines testID="two" first={[1, 3, 2]} second={[2, 2, 2]} label="Outcomes" />);
  await layout('two', 300, 80);
  const [a, b] = paths(screen.getByTestId('two'));
  expect(a.d).toBe(sparkPath([1, 3, 2], 300, 96, [1, 3]));
  expect(b.d).toBe(sparkPath([2, 2, 2], 300, 96, [1, 3]));
  expect(a.strokeDasharray).toBeFalsy();
  expect(b.strokeDasharray).toBeTruthy();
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
  const [run, ...more] = paths(screen.getByTestId('qr'));
  expect(more).toEqual([]);
  for (const [, x, y, w] of run.d.matchAll(/M([\d.]+) ([\d.]+)h([\d.]+)/g)) {
    for (let i = 0; i < Math.round(w / cell); i++) dark[Math.round(y / cell) - 2][Math.round(x / cell) - 2 + i] = true;
  }
  expect(box.backgroundColor).toBe('#ffffff');
  expect(dark).toEqual(dark.map((_, r) => dark.map((__, col) => want.isDark(r, col))));
});

test.each([
  ['app', 'M8 26l9-6 9 9 9-8 9 8 9-5 9 2C100 23 112 44 138 44'],
  ['network', 'M57 48h6'],
  ['contract', 'M124 42l36 20 36-20M160 62v42'],
  ['sharing', 'M104 64H130M190 64H216'],
  ['daily', 'M7.5 9.5v4M5.5 11.5h4'],
])('How Satori Works’ picture "%s" is the site’s, found by what it shows', async (name, d) => {
  await render(<Picture name={name} label="What it shows" />);
  expect(screen.getByRole('image', { name: 'What it shows' })).toBeTruthy();
  expect(drawn(`picture-${name}`)).toContain(d);
});
