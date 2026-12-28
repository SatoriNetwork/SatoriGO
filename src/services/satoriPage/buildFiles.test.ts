// Which build carries what the extension puts into pages (scripts/public-files.mjs,
// used by scripts/build.mjs).

import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { unusedPublicFiles } from '../../../scripts/public-files.mjs';

const left = (target: string) => unusedPublicFiles(target).sort();

describe('the scripts put into pages, by build', () => {
  it('neither app has any of them', () => {
    for (const target of ['android', 'ios']) expect(left(target)).toEqual(['content.js', 'inpage-evm.js', 'inpage.js']);
  });

  it('an extension keeps its own three', () => {
    for (const target of ['chrome', 'edge', 'firefox']) expect(left(target)).toEqual([]);
  });

  it('each of them is a file under public/', () => {
    for (const f of left('ios')) expect(existsSync(new URL(`../../../public/${f}`, import.meta.url)), f).toBe(true);
  });
});
