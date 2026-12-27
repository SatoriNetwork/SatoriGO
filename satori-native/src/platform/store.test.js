import { beforeEach, expect, test } from 'vitest';
import { appGet, appPut } from './store.js';
import { get, set } from '../db/device.js';

beforeEach(() => {
  for (const key of ['k', 'list', 'app:list']) set(key, null);
});

test('localStorage is there once the module is loaded, over the device store, with the browser\'s three calls', () => {
  expect(globalThis.localStorage.getItem('k')).toBe(null);
  globalThis.localStorage.setItem('k', 7);
  expect([globalThis.localStorage.getItem('k'), get('k')]).toEqual(['7', '7']);
  globalThis.localStorage.setItem('k', null); // a browser keeps the word, it does not remove
  expect(globalThis.localStorage.getItem('k')).toBe('null');
  globalThis.localStorage.removeItem('k');
  expect(globalThis.localStorage.getItem('k')).toBe(null);
});

test('appGet and appPut keep the app\'s entries as the site\'s IndexedDB store does: values, not strings; none → undefined', async () => {
  expect(await appGet('list')).toBe(undefined);
  const list = { v: 1, active: 2, wallets: [{ id: 2, file: 'satori-2.duckdb', address: null }] };
  await appPut('list', list);
  list.active = 9; // what was kept is a copy
  expect(await appGet('list')).toEqual({ v: 1, active: 2, wallets: [{ id: 2, file: 'satori-2.duckdb', address: null }] });
  await appPut('list', null);
  expect(await appGet('list')).toBe(null);
  await appPut('list', undefined);
  expect(await appGet('list')).toBe(undefined);
  globalThis.localStorage.setItem('list', 'mine'); // a localStorage key of the same name is another entry
  expect(await appGet('list')).toBe(undefined);
});
