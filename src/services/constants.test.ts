import { afterEach, describe, expect, it, vi } from 'vitest';
import { getAppVersion } from './constants';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('getAppVersion', () => {
  it('reads the extension manifest where there is one', () => {
    vi.stubGlobal('chrome', { runtime: { getManifest: () => ({ version: '7.7.7' }) } });
    expect(getAppVersion()).toBe('7.7.7');
  });

  it("is package.json's version (baked in as __APP_VERSION__) where there is no manifest, never a copy of it", () => {
    expect(getAppVersion()).toBe(__APP_VERSION__);
  });
});
