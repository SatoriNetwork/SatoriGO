// The Android side of the picture build: what pictures.mjs and pictureEntry.js ask of it, read from the files as text,
// and that nothing of it is in any other build.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const android = join(__dirname, '../../../platforms/android');
const read = (path) => (existsSync(join(android, path)) ? readFileSync(join(android, path), 'utf8') : '');
const script = readFileSync(join(__dirname, 'pictures.mjs'), 'utf8');

test('the picture build is the app pictures.mjs opens, its own beside the others', () => {
  const app = /PICTURE_APP = '([^']+)'/.exec(script)[1];
  const [, id] = /applicationId "([^"]+)"/.exec(read('app/build.gradle'));
  expect(app).toBe(`${id}.pictures`);
  expect(read('app/react.gradle')).toContain("applicationIdSuffix '.pictures'");
});

test('its screen is the one the script starts, open to adb, and mounts what the picture entry registers', () => {
  const [, activity] = /SCREEN = `\$\{PICTURE_APP\}\/([^`]+)`/.exec(script);
  expect(read('app/src/pictures/AndroidManifest.xml')).toMatch(
    new RegExp(`android:name="${activity.replaceAll('.', '\\.')}"\\s+android:exported="true"`),
  );
  const screen = read(`app/src/pictures/java/${activity.replaceAll('.', '/')}.kt`);
  const entry = readFileSync(join(__dirname, 'pictureEntry.js'), 'utf8');
  expect(screen).toContain(`"${/registerComponent\('([^']+)'/.exec(entry)[1]}"`);
  for (const extra of ['"page"', '"dark"']) expect(screen).toContain(extra);
});

test('that build alone has the screen and its JavaScript: no release or test build a person installs', () => {
  expect(read('app/src/main/AndroidManifest.xml')).not.toContain('PictureActivity');
  expect(read('app/src/reactOn/AndroidManifest.xml')).not.toContain('PictureActivity');
  const gradle = read('app/react.gradle');
  expect(gradle).toContain("enable = it.buildType == 'pictures'");
  expect(gradle).toContain("picturing ? 'src/shell/pictureEntry.js' : 'index.js'");
});
