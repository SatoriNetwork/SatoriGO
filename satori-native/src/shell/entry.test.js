// What the APK's bundle is made with: its entry (index.js), and what babel.config.js writes into the code.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { version } from '../../package.json';
import { phone } from '../platform/phone';

const ROOT = join(__dirname, '../..');

// @noble reads globalThis.crypto once, as it loads: the screens and the job with no screen both start at index.js.
test('the secure random is installed before anything else loads', () => {
  const entry = readFileSync(join(ROOT, 'index.js'), 'utf8');
  expect(entry.match(/^import .*$/m)[0]).toBe("import 'react-native-get-random-values';");
});

test("the version the section shows names the build's commit", () => {
  const sha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT }).toString().trim();
  expect(sha).toMatch(/^[0-9a-f]{7,}$/);
  expect(phone().platform.version).toBe(`android-${version}+${sha}`);
});
