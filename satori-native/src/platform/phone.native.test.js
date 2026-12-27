// What app.js takes from the phone, as React Native loads it (jest).
import { DeviceEventEmitter } from 'react-native';
import { openOpfsDb } from '../db/opfs.js';
import { phone } from './phone.native.js';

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
