/**
 * @vitest-environment jsdom
 *
 * One decision for "the phone app": `<html data-native>` (set by main.tsx for
 * the app and for the dev server's `?native` preview) makes the UI the app's.
 * Without the mark it is the browser extension's, which keeps its own name.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { appName, isNativeShell } from './shell';

afterEach(() => {
  delete document.documentElement.dataset.native;
});

describe('isNativeShell / appName', () => {
  it('is the extension (Satori GO) unless the page is marked native', () => {
    expect(isNativeShell()).toBe(false);
    expect(appName()).toBe('Satori GO');
  });

  it('is the app (Satori) once the page is marked native', () => {
    document.documentElement.dataset.native = 'true';
    expect(isNativeShell()).toBe(true);
    expect(appName()).toBe('Satori');
  });
});
