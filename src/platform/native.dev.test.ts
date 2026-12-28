/**
 * @vitest-environment jsdom
 */
// The dev server's stand-in phone says which app it stands in for: what the Android app alone has is
// there to be walked with `?native`, and is not without it.

import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  window.history.replaceState(null, '', '/');
});

describe('the stand-in phone', () => {
  it.each([
    ['/?native=36,24', true],
    ['/', false],
  ])('at %s is the Android app: %s', async (url, android) => {
    window.history.replaceState(null, '', url);
    vi.resetModules();
    expect((await import('./native.dev')).isAndroid).toBe(android);
  });

});
