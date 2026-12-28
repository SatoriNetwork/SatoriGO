// What app.js takes from the phone, as React Native loads it (jest).
import { DeviceEventEmitter } from 'react-native';
import { openOpfsDb } from '../db/opfs.js';
import { phone } from './phone.native.js';

jest.mock('react-native-url-polyfill/auto', () => ({})); // ships untransformed, and no URL is read here
jest.mock('../db/device.js', () => {
  const kept = new Map();
  return { get: (key) => kept.get(key) ?? null, set: (key, value) => void kept.set(key, value) };
});

// Hermes has no localStorage, and the copied files read it inside try/catch: with none they keep nothing and say nothing.
test("the app's first import gives the copied files a localStorage, over the device's file", () => {
  delete globalThis.localStorage;
  jest.isolateModules(() => {
    require('./globals.native.js');
    globalThis.localStorage.setItem('satori-models-sort', 'name');
    expect(require('../db/device.js').get('satori-models-sort')).toBe('name');
  });
});

test("the database the app opens is the section's own SQLite", () => {
  expect(phone().db.open).toBe(openOpfsDb);
});

test('the section looks again each time its view is shown, not only when the app comes back', () => {
  const fn = jest.fn();
  const stop = phone().platform.onWake(fn);
  DeviceEventEmitter.emit('satoriShown'); // SatoriNativeView.kt: after the wallet's question, or back on the tab
  expect(fn).toHaveBeenCalledTimes(1);
  stop();
  DeviceEventEmitter.emit('satoriShown');
  expect(fn).toHaveBeenCalledTimes(1);
});
