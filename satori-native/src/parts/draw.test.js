// The drawings are the site's own shapes (src/ui and style.css), and a long series costs one path, not a view a point.
import { fireEvent, render, screen, act } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import qrcode from 'qrcode-generator';
import { sparkPath } from './format.js';
import { Bar, Menu } from '../shell/Bar.js';
import { PAGES } from '../shell/pages.js';
import { ChartKey, CheckMark, Curves, Icon, LineChart, Picture, Qr, Spark, TwoLines } from './draw.js';
import { state } from './state.js';
import { LIGHT } from './style.js';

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

const KEY = 'M12 12h9M18 12v3M21 12v2';
test.each(Object.entries({
  home: ['M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z'],
  service: ['M8 7.5h.01M8 16.5h.01'],
  contract: ['M12 2.5l8.5 4.75v9.5L12 21.5l-8.5-4.75v-9.5z', 'M3.5 7.25L12 12l8.5-4.75M12 12v9.5'],
  models: ['M2 8h6M2 12h6M2 16h6', 'M16 12h6'],
  market: ['M4 9l1.5-5h13L20 9M4 9h16M4 9a2.7 2.7 0 0 0 5.3 0 2.7 2.7 0 0 0 5.4 0 2.7 2.7 0 0 0 5.3 0M5.5 11.5V20h13v-8.5M10 20v-5h4v5'],
  wallet: ['M16 12h2'],
  devfee: ['M3 12h7c3 0 4-6 8-6h3M10 12c3 0 4 6 8 6h3M18 3l3 3-3 3M18 15l3 3-3 3'],
  admin: ['M12 2.5l8 3v6c0 5-3.4 8.6-8 10-4.6-1.4-8-5-8-10v-6z', 'M8.5 12l2.5 2.5 4.5-5'],
  split: [KEY], schedule: [KEY], publisher: [KEY], appoint: [KEY], wiring: [KEY],
  safe: ['M12 8.5v-1M15.5 12h1M7 20v1.5M17 20v1.5'],
  settings: ['M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1'],
  menu: ['M4 6h16M4 12h16M4 18h16'],
}))('the bar’s and Menu’s icon "%s" is the site’s', async (name, d) => {
  await render(<Icon name={name} size={24} />);
  expect(drawn(`icon-${name}`)).toEqual(d);
});

test('the bar and its Menu draw the icons, Menu’s own and each page’s', async () => {
  const roles = { of: Object.fromEntries(['split', 'schedule', 'publisher', 'appoint', 'wiring'].map((id) => [id, { held: true }])) };
  Object.assign(state, { tab: 'home', menuOpen: true, devFee: { shown: true }, admin: { shown: true }, safe: { safes: [{}] }, roles });
  await render(<><Bar pages edge={0} /><Menu /></>);
  // two are drawn as the wallet's: the Wallet page's row and the way back to the wallet
  for (const id of [...PAGES.map((p) => p.id), 'menu']) expect(paths(screen.getAllByTestId(`icon-${id}`, HIDDEN)[0]).length).toBeGreaterThan(0);
  expect(screen.getAllByTestId('icon-wallet', HIDDEN)).toHaveLength(2);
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

test('a chart’s key: a short line before each word, dashed for what was predicted, the words muted', async () => {
  await render(<ChartKey caption="the last 2 outcomes" />);
  expect(paths(screen.getByTestId('key-actual', HIDDEN))[0].strokeDasharray).toBeFalsy();
  expect(paths(screen.getByTestId('key-predicted', HIDDEN))[0].strokeDasharray).toBeTruthy();
  for (const word of ['Actual', 'Predicted', 'the last 2 outcomes']) {
    expect(StyleSheet.flatten(screen.getByText(word).props.style).color).toBe(LIGHT.muted);
  }
});
