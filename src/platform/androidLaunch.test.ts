/**
 * The Android app's launch animation is the iPhone's (platforms/ios/App/App/LaunchView.swift), and
 * its numbers have one home, that file: the Kotlin reads a file written from it, checked here.
 */

import { readFileSync } from 'node:fs';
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
    ]) {
      expect(swift).toContain(was);
      expect(launchDrawing(swift.replace(was, is))).not.toBe(launchDrawing(swift));
    }
  });

  it('refuses a LaunchView.swift it can no longer read, rather than keep an old number', () => {
    expect(() => launchDrawing(swift.replace('let k = m / 1098', 'let k = m / side'))).toThrow(/LaunchView\.swift/);
  });
});
