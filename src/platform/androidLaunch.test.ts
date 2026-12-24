/**
 * The Android app's launch animation is the iPhone's (platforms/ios/App/App/LaunchView.swift), and
 * its numbers have one home, that file: the Kotlin reads a file written from it, checked here.
 */

import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { launchDrawing } from '../../scripts/generate-android-launch.mjs';

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const swift = read('platforms/ios/App/App/LaunchView.swift');
const drawing = () => read('platforms/android/app/src/main/java/com/satori/wallet/launch/LaunchDrawing.kt');

describe('the launch animation on Android', () => {
  it("is drawn with LaunchView.swift's numbers: after a change there, run `npm run launch:android`", () => {
    expect(drawing()).toBe(launchDrawing(swift));
  });

  it('follows every number it takes', () => {
    for (const [was, is] of [
      ['shortest: CFTimeInterval = 2.1', 'shortest: CFTimeInterval = 2.4'],
      ['(457.5, 0.03, 1.33)', '(457.5, 0.04, 1.33)'],
      ['rgb(0x171b30)', 'rgb(0x171b31)'],
      ['group.duration = 5.2', 'group.duration = 5'],
      ['541.5,62.5', '541.5,62.6'],
    ]) {
      expect(swift).toContain(was);
      expect(launchDrawing(swift.replace(was, is))).not.toBe(launchDrawing(swift));
    }
  });

  it("traces the Swift file's own outline, every point of it", () => {
    const points = (file: string, name: string) =>
      new RegExp(`${name} = """([\\s\\S]*?)"""`).exec(file)?.[1].trim().split(/\s+/) ?? [];
    expect(points(swift, 'outlinePoints').length).toBeGreaterThan(400);
    expect(points(drawing(), 'OUTLINE')).toEqual(points(swift, 'outlinePoints'));
  });

  it('refuses a LaunchView.swift it can no longer read, rather than keep an old number', () => {
    expect(() => launchDrawing(swift.replace('let k = m / 1098', 'let k = m / side'))).toThrow(/LaunchView\.swift/);
  });
});

const kotlin = (name: string) => read(`platforms/android/app/src/main/java/com/satori/wallet/${name}`);

describe('the launch view', () => {
  const view = () => kotlin('launch/LaunchView.kt');
  it("is placed by the window's size, not by the padded content it sits in", () => {
    expect(view()).toContain('val window = rootView');
    expect(view()).toContain('scene.draw(canvas, window.width, window.height');
    expect(view()).toContain('getLocationInWindow(corner)');
    expect(view()).toContain('clipChildren = false');
  });
  it('asks for no further frame once it is over', () => {
    expect(view()).toMatch(/val t = run\.frame\(\) \?: return[\s\S]*postInvalidateOnAnimation\(\)/);
    expect(view().match(/postInvalidateOnAnimation\(\)/g)).toHaveLength(1);
  });
  it('takes every touch on it', () => expect(view()).toContain('setOnClickListener { run.tap() }'));
  it('stands still with animations removed', () => expect(view()).toContain('!ValueAnimator.areAnimatorsEnabled()'));
});

describe('the Android app opens on it', () => {
  const activity = () => kotlin('MainActivity.java');
  it('answers the calls the page makes of the iPhone, by the same names', () => {
    const plugin = kotlin('launch/LaunchPlugin.kt');
    expect(plugin).toContain('@CapacitorPlugin(name = "Launch")');
    for (const method of ['ready', 'settled']) {
      expect(read('src/platform/native.ts')).toContain(`Launch.${method}()`);
      expect(plugin).toMatch(new RegExp(`@PluginMethod\\s+fun ${method}\\(call: PluginCall\\)`));
    }
    expect(activity()).toContain('registerPlugin(LaunchPlugin.class);');
  });
  it('lays it under the cover, and over the page of the Satori tab', () => {
    const onCreate = activity().slice(activity().indexOf('void onCreate'));
    expect(onCreate.indexOf('addContentView(launch')).toBeGreaterThan(0);
    expect(onCreate.indexOf('addContentView(launch')).toBeLessThan(onCreate.indexOf('addContentView(cover'));
    expect(activity()).toContain('screen.indexOfChild(launch != null ? launch : cover)');
  });
  it('sends Back to the home screen while it shows, as for a page still loading', () => {
    expect(activity()).toMatch(/if \(page == null \|\| launch != null\) \{\s*moveTaskToBack\(true\);/);
  });
  it("asks the phone's own lock only once it is gone", () => {
    expect(kotlin('SecureVaultPlugin.kt')).toContain('if (launch == null) prompt.run() else launch.ask(prompt)');
  });
  it('leaves the splash screen the canvas colour alone', () => {
    expect(read('platforms/android/app/src/main/res/values/styles.xml')).toContain(
      '<item name="windowSplashScreenAnimatedIcon">@android:color/transparent</item>',
    );
    const icon = new URL('../../platforms/android/app/src/main/res/drawable-xxhdpi/splash_icon.png', import.meta.url);
    expect(existsSync(icon)).toBe(false);
    expect(read('scripts/generate-android-icons.mjs')).not.toMatch(/splash/i);
  });
});
