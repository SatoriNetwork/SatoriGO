// The heading face is where Android looks for it. Missing or misnamed, a heading silently takes the phone's own face.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HEADING_FONT } from './frame.js';

const fonts = join(__dirname, '../../../platforms/android/app/src/main/assets/fonts');

test('the heading face is in the app under the name a heading asks for, with its licence', () => {
  // React Native asks for <family>_bold.ttf at a weight of 700 or more, and for <family>.ttf below that.
  expect(Number(HEADING_FONT.fontWeight)).toBeGreaterThanOrEqual(700);
  const file = join(fonts, `${HEADING_FONT.fontFamily}_bold.ttf`);
  expect(existsSync(file)).toBe(true);
  expect([...readFileSync(file).subarray(0, 4)]).toEqual([0, 1, 0, 0]); // TrueType: Android reads no woff2
  expect(readFileSync(join(fonts, 'OFL-ZenMaruGothic.txt'), 'utf8')).toContain('SIL Open Font License');
});
