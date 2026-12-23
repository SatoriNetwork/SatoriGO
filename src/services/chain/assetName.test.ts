import { describe, expect, it } from 'vitest';
import { normalizeAssetName } from './assetName';

describe('an asset name as the chain has it', () => {
  it.each([
    ['abc', 'ABC'],
    ['  abc/sub ', 'ABC/SUB'],
    ['abc!', 'ABC!'],
    ['abc#Tag', 'ABC#Tag'],
    ['ABC#Tag7a', 'ABC#Tag7a'],
    ['abc/sub#a', 'ABC/SUB#a'],
    ['abc#a#B', 'ABC#a#B'],
  ])('%j is %s', (typed, name) => {
    expect(normalizeAssetName(typed)).toBe(name);
  });
});
