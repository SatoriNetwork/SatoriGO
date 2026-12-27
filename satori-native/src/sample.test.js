import { expect, test } from 'vitest';

test('vitest runs the logic in Node, with no page around it', () => {
  expect(typeof globalThis.window).toBe('undefined');
  expect(typeof globalThis.document).toBe('undefined');
});
