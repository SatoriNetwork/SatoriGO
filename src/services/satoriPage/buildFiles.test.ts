// Which build carries the two scripts the Android app puts into the Satori
// page (scripts/public-files.mjs, used by scripts/build.mjs).

import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { unusedPublicFiles } from '../../../scripts/public-files.mjs';

const left = (target: string) => unusedPublicFiles(target).sort();

describe('the scripts put into pages, by build', () => {
  it('the Android app keeps the provider, its relay, its setup and its daily run’s word, and has nothing else of the extension', () => {
    expect(left('android')).toEqual(['content.js', 'inpage.js']);
  });

  it('the iPhone app has none of them', () => {
    expect(left('ios')).toEqual(['content.js', 'inpage-evm.js', 'inpage.js', 'satori-page-daily.js', 'satori-page-relay.js', 'satori-page-setup.js']);
  });

  it('an extension keeps its own three and never has the app’s', () => {
    for (const target of ['chrome', 'edge', 'firefox']) expect(left(target)).toEqual(['satori-page-daily.js', 'satori-page-relay.js', 'satori-page-setup.js']);
  });

  it('each of them is a file under public/', () => {
    for (const f of left('ios')) expect(existsSync(new URL(`../../../public/${f}`, import.meta.url)), f).toBe(true);
  });
});
