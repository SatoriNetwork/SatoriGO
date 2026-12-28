// What the APK's bundle is made with: its entry (index.js), and what babel.config.js writes into the code.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { version } from '../../package.json';
import { phone } from '../platform/phone';

const ROOT = join(__dirname, '../..');

const mockLoaded = jest.fn();
jest.mock('react-native-get-random-values', () => ({}));
jest.mock('../platform/store', () => ({}));
jest.mock('./Root.js', () => { mockLoaded(); return { __esModule: true, default: 'the section' }; });

// @noble reads globalThis.crypto once, as it loads, and the state reads this device's choices as it is made: the screens
// and the job with no screen both start at index.js.
test('the secure random, then the phone\'s store, are installed before anything else loads', () => {
  const entry = readFileSync(join(ROOT, 'index.js'), 'utf8');
  expect(entry.match(/^import .*$/gm).slice(0, 2)).toEqual(["import 'react-native-get-random-values';", "import './src/platform/store';"]);
});

test("Kotlin's 'SatoriNative' is the whole section, its code asked for only when that is started", () => {
  const { AppRegistry } = require('react-native');
  const component = jest.spyOn(AppRegistry, 'registerComponent').mockImplementation(() => '');
  const task = jest.spyOn(AppRegistry, 'registerHeadlessTask').mockImplementation(() => {});
  require('../../index.js');
  expect(mockLoaded).not.toHaveBeenCalled();
  expect(component.mock.calls.map(([name]) => name)).toEqual(['SatoriNative']);
  expect(component.mock.calls[0][1]()).toBe('the section');
  expect(task.mock.calls.map(([name]) => name)).toEqual(['SatoriDaily']);
});

test("the version the section shows names the build's commit", () => {
  const sha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT }).toString().trim();
  expect(sha).toMatch(/^[0-9a-f]{7,}$/);
  expect(phone().platform.version).toBe(`android-${version}+${sha}`);
});
