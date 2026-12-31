// What app.js takes from the phone, as React Native loads it (jest).
import { DeviceEventEmitter, NativeModules } from 'react-native';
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

// The one bridge to the wallet's keys that move money: with no provider here the section has no signer at all.
test("what only the wallet signs is asked of the wallet in the app, for the account the section is on", async () => {
  const me = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
  NativeModules.SatoriFrame = { ask: jest.fn(async () => '0xfeed') };
  const params = ['0x00', me];
  expect(await phone().provider(me).request({ method: 'personal_sign', params })).toBe('0xfeed');
  expect(NativeModules.SatoriFrame.ask).toHaveBeenCalledWith(me, 'personal_sign', JSON.stringify(params));
});

test('the next start is said to the app as the day\'s job says it, to book by', async () => {
  NativeModules.SatoriDaily = { said: jest.fn(async () => null) };
  await phone().platform.nextStart(1_800_000_000, 1);
  await phone().platform.nextStart(null, 0);
  expect(NativeModules.SatoriDaily.said.mock.calls).toEqual([['{"next":1800000000,"left":1}'], ['{"next":null,"left":0}']]);
});

test('the app is asked for leave to notify', async () => {
  NativeModules.SatoriDaily = { askNotices: jest.fn(async () => null) };
  await phone().platform.askNotices();
  expect(NativeModules.SatoriDaily.askNotices).toHaveBeenCalledTimes(1);
});

// The Satori Service's ring (ring.js): whether the run is answering marks its start, and what was taken is let go.
test('the app is asked for this phone as the run answers or not, and told what was taken', async () => {
  NativeModules.SatoriDaily = { phone: jest.fn(async () => '{}'), told: jest.fn(async () => null) };
  const { ring } = phone().platform;
  expect(await ring.phone(true)).toBe('{}');
  await ring.phone(false);
  expect(NativeModules.SatoriDaily.phone.mock.calls).toEqual([[true], [false]]);
  await ring.told('{"starts":[]}');
  expect(NativeModules.SatoriDaily.told).toHaveBeenCalledWith('{"starts":[]}');
});
