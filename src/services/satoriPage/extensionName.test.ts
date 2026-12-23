// @vitest-environment jsdom
//
// The wallet's provider (public/inpage-evm.js) as the extension puts it into a
// page, with nothing of the Android app's beside it: its name stays the
// extension's own. What it is called in the app's page is relay.test.ts's.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = readFileSync(path.join(here, '../../../public/inpage-evm.js'), 'utf8');

it('announces itself among a browser’s wallets as Satori GO', () => {
  const announced: unknown[] = [];
  window.addEventListener('eip6963:announceProvider', (e) => announced.push((e as CustomEvent).detail.info));
  window.eval(source);
  expect(announced).toEqual([expect.objectContaining({ rdns: 'io.satorinet.go', name: 'Satori GO' })]);
});
