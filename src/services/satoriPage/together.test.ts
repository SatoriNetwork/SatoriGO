// @vitest-environment jsdom
//
// The Satori tab's page is given the app's scripts as one block (SatoriPageRules.atStart), the daily
// run's with the wallet's: run here together as the web view runs them.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file: string) => readFileSync(path.join(here, '../../..', file), 'utf8');
const kotlin = (name: string) => read(`platforms/android/app/src/main/java/com/satori/wallet/satoripage/${name}.kt`);

it('the tab’s scripts run as one: the wallet is there, and the daily run can be asked', () => {
  const daily = /const val DAILY_SCRIPT = "([^"]+)"/.exec(kotlin('SatoriPageRules'))![1];
  const names = /val SCRIPTS = listOf\(([^)]*)\)/.exec(kotlin('SatoriPageView'))![1]
    .split(',')
    .map((name) => name.trim().replace('SatoriPageRules.DAILY_SCRIPT', `"${daily}"`).slice(1, -1));
  expect(names).toHaveLength(4);
  const page = window as unknown as Record<string, unknown>;
  page.satoriGoPort = { postMessage: () => {}, onmessage: null };
  page.satoriGoJobPort = { postMessage: () => {} };
  window.eval(`if (window === window.top) {\nwindow.satoriAppTheme = 'dark';\n${names.map((n) => read(`public/${n}`)).join('\n')}\n}`);
  expect(page.ethereum).toBeTruthy();
  expect(page.satoriGoDaily).toBe(true);
  expect(page.satoriGoAsk).toBeTypeOf('function');
});
